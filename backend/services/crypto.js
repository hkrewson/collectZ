'use strict';

const crypto = require('crypto');

const ENVELOPE_FORMAT = 'collectz.encrypted-secret.v1';
const ENVELOPE_ALGORITHM = 'A256GCM';
const MAX_PREVIOUS_KEYS = 8;
const KEY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const deriveKey = (material) => crypto.createHash('sha256').update(String(material)).digest();

function parsePreviousKeys(raw) {
  if (!raw) return {};
  let parsed;
  try { parsed = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (_) {
    throw new Error('INTEGRATION_ENCRYPTION_PREVIOUS_KEYS must be a JSON object');
  }
  if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') {
    throw new Error('INTEGRATION_ENCRYPTION_PREVIOUS_KEYS must be a JSON object');
  }
  return parsed;
}

function requireKeyId(value, label) {
  const normalized = String(value || '').trim();
  if (!KEY_ID_PATTERN.test(normalized)) throw new Error(`${label} is invalid`);
  return normalized;
}

function requireContext(value) {
  const normalized = String(value || '').trim();
  if (!normalized || normalized.length > 512) {
    throw new Error('Encrypted secret context is required and must be at most 512 characters');
  }
  return normalized;
}

function authenticatedMetadata(envelope) {
  return JSON.stringify({
    format: envelope.format,
    algorithm: envelope.algorithm,
    key_id: envelope.key_id,
    created_at: envelope.created_at,
    context: envelope.context
  });
}

function createSecretCrypto(config = {}) {
  const activeMaterial = config.activeKeyMaterial ?? process.env.INTEGRATION_ENCRYPTION_KEY;
  if (!activeMaterial) throw new Error('INTEGRATION_ENCRYPTION_KEY must be set');
  const activeKeyId = requireKeyId(
    config.activeKeyId ?? process.env.INTEGRATION_ENCRYPTION_KEY_ID ?? 'primary',
    'INTEGRATION_ENCRYPTION_KEY_ID'
  );
  const previousMaterials = parsePreviousKeys(config.previousKeys ?? process.env.INTEGRATION_ENCRYPTION_PREVIOUS_KEYS);
  if (Object.keys(previousMaterials).length > MAX_PREVIOUS_KEYS) {
    throw new Error(`INTEGRATION_ENCRYPTION_PREVIOUS_KEYS supports at most ${MAX_PREVIOUS_KEYS} keys`);
  }
  const keys = new Map([[activeKeyId, deriveKey(activeMaterial)]]);
  for (const [rawKeyId, material] of Object.entries(previousMaterials)) {
    const keyId = requireKeyId(rawKeyId, 'Previous integration encryption key id');
    if (!material) throw new Error(`Previous integration encryption key ${keyId} has no material`);
    if (keys.has(keyId)) throw new Error(`Duplicate integration encryption key id: ${keyId}`);
    keys.set(keyId, deriveKey(material));
  }

  function encryptSecret(plaintext, context) {
    if (plaintext === null || plaintext === undefined || plaintext === '') return null;
    if (!String(context || '').trim()) {
      // Transitional fixture compatibility only. Production writers pass an authenticated context.
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', keys.get(activeKeyId), iv);
      const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
      return `${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${encrypted.toString('base64')}`;
    }
    const envelope = {
      format: ENVELOPE_FORMAT,
      algorithm: ENVELOPE_ALGORITHM,
      key_id: activeKeyId,
      iv: '', ciphertext: '', tag: '',
      created_at: new Date().toISOString(),
      context: requireContext(context)
    };
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', keys.get(activeKeyId), iv);
    cipher.setAAD(Buffer.from(authenticatedMetadata(envelope), 'utf8'));
    const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
    envelope.iv = iv.toString('base64url');
    envelope.ciphertext = encrypted.toString('base64url');
    envelope.tag = cipher.getAuthTag().toString('base64url');
    return JSON.stringify(envelope);
  }

  function decryptEnvelope(encryptedText, expectedContext) {
    let envelope;
    try { envelope = JSON.parse(encryptedText); } catch (_) {
      throw Object.assign(new Error('Encrypted envelope is malformed'), { code: 'MALFORMED_ENVELOPE' });
    }
    if (!envelope || envelope.format !== ENVELOPE_FORMAT) {
      throw Object.assign(new Error('Encrypted envelope format is unsupported'), { code: 'UNSUPPORTED_FORMAT' });
    }
    if (envelope.algorithm !== ENVELOPE_ALGORITHM) {
      throw Object.assign(new Error('Encrypted envelope algorithm is unsupported'), { code: 'UNSUPPORTED_ALGORITHM' });
    }
    const context = requireContext(expectedContext);
    if (envelope.context !== context) {
      throw Object.assign(new Error('Encrypted envelope context does not match'), { code: 'CONTEXT_MISMATCH' });
    }
    const key = keys.get(String(envelope.key_id || ''));
    if (!key) throw Object.assign(new Error('Encrypted envelope key is unavailable'), { code: 'UNKNOWN_KEY' });
    if (!envelope.created_at || !envelope.iv || !envelope.tag || envelope.ciphertext === undefined) {
      throw Object.assign(new Error('Encrypted envelope is incomplete'), { code: 'MALFORMED_ENVELOPE' });
    }
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64url'));
      decipher.setAAD(Buffer.from(authenticatedMetadata(envelope), 'utf8'));
      decipher.setAuthTag(Buffer.from(envelope.tag, 'base64url'));
      return {
        value: Buffer.concat([
          decipher.update(Buffer.from(envelope.ciphertext, 'base64url')),
          decipher.final()
        ]).toString('utf8'),
        format: ENVELOPE_FORMAT,
        keyId: envelope.key_id,
        needsRotation: envelope.key_id !== activeKeyId
      };
    } catch (_) {
      throw Object.assign(new Error('Encrypted envelope authentication failed'), { code: 'AUTHENTICATION_FAILED' });
    }
  }

  function decryptLegacy(encryptedText) {
    const parts = String(encryptedText).split(':');
    if (parts.length !== 3 || parts.some((part) => !part)) {
      throw Object.assign(new Error('Legacy encrypted payload format is invalid'), { code: 'MALFORMED_LEGACY_PAYLOAD' });
    }
    const [ivB64, tagB64, dataB64] = parts;
    for (const [keyId, key] of keys.entries()) {
      try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
        decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
        return {
          value: Buffer.concat([
            decipher.update(Buffer.from(dataB64, 'base64')),
            decipher.final()
          ]).toString('utf8'),
          format: 'legacy-aes-256-gcm-tuple', keyId, needsRotation: true
        };
      } catch (_) {
        // Legacy tuples carry no key id, so try only the bounded configured registry.
      }
    }
    throw Object.assign(new Error('Legacy encrypted payload authentication failed'), { code: 'AUTHENTICATION_FAILED' });
  }

  function decryptSecretWithStatus(encryptedText, context = '') {
    if (!encryptedText) return { value: '', error: null, code: null, format: null, keyId: null, needsRotation: false };
    try {
      const result = String(encryptedText).trimStart().startsWith('{')
        ? decryptEnvelope(String(encryptedText), context)
        : decryptLegacy(String(encryptedText));
      return { ...result, error: null, code: null };
    } catch (error) {
      console.warn(`[crypto] Failed to decrypt secret: ${error.code || 'DECRYPT_FAILED'}`);
      return { value: '', error: error.message || 'decryption failed', code: error.code || 'DECRYPT_FAILED', format: null, keyId: null, needsRotation: false };
    }
  }

  const decryptSecret = (encryptedText, context = '') => decryptSecretWithStatus(encryptedText, context).value;

  function rewrapSecret(encryptedText, context) {
    const decrypted = decryptSecretWithStatus(encryptedText, context);
    if (decrypted.error) throw Object.assign(new Error(decrypted.error), { code: decrypted.code });
    const encrypted = encryptSecret(decrypted.value, context);
    const verified = decryptSecretWithStatus(encrypted, context);
    if (verified.error || verified.value !== decrypted.value || verified.needsRotation) {
      throw new Error('Encrypted secret rewrap verification failed');
    }
    return { encrypted, previousFormat: decrypted.format, previousKeyId: decrypted.keyId, keyId: activeKeyId };
  }

  return { activeKeyId, encryptSecret, decryptSecret, decryptSecretWithStatus, rewrapSecret };
}

const appIntegrationSecretContext = (spaceId, provider, credentialKind) =>
  `workspace-integration:${Number(spaceId)}:${String(provider)}:${String(credentialKind)}`;
const providerConnectionSecretContext = (spaceId, connectionId, provider) =>
  `provider-connection:${Number(spaceId)}:${String(connectionId)}:${String(provider)}:credential_payload`;
const eventPersonalIcsSecretContext = (eventId, userId) =>
  `event-personal-ics:${String(eventId)}:${Number(userId)}:feed_url`;
const SMTP_PASSWORD_CONTEXT = 'app-settings:smtp:password';
const defaultCrypto = createSecretCrypto();

function maskSecret(secret) {
  if (!secret) return '';
  const value = String(secret);
  return value.length <= 4 ? '****' : `${'*'.repeat(Math.max(4, value.length - 4))}${value.slice(-4)}`;
}

module.exports = {
  ENVELOPE_FORMAT, ENVELOPE_ALGORITHM, MAX_PREVIOUS_KEYS, SMTP_PASSWORD_CONTEXT,
  createSecretCrypto, appIntegrationSecretContext, providerConnectionSecretContext,
  eventPersonalIcsSecretContext,
  encryptSecret: defaultCrypto.encryptSecret,
  decryptSecret: defaultCrypto.decryptSecret,
  decryptSecretWithStatus: defaultCrypto.decryptSecretWithStatus,
  rewrapSecret: defaultCrypto.rewrapSecret,
  maskSecret
};
