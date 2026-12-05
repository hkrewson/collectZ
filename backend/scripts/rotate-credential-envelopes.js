'use strict';

const { Pool } = require('pg');
const { rotateCredentialEnvelopes } = require('../services/credentialRotation');

async function main() {
  const apply = process.argv.includes('--apply');
  const connectionString = process.env.DATABASE_MIGRATION_URL;
  if (!connectionString) throw new Error('DATABASE_MIGRATION_URL is required for credential rotation');
  const pool = new Pool({ connectionString, ssl: String(process.env.DATABASE_SSL || '').toLowerCase() === 'true' ? { rejectUnauthorized: false } : false });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const summary = await rotateCredentialEnvelopes(client, { apply });
    if (apply) await client.query('COMMIT');
    else await client.query('ROLLBACK');
    process.stdout.write(`${JSON.stringify(summary)}\n`);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error) => {
  process.stderr.write(`Credential rotation failed: ${error.code || 'ROTATION_FAILED'}\n`);
  process.exitCode = 1;
});
