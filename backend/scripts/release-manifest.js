const { constants } = require('node:fs');
const { open, readFile, rename, mkdir, rmdir, unlink } = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { dirname, join } = require('node:path');
const { publishManifest, verifyManifest } = require('../services/signed-update-manifest');

const MAX_JSON = 64 * 1024;

function fail(code) {
  throw Object.assign(new Error(code), { manifestError: true });
}

async function readJson(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) fail('invalid_configuration_file');
    const buffer = Buffer.alloc(MAX_JSON + 1);
    let length = 0;
    while (length <= MAX_JSON) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
      if (!bytesRead) return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length)));
      length += bytesRead;
    }
    fail('configuration_too_large');
  } finally {
    await file.close();
  }
}

async function keys(entries, privateKeys) {
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) fail('invalid_key_file');
  const ids = Object.keys(entries);
  if (!ids.length || ids.length > 8) fail('invalid_key_file');
  const header = privateKeys ? '-----BEGIN PRIVATE KEY-----' : '-----BEGIN PUBLIC KEY-----';
  const result = new Map();
  for (const id of ids) {
    if (typeof entries[id] !== 'string') fail('invalid_key_file');
    const key = privateKeys ? await readFile(entries[id], 'utf8') : entries[id];
    if (!key.startsWith(header)) fail('invalid_key_encoding');
    result.set(id, key);
  }
  return result;
}

async function saveState(path, state) {
  const temporary = join(dirname(path), '.release-state-' + randomUUID());
  const file = await open(temporary, 'wx', 0o600);
  try {
    try {
      await file.writeFile(JSON.stringify(state) + '\n');
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
    const directory = await open(dirname(path), 'r');
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } finally {
    await unlink(temporary).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}

async function check({ mode, manifestPath, keyPath, directory, channel, launcherVersion, statePath }) {
  const manifest = await readJson(manifestPath);
  const trust = await readJson(keyPath);
  if (!trust || Object.keys(trust).length !== 2 || !Object.hasOwn(trust, 'keys')
    || !Object.hasOwn(trust, 'required_key_ids')) fail('invalid_trust_store');
  const trustedKeys = await keys(trust.keys, false);
  const lock = statePath && statePath + '.lock';
  if (lock) await mkdir(lock, { mode: 0o700 });
  try {
    let state = null;
    if (lock) {
      try {
        state = await readJson(statePath);
        if (mode === 'initialize' || state === null) fail('invalid_initialization_or_state');
      } catch (error) {
        if (error.code !== 'ENOENT' || mode !== 'initialize') throw error;
      }
    }
    const next = await verifyManifest(manifest, {
      directory, channel, launcherVersion, trustedKeys, state, requiredKeyIds: trust.required_key_ids
    });
    if (lock) await saveState(statePath, next);
    return {
      status: lock ? 'accepted' : 'report_only', channel, version: next.version,
      release_sequence: next.release_sequence, payload_sha256: next.payload_sha256,
      artifact_count: manifest.artifacts.length, signature_count: manifest.signatures.length
    };
  } finally {
    if (lock) await rmdir(lock);
  }
}

async function main(args) {
  const [mode, manifestPath, keyPath, directory, channel, launcherVersion, statePath] = args;
  if (mode === 'publish' && args.length === 4) {
    const manifest = await publishManifest(await readJson(manifestPath), directory, await keys(await readJson(keyPath), true));
    console.log(JSON.stringify(manifest, null, 2));
    return;
  }
  if ((mode === 'report' && args.length === 6)
    || (['verify', 'initialize'].includes(mode) && args.length === 7)) {
    console.log(JSON.stringify(await check({ mode, manifestPath, keyPath, directory, channel, launcherVersion, statePath })));
    return;
  }
  fail('usage_see_docs_security_release_manifest');
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.manifestError ? error.message : 'release_manifest_io_or_encoding_error');
  process.exitCode = 1;
});
