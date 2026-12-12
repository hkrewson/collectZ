#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomInt, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');
const pool = require('../db/pool');
const { withAuthorizedScopeTransaction } = require('../db/scopeBroker');
const { encryptSecret } = require('../services/crypto');
const { HttpClient } = require('./edition-readback-http-smoke');
const { createScopedSmokeUser } = require('./helpers/scopedSmokeUser');

async function main() {
  const suffix = randomUUID();
  const email = `plex-work-${suffix}@example.invalid`;
  const password = `Smoke-${randomBytes(24).toString('hex')}`;
  const token = randomBytes(32).toString('hex');
  const ratingKey = String(randomInt(100000000, 999999999));
  const guid = `plex://movie/${suffix}`;
  const plexMovie = {
    type: 'movie', title: '300', year: 2007, guid, ratingKey, summary: 'Original Plex overview',
    thumb: `/library/metadata/${ratingKey}/thumb`,
    Media: [{ id: ratingKey, Part: [{ id: ratingKey, file: '/fixture/300.mkv', container: 'mkv' }] }]
  };
  const plex = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.searchParams.get('X-Plex-Token') !== token) {
      res.writeHead(401).end();
      return;
    }
    const fixtures = {
      '/library/sections': { Directory: [{ key: '1', title: 'Movies', type: 'movie' }] },
      '/library/sections/1/all': { Metadata: [plexMovie], size: 1, totalSize: 1 }
    };
    const container = fixtures[url.pathname];
    if (!container) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ MediaContainer: container }));
  });

  let actorId;
  let spaceId;
  let libraryId;
  try {
    plex.listen(0, '127.0.0.1');
    await once(plex, 'listening');
    actorId = await createScopedSmokeUser({ pool, email, password, name: 'Plex Work smoke', role: 'admin' });
    const { rows: [scope] } = await pool.query('SELECT active_space_id, active_library_id FROM users WHERE id=$1', [actorId]);
    spaceId = scope.active_space_id;
    libraryId = scope.active_library_id;
    await pool.query(
      `INSERT INTO app_integrations
         (space_id, plex_preset, plex_provider, plex_api_url, plex_api_key_encrypted, plex_library_sections)
       VALUES ($1, 'plex', 'plex', $2, $3, '["1"]'::jsonb)`,
      [spaceId, `http://127.0.0.1:${plex.address().port}`, encryptSecret(token)]
    );
    const http = new HttpClient();
    const post = (path, body, expected = 200) => http.request(path, { method: 'POST', csrf: true, expected, body });
    const get = (path) => http.request(path, { expected: 200 });
    await post('/api/auth/login', { email, password });
    await post('/api/auth/reauthenticate', { password });
    const sync = async (created, updated) => {
      const result = await post('/api/media/import-plex?sync=true', { sectionIds: ['1'] });
      assert.equal(result.summary.errors.length, 0, 'Plex item sync errors');
      assert.equal(result.summary.enrichmentErrors.length, 0, 'Plex ancillary sync errors');
      assert.equal(result.summary.created, created);
      assert.equal(result.summary.updated, updated);
      assert.equal(result.variantsCreated, created);
      assert.equal(result.variantsUpdated, updated);
      return result.createdMediaIds;
    };
    const [bluRayId] = await sync(1, 0);
    const productId = String(randomInt(800000, 900000));
    const { item: capture } = await post('/api/capture-items', {
      title: '300', capture_type: 'manual_note', object_type: 'movie', client_capture_id: suffix,
      source_context: {
        contract: 'collectz.browser_capture.v1', source: 'browser_extension',
        client_source: 'browser-extension', adapter: 'bluray',
        url: `https://www.blu-ray.com/movies/300-Blu-ray/${productId}/`,
        identifiers: { bluray_product_id: productId, imdb_id: 'tt0416449', upc: '085391139041' },
        page_metadata: {
          collection_status: 'Owned', release_title: '300 Blu-ray', edition: 'Blu-ray', media_format: 'Blu-ray',
          release_details: { year: '2007', runtime: '117 minutes' }
        }
      }
    }, 201);
    const { mapping: { ownership } } = await post(`/api/capture-items/${capture.id}/import-match`, {
      media_type: 'movie',
      match: { id: '300-fixture', media_id: bluRayId, media_type: 'movie', source: 'capture_review', match_type: 'capture_review', title: '300' }
    });
    assert.equal(ownership.owned_copy.created, true);
    const dvd = await post('/api/media', { title: '300', year: 2007, media_type: 'movie', owned_formats: ['dvd'] }, 201);
    const workEndpoint = `/api/media/${dvd.id}/consolidation`;

    const readState = () => withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, actorId, async (db) => ({
      identity: (await db.query(
        "SELECT i.id, i.media_id FROM external_media_identities i JOIN media m ON m.id=i.media_id WHERE m.library_id=$1 AND i.identity_kind='guid' AND i.active",
        [libraryId]
      )).rows,
      variant: (await db.query(
        "SELECT v.id, v.media_id FROM media_variants v JOIN media m ON m.id=v.media_id WHERE m.library_id=$1 AND v.source='plex'",
        [libraryId]
      )).rows,
      movies: (await db.query(
        'SELECT id, owned_formats, overview FROM media WHERE library_id=$1 ORDER BY id', [libraryId]
      )).rows,
      observation: (await db.query(
        "SELECT media_id, last_observed_at FROM canonical_media_field_controls WHERE space_id=$1 AND field_path='media.overview' AND authority='provider'",
        [spaceId]
      )).rows,
      works: (await db.query(
        'SELECT id, media_id FROM collection_works WHERE library_id=$1', [libraryId]
      )).rows
    }));
    const initial = await readState();
    assert.equal(initial.identity.length, 1);
    assert.equal(initial.variant.length, 1);
    assert.equal(initial.observation.length, 1);
    assert.equal(initial.movies.find(({ id }) => id === bluRayId).overview, plexMovie.summary);

    const { plan } = await get(`${workEndpoint}?candidate_id=${bluRayId}`);
    const applied = await post(`${workEndpoint}/apply`, {
      compared_id: bluRayId, fingerprint: plan.fingerprint, adopt_legacy_edition: true
    });
    assert.equal(applied.edition_count, 2);
    const assertEditions = async (mediaId, legacyEditionId) => {
      const { editions } = await get(`/api/media/${mediaId}/editions`);
      assert.equal(editions.length, legacyEditionId ? 2 : 1);
      assert.deepEqual(editions.find(({ id }) => id === ownership.edition.id).owned_copies.map(({ id }) => id), [
        ownership.owned_copy.id
      ]);
      if (legacyEditionId) assert.equal(editions.find(({ id }) => id === legacyEditionId).owned_copy_count, 0);
    };
    const assertPlexTarget = (state, id) => {
      assert.deepEqual(state.identity, [{ ...initial.identity[0], media_id: id }]);
      assert.deepEqual(state.variant, [{ ...initial.variant[0], media_id: id }]);
      assert.equal(state.movies.find((movie) => movie.id === id).overview, plexMovie.summary);
    };
    plexMovie.summary = 'Plex overview refreshed while consolidated';
    assert.deepEqual(await sync(0, 1), []);
    const merged = await readState();
    assertPlexTarget(merged, dvd.id);
    assert.deepEqual(merged.movies.map(({ id }) => id), [dvd.id]);
    assert.deepEqual([...merged.movies[0].owned_formats].sort(), ['bluray', 'digital', 'dvd']);
    assert.equal(merged.works.length, 1);
    assert.equal(merged.works[0].media_id, dvd.id);
    assert.equal(merged.observation.length, 1);
    assert.ok(merged.observation[0].last_observed_at > initial.observation[0].last_observed_at);
    await assertEditions(dvd.id, applied.adopted_edition_id);

    const undone = await post(`${workEndpoint}/undo`, { compared_id: bluRayId, operation_id: applied.id });
    assert.equal(undone.undone, true);
    const restored = await readState();
    assert.deepEqual(restored.observation, [{ ...merged.observation[0], media_id: bluRayId }]);
    plexMovie.summary = 'Plex overview refreshed after Undo';
    assert.deepEqual(await sync(0, 1), []);
    const resynced = await readState();
    assertPlexTarget(resynced, bluRayId);
    assert.deepEqual(resynced.movies.map(({ id, owned_formats }) => ({ id, owned_formats })),
      initial.movies.map(({ id, owned_formats }) => ({ id, owned_formats })));
    assert.deepEqual(resynced.works, [{ id: ownership.work.id, media_id: bluRayId }]);
    await assertEditions(bluRayId);
    assert.deepEqual((await get(`/api/media/${dvd.id}/editions`)).editions, []);
    await post('/api/auth/logout', {});
    console.log('300 Plex import and re-sync preserved formats and copy IDs, followed consolidation, and returned to the restored Work after Undo.');
  } finally {
    plex.close();
    // The provider identity audit is append-only. Retain the isolated fixture and remove its connection settings.
    if (spaceId) await pool.query('DELETE FROM app_integrations WHERE space_id=$1', [spaceId]);
  }
}

main().catch((error) => {
  console.error(`Plex Work consolidation smoke failed: ${error.message}`);
  process.exitCode = 1;
}).finally(() => pool.end());
