'use strict';

const { withAuthorizedScopeTransaction } = require('../db/scopeBroker');
const { createProviderAdapterRegistry } = require('./providerAdapterRegistry');
const { createExternalMediaIdentityService } = require('./externalMediaIdentities');
const { createProviderIntegrationBindingService } = require('./providerIntegrationBindings');
const { fetchComicVineIssue, resolveComicsPreset, searchComicsByTitle } = require('./comics');
const { normalizeIssueToken, normalizeText } = require('./bookComicNormalization');

const REVIEW_KEY = 'comicvine_identity_review:';

function issueId(value) {
  const digits = String(value ?? '').trim().match(/^(?:4000-)?0*([1-9]\d{0,19})$/);
  return digits ? digits[1] : null;
}

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

const adapterRegistry = createProviderAdapterRegistry({
  comicvine: {
    validateSettings: (settings) => settings,
    validateCredentials: (credentials) => credentials,
    normalizeExternalId(kind, raw) {
      const id = issueId(raw);
      if (kind !== 'issue' || !id) throw fail(400, 'Invalid Comic Vine issue ID.');
      return id;
    }
  }
});

function createComicVineIdentityReview({ pool }) {
  const registry = createExternalMediaIdentityService({ pool, adapterRegistry });
  const bindings = createProviderIntegrationBindingService({ pool });
  const scoped = ({ scope, actorId }, work) => withAuthorizedScopeTransaction(pool, scope, actorId, work);

  async function loadComic(client, { scope, mediaId }, lock = false) {
    const result = await client.query(
      `SELECT id,title,year,type_details FROM media
        WHERE space_id=$1 AND library_id=$2 AND id=$3 AND media_type='comic_book' ${lock ? 'FOR UPDATE' : ''}`,
      [scope.spaceId, scope.libraryId, mediaId]
    );
    if (!result.rows[0]) throw fail(404, 'Comic not found in the active library.');
    return result.rows[0];
  }

  async function bookOrbitEvidence(client, { scope, mediaId }, mediaIds = [mediaId]) {
    const result = await client.query(
      `SELECT i.media_id,i.external_id_normalized AS bookorbit_id,
              latest.normalized_facts->'providerIdentifiers'->>'comicvine' AS issue_id
         FROM external_media_identities i
         JOIN provider_connections c ON c.space_id=i.space_id AND c.id=i.provider_connection_id
         JOIN LATERAL (
           SELECT normalized_facts FROM provider_source_observations o
            WHERE o.space_id=i.space_id AND o.external_identity_id=i.id AND o.source_kind='bookorbit_native'
            ORDER BY o.observed_at DESC, o.id DESC LIMIT 1
         ) latest ON true
        WHERE i.space_id=$1 AND i.media_id=ANY($2::int[]) AND i.active AND c.provider_type='bookorbit'`,
      [scope.spaceId, mediaIds]
    );
    return result.rows.flatMap((row) => {
      const reported = issueId(row.issue_id);
      return reported ? [{ mediaId: row.media_id, bookOrbitId: row.bookorbit_id.replace(/^urn:bookorbit:book:/, ''), issueId: reported }] : [];
    });
  }

  async function claims(client, { scope, mediaId }, ids = [], mediaIds = [mediaId]) {
    const result = await client.query(
      `SELECT i.media_id,i.external_id_normalized AS issue_id,i.active,m.title
         FROM external_media_identities i
         JOIN provider_connections c ON c.space_id=i.space_id AND c.id=i.provider_connection_id
         LEFT JOIN media m ON m.id=i.media_id AND m.space_id=i.space_id AND m.library_id=$2
        WHERE i.space_id=$1 AND i.identity_kind='issue' AND c.provider_type='comicvine'
          AND (i.media_id=ANY($3::int[]) OR i.external_id_normalized=ANY($4::text[]))`,
      [scope.spaceId, scope.libraryId, mediaIds, ids]
    );
    return result.rows;
  }

  function classify(id, comic, evidence, identities) {
    const owners = identities.filter((row) => row.issue_id === id && row.active);
    const others = owners.filter((row) => row.media_id !== comic.id);
    const direct = [...new Set(identities.filter((row) => row.media_id === comic.id && row.active).map((row) => row.issue_id))];
    const linkedRecords = [...new Map(others.filter((row) => row.title).map((row) => [
      row.media_id, { id: row.media_id, title: row.title }
    ])).values()];
    const disagrees = evidence.some((source) => source.issueId !== id) || direct.some((directId) => directId !== id);
    const history = owners.length === 0 && identities.some((row) => row.issue_id === id);
    return {
      mediaId: comic.id,
      title: comic.title,
      issueId: id,
      bookOrbit: evidence.map(({ bookOrbitId, issueId }) => ({ bookOrbitId, issueId })),
      directIssueIds: direct,
      linkedRecords,
      linkedOutsideLibrary: others.some((row) => !row.title),
      status: others.length || disagrees || history ? 'conflict' : owners.length ? 'linked' : 'unlinked',
      reason: others.length ? 'linked_elsewhere' : disagrees ? 'different_issue' : history ? 'retired_identity' : null
    };
  }

  async function remember(client, entry, title) {
    await client.query(
      `INSERT INTO media_metadata (media_id,key,value) VALUES ($1,$2,$3)
       ON CONFLICT (media_id,key) DO UPDATE SET value=COALESCE(NULLIF(EXCLUDED.value,''),media_metadata.value)`,
      [entry.mediaId, REVIEW_KEY + entry.issueId, String(title || '').slice(0, 500)]
    );
  }

  async function lookup(input, config, searchTitle) {
    const hints = await scoped(input, async (client) => {
      await loadComic(client, input);
      const evidence = await bookOrbitEvidence(client, input);
      const identities = await claims(client, input);
      return [...new Set([...evidence.map((source) => source.issueId), ...identities.filter((row) => row.active).map((row) => row.issue_id)])];
    });
    // A conflict can be diagnosed from verified local identities even if Comic Vine is unavailable.
    const assess = async (matches, requestedIds) => scoped(input, async (client) => {
      const comic = await loadComic(client, input);
      const evidence = await bookOrbitEvidence(client, input);
      const ids = [...new Set([...requestedIds, ...matches.map((match) => issueId(match.id)).filter(Boolean)])];
      const identities = await claims(client, input, ids);
      const review = [];
      const allowed = [];
      for (const id of ids) {
        const entry = classify(id, comic, evidence, identities);
        const match = matches.find((candidate) => issueId(candidate.id) === id);
        if (entry.status === 'linked') {
          if (match) allowed.push({ ...match, comicVineIdentity: entry });
          continue;
        }
        const details = comic.type_details || {};
        const samePosition = details.series && (details.issue_number || details.series_index)
          && normalizeText(details.series) === normalizeText(match?.type_details?.series)
          && normalizeIssueToken(details.issue_number || details.series_index) === normalizeIssueToken(match?.type_details?.issue_number);
        if (entry.status === 'conflict' || (match && (requestedIds.includes(id) || samePosition))) {
          await remember(client, entry, match?.title);
          review.push(entry);
        }
      }
      return { matches: allowed, review };
    });
    if (hints.length > 1) return assess([], hints);
    if (hints.length === 1) {
      const assessed = await assess([], hints);
      if (assessed.review.some((entry) => entry.status === 'conflict')) return assessed;
      const detail = await fetchComicVineIssue(hints[0], config);
      return assess([detail], hints);
    }
    return assess(await searchComicsByTitle(searchTitle, config, 10), []);
  }

  async function list(input) {
    return scoped(input, async (client) => {
      const { rows } = await client.query(
        `SELECT m.id,m.title,substring(mm.key from $3+1) AS issue_id,mm.value AS issue_title
           FROM media_metadata mm JOIN media m ON m.id=mm.media_id
          WHERE m.space_id=$1 AND m.library_id=$2 AND m.media_type='comic_book'
            AND left(mm.key,$3)=$4
          ORDER BY lower(m.title),m.id,mm.key`,
        [input.scope.spaceId, input.scope.libraryId, REVIEW_KEY.length, REVIEW_KEY]
      );
      const mediaIds = [...new Set(rows.map((row) => row.id))];
      const ids = [...new Set(rows.map((row) => issueId(row.issue_id)).filter(Boolean))];
      if (!ids.length) return { items: [] };
      const evidence = await bookOrbitEvidence(client, input, mediaIds);
      const identities = await claims(client, input, ids, mediaIds);
      const items = [];
      for (const row of rows) {
        const id = issueId(row.issue_id);
        if (!id) continue;
        const entry = classify(id, row, evidence.filter((source) => source.mediaId === row.id), identities);
        if (entry.status !== 'linked') items.push({ ...entry, issueTitle: row.issue_title || null });
      }
      return { items };
    });
  }

  async function confirm(input, config) {
    if (String(config.comicsProvider || '').trim().toLowerCase() !== 'comicvine') {
      throw fail(409, 'Select Comic Vine in the Comics integration before confirming its issue.');
    }
    const id = issueId(input.issueId);
    if (!id) throw fail(400, 'Invalid Comic Vine issue ID.');
    async function check(client, lock = false) {
      const comic = await loadComic(client, input, lock);
      const entry = classify(id, comic, await bookOrbitEvidence(client, input), await claims(client, input, [id]));
      if (entry.status === 'linked') return entry;
      if (entry.status === 'conflict') throw fail(409, 'This Comic Vine issue has a conflicting identity. Review the records before linking.');
      const review = await client.query('SELECT 1 FROM media_metadata WHERE media_id=$1 AND key=$2', [input.mediaId, REVIEW_KEY + id]);
      if (!review.rowCount) throw fail(404, 'Run Comic Vine lookup for this comic before confirming its issue.');
      return entry;
    }
    if ((await scoped(input, check)).status === 'linked') return { mediaId: input.mediaId, issueId: id };
    await fetchComicVineIssue(id, config);
    return scoped(input, async (client) => {
      const binding = await bindings.ensureComicVineBinding({
        spaceId: input.scope.spaceId,
        actorId: input.actorId,
        endpointUrl: config.comicsApiUrl || resolveComicsPreset('comicvine').apiUrl
      }, client);
      if ((await check(client, true)).status === 'unlinked') {
        await registry.attach({
          spaceId: input.scope.spaceId, actorId: input.actorId, connectionId: binding.providerConnectionId,
          identityKind: 'issue', externalId: id, mediaId: input.mediaId
        }, client);
      }
      await client.query('DELETE FROM media_metadata WHERE media_id=$1 AND key=$2', [input.mediaId, REVIEW_KEY + id]);
      return { mediaId: input.mediaId, issueId: id };
    });
  }

  return { lookup, list, confirm };
}

module.exports = { createComicVineIdentityReview };
