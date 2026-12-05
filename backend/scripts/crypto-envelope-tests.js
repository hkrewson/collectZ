'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
process.env.INTEGRATION_ENCRYPTION_KEY ||= require('crypto').randomBytes(32).toString('hex');
const { createSecretCrypto, ENVELOPE_FORMAT } = require('../services/crypto');

const context = 'workspace-integration:7:tmdb:api_key';

test('writes and reads the authenticated v1 envelope', () => {
  const secrets = createSecretCrypto({ activeKeyMaterial: 'active-test-material', activeKeyId: 'active-1' });
  const encrypted = secrets.encryptSecret('private-value', context);
  const parsed = JSON.parse(encrypted);
  assert.equal(parsed.format, ENVELOPE_FORMAT);
  assert.equal(parsed.algorithm, 'A256GCM');
  assert.equal(parsed.key_id, 'active-1');
  assert.equal(parsed.context, context);
  assert.equal(secrets.decryptSecretWithStatus(encrypted, context).value, 'private-value');
});

test('rejects context mismatch and authenticated metadata tampering', () => {
  const secrets = createSecretCrypto({ activeKeyMaterial: 'active-test-material', activeKeyId: 'active-1' });
  const encrypted = secrets.encryptSecret('private-value', context);
  assert.equal(secrets.decryptSecretWithStatus(encrypted, `${context}:other`).code, 'CONTEXT_MISMATCH');
  const parsed = JSON.parse(encrypted);
  parsed.created_at = new Date(Date.now() + 1000).toISOString();
  assert.equal(secrets.decryptSecretWithStatus(JSON.stringify(parsed), context).code, 'AUTHENTICATION_FAILED');
});

test('fails closed for unknown keys and unsupported algorithms', () => {
  const old = createSecretCrypto({ activeKeyMaterial: 'old-test-material', activeKeyId: 'old-1' });
  const encrypted = old.encryptSecret('private-value', context);
  const current = createSecretCrypto({ activeKeyMaterial: 'new-test-material', activeKeyId: 'new-1' });
  assert.equal(current.decryptSecretWithStatus(encrypted, context).code, 'UNKNOWN_KEY');
  const parsed = JSON.parse(encrypted);
  parsed.algorithm = 'unsupported';
  assert.equal(current.decryptSecretWithStatus(JSON.stringify(parsed), context).code, 'UNSUPPORTED_ALGORITHM');
});

test('reads legacy tuples and rewraps them under the active key', () => {
  const old = createSecretCrypto({ activeKeyMaterial: 'old-test-material', activeKeyId: 'old-1' });
  const legacy = old.encryptSecret('private-value');
  const current = createSecretCrypto({
    activeKeyMaterial: 'new-test-material', activeKeyId: 'new-1',
    previousKeys: { 'old-1': 'old-test-material' }
  });
  const legacyRead = current.decryptSecretWithStatus(legacy, context);
  assert.equal(legacyRead.value, 'private-value');
  assert.equal(legacyRead.needsRotation, true);
  const wrapped = current.rewrapSecret(legacy, context);
  const readback = current.decryptSecretWithStatus(wrapped.encrypted, context);
  assert.equal(readback.value, 'private-value');
  assert.equal(readback.keyId, 'new-1');
  assert.equal(readback.needsRotation, false);
});

test('reads a prior envelope only while its key remains registered', () => {
  const old = createSecretCrypto({ activeKeyMaterial: 'old-test-material', activeKeyId: 'old-1' });
  const encrypted = old.encryptSecret('private-value', context);
  const current = createSecretCrypto({
    activeKeyMaterial: 'new-test-material', activeKeyId: 'new-1',
    previousKeys: { 'old-1': 'old-test-material' }
  });
  const status = current.decryptSecretWithStatus(encrypted, context);
  assert.equal(status.value, 'private-value');
  assert.equal(status.needsRotation, true);
});

test('previous key registry is explicitly bounded', () => {
  const previousKeys = Object.fromEntries(
    Array.from({ length: 9 }, (_, index) => [`old-${index + 1}`, `old-material-${index + 1}`])
  );
  assert.throws(
    () => createSecretCrypto({ activeKeyMaterial: 'active-test-material', activeKeyId: 'active', previousKeys }),
    /supports at most 8 keys/
  );
});
