#!/usr/bin/env node
'use strict';

const crypto = require('crypto');
const pool = require('../db/pool');
const { withAuthorizedScopeTransaction } = require('../db/scopeBroker');
const { buildStagedMatchSnapshot } = require('../services/importStagingReview');

function assert(value, message) { if (!value) throw new Error(message); }
async function scoped(scope, text, params = []) {
  return withAuthorizedScopeTransaction(pool, scope, scope.actorId, (client) => client.query(text, params));
}
async function denied(label, work) {
  try { await work(); } catch (error) {
    if (['42501', '23503'].includes(String(error.code || ''))) return;
    throw new Error(`${label} returned unexpected database code`);
  }
  throw new Error(`${label} unexpectedly succeeded`);
}
async function fixture(index, suffix, created) {
  const actorId = Number((await pool.query(
    `INSERT INTO users (email,password,name,role,email_verified) VALUES ($1,$2,$3,'user',true) RETURNING id`,
    [`import-staging-${index}-${suffix}@example.invalid`, crypto.randomBytes(48).toString('hex'), `Import staging ${index}`]
  )).rows[0].id);
  const spaceId = Number((await pool.query(
    `INSERT INTO spaces (name,slug,created_by,is_personal) VALUES ($1,$2,$3,false) RETURNING id`,
    [`Import staging ${index}`, `import-staging-${index}-${suffix}`, actorId]
  )).rows[0].id);
  await pool.query(`INSERT INTO space_memberships (space_id,user_id,role,created_by) VALUES ($1,$2,'owner',$2)`, [spaceId, actorId]);
  const libraryId = Number((await pool.query(
    `INSERT INTO libraries (space_id,name,created_by) VALUES ($1,$2,$3) RETURNING id`,
    [spaceId, `Import staging library ${index}`, actorId]
  )).rows[0].id);
  await pool.query(`INSERT INTO library_memberships (user_id,library_id,role) VALUES ($1,$2,'owner')`, [actorId, libraryId]);
  created.push({ actorId, spaceId, libraryId });
  return { actorId, spaceId, libraryId };
}

async function main() {
  const created = [];
  const suffix = crypto.randomBytes(8).toString('hex');
  try {
    const first = await fixture(1, suffix, created);
    const sibling = await fixture(2, suffix, created);
    const target = (await scoped(first, `INSERT INTO media
      (title,year,media_type,format,space_id,library_id,added_by)
      VALUES ('Fixture',2024,'movie','Blu-ray',$1,$2,$3) RETURNING id`,
    [first.spaceId, first.libraryId, first.actorId])).rows[0];
    const canonicalCountBeforeReview = Number((await scoped(first, 'SELECT count(*)::int n FROM media')).rows[0].n);
    const batch = (await scoped(first, `
      INSERT INTO import_staging_batches
        (space_id,library_id,created_by,source_preset,source_filename,source_byte_size,source_sha256,
         source_headers,field_mapping,row_count,valid_row_count,invalid_row_count)
      VALUES ($1,$2,$3,'collectz','fixture.csv',20,$4,'["title"]','{"title":"title"}',1,1,0)
      RETURNING id`, [first.spaceId, first.libraryId, first.actorId, 'a'.repeat(64)])).rows[0];
    const stagedRow = (await scoped(first, `
      INSERT INTO import_staging_rows
        (batch_id,space_id,library_id,row_number,source_data,normalized_data,status,included)
      VALUES ($1,$2,$3,2,'{"title":"Fixture"}','{"title":"Fixture","media_type":"movie"}','valid',true)
      RETURNING id`,
    [batch.id, first.spaceId, first.libraryId])).rows[0];

    assert(Number((await scoped(first, 'SELECT count(*)::int n FROM import_staging_rows WHERE batch_id=$1', [batch.id])).rows[0].n) === 1,
      'Authorized library could not read its staged row');
    assert(Number((await scoped(sibling, 'SELECT count(*)::int n FROM import_staging_batches WHERE id=$1', [batch.id])).rows[0].n) === 0,
      'Sibling workspace read staged batch');
    assert(Number((await pool.query('SELECT count(*)::int n FROM import_staging_batches WHERE id=$1', [batch.id])).rows[0].n) === 0,
      'Unscoped runtime SQL read staged batch');
    await denied('Ownership move', () => scoped(first,
      'UPDATE import_staging_batches SET space_id=$1,library_id=$2 WHERE id=$3',
      [sibling.spaceId, sibling.libraryId, batch.id]));
    await scoped(first, `UPDATE import_staging_rows
      SET included=false,row_revision=row_revision+1,selected_candidate_key='create:new',reviewed_by=$2,reviewed_at=CURRENT_TIMESTAMP
      WHERE id=$1`, [stagedRow.id, first.actorId]);
    const reviewed = await scoped(first, 'SELECT included,row_revision,selected_candidate_key FROM import_staging_rows WHERE id=$1', [stagedRow.id]);
    assert(reviewed.rows[0]?.included === false && Number(reviewed.rows[0]?.row_revision) === 2
      && reviewed.rows[0]?.selected_candidate_key === 'create:new', 'Authorized staged review state was not retained');
    const siblingWrite = await scoped(sibling,
      'UPDATE import_staging_rows SET included=true WHERE id=$1', [stagedRow.id]);
    assert(siblingWrite.rowCount === 0, 'Sibling staged review write reached another library row');
    const initialMatch = await withAuthorizedScopeTransaction(pool, first, first.actorId, (client) =>
      buildStagedMatchSnapshot(client, first, { title: 'Fixture', media_type: 'movie', year: 2024, identifiers: {} }));
    assert(initialMatch.candidates.length === 1 && initialMatch.candidates[0].mediaId === Number(target.id),
      'Scoped compatibility candidate was not found');
    await scoped(first, `UPDATE media SET title='Fixture target changed' WHERE id=$1`, [target.id]);
    const changedMatch = await withAuthorizedScopeTransaction(pool, first, first.actorId, (client) =>
      buildStagedMatchSnapshot(client, first, { title: 'Fixture', media_type: 'movie', year: 2024, identifiers: {} }));
    assert(initialMatch.planHash !== changedMatch.planHash && changedMatch.candidates.length === 0,
      'Relevant target change did not stale the staged match fingerprint');
    assert(Number((await scoped(first, 'SELECT count(*)::int n FROM media', [])).rows[0].n) === canonicalCountBeforeReview,
      'Staged review created an unexpected canonical record');

    const applyRun = (await scoped(first, `
      INSERT INTO import_staging_apply_runs
        (batch_id,space_id,library_id,actor_user_id,idempotency_key,request_hash,mapping_revision,selected_count)
      VALUES ($1,$2,$3,$4,$5,$6,1,1)
      RETURNING id`, [batch.id, first.spaceId, first.libraryId, first.actorId, crypto.randomUUID(), 'b'.repeat(64)])).rows[0];
    await scoped(first, `UPDATE import_staging_rows
      SET included=true,apply_status='applied',apply_attempt_count=1,applied_media_id=$2,
          applied_by=$3,applied_at=CURRENT_TIMESTAMP
      WHERE id=$1`, [stagedRow.id, target.id, first.actorId]);
    await scoped(first, `INSERT INTO import_staging_apply_outcomes
      (run_id,batch_id,row_id,space_id,library_id,row_number,selected_candidate_key,
       planned_action,outcome,media_id,review_snapshot_hash)
      VALUES ($1,$2,$3,$4,$5,2,'media:fixture','link_media','linked',$6,$7)`,
    [applyRun.id, batch.id, stagedRow.id, first.spaceId, first.libraryId, target.id, initialMatch.planHash]);
    await scoped(first, `UPDATE import_staging_apply_runs
      SET status='completed',linked_count=1,completed_at=CURRENT_TIMESTAMP WHERE id=$1`, [applyRun.id]);
    await scoped(first, `UPDATE import_staging_batches
      SET applied_row_count=1,last_applied_at=CURRENT_TIMESTAMP WHERE id=$1`, [batch.id]);
    assert(Number((await scoped(first, 'SELECT count(*)::int n FROM import_staging_apply_outcomes WHERE run_id=$1', [applyRun.id])).rows[0].n) === 1,
      'Authorized library could not read its Apply outcome');
    assert(Number((await scoped(sibling, 'SELECT count(*)::int n FROM import_staging_apply_runs WHERE id=$1', [applyRun.id])).rows[0].n) === 0,
      'Sibling workspace read an Apply run');
    assert(Number((await pool.query('SELECT count(*)::int n FROM import_staging_apply_outcomes WHERE run_id=$1', [applyRun.id])).rows[0].n) === 0,
      'Unscoped runtime SQL read an Apply outcome');
    await denied('Apply ownership move', () => scoped(first,
      'UPDATE import_staging_apply_runs SET space_id=$1,library_id=$2 WHERE id=$3',
      [sibling.spaceId, sibling.libraryId, applyRun.id]));
    await scoped(first, 'DELETE FROM media WHERE id=$1', [target.id]);
    const deletedTargetHistory = await scoped(first, `SELECT r.applied_media_id,o.media_id
      FROM import_staging_rows r JOIN import_staging_apply_outcomes o ON o.row_id=r.id
      WHERE r.id=$1`, [stagedRow.id]);
    assert(deletedTargetHistory.rows[0]?.applied_media_id === null && deletedTargetHistory.rows[0]?.media_id === null,
      'Canonical deletion did not preserve Apply history with cleared record references');

    await scoped(first, 'DELETE FROM import_staging_rows WHERE batch_id=$1', [batch.id]);
    await scoped(first, `UPDATE import_staging_batches SET status='cancelled',cancelled_at=CURRENT_TIMESTAMP WHERE id=$1`, [batch.id]);
    const retained = await scoped(first, `SELECT status,(SELECT count(*) FROM import_staging_rows r WHERE r.batch_id=b.id)::int rows FROM import_staging_batches b WHERE id=$1`, [batch.id]);
    assert(retained.rows[0]?.status === 'cancelled' && Number(retained.rows[0]?.rows) === 0,
      'Cancellation did not preserve batch history while removing staged rows');
    const retainedApply = await scoped(first, `SELECT r.status,o.row_id,o.media_id
      FROM import_staging_apply_runs r JOIN import_staging_apply_outcomes o ON o.run_id=r.id
      WHERE r.id=$1`, [applyRun.id]);
    assert(retainedApply.rows[0]?.status === 'completed' && retainedApply.rows[0]?.row_id === null
      && retainedApply.rows[0]?.media_id === null,
    'Cancellation did not preserve sanitized Apply history independently of staging rows');
    console.log(JSON.stringify({ status: 'passed', checks: ['exact-library visibility', 'sibling-workspace denial', 'unscoped denial', 'immutable ownership', 'review state retention', 'sibling review write denial', 'explainable compatibility candidate', 'stale target fingerprint', 'no canonical review mutation', 'apply history visibility', 'apply sibling denial', 'apply unscoped denial', 'apply immutable ownership', 'deleted target history retention', 'cancel cleanup with retained history', 'cancelled row history retention'] }));
  } finally {
    for (const scope of created) {
      await scoped(scope, 'DELETE FROM import_staging_batches').catch(() => {});
      await scoped(scope, 'DELETE FROM media').catch(() => {});
      await pool.query('DELETE FROM library_memberships WHERE library_id=$1', [scope.libraryId]).catch(() => {});
      await pool.query('DELETE FROM libraries WHERE id=$1', [scope.libraryId]).catch(() => {});
      await pool.query('DELETE FROM space_memberships WHERE space_id=$1', [scope.spaceId]).catch(() => {});
      await pool.query('DELETE FROM spaces WHERE id=$1', [scope.spaceId]).catch(() => {});
      await pool.query('DELETE FROM users WHERE id=$1', [scope.actorId]).catch(() => {});
    }
    await pool.end().catch(() => {});
  }
}

main().catch((error) => { console.error(`Import staging RLS smoke failed: ${error.message}`); process.exitCode = 1; });
