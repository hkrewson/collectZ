'use strict';

const assert = require('node:assert/strict');
const { X509Certificate } = require('node:crypto');
const fs = require('node:fs');
const tls = require('node:tls');
const { test } = require('node:test');
const { probe } = require('./probe-tls-transport');

// OpenSSL writes the short-lived fixture's key and certificate to the same pipe.
const fixture = fs.readFileSync(0);
const ca = new X509Certificate(fixture).toString();

async function withServer(options, run) {
  const server = tls.createServer({ cert: fixture, key: fixture, ...options }, (socket) => socket.end());
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    await run({
      host: '127.0.0.1',
      port: server.address().port,
      serverName: 'tls-fixture.example',
      ca
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('verifies exact hybrid and classical TLS 1.3 groups with a trusted certificate', async () => {
  await withServer({ minVersion: 'TLSv1.3' }, async (target) => {
    const hybrid = await probe(target, 'hybrid');
    const classical = await probe(target, 'classical');
    assert.equal(hybrid.verified, true);
    assert.equal(hybrid.group, 'X25519MLKEM768');
    assert.equal(classical.verified, true);
    assert.equal(classical.group, 'X25519');
  });
});

test('rejects mismatched and untrusted origin certificates', async () => {
  await withServer({}, async (target) => {
    const mismatch = await probe({ ...target, serverName: 'wrong.example' }, 'hybrid');
    assert.equal(mismatch.verified, false);
    assert.equal(mismatch.error, 'ERR_TLS_CERT_ALTNAME_INVALID');
    const untrusted = await probe({ ...target, ca: undefined }, 'hybrid');
    assert.equal(untrusted.verified, false);
    assert.equal(untrusted.error, 'DEPTH_ZERO_SELF_SIGNED_CERT');
  });
});

test('hybrid profile rejects a classical-only peer without retrying with X25519', async () => {
  await withServer({ minVersion: 'TLSv1.3', ecdhCurve: 'X25519' }, async (target) => {
    assert.equal((await probe(target, 'hybrid')).verified, false);
    assert.equal((await probe(target, 'classical')).verified, true);
  });
});

test('TLS 1.3 profiles reject a TLS 1.2-only peer', async () => {
  await withServer({ maxVersion: 'TLSv1.2' }, async (target) => {
    assert.equal((await probe(target, 'hybrid')).verified, false);
    assert.equal((await probe(target, 'classical')).verified, false);
    assert.equal((await probe(target, 'tls12')).verified, true);
  });
});
