#!/usr/bin/env node
'use strict';

const crypto = require('crypto');
const pool = require('../db/pool');
const { withAuthorizedScopeTransaction } = require('../db/scopeBroker');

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
    const batch = (await scoped(first, `
      INSERT INTO import_staging_batches
        (space_id,library_id,created_by,source_preset,source_filename,source_byte_size,source_sha256,
         source_headers,field_mapping,row_count,valid_row_count,invalid_row_count)
      VALUES ($1,$2,$3,'collectz','fixture.csv',20,$4,'["title"]','{"title":"title"}',1,1,0)
      RETURNING id`, [first.spaceId, first.libraryId, first.actorId, 'a'.repeat(64)])).rows[0];
    await scoped(first, `
      INSERT INTO import_staging_rows
        (batch_id,space_id,library_id,row_number,source_data,normalized_data,status)
      VALUES ($1,$2,$3,2,'{"title":"Fixture"}','{"title":"Fixture","media_type":"movie"}','valid')`,
    [batch.id, first.spaceId, first.libraryId]);

    assert(Number((await scoped(first, 'SELECT count(*)::int n FROM import_staging_rows WHERE batch_id=$1', [batch.id])).rows[0].n) === 1,
      'Authorized library could not read its staged row');
    assert(Number((await scoped(sibling, 'SELECT count(*)::int n FROM import_staging_batches WHERE id=$1', [batch.id])).rows[0].n) === 0,
      'Sibling workspace read staged batch');
    assert(Number((await pool.query('SELECT count(*)::int n FROM import_staging_batches WHERE id=$1', [batch.id])).rows[0].n) === 0,
      'Unscoped runtime SQL read staged batch');
    await denied('Ownership move', () => scoped(first,
      'UPDATE import_staging_batches SET space_id=$1,library_id=$2 WHERE id=$3',
      [sibling.spaceId, sibling.libraryId, batch.id]));

    await scoped(first, 'DELETE FROM import_staging_rows WHERE batch_id=$1', [batch.id]);
    await scoped(first, `UPDATE import_staging_batches SET status='cancelled',cancelled_at=CURRENT_TIMESTAMP WHERE id=$1`, [batch.id]);
    const retained = await scoped(first, `SELECT status,(SELECT count(*) FROM import_staging_rows r WHERE r.batch_id=b.id)::int rows FROM import_staging_batches b WHERE id=$1`, [batch.id]);
    assert(retained.rows[0]?.status === 'cancelled' && Number(retained.rows[0]?.rows) === 0,
      'Cancellation did not preserve batch history while removing staged rows');
    console.log(JSON.stringify({ status: 'passed', checks: ['exact-library visibility', 'sibling-workspace denial', 'unscoped denial', 'immutable ownership', 'cancel cleanup with retained history'] }));
  } finally {
    for (const scope of created) {
      await scoped(scope, 'DELETE FROM import_staging_batches').catch(() => {});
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
