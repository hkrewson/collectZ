#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const net = require('node:net');
const tls = require('node:tls');
const { parseArgs } = require('node:util');

const profiles = {
  hybrid: { version: 'TLSv1.3', group: 'X25519MLKEM768' },
  classical: { version: 'TLSv1.3', group: 'X25519' },
  tls12: { version: 'TLSv1.2' }
};

function probe({ host, port, serverName, ca }, profileName) {
  const { version, group } = profiles[profileName];
  return new Promise((resolve) => {
    const socket = tls.connect({
      host,
      port,
      servername: net.isIP(serverName) ? undefined : serverName,
      checkServerIdentity: (_, certificate) => tls.checkServerIdentity(serverName, certificate),
      ca,
      rejectUnauthorized: true,
      minVersion: version,
      maxVersion: version,
      ecdhCurve: group
    });
    const deadline = setTimeout(() => socket.destroy(Object.assign(new Error(), { code: 'ETIMEDOUT' })), 15000);
    const finish = (result) => {
      clearTimeout(deadline);
      resolve({ profile: profileName, ...result });
    };
    socket.once('secureConnect', () => {
      const protocol = socket.getProtocol();
      const negotiatedGroup = socket.getEphemeralKeyInfo()?.name ?? null;
      finish({
        verified: socket.authorized && protocol === version && (!group || negotiatedGroup === group),
        protocol,
        group: negotiatedGroup,
        cipher: socket.getCipher().standardName
      });
      socket.destroy();
    });
    socket.once('error', ({ code }) => finish({
      verified: false,
      error: /^[A-Z0-9_]+$/.test(code || '') ? code : 'TLS_ERROR'
    }));
    socket.once('close', () => finish({ verified: false, error: 'TLS_CONNECTION_CLOSED' }));
  });
}

async function main() {
  const { values } = parseArgs({
    options: {
      host: { type: 'string' },
      port: { type: 'string', default: '443' },
      'server-name': { type: 'string' },
      'ca-file': { type: 'string' },
      profile: { type: 'string', multiple: true, default: ['hybrid'] }
    }
  });
  const { host, port: portText, profile: selected } = values;
  const port = Number(portText);
  if (!host || !/^\d+$/.test(portText) || port < 1 || port > 65535
      || selected.some((name) => !Object.hasOwn(profiles, name))) {
    throw new Error('Expected --host HOST with optional --port PORT, --server-name NAME, --ca-file PEM and repeatable --profile hybrid|classical|tls12');
  }
  const serverName = values['server-name'] || host;
  let ca;
  if (values['ca-file']) {
    try {
      ca = fs.readFileSync(values['ca-file']);
    } catch {
      throw new Error('Unable to read the supplied CA file');
    }
  }
  const results = await Promise.all([...new Set(selected)].map((name) => probe({ host, port, serverName, ca }, name)));
  console.log(JSON.stringify({ openssl: process.versions.openssl, results }, null, 2));
  if (results.some(({ verified }) => !verified)) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { probe };
