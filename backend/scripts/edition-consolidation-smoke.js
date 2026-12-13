'use strict';

const assert = require('node:assert/strict');
const pool = require('../db/pool');
const { withAuthorizedScopeTransaction } = require('../db/scopeBroker');
const { seedReviewedEdition } = require('./work-consolidation-smoke');
const { listReviewedEditions } = require('../services/editionReadback');
const { buildStagedMatchSnapshot } = require('../services/importStagingReview');
const { getEditionConsolidation, applyEditionConsolidation, undoEditionConsolidation } = require('../services/editionConsolidation');

async function main() {
  const { space_id: spaceId, library_id: libraryId, actor_id: actorId } = (await pool.query(
    `SELECT l.space_id, l.id AS library_id, sm.user_id AS actor_id
       FROM libraries l JOIN space_memberships sm ON sm.space_id=l.space_id
       JOIN library_memberships lm ON lm.library_id=l.id AND lm.user_id=sm.user_id
      WHERE l.archived_at IS NULL AND sm.suspended_at IS NULL AND sm.role IN ('owner','admin')
      ORDER BY l.id LIMIT 1`
  )).rows[0];
  const scope = { spaceId, libraryId };
  const rollback = new Error('Rollback 300 Edition fixtures');
  await assert.rejects(withAuthorizedScopeTransaction(pool, scope, actorId, async (db) => {
    const { id: mediaId } = (await db.query(
      `INSERT INTO media (space_id,library_id,added_by,media_type,title,year,owned_formats)
        VALUES ($1,$2,$3,'movie','300',2007,ARRAY['dvd','bluray']) RETURNING id`,
      [spaceId, libraryId, actorId]
    )).rows[0];
    const seed = (release) => seedReviewedEdition(db, scope, actorId, mediaId, release);
    const dvd = await seed({ label: '300 DVD', format: 'dvd', provider: 'manual' });
    const upc = '085391139041';
    const first = await seed({ label: '300 Blu-ray', format: 'bluray', provider: 'blu-ray.com', upc });
    const second = await seed({ label: '300 Blu-ray (second copy)', format: 'bluray', provider: 'file_import', upc });
    const pair = { survivorId: first.editionId, comparedId: second.editionId };
    const preview = async (selection = pair) => (await getEditionConsolidation(db, scope, mediaId, selection)).review;
    const apply = (hash, selection = pair) => applyEditionConsolidation(db, scope, actorId, mediaId, selection, hash);
    const read = () => listReviewedEditions(db, { ...scope, mediaId });
    const checkCopies = (editions, fixture, expected) => {
      const edition = editions.find(({ id }) => id === fixture.editionId);
      assert(edition);
      assert.equal(edition.owned_copy_count, expected.length);
      assert.deepEqual(edition.owned_copies.map(({ id }) => id).sort(), expected.sort());
      return edition;
    };
    assert.equal((await read()).length, 3);
    const mixedPair = { ...pair, comparedId: dvd.editionId };
    const mixed = await preview(mixedPair);
    await assert.rejects(apply(mixed.fingerprint, mixedPair), /same reviewed physical format/);
    await db.query("UPDATE collection_object_identifiers SET identifier_value_normalized='012345678905' WHERE id=$1", [second.identifierId]);
    const conflicting = await preview();
    await assert.rejects(apply(conflicting.fingerprint), /conflicting gs1.upc/);
    await db.query('UPDATE collection_object_identifiers SET identifier_value_normalized=$2 WHERE id=$1', [second.identifierId, upc]);
    const original = await preview();
    assert.equal(original.copies.length, 2);
    assert.equal(original.observation_count, 2);
    await db.query("UPDATE owned_copies SET condition_label='Like New', updated_at=clock_timestamp() WHERE id=$1", [second.copyId]);
    await assert.rejects(apply(original.fingerprint), /changed after preview/);
    const ready = await preview();
    assert.deepEqual(ready.blockers, []);
    const receipt = await apply(ready.fingerprint);
    assert.deepEqual(await apply(ready.fingerprint), receipt);
    const grouped = await read();
    assert.equal(grouped.length, 2);
    const bluRay = checkCopies(grouped, first, [first.copyId, second.copyId]);
    assert.deepEqual(bluRay.contributing_sources.map(({ provider }) => provider), ['file_import']);
    assert.equal(bluRay.identifiers.filter((identifier) => identifier.normalized_value === upc).length, 2);
    checkCopies(grouped, dvd, [dvd.copyId]);
    const stage = await buildStagedMatchSnapshot(db, scope, { title: '300', media_type: 'movie', year: 2007, identifiers: { upc } });
    const targets = stage.candidates.find((candidate) => candidate.mediaId === mediaId).editions;
    assert.deepEqual(targets.map(({ id }) => id).sort(), [first.editionId, dvd.editionId].sort());
    assert.deepEqual(targets.find(({ id }) => id === first.editionId).ownedCopies.map(({ id }) => id).sort(),
      [first.copyId, second.copyId].sort());
    assert.equal((await getEditionConsolidation(db, scope, mediaId)).operations[0].id, receipt.id);
    const undone = await undoEditionConsolidation(db, scope, actorId, mediaId, receipt.id);
    assert(undone.undone);
    assert.deepEqual(await undoEditionConsolidation(db, scope, actorId, mediaId, receipt.id), undone);
    const restored = await read();
    assert.equal(restored.length, 3);
    checkCopies(restored, first, [first.copyId]);
    const restoredSecond = checkCopies(restored, second, [second.copyId]);
    assert.equal(restoredSecond.owned_copies[0].condition, 'Like New');
    checkCopies(restored, dvd, [dvd.copyId]);
    const evidence = (await db.query(
      'SELECT id, edition_id FROM edition_source_observations WHERE id=ANY($1::uuid[])',
      [[first.observationId, second.observationId]]
    )).rows;
    assert.deepEqual(new Map(evidence.map(({ id, edition_id }) => [id, edition_id])),
      new Map([[first.observationId, first.editionId], [second.observationId, second.editionId]]));
    await assert.rejects(apply(ready.fingerprint), /already applied and undone/);
    assert.notEqual((await apply((await preview()).fingerprint)).id, receipt.id);
    throw rollback;
  }), (reason) => reason === rollback);
  console.log('300 Edition consolidation preserved both Blu-ray copy IDs, both source observations, and the independent DVD through Apply and Undo.');
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(() => pool.end());
