const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { generateKeyPairSync } = require('node:crypto');
const { mkdtemp, readFile, writeFile, rm, symlink } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { promisify } = require('node:util');
const { publishManifest, verifyManifest } = require('../services/signed-update-manifest');

const run = promisify(execFile);
const cli = join(__dirname, 'release-manifest.js');

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'collectz-manifest-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const key = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { format: 'pem', type: 'spki' },
    privateKeyEncoding: { format: 'pem', type: 'pkcs8' }
  });
  const nextKey = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { format: 'pem', type: 'spki' },
    privateKeyEncoding: { format: 'pem', type: 'pkcs8' }
  });
  const now = Date.now();
  const metadata = {
    channel: 'latest', version: '3.35.2', release_sequence: 2,
    issued_at: new Date(now - 60_000).toISOString(),
    expires_at: new Date(now + 60_000).toISOString(),
    minimum_launcher_version: '1.2.0',
    artifacts: [{ name: 'companion.zip', media_type: 'application/zip' }]
  };
  await writeFile(join(directory, 'companion.zip'), 'artifact fixture');
  const publish = (changes = {}, overlap = false) => {
    const signers = new Map([['old', key.privateKey]]);
    if (overlap) signers.set('new', nextKey.privateKey);
    return publishManifest({ ...metadata, ...changes }, directory, signers);
  };
  const options = {
    directory, now, channel: 'latest', launcherVersion: '1.10.0', state: null,
    trustedKeys: new Map([['old', key.publicKey], ['new', nextKey.publicKey]])
  };
  return { directory, key, metadata, publish, options };
}

test('signed manifest binds artifacts and supports overlapping keys and reordered object fields', async t => {
  const { publish, options } = await fixture(t);
  const manifest = await publish({}, true);
  const accepted = await verifyManifest(manifest, options);
  const reordered = Object.fromEntries(Object.entries(manifest).reverse());
  assert.deepEqual(await verifyManifest(reordered, { ...options, state: accepted }), accepted);
  assert.deepEqual(await verifyManifest(await publish(), { ...options, state: accepted }), accepted);
  await assert.rejects(verifyManifest(await publish(), { ...options, requiredKeyIds: ['new'] }),
    /missing_required_signer/);
  await assert.rejects(verifyManifest(manifest, { ...options, trustedKeys: new Map([['new', options.trustedKeys.get('new')]]) }),
    /untrusted_or_duplicate_signer/);
});

test('rejects tampering, wrong channel, unknown signature, expiry and incompatible launcher', async t => {
  const { publish, options } = await fixture(t);
  const manifest = await publish();
  await assert.rejects(verifyManifest({ ...manifest, version: '3.35.3' }, options), /invalid_signature/);
  await assert.rejects(verifyManifest({ ...manifest, extra: true }, options), /invalid_manifest/);
  await assert.rejects(verifyManifest({ ...manifest, signatures: [] }, options), /invalid_signature_list/);
  await assert.rejects(verifyManifest({
    ...manifest, signatures: [{ ...manifest.signatures[0], algorithm: 'unknown' }]
  }, options), /unsupported_signature/);
  await assert.rejects(verifyManifest({ ...manifest, signatures: [
    manifest.signatures[0], manifest.signatures[0]
  ] }, options), /untrusted_or_duplicate_signer/);
  await assert.rejects(verifyManifest(manifest, { ...options, channel: 'stable' }), /unexpected_channel/);
  await assert.rejects(verifyManifest(manifest, { ...options, launcherVersion: '1.1.9' }), /unsupported_launcher/);
  await assert.rejects(verifyManifest(manifest, { ...options, now: Date.parse(manifest.expires_at) }),
    /manifest_outside_validity_window/);
  await assert.rejects(verifyManifest(manifest, { ...options, now: Date.parse(manifest.issued_at) - 1 }),
    /manifest_outside_validity_window/);
});

test('rejects rollback and sequence reuse, unsafe artifact names and changed bytes', async t => {
  const { directory, publish, options } = await fixture(t);
  const manifest = await publish();
  const state = await verifyManifest(manifest, options);
  for (const changes of [{ release_sequence: 1 }, { release_sequence: 3, version: '3.35.1' }]) {
    await assert.rejects(verifyManifest(await publish(changes), { ...options, state }), /rollback_detected/);
  }
  await assert.rejects(verifyManifest(await publish({ version: '3.35.3' }), { ...options, state }),
    /release_sequence_conflict/);
  await assert.rejects(verifyManifest(manifest, { ...options, state: {} }), /invalid_rollback_state/);
  await assert.rejects(publish({
    artifacts: [{ name: '../companion.zip', media_type: 'application/zip' }]
  }), /invalid_artifact/);
  await symlink('companion.zip', join(directory, 'link.zip'));
  await assert.rejects(publish({
    artifacts: [{ name: 'link.zip', media_type: 'application/zip' }]
  }), { code: 'ELOOP' });
  await writeFile(join(directory, 'companion.zip'), 'changed artifact');
  await assert.rejects(verifyManifest(manifest, options), /artifact_integrity_failed/);
});

test('CLI publishes, reports, initializes state once and preserves state on verification failure', async t => {
  const { directory, key, metadata } = await fixture(t);
  const path = name => join(directory, name);
  await Promise.all([
    writeFile(path('private.pem'), key.privateKey, { mode: 0o600 }),
    writeFile(path('signers.json'), JSON.stringify({ old: path('private.pem') })),
    writeFile(path('trust.json'), JSON.stringify({ keys: { old: key.publicKey }, required_key_ids: ['old'] })),
    writeFile(path('metadata.json'), JSON.stringify(metadata))
  ]);
  const invoke = (...args) => run(process.execPath, [cli, ...args]);
  await writeFile(path('oversized.json'), ' '.repeat(64 * 1024 + 1));
  await assert.rejects(invoke('publish', path('oversized.json'), path('signers.json'), directory),
    error => error.stderr.trim() === 'configuration_too_large');
  const { stdout } = await invoke('publish', path('metadata.json'), path('signers.json'), directory);
  assert.doesNotMatch(stdout, /PRIVATE KEY/);
  await writeFile(path('manifest.json'), stdout);
  const input = [path('manifest.json'), path('trust.json'), directory, 'latest', '1.2.0'];
  const state = path('state.json');
  assert.equal(JSON.parse((await invoke('report', ...input)).stdout).status, 'report_only');
  await assert.rejects(readFile(state), { code: 'ENOENT' });
  await assert.rejects(invoke('verify', ...input, state));
  const results = await Promise.allSettled([
    invoke('initialize', ...input, state), invoke('initialize', ...input, state)
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const previous = await readFile(state, 'utf8');
  assert.equal(JSON.parse((await invoke('verify', ...input, state)).stdout).status, 'accepted');
  await writeFile(path('companion.zip'), 'damaged');
  await assert.rejects(invoke('verify', ...input, state), error => /artifact_integrity_failed/.test(error.stderr));
  assert.equal(await readFile(state, 'utf8'), previous);
});
