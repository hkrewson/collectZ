#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomInt, randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const pool = require('../db/pool');
const { withAuthorizedScopeTransaction } = require('../db/scopeBroker');
const { createPlexMovieFixture } = require('./helpers/plexMovieFixture');
const { HttpClient } = require('./edition-readback-http-smoke');
const { createScopedSmokeUser } = require('./helpers/scopedSmokeUser');
const { seedReviewedEdition } = require('./work-consolidation-smoke');

async function main() {
  const suffix = randomUUID();
  const email = `plex-work-${suffix}@example.invalid`;
  const password = `Smoke-${randomBytes(24).toString('hex')}`;
  const plex = createPlexMovieFixture();
  const plexMovie = plex.movie;

  let actorId;
  let spaceId;
  let libraryId;
  try {
    actorId = await createScopedSmokeUser({ pool, email, password, name: 'Plex Work smoke', role: 'admin' });
    const { rows: [scope] } = await pool.query('SELECT active_space_id, active_library_id FROM users WHERE id=$1', [actorId]);
    spaceId = scope.active_space_id;
    libraryId = scope.active_library_id;
    await plex.connect(pool, spaceId);
    const http = new HttpClient();
    const post = (path, body, expected = 200) => http.request(path, { method: 'POST', csrf: true, expected, body });
    const get = (path) => http.request(path, { expected: 200 });
    const sync = (created, updated) => plex.sync(post, created, updated);
    await post('/api/auth/login', { email, password });
    await post('/api/auth/reauthenticate', { password });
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
    const applyCapture = (mediaId) => post(`/api/capture-items/${capture.id}/import-match`, {
      media_type: 'movie',
      match: { id: '300-fixture', media_id: mediaId, media_type: 'movie', source: 'capture_review', match_type: 'capture_review', title: '300' }
    });
    const { mapping: { ownership, variant_id: captureVariantId } } = await applyCapture(bluRayId);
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

    const uhd = await post('/api/media', { title: '300', year: 2007, media_type: 'movie', owned_formats: ['uhd'] }, 201);
    const related = await post('/api/media', { title: 'Making of 300', media_type: 'book' }, 201);
    const relationshipPath = (id) => `/api/object-relationships/media/${id}`;
    const { relationship } = await post(relationshipPath(bluRayId), {
      target_type: 'media', target_id: related.id, relationship_type: 'companion_to', label: '300 companion'
    }, 201);
    const assertRelationshipTarget = async (mediaId) => {
      const { relationships } = await get(relationshipPath(related.id));
      assert.deepEqual(relationships.map(({ id, source, target, label }) =>
        [id, source.owner_id, target.owner_id, label]), [[relationship.id, mediaId, related.id, '300 companion']]);
    };
    const scopeContext = { spaceId, libraryId };
    const [dvdEdition, uhdEdition] = await withAuthorizedScopeTransaction(pool, scopeContext, actorId, async (db) => [
      await seedReviewedEdition(db, scopeContext, actorId, dvd.id, { label: 'DVD', format: 'dvd', provider: 'manual' }),
      await seedReviewedEdition(db, scopeContext, actorId, uhd.id, { label: '4K UHD', format: 'uhd', provider: 'manual' })
    ]);
    const bluRayEdition = { editionId: ownership.edition.id, copyId: ownership.owned_copy.id, workId: ownership.work.id };
    const consolidationPath = (id) => `/api/media/${id}/consolidation`;
    const merge = async (survivor, compared) => {
      const { plan: preview } = await get(`${consolidationPath(survivor)}?candidate_id=${compared}`);
      assert.deepEqual(preview.blockers, []);
      return post(`${consolidationPath(survivor)}/apply`, { compared_id: compared, fingerprint: preview.fingerprint });
    };
    const undo = (survivor, compared, operation, status = 200) =>
      post(`${consolidationPath(survivor)}/undo`, { compared_id: compared, operation_id: operation.id }, status);
    const assertMedia = async (mediaId, records) => {
      const { editions } = await get(`/api/media/${mediaId}/editions`);
      const actual = editions.map(({ id, owned_copies }) => [id, owned_copies.map((copy) => copy.id)]);
      assert.deepEqual(actual.sort(), records.map(({ editionId, copyId }) => [editionId, [copyId]]).sort());
    };
    const assertSources = async (mediaId, workId, label) => {
      plexMovie.summary = label;
      assert.deepEqual(await sync(0, 1), []);
      const state = await readState();
      assertPlexTarget(state, mediaId);
      assert.ok(state.works.some((work) => work.id === workId && work.media_id === mediaId));
      const replay = await applyCapture(bluRayId);
      assert.equal(replay.import.matched_by, 'capture_receipt');
      assert.equal(replay.import.media_id, mediaId);
      assert.equal(replay.mapping.variant_id, captureVariantId);
      assert.equal(replay.mapping.ownership.work.id, workId);
      assert.deepEqual(replay.mapping.ownership.edition, { ...ownership.edition, created: false });
      assert.deepEqual(replay.mapping.ownership.owned_copy, { ...ownership.owned_copy, created: false });
      assert.deepEqual(replay.mapping.ownership.observation, { ...ownership.observation, created: false });
    };
    const snapshot = () => withAuthorizedScopeTransaction(pool, scopeContext, actorId, async (db) => {
      const state = {};
      for (const table of ['media', 'collection_works', 'collection_editions', 'owned_copies',
        'capture_items', 'edition_source_observations', 'collection_object_identifiers', 'object_relationships']) {
        state[table] = (await db.query(`SELECT to_jsonb(t) AS row FROM ${table} t WHERE library_id=$1 ORDER BY id`, [libraryId])).rows;
      }
      for (const table of ['media_repair_history', 'media_variants', 'canonical_media_field_controls', 'external_media_identities']) {
        const key = table === 'media_repair_history' ? 'canonical_media_id' : 'media_id';
        state[table] = (await db.query(
          `SELECT to_jsonb(t) AS row FROM ${table} t JOIN media m ON m.id=t.${key} WHERE m.library_id=$1 ORDER BY to_jsonb(t)::text`,
          [libraryId]
        )).rows;
      }
      return state;
    });

    const firstHop = await merge(dvd.id, bluRayId);
    await assertSources(dvd.id, dvdEdition.workId, 'Plex re-sync at the intermediate Work');
    await assertMedia(dvd.id, [dvdEdition, bluRayEdition]);
    const secondHop = await merge(uhd.id, dvd.id);
    await assertRelationshipTarget(uhd.id);
    const fullTimeline = async () => (await get(consolidationPath(uhd.id))).history;
    const timeline = async () => (await fullTimeline()).filter(({ operation_id }) => [firstHop.id, secondHop.id].includes(operation_id));
    assert.deepEqual((await fullTimeline()).filter(({ operation_id }) => operation_id === applied.id).map(({ action }) => action), ['merge', 'undo']);
    const mergedEvents = await timeline();
    assert.deepEqual(mergedEvents.map(({ operation_id, action, survivor_id, copy_count, undo_available }) =>
      [operation_id, action, survivor_id, copy_count, undo_available]), [
      [firstHop.id, 'merge', dvd.id, 1, false],
      [secondHop.id, 'merge', uhd.id, 2, true]
    ]);
    assert.deepEqual(mergedEvents[0].editions.map(({ id }) => id), [bluRayEdition.editionId]);
    assert.deepEqual(mergedEvents[1].editions.map(({ id }) => id).sort(), [dvdEdition.editionId, bluRayEdition.editionId].sort());
    await assertSources(uhd.id, uhdEdition.workId, 'Plex re-sync at the final Work');
    await assertMedia(uhd.id, [uhdEdition, dvdEdition, bluRayEdition]);
    const beforeRejectedUndo = await snapshot();
    assert.equal(beforeRejectedUndo.media.length, 2);
    assert.equal(beforeRejectedUndo.collection_works.length, 1);
    assert.equal(beforeRejectedUndo.owned_copies.length, 3);
    const rejected = await undo(uhd.id, bluRayId, firstHop, 409);
    assert.match(rejected.error, /newer consolidation/i);
    await undo(dvd.id, bluRayId, firstHop, 404);
    assert.ok(isDeepStrictEqual(await snapshot(), beforeRejectedUndo), 'Out-of-order Undo changed scoped library state');

    assert.equal((await undo(uhd.id, dvd.id, secondHop)).undone, true);
    await assertRelationshipTarget(dvd.id);
    assert.deepEqual((await timeline()).map(({ action, undo_available }) => [action, undo_available]), [
      ['merge', true], ['merge', false], ['undo', false]
    ]);
    const { operations } = await get(consolidationPath(dvd.id));
    assert.deepEqual(operations, [firstHop]);
    await assertSources(dvd.id, dvdEdition.workId, 'Plex re-sync after Undo of the second hop');
    await assertMedia(dvd.id, [dvdEdition, bluRayEdition]);
    await assertMedia(uhd.id, [uhdEdition]);

    assert.equal((await undo(dvd.id, bluRayId, firstHop)).undone, true);
    await assertRelationshipTarget(bluRayId);
    assert.deepEqual((await timeline()).map(({ operation_id, action, survivor_id, copy_count, undo_available }) =>
      [operation_id, action, survivor_id, copy_count, undo_available]), [
      [firstHop.id, 'merge', dvd.id, 1, false],
      [secondHop.id, 'merge', uhd.id, 2, false],
      [secondHop.id, 'undo', uhd.id, 2, false],
      [firstHop.id, 'undo', dvd.id, 1, false]
    ]);
    await assertSources(bluRayId, bluRayEdition.workId, 'Plex re-sync after Undo of the first hop');
    await assertMedia(bluRayId, [bluRayEdition]);
    await assertMedia(dvd.id, [dvdEdition]);
    await assertMedia(uhd.id, [uhdEdition]);
    const final = await snapshot();
    assert.equal(final.media.length, 4);
    assert.equal(final.collection_works.length, 3);
    assert.equal(final.collection_editions.length, 3);
    assert.equal(final.owned_copies.length, 3);
    assert.equal(final.capture_items.length, 1);
    assert.equal(final.edition_source_observations.length, 3);
    await post('/api/auth/logout', {});
    console.log('Three 300 records preserved their Edition and Owned Copy IDs. Blu-ray replay and Plex re-sync followed two consolidations and reverse-order Undo. Out-of-order Undo left the library unchanged.');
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
