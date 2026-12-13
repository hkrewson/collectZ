'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomInt, randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const bcrypt = require('bcrypt');
const pool = require('../db/pool');
const { withAuthorizedScopeTransaction } = require('../db/scopeBroker');
const { HttpClient } = require('./edition-readback-http-smoke');
const { createScopedSmokeUser } = require('./helpers/scopedSmokeUser');
const { createPlexMovieFixture } = require('./helpers/plexMovieFixture');
const { seedReviewedEdition } = require('./work-consolidation-smoke');

async function main() {
  const suffix = randomUUID();
  const email = `edition-chain-${suffix}@example.invalid`;
  const password = `Smoke-${randomBytes(24).toString('hex')}`;
  const productId = String(randomInt(800000, 900000));
  const upc = '085391139041';
  const plex = createPlexMovieFixture();
  const plexMovie = plex.movie;
  const http = new HttpClient();
  const post = (path, body, expected = 200) => http.request(path, { method: 'POST', csrf: true, expected, body });
  const get = (path) => http.request(path, { expected: 200 });
  const patch = (path, body, expected = 200) => http.request(path, { method: 'PATCH', csrf: true, expected, body });
  let actorId;
  let spaceId;
  let libraryId;
  try {
    actorId = await createScopedSmokeUser({ pool, email, password, name: '300 Edition chain smoke', role: 'admin' });
    const { rows: [scope] } = await pool.query('SELECT active_space_id AS "spaceId", active_library_id AS "libraryId" FROM users WHERE id=$1', [actorId]);
    ({ spaceId, libraryId } = scope);
    const scoped = (work) => withAuthorizedScopeTransaction(pool, scope, actorId, work);
    await plex.connect(pool, spaceId);
    await post('/api/auth/login', { email, password });
    await post('/api/auth/reauthenticate', { password });
    const [movieId] = await plex.sync(post, 1, 0);
    assert.ok(movieId);
    const movie = { id: movieId };
    const { item: capture } = await post('/api/capture-items', {
      title: '300', capture_type: 'manual_note', object_type: 'movie', client_capture_id: suffix,
      source_context: {
        contract: 'collectz.browser_capture.v1', source: 'browser_extension',
        client_source: 'browser-extension', adapter: 'bluray',
        url: `https://www.blu-ray.com/movies/300-Blu-ray/${productId}/`,
        identifiers: { bluray_product_id: productId, upc },
        page_metadata: {
          collection_status: 'Owned', release_title: '300 Blu-ray', edition: 'Blu-ray', media_format: 'Blu-ray',
          release_details: { year: '2007' }
        }
      }
    }, 201);
    const importCapture = (captureId = capture.id) => post(`/api/capture-items/${captureId}/import-match`, {
      media_type: 'movie',
      match: { id: '300-fixture', media_id: movie.id, media_type: 'movie', source: 'capture_review', match_type: 'capture_review', title: '300' }
    });
    const initial = await importCapture();
    const original = initial.mapping.ownership;
    assert.equal(original.owned_copy.created, true);
    const first = { editionId: original.edition.id, copyId: original.owned_copy.id };
    const [second, third, dvd] = await scoped(async (db) => {
      const seed = (label, format, provider, barcode) => seedReviewedEdition(db, scope, actorId, movie.id, { label, format, provider, upc: barcode });
      return [
        await seed('300 Blu-ray second record', 'bluray', 'manual', upc),
        await seed('300 Blu-ray third record', 'bluray', 'file_import', upc),
        await seed('300 DVD', 'dvd', 'manual')
      ];
    });

    const endpoint = `/api/media/${movie.id}/edition-consolidation`;
    const preview = async (survivor, compared) => (await get(
      `${endpoint}?survivor_id=${survivor.editionId}&compared_id=${compared.editionId}`
    )).review;
    const apply = async (review, reason = null) => post(`${endpoint}/apply`, {
      survivor_id: review.survivor.id, compared_id: review.compared.id,
      fingerprint: review.fingerprint, confirmed_same_release: true, reason
    });
    const undo = (receipt, expected = 200, reason = null) => post(`${endpoint}/undo`, { operation_id: receipt.id, reason }, expected);
    const history = async () => (await get(endpoint)).history;
    const state = () => scoped(async (db) => {
      const result = {};
      for (const table of ['media', 'collection_works', 'collection_editions', 'owned_copies',
        'capture_items', 'edition_source_observations', 'collection_object_identifiers', 'edition_consolidations']) {
        result[table] = (await db.query(`SELECT to_jsonb(t) FROM ${table} t WHERE library_id=$1 ORDER BY id`, [libraryId])).rows;
      }
      return result;
    });
    const plexState = () => scoped(async (db) => ({
      identities: (await db.query(
        `SELECT i.id, i.provider_connection_id, i.identity_kind, i.external_id_normalized, i.media_id
           FROM external_media_identities i WHERE i.space_id=$1
             AND i.identity_kind='guid' AND i.active ORDER BY i.id`, [spaceId]
      )).rows,
      playback: (await db.query(
        `SELECT v.id, v.media_id, v.source_item_key, v.source_media_id, v.source_part_id, v.file_path
           FROM media_variants v JOIN media m ON m.id=v.media_id
          WHERE m.space_id=$1 AND m.library_id=$2 AND v.source='plex' ORDER BY v.id`, [spaceId, libraryId]
      )).rows,
      movies: (await db.query(
        'SELECT id, overview, owned_formats FROM media WHERE space_id=$1 AND library_id=$2 ORDER BY id', [spaceId, libraryId]
      )).rows
    }));
    const initialPlex = await plexState();
    assert.equal(initialPlex.identities.length, 1);
    assert.equal(initialPlex.identities[0].media_id, movie.id);
    assert.equal(initialPlex.identities[0].external_id_normalized, plexMovie.guid);
    assert.equal(initialPlex.playback.length, 1);
    assert.equal(initialPlex.playback[0].media_id, movie.id);
    assert.equal(initialPlex.movies.length, 1);
    const assertPlexResync = async (stage) => {
      const beforeSync = await state();
      const part = plexMovie.Media[0].Part[0];
      part.file = `/fixture/300-${stage}.mkv`;
      plexMovie.summary = `Plex overview refreshed at ${stage}`;
      assert.deepEqual(await plex.sync(post, 0, 1), [], stage);
      const afterSync = await state();
      const { media: beforeMovies, ...beforeInventory } = beforeSync;
      const { media: afterMovies, ...afterInventory } = afterSync;
      assert.deepEqual(afterInventory, beforeInventory, `Plex changed physical inventory, capture, or Edition history at ${stage}`);
      assert.equal(beforeMovies.length, 1);
      assert.equal(afterMovies.length, 1);
      assert.deepEqual(await plexState(), {
        identities: initialPlex.identities,
        playback: [{ ...initialPlex.playback[0], file_path: part.file }],
        movies: [{ ...initialPlex.movies[0], overview: plexMovie.summary }]
      }, `Plex identity, variant, or Work changed at ${stage}`);
    };
    const assertStage = async (visible, groups, operation = null) => {
      const { editions } = await get(`/api/media/${movie.id}/editions`);
      const expected = groups.map(([root, ...members]) => [
        root.editionId, [root, ...members].map(({ copyId }) => copyId).sort()
      ]);
      assert.deepEqual(editions.map(({ id, owned_copies }) => [id, owned_copies.map(({ id: copyId }) => copyId).sort()]).sort(), expected.sort());
      const drawer = await get(endpoint);
      assert.deepEqual(drawer.editions.map(({ id }) => id).sort(), groups.map(([root]) => root.editionId).sort());
      assert.deepEqual(drawer.operations.map(({ id }) => id), operation ? [operation.id] : []);
      const replay = await importCapture();
      assert.equal(replay.import.matched_by, 'capture_receipt');
      assert.equal(replay.import.media_id, movie.id);
      assert.equal(replay.mapping.variant_id, initial.mapping.variant_id);
      assert.deepEqual(replay.mapping.ownership.edition, {
        ...original.edition, created: false,
        ...(visible !== first && { visible_edition_id: visible.editionId })
      });
      assert.deepEqual(replay.mapping.ownership.owned_copy, { ...original.owned_copy, created: false });
      assert.deepEqual(replay.mapping.ownership.observation, { ...original.observation, created: false });
      assert.equal(replay.valuation_refresh.queued, false);
      const snapshot = await state();
      assert.equal(snapshot.media.length, 1);
      assert.equal(snapshot.collection_works.length, 1);
      assert.equal(snapshot.collection_editions.length, 4);
      assert.equal(snapshot.owned_copies.length, 4);
      assert.equal(snapshot.edition_source_observations.length, 4);
      return snapshot;
    };
    const originalState = await assertStage(first, [[first], [second], [third], [dvd]]);
    const firstPlan = await preview(second, first);
    assert.deepEqual(firstPlan.blockers, []);
    assert.deepEqual(Object.keys(await get(`${endpoint}?survivor_id=${second.editionId}&compared_id=${first.editionId}`)), ['review']);
    const inner = await apply(firstPlan, 'Matched the Edition UPC.');
    assert.deepEqual(await apply(firstPlan, 'Retry should keep the first reason.'), inner);
    await assertPlexResync('first-edition-merge');
    await assertStage(second, [[second, first], [third], [dvd]], inner);

    await scoped((db) => db.query(
      "UPDATE collection_object_identifiers SET identifier_value_normalized='012345678905' WHERE edition_id=$1 AND identifier_scheme='gs1.upc'",
      [first.editionId]
    ));
    const conflicting = await preview(third, second);
    assert.ok(conflicting.blockers.some((message) => message.includes('conflicting gs1.upc')));
    await scoped((db) => db.query(
      "UPDATE collection_object_identifiers SET identifier_value_normalized=$2 WHERE edition_id=$1 AND identifier_scheme='gs1.upc'",
      [first.editionId, upc]
    ));
    const secondPlan = await preview(third, second);
    assert.deepEqual(secondPlan.blockers, []);
    assert.deepEqual(secondPlan.copies.filter(({ edition_id }) => edition_id === second.editionId)
      .map(({ id }) => id).sort(), [first.copyId, second.copyId].sort());
    const outer = await apply(secondPlan);
    await assertPlexResync('second-edition-merge');
    const before = await assertStage(third, [[third, second, first], [dvd]], outer);
    assert.deepEqual((await history()).map(({ undo_available }) => undo_available), [false, true]);
    await assert.rejects(scoped((db) => db.query(
      "UPDATE edition_consolidations SET applied_summary='{}'::jsonb WHERE id=$1", [inner.id]
    )), /history summaries are immutable/);
    assert.match((await undo(inner, 409)).error, /newer Edition consolidation/);
    await assert.rejects(scoped((db) => db.query(
      'UPDATE edition_consolidations SET undone_at=CURRENT_TIMESTAMP WHERE id=$1', [inner.id]
    )), /newer Edition consolidation/);
    assert.ok(isDeepStrictEqual(await state(), before), 'Out-of-order Undo changed scoped library state');

    assert.equal((await undo(outer, 200, 'Restore the previous group.')).undone, true);
    await assertPlexResync('undo-second-edition-merge');
    await assertStage(second, [[second, first], [third], [dvd]], inner);
    assert.deepEqual((await history()).map(({ undo_available }) => undo_available), [true, false, false]);
    assert.equal((await undo(inner)).undone, true);
    await assertPlexResync('undo-first-edition-merge');
    const restored = await assertStage(first, [[first], [second], [third], [dvd]]);
    for (const table of ['collection_editions', 'owned_copies', 'edition_source_observations', 'capture_items']) {
      assert.ok(isDeepStrictEqual(restored[table], originalState[table]), `Edition chain changed source rows in ${table}`);
    }
    const events = await history();
    assert.deepEqual(events.map(({ action, operation_id, editions, copy_count, undo_available }) => [
      action, operation_id, editions.map(({ id }) => id), copy_count, undo_available
    ]), [
      ['merge', inner.id, [second.editionId, first.editionId], 2, false],
      ['merge', outer.id, [third.editionId, second.editionId, first.editionId], 3, false],
      ['undo', outer.id, [third.editionId, second.editionId, first.editionId], 3, false],
      ['undo', inner.id, [second.editionId, first.editionId], 2, false]
    ]);
    assert.deepEqual(events.map(({ occurred_at }) => occurred_at), events.map(({ occurred_at }) => occurred_at).sort());
    assert.deepEqual(Object.keys(events[0]).sort(), ['action', 'copy_count', 'editions', 'occurred_at', 'operation_id', 'reason', 'reviewer_name', 'undo_available']);
    assert.deepEqual(events.map(({ reason }) => reason), ['Matched the Edition UPC.', null, 'Restore the previous group.', null]);
    assert.ok(events.every(({ reviewer_name }) => typeof reviewer_name === 'string' && reviewer_name.length > 0));

    const scan = async (visible, copyCount) => {
      const { batch } = await post('/api/capture-batches', {
        client_batch_id: randomUUID(), source_collection_key: '300-edition-chain'
      }, 201);
      const path = `/api/capture-batches/${batch.id}`;
      await post(`${path}/items`, {
        page: 1, total_pages: 1, expected_item_count: 1,
        items: [{
          item_key: productId, product_id: productId, title: '300', release_title: '300 Blu-ray',
          url: `https://www.blu-ray.com/movies/300-Blu-ray/${productId}/`,
          status: 'Owned', ownership_basis: 'collection_page', year: 2007, format: 'Blu-ray',
          page: 1, position: 1, enrichment_status: 'enriched', identifiers: { upc }
        }]
      }, 201);
      await patch(`${path}/progress`, { status: 'ready', current_page: 1, total_pages: 1, expected_item_count: 1 });
      const read = async () => (await get(path)).items[0];
      const item = await read();
      assert.equal(item.classification, 'exact_edition');
      assert.equal(item.selected_media_id, movie.id);
      assert.equal(item.existing_edition_id, visible.editionId);
      assert.equal(item.existing_owned_copy_count, copyCount);
      return {
        read,
        stage: (body = {}, expected = 200) => patch(`${path}/items/${item.id}`, { decision: 'include', ...body }, expected),
        apply: async (expected = 200) => {
          const { results: [result] } = await post(`${path}/apply`, {}, expected);
          assert.equal(result.ok, expected === 200, result.error);
          if (result.ok) assert.equal(result.media_id, movie.id);
          return result;
        },
        replay: () => importCapture(item.id)
      };
    };
    const assertCopies = async (visible, copyIds) => {
      const { editions } = await get(`/api/media/${movie.id}/editions`);
      const ids = (editionId) => editions.find(({ id }) => id === editionId).owned_copies.map(({ id }) => id).sort();
      assert.deepEqual(ids(visible.editionId), [...copyIds].sort());
      assert.deepEqual(ids(dvd.editionId), [dvd.copyId]);
      const snapshot = await state();
      assert.equal(snapshot.media.length, 1);
      assert.equal(snapshot.collection_works.length, 1);
      assert.equal(snapshot.collection_editions.length, 4);
    };
    const confirm = (edition) => ({ additional_copy_edition_id: edition.editionId });
    const assertFreshReplay = async (scanResult, visible, copyId = null) => {
      const { item, mapping: { ownership } } = await scanResult.replay();
      assert.equal(ownership.edition.id, first.editionId);
      assert.equal(ownership.edition.visible_edition_id, visible === first ? undefined : visible.editionId);
      assert.equal(ownership.owned_copy?.id ?? null, copyId);
      const saved = item.review_decision.capture_metadata_mapping.ownership.edition;
      assert.equal(saved.id, first.editionId);
      return ownership;
    };

    const freshInner = await apply(await preview(second, first));
    const freshOuter = await apply(await preview(third, second));
    const originalCopies = [first.copyId, second.copyId, third.copyId];
    const regular = await scan(third, 3);
    await regular.stage();
    await regular.apply();
    assert.equal((await assertFreshReplay(regular, third)).reused_existing_copy, true);
    await assertCopies(third, originalCopies);

    const extra = await scan(third, 3);
    await extra.stage(confirm(first), 409);
    await extra.stage(confirm(third));
    await extra.apply();
    const { mapping: { ownership: added } } = await extra.replay();
    assert.ok(added.owned_copy?.id);
    assert.ok(!originalCopies.includes(added.owned_copy.id));
    await assertFreshReplay(extra, third, added.owned_copy.id);
    await assertCopies(third, [...originalCopies, added.owned_copy.id]);
    const stale = await scan(third, 4);
    await stale.stage(confirm(third));
    assert.equal((await undo(freshOuter)).undone, true);
    assert.deepEqual((await history()).filter(({ operation_id }) => operation_id === freshOuter.id)
      .map(({ copy_count }) => copy_count), [3, 4]);
    assert.match((await stale.apply(207)).error, /Edition changed/);
    await assertCopies(second, [first.copyId, second.copyId, added.owned_copy.id]);
    assert.equal((await stale.read()).existing_edition_id, second.editionId);
    await stale.stage();
    await stale.apply();
    assert.equal((await stale.read()).apply_error, null);
    await assertFreshReplay(stale, second);
    const intermediate = await scan(second, 3);
    await intermediate.stage();
    await intermediate.apply();
    await assertCopies(second, [first.copyId, second.copyId, added.owned_copy.id]);
    assert.equal((await undo(freshInner)).undone, true);
    const afterUndo = await scan(first, 2);
    await afterUndo.stage();
    await afterUndo.apply();
    await assertFreshReplay(afterUndo, first);
    await assertFreshReplay(extra, first, added.owned_copy.id);
    await assertCopies(first, [first.copyId, added.owned_copy.id]);
    assert.equal((await state()).owned_copies.length, 5);
    const { rows: [legacy] } = await scoped((db) => db.query(
      `INSERT INTO edition_consolidations (space_id,library_id,survivor_id,compared_id,fingerprint,undone_at)
        VALUES ($1,$2,$3,$4,$5,clock_timestamp()) RETURNING id`,
      [spaceId, libraryId, first.editionId, second.editionId, randomBytes(32).toString('hex')]
    ));
    assert.deepEqual((await history()).filter(({ operation_id }) => operation_id === legacy.id)
      .map(({ action, copy_count, editions }) => [action, copy_count, editions.map(({ id }) => id)]), [
      ['merge', null, [first.editionId, second.editionId]], ['undo', null, [first.editionId, second.editionId]]
    ]);
    console.log('Plex refreshed the same identity and playback variant at both Edition merges and both Undo steps. One Work, four Editions, and four physical copies remained throughout, including the separate DVD.');
    console.log('300 Edition chain preserved the Blu-ray copies and separate DVD through two merges and reverse-order Undo. Fresh scans and replay found the visible Edition. Only confirmed Include added a copy.');
  } finally {
    plex.close();
    // Keep the isolated, append-only provider identity history and retire access.
    try {
      if (spaceId) await pool.query('DELETE FROM app_integrations WHERE space_id=$1', [spaceId]);
    } finally {
      if (actorId) {
        await pool.query('DELETE FROM user_sessions WHERE user_id=$1', [actorId]);
        const hash = await bcrypt.hash(randomBytes(32).toString('hex'), 12);
        await pool.query(
          "UPDATE users SET role='user', password=$2, active_space_id=NULL, active_library_id=NULL WHERE id=$1",
          [actorId, hash]
        );
      }
    }
  }
}

main().catch((error) => {
  console.error(`Edition chain HTTP smoke failed: ${error.message}`);
  process.exitCode = 1;
}).finally(() => pool.end());
