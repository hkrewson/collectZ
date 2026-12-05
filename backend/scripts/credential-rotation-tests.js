'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
process.env.INTEGRATION_ENCRYPTION_KEY ||= require('crypto').randomBytes(32).toString('hex');
const { encryptSecret, decryptSecretWithStatus, appIntegrationSecretContext } = require('../services/crypto');
const { rotateCredentialEnvelopes } = require('../services/credentialRotation');

function fakeClient({ encrypted }) {
  const state = { encrypted, updates: [], lifecycle: [] };
  return {
    state,
    async query(sql, params = []) {
      if (sql.includes('SELECT * FROM app_integrations')) {
        return { rows: [{ id: 1, space_id: 7, tmdb_api_key_encrypted: state.encrypted }] };
      }
      if (sql.includes('UPDATE app_integrations SET tmdb_api_key_encrypted')) {
        state.encrypted = params[1];
        state.updates.push('tmdb');
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('FROM provider_connections c')) return { rows: [] };
      if (sql.includes('FROM app_settings')) return { rows: [] };
      if (sql.includes('FROM event_personal_ics_sources')) return { rows: [] };
      if (sql.includes('INSERT INTO integration_credential_lifecycle_events')) {
        state.lifecycle.push(params[5]);
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected rotation query: ${sql.replace(/\s+/g, ' ').trim()}`);
    }
  };
}

test('rotation dry run reports a legacy credential without changing it', async () => {
  const legacy = encryptSecret('fixture-secret');
  const client = fakeClient({ encrypted: legacy });
  const summary = await rotateCredentialEnvelopes(client, { apply: false });
  assert.equal(summary.rotationRequired, 1);
  assert.equal(summary.rotated, 0);
  assert.equal(client.state.encrypted, legacy);
  assert.deepEqual(client.state.updates, []);
});

test('rotation apply rewraps, verifies, and records lifecycle evidence', async () => {
  const client = fakeClient({ encrypted: encryptSecret('fixture-secret') });
  const summary = await rotateCredentialEnvelopes(client, { apply: true });
  assert.equal(summary.rotated, 1);
  assert.deepEqual(client.state.updates, ['tmdb']);
  assert.deepEqual(client.state.lifecycle, ['rotated']);
  const readback = decryptSecretWithStatus(
    client.state.encrypted,
    appIntegrationSecretContext(7, 'tmdb', 'api_key')
  );
  assert.equal(readback.value, 'fixture-secret');
  assert.equal(readback.needsRotation, false);
});

test('rotation apply fails closed for malformed ciphertext', async () => {
  const client = fakeClient({ encrypted: 'not-an-encrypted-payload' });
  await assert.rejects(
    () => rotateCredentialEnvelopes(client, { apply: true }),
    (error) => error.code === 'MALFORMED_LEGACY_PAYLOAD'
  );
  assert.deepEqual(client.state.updates, []);
  assert.deepEqual(client.state.lifecycle, []);
});
