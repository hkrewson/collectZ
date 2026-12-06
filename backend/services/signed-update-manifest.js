const { createHash, createPrivateKey, createPublicKey, sign, verify } = require('node:crypto');
const { constants } = require('node:fs');
const { open } = require('node:fs/promises');
const { join } = require('node:path');

const FORMAT = 'collectz.signed-update-manifest.v1';
const ALGORITHM = 'Ed25519';
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const VERSION = /^(0|[1-9]\d{0,9})\.(0|[1-9]\d{0,9})\.(0|[1-9]\d{0,9})$/;
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_KEYS = 8;

function requireValid(condition, code) {
  if (!condition) throw Object.assign(new Error(code), { manifestError: true });
}

function matches(value, pattern) {
  return typeof value === 'string' && pattern.test(value);
}

function exact(object, fields) {
  return object !== null && typeof object === 'object' && !Array.isArray(object)
    && Object.keys(object).length === fields.length
    && fields.every(field => Object.hasOwn(object, field));
}

function timestamp(value) {
  const time = Date.parse(value);
  requireValid(typeof value === 'string' && Number.isFinite(time)
    && new Date(time).toISOString() === value, 'invalid_timestamp');
  return time;
}

function versionOrder(left, right) {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function payloadBytes(payload) {
  requireValid(exact(payload, [
    'format', 'product', 'channel', 'version', 'release_sequence', 'issued_at',
    'expires_at', 'minimum_launcher_version', 'artifacts'
  ]) && payload.format === FORMAT && payload.product === 'collectz'
    && matches(payload.channel, TOKEN) && matches(payload.version, VERSION)
    && matches(payload.minimum_launcher_version, VERSION)
    && Number.isSafeInteger(payload.release_sequence) && payload.release_sequence > 0,
  'invalid_manifest');
  requireValid(timestamp(payload.issued_at) < timestamp(payload.expires_at), 'invalid_validity_window');
  requireValid(Array.isArray(payload.artifacts) && payload.artifacts.length > 0
    && payload.artifacts.length <= 64, 'invalid_artifact_list');
  const names = new Set();
  for (const artifact of payload.artifacts) {
    requireValid(exact(artifact, ['name', 'media_type', 'size', 'digest'])
      && matches(artifact.name, TOKEN)
      && matches(artifact.media_type, /^[a-z0-9][a-z0-9.+-]{0,63}\/[a-z0-9][a-z0-9.+-]{0,63}$/)
      && Number.isSafeInteger(artifact.size) && artifact.size >= 0
      && exact(artifact.digest, ['algorithm', 'value'])
      && artifact.digest.algorithm === 'sha256' && matches(artifact.digest.value, SHA256)
      && !names.has(artifact.name.toLowerCase()), 'invalid_artifact');
    names.add(artifact.name.toLowerCase());
  }
  return Buffer.from(canonicalJson(payload), 'utf8');
}

function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort()
      .map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

async function artifactFacts(directory, name) {
  const file = await open(join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const hash = createHash('sha256');
  let size = 0;
  try {
    requireValid((await file.stat()).isFile(), 'invalid_artifact_file');
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      size += chunk.length;
      hash.update(chunk);
    }
  } finally {
    await file.close();
  }
  return { size, digest: { algorithm: 'sha256', value: hash.digest('hex') } };
}

async function publishManifest(metadata, directory, signingKeys) {
  requireValid(exact(metadata, [
    'channel', 'version', 'release_sequence', 'issued_at', 'expires_at',
    'minimum_launcher_version', 'artifacts'
  ]), 'invalid_metadata');
  requireValid(Array.isArray(metadata.artifacts) && metadata.artifacts.length > 0
    && metadata.artifacts.length <= 64, 'invalid_artifact_list');
  requireValid(signingKeys instanceof Map && signingKeys.size > 0
    && signingKeys.size <= MAX_KEYS, 'invalid_signing_keys');
  const artifacts = [];
  for (const artifact of metadata.artifacts) {
    requireValid(exact(artifact, ['name', 'media_type']) && matches(artifact.name, TOKEN), 'invalid_artifact');
    artifacts.push({ ...artifact, ...await artifactFacts(directory, artifact.name) });
  }
  const payload = { ...metadata, format: FORMAT, product: 'collectz', artifacts };
  const bytes = payloadBytes(payload);
  const signatures = [];
  for (const [keyId, material] of signingKeys) {
    const key = createPrivateKey(material);
    requireValid(matches(keyId, TOKEN) && key.asymmetricKeyType === 'ed25519', 'invalid_signing_key');
    signatures.push({
      algorithm: ALGORITHM, key_id: keyId, value: sign(null, bytes, key).toString('base64url')
    });
  }
  return { ...payload, signatures };
}

async function verifyManifest(manifest, {
  directory, channel, launcherVersion, trustedKeys, requiredKeyIds = [], state, now
}) {
  requireValid(manifest !== null && typeof manifest === 'object' && !Array.isArray(manifest), 'invalid_manifest');
  const { signatures, ...payload } = manifest;
  const bytes = payloadBytes(payload);
  requireValid(payload.channel === channel, 'unexpected_channel');
  requireValid(matches(launcherVersion, VERSION)
    && versionOrder(launcherVersion, payload.minimum_launcher_version) >= 0, 'unsupported_launcher');
  const currentTime = now ?? Date.now();
  const expiry = timestamp(payload.expires_at);
  requireValid(Number.isFinite(currentTime) && currentTime >= timestamp(payload.issued_at)
    && currentTime < expiry, 'manifest_outside_validity_window');
  requireValid(trustedKeys instanceof Map && trustedKeys.size > 0 && trustedKeys.size <= MAX_KEYS, 'invalid_trust_store');
  requireValid(Array.isArray(requiredKeyIds) && requiredKeyIds.length <= MAX_KEYS
    && requiredKeyIds.every(id => trustedKeys.has(id))
    && new Set(requiredKeyIds).size === requiredKeyIds.length, 'invalid_required_signers');
  requireValid(Array.isArray(signatures) && signatures.length > 0
    && signatures.length <= MAX_KEYS, 'invalid_signature_list');
  const signerIds = new Set();
  for (const entry of signatures) {
    requireValid(exact(entry, ['algorithm', 'key_id', 'value']) && entry.algorithm === ALGORITHM,
      'unsupported_signature');
    requireValid(matches(entry.key_id, TOKEN) && trustedKeys.has(entry.key_id)
      && !signerIds.has(entry.key_id), 'untrusted_or_duplicate_signer');
    requireValid(matches(entry.value, /^[A-Za-z0-9_-]{86}$/), 'invalid_signature');
    const signature = Buffer.from(entry.value, 'base64url');
    const key = createPublicKey(trustedKeys.get(entry.key_id));
    requireValid(signature.toString('base64url') === entry.value && key.asymmetricKeyType === 'ed25519'
      && verify(null, bytes, key, signature), 'invalid_signature');
    signerIds.add(entry.key_id);
  }
  requireValid(requiredKeyIds.every(id => signerIds.has(id)), 'missing_required_signer');

  const next = {
    product: payload.product, channel, version: payload.version, release_sequence: payload.release_sequence,
    payload_sha256: createHash('sha256').update(bytes).digest('hex')
  };
  if (state !== null) {
    requireValid(exact(state, Object.keys(next)) && state.product === next.product && state.channel === channel
      && matches(state.version, VERSION) && matches(state.payload_sha256, SHA256)
      && Number.isSafeInteger(state.release_sequence) && state.release_sequence > 0, 'invalid_rollback_state');
    requireValid(next.release_sequence >= state.release_sequence
      && versionOrder(next.version, state.version) >= 0, 'rollback_detected');
    requireValid(next.release_sequence !== state.release_sequence
      || next.payload_sha256 === state.payload_sha256, 'release_sequence_conflict');
  }

  for (const artifact of payload.artifacts) {
    const actual = await artifactFacts(directory, artifact.name);
    requireValid(actual.size === artifact.size && actual.digest.value === artifact.digest.value,
      'artifact_integrity_failed');
  }
  requireValid((now ?? Date.now()) < expiry, 'manifest_outside_validity_window');
  return next;
}

module.exports = { publishManifest, verifyManifest };
