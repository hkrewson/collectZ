#!/usr/bin/env node
'use strict';

const { createHash } = require('node:crypto');
const { parseArgs } = require('node:util');
const pool = require('../db/pool');
const { withAuthorizedScopeTransaction } = require('../db/scopeBroker');
const { normalizeGoogleBooksCoverUrl } = require('../services/books');
const { normalizeKavitaChapterDisplay } = require('../services/kavita');
const { normalizeIsbn } = require('../services/importIdentifiers');
const { createMetronAdapterRegistry } = require('../services/metronIdentity');
const { createExternalMediaIdentityService } = require('../services/externalMediaIdentities');
const { createProviderIdentityBackfillPlanner } = require('../services/providerIdentityBackfillPlanner');
const { buildBookOrbitEndpoint, fetchBookOrbitOpdsItems } = require('../services/bookOrbit');
const { createBookOrbitAdapterRegistry } = require('../services/bookOrbitIdentity');
const { createProviderConnectionService } = require('../services/providerConnections');
const { appendProviderSourceObservation, buildBookOrbitSourceObservation } = require('../services/providerSourceObservations');

function positiveId(raw) {
  const value = Number(raw);
  if (!/^\d+$/.test(raw || '') || !Number.isSafeInteger(value) || value < 1 || value > 2147483647) {
    throw new Error('Supply a positive integer for --space, --library, and --actor');
  }
  return value;
}

function planMediaRepairs(rows) {
  const media = [];
  const counts = { kavita_year_prefix: 0, kavita_collection_title: 0, google_books_https: 0 };
  for (const row of rows) {
    const details = row.type_details || {};
    let { title, year } = row;
    let kavitaChange = null;
    if (row.import_source === 'kavita' && details.kavita_chapter_id && !row.protected_title &&
        row.title === details.kavita_chapter_title) {
      const display = normalizeKavitaChapterDisplay({
        seriesTitle: details.series,
        chapterTitle: title,
        chapterNumber: details.kavita_chapter_number,
        volumeNumber: details.volume,
        year
      });
      if (display.title !== title) {
        kavitaChange = /^\(\d{4}\)\s/.test(title) ? 'kavita_year_prefix' : 'kavita_collection_title';
        if (!(kavitaChange === 'kavita_year_prefix' && row.protected_year && year !== display.year)) {
          counts[kavitaChange] += 1;
          ({ title, year } = display);
        } else {
          kavitaChange = null;
        }
      }
    }
    const cover = normalizeGoogleBooksCoverUrl(row.poster_path);
    if (cover !== row.poster_path) counts.google_books_https += 1;
    if (kavitaChange || cover !== row.poster_path) {
      media.push({ id: row.id, title, year, cover, kavitaChange, previous: {
        title: row.title, year: row.year, cover: row.poster_path, updatedAt: row.updated_at
      } });
    }
  }
  return { media, counts };
}

function planBookOrbitBooks(rows, publications) {
  const local = new Map();
  const remote = new Map();
  function remember(map, isbn, row) {
    if (!isbn) return;
    if (!map.has(isbn)) map.set(isbn, []);
    map.get(isbn).push(row);
  }
  for (const row of rows) {
    if (row.media_type !== 'book') continue;
    const detailIsbn = normalizeIsbn(row.type_details?.isbn);
    const metadataIsbn = normalizeIsbn(row.metadata_isbn);
    const barcodeIsbn = normalizeIsbn(row.upc);
    const claims = new Set([detailIsbn, metadataIsbn, barcodeIsbn].filter(Boolean));
    if (claims.size === 1) remember(local, [...claims][0], row);
  }
  if (!publications) return {
    eligible_local_isbn_books: [...local.values()].flat().filter((row) => !row.bookorbit_linked).length,
    status: 'connection_required'
  };
  for (const row of publications) {
    if (row.media_type === 'book') remember(remote, normalizeIsbn(row.type_details?.isbn), row);
  }
  const candidates = [];
  let ambiguous = 0;
  for (const [isbn, matches] of local) {
    const providerMatches = remote.get(isbn);
    if (!providerMatches) continue;
    if (matches.length !== 1 || providerMatches.length !== 1) {
      ambiguous += matches.filter((row) => !row.bookorbit_linked).length;
      continue;
    }
    if (matches[0].bookorbit_linked) continue;
    candidates.push({ media_id: matches[0].id, bookorbit_id: providerMatches[0].type_details.provider_item_id });
  }
  return { status: 'preview', exact_isbn_matches: candidates.length, ambiguous_local_books: ambiguous, candidates };
}

async function loadCatalog(spaceId, actorId, connectionId) {
  if (!connectionId) return null;
  const connections = createProviderConnectionService({ pool, adapterRegistry: createBookOrbitAdapterRegistry() });
  const runtime = await connections.loadRuntime({ spaceId, actorId, connectionId, providerType: 'bookorbit' });
  const catalog = await fetchBookOrbitOpdsItems({
    endpointUrl: buildBookOrbitEndpoint(runtime.connection.endpointUrl, runtime.settings.catalogPath),
    username: runtime.credentials.username,
    password: runtime.credentials.password,
    timeoutMs: runtime.settings.timeoutMs
  }, { maxPages: runtime.settings.maxPages });
  return catalog.rows;
}

async function runLibraryIntakeRepair({ spaceId, libraryId, actorId, apply, applyBookOrbit, connectionId }) {
  if ((apply && connectionId) || (applyBookOrbit && !connectionId)) {
    throw new Error('Apply BookOrbit links and other intake repairs in separate runs');
  }
  const catalog = await loadCatalog(spaceId, actorId, connectionId);
  const adapterRegistry = createMetronAdapterRegistry();
  const identityService = createExternalMediaIdentityService({ pool, adapterRegistry });
  const identityPlanner = createProviderIdentityBackfillPlanner({ adapterRegistry });
  return withAuthorizedScopeTransaction(pool, { spaceId }, actorId, async (client) => {
    const library = await client.query(
      `SELECT id FROM libraries WHERE space_id=$1 AND id=$2 AND archived_at IS NULL
         AND EXISTS (SELECT 1 FROM library_memberships lm WHERE lm.library_id=$2 AND lm.user_id=$3
                       AND lm.role='owner')`,
      [spaceId, libraryId, actorId]
    );
    if (!library.rowCount) throw new Error('Library is unavailable in this workspace');
    const { rows } = await client.query(
      `SELECT m.id, m.title, m.year, m.poster_path, m.updated_at, m.media_type, m.upc,
              m.import_source, m.type_details, m.format, m.owned_formats,
              (SELECT mm.value FROM media_metadata mm WHERE mm.media_id = m.id AND mm.key = 'isbn' LIMIT 1) AS metadata_isbn,
              EXISTS (SELECT 1 FROM external_media_identities e JOIN provider_connections p
                        ON p.space_id = e.space_id AND p.id = e.provider_connection_id
                       WHERE e.space_id=m.space_id AND e.media_id=m.id AND e.active AND p.provider_type='bookorbit') bookorbit_linked,
              EXISTS (SELECT 1 FROM canonical_media_field_controls f
                       WHERE f.space_id=m.space_id AND f.media_id=m.id AND f.field_path='media.title'
                         AND (f.authority<>'provider' OR f.locked)) protected_title,
              EXISTS (SELECT 1 FROM canonical_media_field_controls f
                       WHERE f.space_id=m.space_id AND f.media_id=m.id AND f.field_path='media.year'
                         AND (f.authority<>'provider' OR f.locked)) protected_year
         FROM media m WHERE m.space_id=$1 AND m.library_id=$2 ORDER BY m.id${apply || applyBookOrbit ? ' FOR UPDATE OF m' : ''}`,
      [spaceId, libraryId]
    );
    const { media, counts } = planMediaRepairs(rows);
    const identityPlan = await identityPlanner.planWorkspace(client, spaceId);
    const scopedMetronClaim = (claim) => Number(claim.libraryId) === libraryId && claim.providerType === 'metron';
    const retired = await client.query(
      `SELECT e.provider_connection_id, e.external_id_normalized FROM external_media_identities e
         JOIN provider_connections p ON p.space_id=e.space_id AND p.id=e.provider_connection_id
        WHERE e.space_id=$1 AND p.provider_type='metron' AND e.identity_kind='issue' AND NOT e.active`,
      [spaceId]
    );
    const retiredIds = new Set(retired.rows.map((row) => `${row.provider_connection_id}:${row.external_id_normalized}`));
    const metronClaims = identityPlan.actions.filter(scopedMetronClaim);
    const metron = metronClaims.filter((claim) => !retiredIds.has(`${claim.providerConnectionId}:${claim.normalizedExternalId}`));
    counts.metron_registry_attach = metron.length;
    counts.metron_review_required = identityPlan.diagnostics.filter(scopedMetronClaim).length + metronClaims.length - metron.length;
    counts.book_format_without_owned_formats = rows.filter(
      (row) => row.media_type === 'book' && row.format && !row.owned_formats?.length
    ).length;
    const fingerprint = createHash('sha256').update(JSON.stringify({
      spaceId, libraryId, media, metron: metron.map((claim) => [claim.mediaId, claim.providerConnectionId, claim.normalizedExternalId])
    })).digest('hex');
    const bookorbit = planBookOrbitBooks(rows, catalog);
    if (catalog) {
      const claimed = await client.query(
        'SELECT external_id_normalized FROM external_media_identities WHERE space_id=$1 AND provider_connection_id=$2 AND identity_kind=$3',
        [spaceId, connectionId, 'book']
      );
      const existingIds = new Set(claimed.rows.map((identity) => identity.external_id_normalized));
      bookorbit.candidates = bookorbit.candidates.filter((candidate) => !existingIds.has(candidate.bookorbit_id));
      bookorbit.existing_identity_conflicts = bookorbit.exact_isbn_matches - bookorbit.candidates.length;
      bookorbit.exact_isbn_matches = bookorbit.candidates.length;
      const sources = new Map(catalog.map((item) => [item.type_details.provider_item_id, buildBookOrbitSourceObservation(item)]));
      const links = bookorbit.candidates.map((item) => ({ ...item, observation: sources.get(item.bookorbit_id) }));
      bookorbit.fingerprint = createHash('sha256').update(JSON.stringify({ spaceId, libraryId, connectionId, links })).digest('hex');
      if (applyBookOrbit) {
        if (applyBookOrbit !== bookorbit.fingerprint) throw new Error('Review a fresh BookOrbit dry run before applying.');
        const identities = createExternalMediaIdentityService({ pool, adapterRegistry: createBookOrbitAdapterRegistry() });
        for (const link of links) {
          const identity = await identities.attach({
            spaceId, actorId, connectionId, identityKind: 'book',
            externalId: link.bookorbit_id, mediaId: link.media_id
          }, client);
          await appendProviderSourceObservation(client, {
            spaceId, actorId, providerConnectionId: connectionId, externalIdentityId: identity.id,
            ...link.observation, batchKey: `library-intake-repair:${bookorbit.fingerprint}`
          });
        }
        bookorbit.status = 'applied';
      }
    }
    if (apply) {
      if (apply !== fingerprint) throw new Error('The plan changed. Review a fresh dry run before applying.');
      for (const row of media) {
        await client.query('UPDATE media SET title=$4, year=$5, poster_path=$6 WHERE space_id=$1 AND library_id=$2 AND id=$3',
          [spaceId, libraryId, row.id, row.title, row.year, row.cover]);
      }
      for (const claim of metron) {
        await identityService.attach({
          spaceId, actorId, connectionId: claim.providerConnectionId,
          identityKind: claim.identityKind, externalId: claim.normalizedExternalId, mediaId: claim.mediaId
        }, client);
      }
    }
    return {
      mode: apply || applyBookOrbit ? 'applied' : 'dry-run', space_id: spaceId, library_id: libraryId, counts, fingerprint,
      bookorbit,
      kavita_changes: media.filter((row) => row.kavitaChange).map(({ id, title, year }) => ({ id, title, year }))
    };
  });
}

async function main() {
  const { values } = parseArgs({ options: {
    space: { type: 'string' }, library: { type: 'string' }, actor: { type: 'string' },
    apply: { type: 'string' }, bookorbit: { type: 'string' }, 'apply-bookorbit': { type: 'string' }
  } });
  for (const fingerprint of [values.apply, values['apply-bookorbit']]) {
    if (fingerprint !== undefined && !/^[a-f0-9]{64}$/.test(fingerprint)) {
      throw new Error('Apply requires the full reviewed dry-run fingerprint');
    }
  }
  console.log(JSON.stringify(await runLibraryIntakeRepair({
    spaceId: positiveId(values.space), libraryId: positiveId(values.library), actorId: positiveId(values.actor),
    apply: values.apply, applyBookOrbit: values['apply-bookorbit'], connectionId: values.bookorbit
  }), null, 2));
}

if (require.main === module) {
  main().catch((error) => {
    // Provider failures may contain credential-bearing request details.
    console.error(error.code ? `Repair failed (${error.code})` : 'Repair failed. Check the input scope and dry-run fingerprint.');
    process.exitCode = 1;
  }).finally(() => pool.end());
}

module.exports = { planMediaRepairs, planBookOrbitBooks, runLibraryIntakeRepair };
