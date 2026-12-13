#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const { randomUUID, randomBytes, randomInt } = require('node:crypto');
const pool = require('../db/pool');
const { withAuthorizedScopeTransaction } = require('../db/scopeBroker');
const { HttpClient } = require('./edition-readback-http-smoke');

async function main() {
  const suffix = randomUUID();
  const email = `bluray-replay-${suffix}@example.invalid`;
  const password = `Smoke-${randomBytes(18).toString('hex')}`;
  const productId = String(randomInt(800000, 900000));
  let actorId;
  let spaceId;
  let libraryId;
  try {
    actorId = (await pool.query(
      `INSERT INTO users (email,password,name,role,email_verified,email_verified_at)
        VALUES ($1,$2,'Blu-ray replay smoke','admin',true,NOW()) RETURNING id`,
      [email, await bcrypt.hash(password, 12)]
    )).rows[0].id;
    spaceId = (await pool.query(
      `INSERT INTO spaces (name,slug,created_by,is_personal) VALUES ('300 replay fixture',$1,$2,false) RETURNING id`,
      [`bluray-replay-${suffix}`, actorId]
    )).rows[0].id;
    await pool.query(`INSERT INTO space_memberships (space_id,user_id,role,created_by) VALUES ($1,$2,'owner',$2)`, [spaceId, actorId]);
    libraryId = (await pool.query(
      `INSERT INTO libraries (space_id,name,created_by) VALUES ($1,'300 replay library',$2) RETURNING id`, [spaceId, actorId]
    )).rows[0].id;
    await pool.query(`INSERT INTO library_memberships (user_id,library_id,role) VALUES ($1,$2,'owner')`, [actorId, libraryId]);
    await pool.query('UPDATE users SET active_space_id=$2, active_library_id=$3 WHERE id=$1', [actorId, spaceId, libraryId]);

    const http = new HttpClient();
    const post = (path, body, expected = 200) => http.request(path, { method: 'POST', csrf: true, expected, body });
    const get = (path, expected = 200) => http.request(path, { expected });
    await post('/api/auth/login', { email, password });
    await post('/api/auth/reauthenticate', { password });
    const movie = (owned_formats) => post('/api/media', { title: '300', year: 2007, media_type: 'movie', owned_formats }, 201);
    const bluRay = await movie(['bluray']);
    const dvd = await movie(['dvd']);
    const captureBody = {
      title: '300',
      capture_type: 'manual_note',
      object_type: 'movie',
      client_capture_id: suffix,
      source_context: {
        contract: 'collectz.browser_capture.v1',
        source: 'browser_extension',
        client_source: 'browser-extension',
        adapter: 'bluray',
        url: `https://www.blu-ray.com/movies/300-Blu-ray/${productId}/`,
        identifiers: { bluray_product_id: productId, imdb_id: 'tt0416449', upc: '085391139041' },
        page_metadata: {
          collection_status: 'Owned', release_title: '300 Blu-ray', edition: 'Blu-ray', media_format: 'Blu-ray',
          release_details: { year: '2007', runtime: '117 minutes' }
        }
      }
    };
    const { item: capture } = await post('/api/capture-items', captureBody, 201);
    const captureEndpoint = `/api/capture-items/${capture.id}/import-match`;
    const importBody = (target) => ({
      media_type: 'movie',
      match: { id: '300-fixture', media_id: target, media_type: 'movie', source: 'capture_review', match_type: 'capture_review', title: '300' }
    });
    const initial = await post(captureEndpoint, importBody(bluRay.id));
    const original = initial.mapping.ownership;
    assert.equal(initial.import.media_id, bluRay.id);
    assert.equal(original.owned_copy.created, true);
    await withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, actorId, (db) =>
      db.query("UPDATE owned_copies SET ownership_status='loaned' WHERE id=$1", [original.owned_copy.id])
    );
    const workEndpoint = `/api/media/${dvd.id}/consolidation`;
    const { plan } = await get(`${workEndpoint}?candidate_id=${bluRay.id}`);
    assert.equal(plan.legacy_adoption.format, 'dvd');
    const applied = await post(`${workEndpoint}/apply`, {
      compared_id: bluRay.id, fingerprint: plan.fingerprint, adopt_legacy_edition: true
    });
    assert.equal(applied.edition_count, 2);

    const checkReplay = async ({ expectedMedia, staleMedia, presentMedia, legacyEdition }) => {
      const recapture = await post('/api/capture-items', captureBody);
      assert.equal(recapture.idempotency.replayed, true);
      assert.equal(recapture.item.id, capture.id);
      assert.equal(recapture.item.linked_media_id, expectedMedia);
      const replay = await post(captureEndpoint, importBody(staleMedia));
      assert.equal(replay.import.matched_by, 'capture_receipt');
      assert.equal(replay.import.media_id, expectedMedia);
      assert.equal(replay.item.linked_media_id, expectedMedia);
      assert.equal(replay.mapping.variant_id, initial.mapping.variant_id);
      assert.deepEqual(replay.mapping.ownership.edition, { ...original.edition, created: false });
      assert.deepEqual(replay.mapping.ownership.owned_copy, { ...original.owned_copy, created: false, status: 'loaned' });
      assert.deepEqual(replay.mapping.ownership.observation, { ...original.observation, created: false });
      assert.equal(replay.valuation_refresh.queued, false);
      assert.equal(replay.valuation_refresh.reason, 'already_applied');
      const { editions } = await get(`/api/media/${expectedMedia}/editions`);
      assert.equal(editions.length, legacyEdition ? 2 : 1);
      const reviewedEdition = editions.find(({ id }) => id === original.edition.id);
      assert.equal(reviewedEdition.owned_copy_count, 1);
      assert.deepEqual(reviewedEdition.owned_copies.map(({ id }) => id), [original.owned_copy.id]);
      if (legacyEdition) assert.equal(editions.find(({ id }) => id === applied.adopted_edition_id).owned_copy_count, 0);
      await withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, actorId, async (db) => {
        const projections = (await db.query(
          `SELECT
             (SELECT array_agg(id ORDER BY id) FROM media WHERE library_id=$1) AS media,
             (SELECT count(*)::int FROM collection_works WHERE library_id=$1) AS works,
             (SELECT count(*)::int FROM collection_editions WHERE library_id=$1) AS editions,
             (SELECT count(*)::int FROM owned_copies WHERE library_id=$1) AS copies,
             (SELECT count(*)::int FROM edition_source_observations WHERE library_id=$1) AS observations,
             (SELECT count(*)::int FROM capture_items WHERE library_id=$1) AS captures,
             (SELECT count(*)::int FROM media_variants v JOIN media m ON m.id=v.media_id WHERE m.library_id=$1) AS variants`,
          [libraryId]
        )).rows[0];
        assert.deepEqual(projections, { media: presentMedia, works: 1, editions: legacyEdition ? 2 : 1, copies: 1, observations: 1, captures: 1, variants: 1 });
      });
      return replay.mapping.ownership.work;
    };

    const mergedWork = await checkReplay({ expectedMedia: dvd.id, staleMedia: bluRay.id, presentMedia: [dvd.id], legacyEdition: true });
    assert.equal(mergedWork.created, false);
    assert.notEqual(mergedWork.id, original.work.id);
    const undone = await post(`${workEndpoint}/undo`, { compared_id: bluRay.id, operation_id: applied.id });
    assert.equal(undone.undone, true);
    const restoredWork = await checkReplay({
      expectedMedia: bluRay.id, staleMedia: dvd.id, presentMedia: [bluRay.id, dvd.id].sort((a, b) => a - b), legacyEdition: false
    });
    assert.deepEqual(restoredWork, { ...original.work, created: false });

    // Broken prior linkage must stop before processing a supplied catalog match.
    await pool.query('UPDATE capture_items SET linked_media_id=$1 WHERE id=$2', [dvd.id, capture.id]);
    await post(captureEndpoint, importBody(bluRay.id), 409);
    await pool.query('UPDATE capture_items SET linked_media_id=$1 WHERE id=$2', [bluRay.id, capture.id]);
    await checkReplay({
      expectedMedia: bluRay.id, staleMedia: dvd.id, presentMedia: [bluRay.id, dvd.id].sort((a, b) => a - b), legacyEdition: false
    });
    const patch = (path, body, expected = 200) => http.request(path, { method: 'PATCH', csrf: true, expected, body });
    const scan = async (releaseId, upc, status = 'Owned') => {
      const { batch } = await post('/api/capture-batches', {
        client_batch_id: randomUUID(),
        source_collection_key: '300-replay-fixture',
        source_url: 'https://www.blu-ray.com/community/collection.php?u=smoke'
      }, 201);
      const path = `/api/capture-batches/${batch.id}`;
      await post(`${path}/items`, {
        page: 1, total_pages: 1, expected_item_count: 1,
        items: [{
          item_key: releaseId, product_id: releaseId, title: '300', release_title: '300 Blu-ray',
          url: `https://www.blu-ray.com/movies/300-Blu-ray/${releaseId}/`,
          status, ownership_basis: 'collection_page', year: 2007, format: 'Blu-ray',
          page: 1, position: 1, enrichment_status: 'enriched',
          identifiers: { upc, imdb_id: 'tt0416449' },
          page_metadata: captureBody.source_context.page_metadata
        }]
      }, 201);
      await patch(`${path}/progress`, { status: 'ready', current_page: 1, total_pages: 1, expected_item_count: 1 });
      const { items: [item] } = await get(path);
      return {
        item,
        read: async () => (await get(path)).items[0],
        applyExpect: (expected) => post(`${path}/apply`, {}, expected),
        stage: (body, expected) => patch(`${path}/items/${item.id}`, { decision: 'include', ...body }, expected),
        apply: async (expectedMedia) => {
          const { results } = await post(`${path}/apply`, {});
          assert.equal(results.length, 1);
          assert.equal(results[0].ok, true, results[0].error);
          assert.equal(results[0].media_id, expectedMedia);
        },
        replay: (historicalMedia) => post(`/api/capture-items/${item.id}/import-match`, importBody(historicalMedia))
      };
    };
    const assertExact = (row, mediaId, copyCount) => {
      assert.equal(row.classification, 'exact_edition');
      assert.equal(row.selected_media_id, mediaId);
      assert.equal(row.existing_edition_id, original.edition.id);
      assert.equal(row.existing_owned_copy_count, copyCount);
    };
    const editionsFor = async (id) => (await get(`/api/media/${id}/editions`)).editions;
    const pending = await scan(String(Number(productId) + 300000), '0883929191995');
    assert.equal(pending.item.classification, 'needs_choice');
    assert.deepEqual(pending.item.candidates.map(({ media_id }) => media_id).sort(), [dvd.id, bluRay.id].sort());
    await pending.stage({ selected_media_id: bluRay.id });
    const secondPlan = (await get(`${workEndpoint}?candidate_id=${bluRay.id}`)).plan;
    const secondApply = await post(`${workEndpoint}/apply`, {
      compared_id: bluRay.id, fingerprint: secondPlan.fingerprint, adopt_legacy_edition: true
    });
    const refreshed = await pending.read();
    assert.equal(refreshed.classification, 'existing_work');
    assert.equal(refreshed.selected_media_id, dvd.id);
    assert.equal(refreshed.match_changed, true);
    const rejected = await pending.applyExpect(207);
    assert.equal(rejected.results[0].ok, false);
    assert.match(rejected.results[0].error, /library match changed/i);
    await pending.stage({});
    assert.equal((await pending.read()).match_changed, false);

    const fresh = await scan(productId, '085391139041');
    assert.notEqual(fresh.item.id, capture.id);
    assertExact(fresh.item, dvd.id, 1);
    await fresh.stage({ additional_copy_edition_id: randomUUID() }, 409);
    await fresh.stage({});
    await fresh.apply(dvd.id);
    const preserved = await fresh.replay(bluRay.id);
    assert.equal(preserved.mapping.ownership.edition.id, original.edition.id);
    assert.equal(preserved.mapping.ownership.reused_existing_copy, true);
    assert.equal(preserved.mapping.ownership.owned_copy, null);
    assert.deepEqual((await editionsFor(dvd.id)).find(({ id }) => id === original.edition.id).owned_copies.map(({ id }) => id), [
      original.owned_copy.id
    ]);

    const anotherCopy = await scan(productId, '085391139041');
    assertExact(anotherCopy.item, dvd.id, 1);
    const confirmation = { additional_copy_edition_id: original.edition.id };
    assert.equal((await anotherCopy.stage(confirmation)).item.additional_copy_edition_id, original.edition.id);
    assert.equal((await anotherCopy.stage({})).item.additional_copy_edition_id, null);
    await anotherCopy.stage(confirmation);
    await anotherCopy.apply(dvd.id);
    const confirmed = await anotherCopy.replay(bluRay.id);
    assert.notEqual(confirmed.mapping.ownership.owned_copy.id, original.owned_copy.id);
    const copyIds = [original.owned_copy.id, confirmed.mapping.ownership.owned_copy.id].sort();
    assert.deepEqual((await editionsFor(dvd.id)).find(({ id }) => id === original.edition.id).owned_copies.map(({ id }) => id).sort(), copyIds);

    const secondUndo = await post(`${workEndpoint}/undo`, { compared_id: bluRay.id, operation_id: secondApply.id });
    assert.equal(secondUndo.undone, true);
    const pendingAfterUndo = await pending.read();
    assert.equal(pendingAfterUndo.classification, 'needs_choice');
    assert.equal(pendingAfterUndo.selected_media_id, dvd.id);
    assert.equal((await fresh.replay(dvd.id)).import.media_id, bluRay.id);
    assert.equal((await anotherCopy.replay(dvd.id)).mapping.ownership.work.id, original.work.id);

    const restoredScan = await scan(productId, '085391139041');
    assertExact(restoredScan.item, bluRay.id, 2);
    await restoredScan.stage({});
    await restoredScan.apply(bluRay.id);
    assert.equal((await restoredScan.replay(dvd.id)).mapping.ownership.work.id, original.work.id);

    const different = await scan(String(Number(productId) + 100000), '883929006489');
    assert.equal(different.item.classification, 'needs_choice');
    assert.equal(different.item.existing_edition_id, null);
    await different.stage({}, 409);
    await different.stage({ selected_media_id: bluRay.id });
    await different.apply(bluRay.id);
    const finalEditions = await editionsFor(bluRay.id);
    assert.equal(finalEditions.length, 2);
    assert.deepEqual(finalEditions.find(({ id }) => id === original.edition.id).owned_copies.map(({ id }) => id).sort(), copyIds);
    assert.equal(finalEditions.find(({ id }) => id !== original.edition.id).owned_copy_count, 1);
    assert.equal((await editionsFor(dvd.id)).length, 0);
    await withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, actorId, async (db) => {
      const { rows: [totals] } = await db.query(
        `SELECT (SELECT count(*)::int FROM media WHERE library_id=$1) AS movies,
                (SELECT count(*)::int FROM owned_copies WHERE library_id=$1) AS copies`, [libraryId]
      );
      assert.deepEqual(totals, { movies: 2, copies: 3 });
    });

    const watchedReleaseId = String(Number(productId) + 200000);
    const watched = await scan(watchedReleaseId, '883929055336', 'Watched');
    await watched.stage({ selected_media_id: bluRay.id });
    await watched.apply(bluRay.id);
    const firstCopy = await scan(watchedReleaseId, '883929055336');
    assert.equal(firstCopy.item.classification, 'exact_edition');
    assert.equal(firstCopy.item.existing_owned_copy_count, 0);
    await firstCopy.stage({});
    await firstCopy.apply(bluRay.id);
    const formerlyWatched = (await editionsFor(bluRay.id)).find(({ id }) => id === firstCopy.item.existing_edition_id);
    assert.equal(formerlyWatched.owned_copy_count, 1);
    assert.ok((await firstCopy.replay(dvd.id)).mapping.variant_id, 'first Owned scan projects a compatibility variant');
    for (const id of [dvd.id, bluRay.id]) {
      await http.request(`/api/media/${id}`, { method: 'DELETE', csrf: true, expected: 200 });
    }
    await http.request(`/api/capture-items/${capture.id}`, { method: 'DELETE', csrf: true, expected: 200 });
    console.log('300 capture replay and fresh batch scans verified default copy reuse, one explicitly added copy, restored Work matching and a separate Edition for another release.');
  } finally {
    if (libraryId) await pool.query('DELETE FROM libraries WHERE id=$1 AND space_id=$2', [libraryId, spaceId]);
    if (spaceId) await pool.query('DELETE FROM spaces WHERE id=$1 AND created_by=$2', [spaceId, actorId]);
    if (actorId) await pool.query('DELETE FROM users WHERE id=$1 AND email=$2', [actorId, email]);
  }
}

main().catch((error) => {
  console.error(`Blu-ray consolidation replay HTTP smoke failed: ${error.message}`);
  process.exitCode = 1;
}).finally(() => pool.end());
