'use strict';

const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const pool = require('../db/pool');
const { withAuthorizedScopeTransaction } = require('../db/scopeBroker');
const { listReviewedEditions } = require('../services/editionReadback');
const { mergeDuplicateIntoCanonical, revertDuplicateAttachIntoSeparateRow } = require('./repair-book-comic-duplicates');
const { loadWorkPair, reviewWorkConsolidation, applyWorkConsolidation, undoWorkConsolidation } = require('../services/workConsolidation');

async function seedReviewedEdition(db, scope, actorId, mediaId, { label, format, formatLabel = label, provider, upc = null, isbn = null, workKind = 'movie' }) {
  const [spaceId, libraryId] = [scope.spaceId, scope.libraryId];
  const sourceId = randomUUID();
  const hash = createHash('sha256').update(sourceId).digest('hex');
  await db.query(
    `INSERT INTO collection_works (space_id, library_id, media_id, work_kind, created_by)
     VALUES ($1,$2,$3,$4,$5) ON CONFLICT (space_id,library_id,media_id) DO NOTHING`,
    [spaceId, libraryId, mediaId, workKind, actorId]
  );
  const { id: workId } = (await db.query(
    'SELECT id FROM collection_works WHERE space_id = $1 AND library_id = $2 AND media_id = $3',
    [spaceId, libraryId, mediaId]
  )).rows[0];
  const { id: editionId } = (await db.query(
    `INSERT INTO collection_editions (space_id,library_id,work_id,source_provider,source_item_id,edition_name,format_label,owned_formats,reviewed_at,reviewed_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,ARRAY[$8::text],NOW(),$9) RETURNING id`,
    [spaceId, libraryId, workId, provider, sourceId, label, formatLabel, format, actorId]
  )).rows[0];
  const { id: copyId } = (await db.query(
    `INSERT INTO owned_copies (space_id,library_id,edition_id,source_kind,source_item_key,condition_label,created_by)
     VALUES ($1,$2,$3,'manual-note',$4,'Good',$5) RETURNING id`,
    [spaceId, libraryId, editionId, sourceId, actorId]
  )).rows[0];
  const { id: observationId } = (await db.query(
    `INSERT INTO edition_source_observations (space_id,library_id,edition_id,source_provider,source_item_id,idempotency_key,content_hash,normalized_facts,actor_user_id)
     VALUES ($1,$2,$3,$4,$5,$6,$6,'{}',$7) RETURNING id`,
    [spaceId, libraryId, editionId, provider, sourceId, hash, actorId]
  )).rows[0];
  const { id: identifierId } = (await db.query(
    `INSERT INTO collection_object_identifiers (space_id,library_id,target_kind,edition_id,identifier_scheme,
       identifier_value_raw,identifier_value_normalized,resolution_strength,source_provider,source_observation_id)
     VALUES ($1,$2,'edition',$3,$4,$5,$5,$6,$7,$8) RETURNING id`,
    [spaceId, libraryId, editionId, isbn ? 'isbn' : upc ? 'gs1.upc' : 'source.product', isbn || upc || sourceId, isbn || upc ? 'corroborating' : 'exclusive', provider, observationId]
  )).rows[0];
  return { workId, editionId, copyId, observationId, identifierId };
}

async function verifyEdition(db, record, workId) {
  const result = await db.query(
    `SELECT e.work_id, c.id AS copy_id, o.id AS observation_id, i.id AS identifier_id
      FROM collection_editions e
      JOIN owned_copies c ON c.edition_id = e.id
      JOIN edition_source_observations o ON o.edition_id = e.id
      JOIN collection_object_identifiers i ON i.edition_id = e.id
      WHERE e.id = $1`, [record.editionId]
  );
  assert.deepEqual(result.rows, [{
    work_id: workId, copy_id: record.copyId, observation_id: record.observationId, identifier_id: record.identifierId
  }]);
}

async function main() {
  const fixtureScope = (await pool.query(
    `SELECT l.id AS library_id, l.space_id, sm.user_id AS actor_id
     FROM libraries l JOIN space_memberships sm ON sm.space_id = l.space_id
     JOIN library_memberships lm ON lm.library_id = l.id AND lm.user_id = sm.user_id
     JOIN users u ON u.id = sm.user_id AND u.role IN ('admin','support_admin')
     WHERE l.archived_at IS NULL AND sm.suspended_at IS NULL AND sm.role IN ('owner','admin')
     ORDER BY l.id LIMIT 1`
  )).rows[0];
  assert(fixtureScope, 'An authorized test library is required');
  const scope = { spaceId: fixtureScope.space_id, libraryId: fixtureScope.library_id };
  const actorId = fixtureScope.actor_id;
  const rollback = new Error('rollback consolidation smoke fixtures');

  try {
    await withAuthorizedScopeTransaction(pool, scope, actorId, async (db) => {
      const movie = async (format) => (await db.query(
        `INSERT INTO media (space_id,library_id,added_by,media_type,title,year,owned_formats)
         VALUES ($1,$2,$3,'movie','300',2007,ARRAY[$4::text]) RETURNING *`,
        [scope.spaceId, scope.libraryId, actorId, format]
      )).rows[0];
      const dvd = await movie('dvd');
      const bluRay = await movie('bluray');
      const related = await movie('digital');
      const createLink = async (source, target, kind, archived = false) => (await db.query(
        `INSERT INTO object_relationships
           (source_type,source_id,target_type,target_id,relationship_type,library_id,space_id,created_by,archived_at)
         VALUES ('media',$1,'media',$2,$3,$4,$5,$6,CASE WHEN $7 THEN NOW() END) RETURNING id`,
        [source, target, kind, scope.libraryId, scope.spaceId, actorId, archived]
      )).rows[0].id;
      const outgoing = await createLink(bluRay.id, related.id, 'purchased_with');
      const incoming = await createLink(related.id, bluRay.id, 'included_with');
      const linkEndpoints = async () => (await db.query(
        'SELECT id, source_id, target_id FROM object_relationships WHERE id=ANY($1::int[]) ORDER BY id',
        [[outgoing, incoming]]
      )).rows;
      const dvdEdition = await seedReviewedEdition(db, scope, actorId, dvd.id, { label: 'DVD', format: 'dvd', provider: 'manual' });
      const bluRayEdition = await seedReviewedEdition(db, scope, actorId, bluRay.id, { label: 'Blu-ray', format: 'bluray', provider: 'blu-ray.com' });
      await assert.rejects(mergeDuplicateIntoCanonical(db, dvd, bluRay, null, actorId),
        { code: 'LIBRARY_CONSOLIDATION_REQUIRED' });
      const variant = (await db.query(
        `INSERT INTO media_variants (media_id, source, source_item_key, edition, raw_json)
         VALUES ($1,'blu-ray.com',$2,'Blu-ray','{"fixture":true}') RETURNING id`,
        [bluRay.id, randomUUID()]
      )).rows[0];
      const connection = (await db.query(
        `INSERT INTO provider_connections (space_id,provider_type,display_name) VALUES ($1,'plex','Consolidation smoke') RETURNING id`,
        [scope.spaceId]
      )).rows[0];
      const hash = createHash('sha256').update(randomUUID()).digest('hex');
      const external = (await db.query(
        `INSERT INTO external_media_identities (space_id,provider_connection_id,identity_kind,external_id_raw,external_id_normalized,media_id)
         VALUES ($1,$2,'plex.rating_key',$3,$3,$4) RETURNING id`,
        [scope.spaceId, connection.id, hash, bluRay.id]
      )).rows[0];
      const providerObservation = (await db.query(
        `INSERT INTO provider_source_observations (space_id,provider_connection_id,external_identity_id,observed_media_public_id,
         source_kind,idempotency_key,content_hash,normalized_facts,actor_user_id)
         VALUES ($1,$2,$3,$4,'plex',$5,$5,'{}',$6) RETURNING id`,
        [scope.spaceId, connection.id, external.id, bluRay.public_id, hash, actorId]
      )).rows[0];
      const capture = (await db.query(
        `INSERT INTO capture_items (space_id,library_id,linked_media_id,created_by) VALUES ($1,$2,$3,$4) RETURNING id`,
        [scope.spaceId, scope.libraryId, bluRay.id, actorId]
      )).rows[0];
      const review = async () => reviewWorkConsolidation(db, scope, ...(await loadWorkPair(db, scope, dvd.id, bluRay.id)));
      await db.query('UPDATE media SET overview = $2, original_title = $3 WHERE id = $1', [bluRay.id, 'Blu-ray overview', 'Compared original title']);
      await db.query('UPDATE media SET original_title = $2 WHERE id = $1', [dvd.id, 'Surviving original title']);
      await db.query('UPDATE media SET tmdb_id = id WHERE id = ANY($1::int[])', [[dvd.id, bluRay.id]]);
      const conflicting = await review();
      assert(conflicting.blockers.some((message) => message.includes('different TMDB')));
      await assert.rejects(applyWorkConsolidation(db, scope, actorId, dvd.id, bluRay.id, conflicting.fingerprint), /different TMDB/);
      await db.query('UPDATE media SET tmdb_id = NULL WHERE id = ANY($1::int[])', [[dvd.id, bluRay.id]]);
      const before = await review();
      assert.deepEqual(before.blockers, []);
      assert.deepEqual(before.relationshipReview.links.map(({ id, outcome }) => [id, outcome]), [
        [outgoing, 'requires_move'], [incoming, 'requires_move']
      ]);
      assert.deepEqual(before.metadataChoices, [
        { key: 'original_title', survivor: 'Surviving original title', comparison: 'Compared original title', selectable: true },
        { key: 'overview', survivor: null, comparison: 'Blu-ray overview', selectable: true }
      ]);
      await db.query('UPDATE media SET overview = $1, notes = $2 WHERE id = $3', ['Revised Blu-ray overview', 'Edited after preview', bluRay.id]);
      await assert.rejects(applyWorkConsolidation(db, scope, actorId, dvd.id, bluRay.id, before.fingerprint), /changed after preview/);

      const current = await review();
      const apply = (fields) => applyWorkConsolidation(db, scope, actorId, dvd.id, bluRay.id, current.fingerprint, false, null, fields);
      const applied = await apply(['overview']);
      assert.deepEqual(await apply(['overview']), applied);
      await assert.rejects(apply([]), /different Work metadata choices/);
      const workMetadata = async () => (await db.query('SELECT overview, original_title FROM media WHERE id = $1', [dvd.id])).rows[0];
      assert.deepEqual(await workMetadata(), { overview: 'Revised Blu-ray overview', original_title: 'Surviving original title' });
      assert.equal((await db.query('SELECT id FROM media WHERE id = $1', [bluRay.id])).rowCount, 0);
      const appliedLinks = [
        { id: outgoing, source_id: dvd.id, target_id: related.id },
        { id: incoming, source_id: related.id, target_id: dvd.id }
      ];
      assert.deepEqual(await linkEndpoints(), appliedLinks);
      await verifyEdition(db, dvdEdition, dvdEdition.workId);
      await verifyEdition(db, bluRayEdition, dvdEdition.workId);
      assert.equal((await db.query('SELECT media_id FROM external_media_identities WHERE id = $1', [external.id])).rows[0].media_id, dvd.id);
      assert.equal((await db.query('SELECT linked_media_id FROM capture_items WHERE id = $1', [capture.id])).rows[0].linked_media_id, dvd.id);

      assert.equal((await db.query('SELECT media_id FROM media_variants WHERE id = $1', [variant.id])).rows[0].media_id, dvd.id);
      await db.query('UPDATE media_variants SET raw_json = $2 WHERE id = $1', [variant.id, { fixture: true, laterRefresh: true }]);
      const laterEdition = await seedReviewedEdition(db, scope, actorId, dvd.id, { label: 'Later 4K', format: 'uhd', provider: 'manual' });
      await db.query("UPDATE media SET owned_formats = array_append(owned_formats, 'uhd') WHERE id = $1", [dvd.id]);
      await db.query('UPDATE media SET overview = $2 WHERE id = $1', [dvd.id, 'Edited after Apply']);
      await assert.rejects(undoWorkConsolidation(db, scope, actorId, dvd.id, bluRay.id, applied.id), /overwrite those edits/);
      assert.equal((await workMetadata()).overview, 'Edited after Apply');
      assert.deepEqual(await linkEndpoints(), appliedLinks);
      await verifyEdition(db, bluRayEdition, dvdEdition.workId);
      await db.query('UPDATE media SET overview = $2 WHERE id = $1', [dvd.id, 'Revised Blu-ray overview']);
      const undone = await undoWorkConsolidation(db, scope, actorId, dvd.id, bluRay.id, applied.id);
      assert(undone.undone);
      assert.deepEqual(await workMetadata(), { overview: null, original_title: 'Surviving original title' });
      assert.deepEqual(await undoWorkConsolidation(db, scope, actorId, dvd.id, bluRay.id, applied.id), undone);
      const restored = (await db.query('SELECT public_id, notes, overview, original_title FROM media WHERE id = $1', [bluRay.id])).rows[0];
      assert.equal(restored.public_id, bluRay.public_id);
      assert.equal(restored.notes, 'Edited after preview');
      assert.equal(restored.overview, 'Revised Blu-ray overview');
      assert.equal(restored.original_title, 'Compared original title');
      assert.deepEqual(await linkEndpoints(), [
        { id: outgoing, source_id: bluRay.id, target_id: related.id },
        { id: incoming, source_id: related.id, target_id: bluRay.id }
      ]);
      await verifyEdition(db, dvdEdition, dvdEdition.workId);
      await verifyEdition(db, bluRayEdition, bluRayEdition.workId);
      await verifyEdition(db, laterEdition, dvdEdition.workId);
      assert.deepEqual((await db.query('SELECT owned_formats FROM media WHERE id = $1', [dvd.id])).rows[0].owned_formats, ['dvd', 'uhd']);
      assert.equal((await db.query('SELECT media_id FROM external_media_identities WHERE id = $1', [external.id])).rows[0].media_id, bluRay.id);
      assert.equal((await db.query('SELECT linked_media_id FROM capture_items WHERE id = $1', [capture.id])).rows[0].linked_media_id, bluRay.id);
      assert.equal((await db.query('SELECT observed_media_public_id FROM provider_source_observations WHERE id = $1', [providerObservation.id])).rows[0].observed_media_public_id, bluRay.public_id);
      assert.deepEqual((await db.query('SELECT media_id, raw_json FROM media_variants WHERE id = $1', [variant.id])).rows[0], {
        media_id: bluRay.id, raw_json: { fixture: true, laterRefresh: true }
      });

      const legacy = await movie('dvd');
      const reviewed = await movie('bluray');
      const reviewedEdition = await seedReviewedEdition(db, scope, actorId, reviewed.id, { label: 'Blu-ray', format: 'bluray', provider: 'blu-ray.com' });
      const links = [];
      links.push(await createLink(dvd.id, related.id, 'companion_to'));
      links.push(await createLink(bluRay.id, related.id, 'companion_to'));
      links.push(await createLink(bluRay.id, dvd.id, 'included_with'));
      links.push(await createLink(related.id, bluRay.id, 'includes'));
      links.push(await createLink(bluRay.id, related.id, 'part_of', true));
      const linked = await review();
      assert.deepEqual(linked.relationshipReview.links.filter(({ id }) => links.includes(id)).map(({ id, direction, outcome }) => [id, direction, outcome]), [
        [links[1], 'outgoing', 'collision'],
        [links[2], 'outgoing', 'self_link'],
        [links[3], 'incoming', 'requires_move']
      ]);
      assert.equal(linked.relationshipReview.unavailable_count, 1);
      await assert.rejects(applyWorkConsolidation(db, scope, actorId, dvd.id, bluRay.id, linked.fingerprint), /conflicting relationships/);
      assert.equal((await db.query('SELECT id FROM object_relationships WHERE id = ANY($1::int[])', [links])).rowCount, links.length);
      const previewLegacy = async (left = legacy.id, right = reviewed.id) =>
        reviewWorkConsolidation(db, scope, ...(await loadWorkPair(db, scope, left, right)));
      const legacyPreview = await previewLegacy();
      assert.equal(legacyPreview.legacyAdoption.format, 'dvd');
      assert.deepEqual((await previewLegacy(reviewed.id, legacy.id)).legacyAdoption, legacyPreview.legacyAdoption);
      assert.equal((await db.query('SELECT count(*)::int AS n FROM collection_works WHERE media_id=$1', [legacy.id])).rows[0].n, 0);
      await db.query("UPDATE media SET owned_formats=ARRAY['dvd','bluray'] WHERE id=$1", [legacy.id]);
      await assert.rejects(applyWorkConsolidation(db, scope, actorId, legacy.id, reviewed.id, legacyPreview.fingerprint, true), /changed after preview/);
      const ambiguous = await previewLegacy();
      assert.equal(ambiguous.legacyAdoption, null);
      await assert.rejects(applyWorkConsolidation(db, scope, actorId, legacy.id, reviewed.id, ambiguous.fingerprint, true), /distinct physical format/);
      await db.query("UPDATE media SET owned_formats=ARRAY['bluray'] WHERE id=$1", [legacy.id]);
      assert.equal((await previewLegacy()).legacyAdoption, null);
      await db.query("UPDATE media SET owned_formats=ARRAY['dvd'] WHERE id=$1", [legacy.id]);
      const { fingerprint } = await previewLegacy();
      const moved = await applyWorkConsolidation(db, scope, actorId, legacy.id, reviewed.id, fingerprint, true);
      assert.equal(moved.edition_count, 2);
      assert.deepEqual(await applyWorkConsolidation(db, scope, actorId, legacy.id, reviewed.id, fingerprint, true), moved);
      await assert.rejects(applyWorkConsolidation(db, scope, actorId, legacy.id, reviewed.id, fingerprint), /different legacy Edition choice/);
      const { id: newWorkId } = (await db.query('SELECT id FROM collection_works WHERE media_id = $1', [legacy.id])).rows[0];
      await verifyEdition(db, reviewedEdition, newWorkId);
      const editions = await listReviewedEditions(db, { ...scope, mediaId: legacy.id });
      const adopted = editions.find(({ id }) => id === moved.adopted_edition_id);
      assert.equal(adopted.provider, 'legacy_media');
      assert.equal(adopted.provider_item_id, legacy.public_id);
      assert.equal(adopted.format_label, 'DVD');
      assert.deepEqual(adopted.owned_copies, []);
      assert.deepEqual(adopted.identifiers, []);
      assert.equal(adopted.release_date, null);

      const laterCopy = (await db.query(
        `INSERT INTO owned_copies (space_id, library_id, edition_id, source_kind, source_item_key)
         VALUES ($1,$2,$3,'manual-note',$4) RETURNING id`, [scope.spaceId, scope.libraryId, adopted.id, randomUUID()]
      )).rows[0];
      await assert.rejects(undoWorkConsolidation(db, scope, actorId, legacy.id, reviewed.id, moved.id), /has later links/);
      assert.equal((await db.query('SELECT id FROM owned_copies WHERE id=$1', [laterCopy.id])).rowCount, 1);
      await db.query('DELETE FROM owned_copies WHERE id=$1', [laterCopy.id]);
      const undoneLegacy = await undoWorkConsolidation(db, scope, actorId, legacy.id, reviewed.id, moved.id);
      assert.equal(undoneLegacy.undone, true);
      assert.deepEqual(await undoWorkConsolidation(db, scope, actorId, legacy.id, reviewed.id, moved.id), undoneLegacy);
      assert.equal((await db.query('SELECT id FROM collection_editions WHERE id=$1', [adopted.id])).rowCount, 0);
      assert.equal((await db.query('SELECT public_id FROM media WHERE id=$1', [legacy.id])).rows[0].public_id, legacy.public_id);
      await verifyEdition(db, reviewedEdition, reviewedEdition.workId);
      assert.equal((await db.query('SELECT id FROM collection_works WHERE media_id = $1', [legacy.id])).rowCount, 0);
      const flatDvd = await movie('dvd');
      const flatBluRay = await movie('bluray');
      await mergeDuplicateIntoCanonical(db, flatDvd, flatBluRay, null, actorId);
      await revertDuplicateAttachIntoSeparateRow(db, flatDvd, flatBluRay.id, actorId);
      assert.equal((await db.query('SELECT public_id FROM media WHERE id = $1', [flatBluRay.id])).rows[0].public_id, flatBluRay.public_id);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
  console.log('300 DVD and Blu-ray Apply and Undo passed with both editions, copies, identifiers, observations, and the later 4K edition preserved. Legacy DVD adoption, retry, and safe undo passed.');
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  }).finally(() => pool.end());
}

module.exports = { seedReviewedEdition, verifyEdition };
