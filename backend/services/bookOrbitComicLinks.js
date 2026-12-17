'use strict';

const { createHash } = require('node:crypto');
const { withAuthorizedScopeTransaction } = require('../db/scopeBroker');
const { normalizeIssueToken, normalizeText } = require('./bookComicNormalization');
const {
  bookOrbitBookId,
  buildBookOrbitEndpoint,
  fetchBookOrbitOpdsItems,
  fetchBookOrbitNativeBookDetail,
  mergeBookOrbitNativeDetail
} = require('./bookOrbit');
const { BOOKORBIT_IDENTITY_KIND, createBookOrbitAdapterRegistry } = require('./bookOrbitIdentity');
const { createExternalMediaIdentityService } = require('./externalMediaIdentities');
const { appendProviderSourceObservation, buildBookOrbitSourceObservation } = require('./providerSourceObservations');

const PAGE_SIZE = 25;
const CATALOG_TTL_MS = 3 * 60_000;
const MAX_CACHED_CATALOGS = 8;

function reviewError(status, message) {
  return Object.assign(new Error(message), { status });
}

function text(value) {
  return String(value ?? '').trim().slice(0, 500) || null;
}

function issueToken(value) {
  return normalizeIssueToken(value).replace(/^0+(?=\d)/, '');
}

function comicPosition(series, issue) {
  const name = normalizeText(series);
  const number = issueToken(issue);
  return name && number ? JSON.stringify([name, number]) : null;
}

function localComic(row) {
  const details = row.type_details || {};
  return {
    id: row.id,
    title: row.title,
    series: text(details.series),
    issue: text(details.issue_number || details.series_index),
    volume: text(details.volume),
    year: row.year ?? null,
    publisher: text(details.publisher),
    metronId: text(row.metron_id || (row.import_source === 'metron' ? details.provider_issue_id : null)),
    comicVineId: text(details.comicvine_issue_id || details.comicvine_id || details.bookorbit_comicvine_id),
    updatedAt: row.updated_at
  };
}

function catalogComic(row) {
  const details = row.type_details;
  return {
    id: bookOrbitBookId(details.provider_item_id),
    title: row.title,
    series: text(details.series),
    issue: text(details.series_index),
    year: row.year ?? null
  };
}

function titleEvidence(local, provider) {
  const title = normalizeText(local.title);
  const sourceTitle = normalizeText(provider.title);
  if (title === sourceTitle) return 'Title matches';
  return title.endsWith(` ${sourceTitle}`) ? 'Story title matches' : 'Titles differ';
}

function compareComicLink(local, catalog, detail, enriched) {
  const nativeIssue = text(detail.comicMetadata?.issueNumber || detail.seriesIndex);
  const nativeSeries = text(detail.seriesName);
  const provider = {
    ...catalog,
    nativeTitle: text(detail.title),
    series: nativeSeries || catalog.series,
    issue: nativeIssue || catalog.issue,
    volume: text(detail.comicMetadata?.volumeName),
    year: Number(detail.originalPublishedYear || detail.publishedYear) || catalog.year,
    releaseDate: text(detail.publishedDate || enriched.release_date),
    publisher: text(enriched.type_details.publisher),
    comicVineId: text(enriched.type_details.bookorbit_comicvine_id)
  };
  const evidence = ['Series and issue match in the catalog', titleEvidence(local, catalog)];
  const blockers = [];
  if (comicPosition(local.series, local.issue) !== comicPosition(provider.series, provider.issue)) {
    blockers.push('The BookOrbit detail reports a different series or issue.');
  }
  if (local.comicVineId && provider.comicVineId) {
    if (local.comicVineId === provider.comicVineId) evidence.push('Comic Vine ID matches');
    else blockers.push('The Comic Vine IDs conflict.');
  }
  if (local.year && provider.year) evidence.push(local.year === provider.year ? 'Publication year matches' : 'Publication years differ');
  if (provider.nativeTitle && normalizeText(provider.nativeTitle) !== normalizeText(provider.title)) {
    evidence.push('BookOrbit reports different catalog and native titles');
  }
  return { provider, evidence, blockers };
}

const LOCAL_COMICS = `SELECT m.id, m.public_id, m.title, m.year, m.import_source, m.type_details, m.updated_at,
       (SELECT mm.value FROM media_metadata mm WHERE mm.media_id=m.id AND mm.key='metron_issue_id') AS metron_id
  FROM media m
 WHERE m.space_id=$1 AND m.library_id=$2 AND m.media_type='comic_book'`;

function createBookOrbitComicLinkService({ pool, connections }) {
  const identities = createExternalMediaIdentityService({ pool, adapterRegistry: createBookOrbitAdapterRegistry() });
  const catalogs = new Map();

  function scoped(scope, actorId, work) {
    return withAuthorizedScopeTransaction(pool, scope, actorId, async (client) => {
      const reviewer = await client.query(
        `SELECT 1 FROM libraries l JOIN library_memberships lm ON lm.library_id=l.id
          JOIN space_memberships sm ON sm.space_id=l.space_id AND sm.user_id=lm.user_id
         WHERE l.space_id=$1 AND l.id=$2 AND l.archived_at IS NULL AND lm.user_id=$3
           AND lm.role IN ('owner','admin') AND sm.suspended_at IS NULL`,
        [scope.spaceId, scope.libraryId, actorId]
      );
      if (!reviewer.rowCount) throw reviewError(403, 'Library owner or admin access is required.');
      return work(client);
    });
  }

  async function loadBookOrbit({ scope, actorId, connectionId }) {
    const result = await connections.loadRuntime({ spaceId: scope.spaceId, actorId, connectionId, providerType: 'bookorbit' });
    if (!result.credentials.apiKey) throw reviewError(409, 'Save a native API key for this BookOrbit connection first.');
    return result;
  }

  function catalogRows(runtime, refresh = false) {
    const { connection, settings, credentials } = runtime;
    const key = connection.id;
    const revision = String(connection.updatedAt);
    const cached = catalogs.get(key);
    if (cached?.revision === revision && (cached.loading || (!refresh && cached.expires > Date.now()))) {
      return cached.result;
    }
    const entry = { revision, loading: true };
    entry.result = (async () => {
      try {
        const fetched = await fetchBookOrbitOpdsItems({
          endpointUrl: buildBookOrbitEndpoint(connection.endpointUrl, settings.catalogPath),
          username: credentials.username,
          password: credentials.password,
          timeoutMs: settings.timeoutMs
        }, { maxPages: settings.maxPages });
        entry.expires = Date.now() + CATALOG_TTL_MS;
        return fetched.rows.filter((row) => row.media_type === 'comic_book');
      } catch {
        if (catalogs.get(key) === entry) catalogs.delete(key);
        throw reviewError(502, 'Could not read the BookOrbit catalog. Check the connection and try again.');
      } finally {
        entry.loading = false;
      }
    })();
    catalogs.delete(key);
    catalogs.set(key, entry);
    if (catalogs.size > MAX_CACHED_CATALOGS) catalogs.delete(catalogs.keys().next().value);
    return entry.result;
  }

  async function list(input) {
    const { scope, actorId, connectionId, page, search, refresh } = input;
    const { localRows, claims } = await scoped(scope, actorId, async (client) => {
      const [local, linked] = await Promise.all([
        client.query(`${LOCAL_COMICS} ORDER BY lower(m.title),m.id`, [scope.spaceId, scope.libraryId]),
        client.query(
          `SELECT e.media_id,e.provider_connection_id,e.external_id_normalized
             FROM external_media_identities e JOIN provider_connections pc
               ON pc.space_id=e.space_id AND pc.id=e.provider_connection_id
            WHERE e.space_id=$1 AND pc.provider_type='bookorbit'`,
          [scope.spaceId]
        )
      ]);
      return { localRows: local.rows, claims: linked.rows };
    });
    const runtime = await loadBookOrbit(input);
    const claimedLocals = new Set(claims.map((claim) => claim.media_id));
    const claimedCatalog = new Set(claims.filter((claim) => claim.provider_connection_id === connectionId)
      .map((claim) => bookOrbitBookId(claim.external_id_normalized)));
    const byPosition = new Map();
    for (const row of await catalogRows(runtime, refresh)) {
      const comic = catalogComic(row);
      const key = comicPosition(comic.series, comic.issue);
      if (!comic.id || !key || claimedCatalog.has(comic.id)) continue;
      if (!byPosition.has(key)) byPosition.set(key, []);
      byPosition.get(key).push(comic);
    }
    const query = normalizeText(search);
    const items = [];
    let total = 0;
    const start = (page - 1) * PAGE_SIZE;
    const locals = localRows.filter((row) => !claimedLocals.has(row.id)).map(localComic);
    const localPositionCounts = new Map();
    for (const local of locals) {
      const position = comicPosition(local.series, local.issue);
      localPositionCounts.set(position, (localPositionCounts.get(position) || 0) + 1);
    }
    for (const local of locals) {
      const position = comicPosition(local.series, local.issue);
      const candidates = byPosition.get(position);
      if (!candidates) continue;
      for (const provider of candidates) {
        if (query && !normalizeText([local.title, local.series, provider.title, local.id, provider.id].join(' ')).includes(query)) continue;
        if (total >= start && items.length < PAGE_SIZE) {
          items.push({
            local, provider, alternatives: candidates.length, localMatches: localPositionCounts.get(position),
            titleEvidence: titleEvidence(local, provider)
          });
        }
        total += 1;
      }
    }
    return { items, pagination: { page, total, hasMore: total > start + PAGE_SIZE } };
  }

  async function loadLocal(client, input, lock = false) {
    const { scope, mediaId, connectionId, externalId } = input;
    const row = (await client.query(
      `${LOCAL_COMICS} AND m.id=$3 ${lock ? 'FOR UPDATE OF m' : ''}`,
      [scope.spaceId, scope.libraryId, mediaId]
    )).rows[0];
    if (!row) throw reviewError(404, 'Comic not found in the active library.');
    const claims = await client.query(
      `SELECT 1 FROM external_media_identities e JOIN provider_connections pc
        ON pc.space_id=e.space_id AND pc.id=e.provider_connection_id
       WHERE e.space_id=$1 AND pc.provider_type='bookorbit'
         AND (e.media_id=$2 OR (e.provider_connection_id=$3 AND e.external_id_normalized=$4))
       LIMIT 1`,
      [scope.spaceId, mediaId, connectionId, externalId]
    );
    if (claims.rowCount) throw reviewError(409, 'This comic or BookOrbit issue already has a link or link history. Refresh the list.');
    return { stableId: row.public_id, comic: localComic(row) };
  }

  async function review(input, expectedFingerprint = null) {
    const externalId = `urn:bookorbit:book:${input.bookOrbitId}`;
    const context = { ...input, externalId };
    const { scope, actorId, connectionId, bookOrbitId, mediaId } = input;
    await scoped(scope, actorId, (client) => loadLocal(client, context));
    const runtime = await loadBookOrbit(input);
    const catalog = (await catalogRows(runtime)).find((row) => bookOrbitBookId(row.type_details.provider_item_id) === bookOrbitId);
    if (!catalog) throw reviewError(404, 'Comic not found in the BookOrbit catalog. Refresh the list.');
    let detail;
    let enriched;
    try {
      detail = await fetchBookOrbitNativeBookDetail({
        baseUrl: runtime.connection.endpointUrl,
        apiKey: runtime.credentials.apiKey,
        timeoutMs: runtime.settings.timeoutMs
      }, bookOrbitId);
      enriched = mergeBookOrbitNativeDetail(catalog, detail, { connectionId });
    } catch {
      throw reviewError(502, 'Could not verify the BookOrbit issue details. Check the connection and try again.');
    }
    const source = buildBookOrbitSourceObservation(enriched);
    return scoped(scope, actorId, async (client) => {
      const localState = await loadLocal(client, context, Boolean(expectedFingerprint));
      const local = localState.comic;
      const fromCatalog = catalogComic(catalog);
      const position = comicPosition(fromCatalog.series, fromCatalog.issue);
      if (!position || position !== comicPosition(local.series, local.issue)) {
        throw reviewError(409, 'The series or issue changed. Refresh the list before reviewing.');
      }
      const comparison = compareComicLink(local, fromCatalog, detail, enriched);
      const fingerprint = createHash('sha256').update(JSON.stringify({
        scope, actorId, connectionId, connectionRevision: runtime.connection.updatedAt, localState, comparison, source
      })).digest('hex');
      if (!expectedFingerprint) return { local, ...comparison, fingerprint };
      if (comparison.blockers.length || expectedFingerprint !== fingerprint) {
        throw reviewError(409, 'The match evidence changed or conflicts. Compare the records again.');
      }
      const current = await client.query(
        `SELECT updated_at FROM provider_connections WHERE space_id=$1 AND id=$2
           AND provider_type='bookorbit' AND status='active' FOR SHARE`, [scope.spaceId, connectionId]
      );
      if (!current.rowCount || String(current.rows[0].updated_at) !== String(runtime.connection.updatedAt)) {
        throw reviewError(409, 'The BookOrbit connection changed. Compare the records again.');
      }
      const identity = await identities.attach({
        spaceId: scope.spaceId, actorId, connectionId, identityKind: BOOKORBIT_IDENTITY_KIND, externalId, mediaId
      }, client);
      const observation = await appendProviderSourceObservation(client, {
        spaceId: scope.spaceId, actorId, providerConnectionId: connectionId,
        externalIdentityId: identity.id, batchKey: `reviewed-comic-link:${fingerprint}`, ...source
      });
      return { mediaId, bookOrbitId, observationId: observation.id };
    });
  }

  return { list, review };
}

module.exports = { createBookOrbitComicLinkService };
