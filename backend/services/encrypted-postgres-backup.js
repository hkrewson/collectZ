const { randomBytes, scrypt, pbkdf2, createCipheriv, createDecipheriv } = require('node:crypto');
const { promisify } = require('node:util');
const { pipeline } = require('node:stream/promises');

const derive = promisify(scrypt);
const derivePortability = promisify(pbkdf2);
const MAGIC = Buffer.from('CZB1');
const TAG_BYTES = 16;
const LIMIT = 32 * 1024 ** 3;
const KDF = Object.freeze({ name: 'scrypt', N: 131072, r: 8, p: 1 });
const PORTABILITY_LIMIT = 64 * 1024 ** 2;
const PORTABILITY_KDF = Object.freeze({ name: 'PBKDF2', hash: 'SHA-256', iterations: 600000 });
const POSTGRES = 'postgresql-custom';
const PORTABILITY = ['portability-json', 'portability-csv'];

function failure(code) {
  return Object.assign(new Error(code), { backupError: true });
}

function metadata(salt, nonce, payload = POSTGRES) {
  return {
    format: 'collectz.encrypted-export.v1',
    payload,
    cipher: 'A256GCM',
    kdf: payload === POSTGRES ? KDF : PORTABILITY_KDF,
    salt,
    nonce
  };
}

function header(fields) {
  const json = Buffer.from(JSON.stringify(fields));
  const length = Buffer.alloc(2);
  length.writeUInt16BE(json.length);
  return Buffer.concat([MAGIC, length, json]);
}

async function keyFor(passphrase, fields) {
  if (!Buffer.isBuffer(passphrase) || passphrase.length < 12 || passphrase.length > 1024) {
    throw failure('invalid_passphrase_length');
  }
  const salt = Buffer.from(fields.salt, 'hex');
  if (fields.payload !== POSTGRES) return derivePortability(passphrase, salt, PORTABILITY_KDF.iterations, 32, 'sha256');
  return derive(passphrase, salt, 32, { ...KDF, maxmem: 192 * 1024 ** 2 });
}

async function* boundedDump(source) {
  const magic = Buffer.from('PGDMP');
  let counted = 0;
  for await (const chunk of source) {
    if (counted + chunk.length > LIMIT) throw failure('archive_too_large');
    const prefixLength = Math.max(0, Math.min(chunk.length, magic.length - counted));
    if (prefixLength && !chunk.subarray(0, prefixLength).equals(magic.subarray(counted, counted + prefixLength))) {
      throw failure('invalid_postgres_dump');
    }
    counted += chunk.length;
    yield chunk;
  }
  if (counted < magic.length) throw failure('invalid_postgres_dump');
}

async function encryptBackup(input, output, passphrase, signal) {
  const fields = metadata(randomBytes(32).toString('hex'), randomBytes(12).toString('hex'));
  const prefix = header(fields);
  const key = await keyFor(passphrase, fields);
  try {
    const cipher = createCipheriv('aes-256-gcm', key, Buffer.from(fields.nonce, 'hex'), { authTagLength: TAG_BYTES });
    cipher.setAAD(prefix);
    await pipeline(input, async function* (source) {
      yield prefix;
      for await (const chunk of boundedDump(source)) yield cipher.update(chunk);
      yield cipher.final();
      yield cipher.getAuthTag();
    }, output, { signal });
  } finally {
    key.fill(0);
  }
}

// Keep one chunk of lookahead so the final authentication tag is never decrypted as ciphertext.
async function* decryptChunks(source, passphrase, allowedPayloads, limit) {
  let buffered = Buffer.alloc(0);
  let decipher;
  let size = 0;
  for await (const chunk of source) {
    buffered = Buffer.concat([buffered, chunk]);
    if (!decipher) {
      if (buffered.length < 6) continue;
      if (!buffered.subarray(0, 4).equals(MAGIC)) throw failure('invalid_archive_header');
      const length = buffered.readUInt16BE(4);
      if (!length || length > 512) throw failure('invalid_archive_header');
      if (buffered.length < 6 + length) continue;
      const prefix = buffered.subarray(0, 6 + length);
      let parsed;
      try {
        parsed = JSON.parse(prefix.subarray(6));
      } catch {
        throw failure('invalid_archive_header');
      }
      if (typeof parsed?.salt !== 'string' || !/^[a-f0-9]{64}$/.test(parsed.salt)
        || typeof parsed.nonce !== 'string' || !/^[a-f0-9]{24}$/.test(parsed.nonce)) {
        throw failure('invalid_archive_header');
      }
      if (!allowedPayloads.includes(parsed.payload)) throw failure('unexpected_archive_payload');
      const fields = metadata(parsed.salt, parsed.nonce, parsed.payload);
      if (!header(fields).equals(prefix)) throw failure('unsupported_archive_header');
      const key = await keyFor(passphrase, fields);
      try {
        decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(fields.nonce, 'hex'), { authTagLength: TAG_BYTES });
      } finally {
        key.fill(0);
      }
      decipher.setAAD(prefix);
      buffered = buffered.subarray(prefix.length);
    }
    if (buffered.length <= TAG_BYTES) continue;
    const ciphertext = buffered.subarray(0, buffered.length - TAG_BYTES);
    size += ciphertext.length;
    if (size > limit) throw failure('archive_too_large');
    yield decipher.update(ciphertext);
    buffered = buffered.subarray(ciphertext.length);
  }
  if (!decipher || buffered.length !== TAG_BYTES) throw failure('invalid_or_truncated_archive');
  decipher.setAuthTag(buffered);
  try {
    yield decipher.final();
  } catch {
    throw failure('archive_authentication_failed');
  }
}

// The sink must be private staging or a discard stream. GCM authenticates only at EOF.
async function authenticateBackup(input, privateSink, passphrase, signal) {
  let prefix = Buffer.alloc(0);
  await pipeline(input, async function* (source) {
    for await (const chunk of decryptChunks(source, passphrase, [POSTGRES], LIMIT)) {
      if (prefix.length < 5) prefix = Buffer.concat([prefix, chunk.subarray(0, 5 - prefix.length)]);
      yield chunk;
    }
  }, privateSink, { signal });
  if (!prefix.equals(Buffer.from('PGDMP'))) throw failure('invalid_postgres_dump');
}

async function authenticatePortabilityExport(input, privateSink, passphrase, signal) {
  await pipeline(input, source => decryptChunks(source, passphrase, PORTABILITY, PORTABILITY_LIMIT),
    privateSink, { signal });
}

module.exports = { encryptBackup, authenticateBackup, authenticatePortabilityExport, failure };
