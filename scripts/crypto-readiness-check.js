#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const tls = require('tls');

const repoRoot = path.resolve(__dirname, '..');
const inventoryPath = path.join(repoRoot, 'docs/security/cryptographic-inventory-v1.json');
const edgeEvidencePath = path.join(repoRoot, 'docs/security/production-edge-evidence-2026-12-04.json');
const contractsPath = path.join(repoRoot, 'docs/security/crypto-agility-contracts-v1.md');
const readinessPath = path.join(repoRoot, 'docs/security/post-quantum-readiness.md');
const live = process.argv.includes('--live');
const failures = [];

const readJson = (filePath) => JSON.parse(fs.readFileSync(filePath, 'utf8'));
const fail = (message) => failures.push(message);
const requireText = (value, label) => {
  if (typeof value !== 'string' || !value.trim()) fail(`${label} must be a non-empty string`);
};

for (const filePath of [inventoryPath, edgeEvidencePath, contractsPath, readinessPath]) {
  if (!fs.existsSync(filePath)) fail(`Missing cryptographic readiness artifact: ${path.relative(repoRoot, filePath)}`);
}

const inventory = readJson(inventoryPath);
const edge = readJson(edgeEvidencePath);
if (inventory.schema_version !== 1) fail('Cryptographic inventory schema_version must be 1');
if (edge.schema_version !== 1) fail('Production edge evidence schema_version must be 1');
if (!Array.isArray(inventory.entries) || inventory.entries.length < 16) {
  fail('Cryptographic inventory must contain at least 16 maintained boundary entries');
}

const categories = new Set();
const ids = new Set();
for (const [index, entry] of (inventory.entries || []).entries()) {
  const label = `entries[${index}]`;
  for (const field of [
    'id',
    'boundary',
    'category',
    'purpose',
    'implementation',
    'accountable_owner',
    'key_lifecycle',
    'persistent_format',
    'compatibility',
    'data_longevity',
    'pq_exposure',
    'agility_status',
    'risk_priority'
  ])
    requireText(entry[field], `${label}.${field}`);
  if (ids.has(entry.id)) fail(`Duplicate cryptographic inventory id: ${entry.id}`);
  ids.add(entry.id);
  categories.add(entry.category);
  if (!Array.isArray(entry.current_cryptography) || entry.current_cryptography.length < 1) {
    fail(`${label}.current_cryptography must be a non-empty array`);
  }
  if (!Array.isArray(entry.evidence) || entry.evidence.length < 1) {
    fail(`${label}.evidence must be a non-empty array`);
  }
  for (const evidence of entry.evidence || []) {
    requireText(evidence, `${label}.evidence[]`);
    if (/^https:\/\//.test(evidence)) continue;
    const relativePath = evidence.split('#')[0];
    if (!fs.existsSync(path.join(repoRoot, relativePath))) {
      fail(`${label} references missing evidence path: ${relativePath}`);
    }
  }
  if (!entry.next_action || typeof entry.next_action !== 'object') {
    fail(`${label}.next_action must be an object`);
  } else {
    for (const field of ['milestone', 'status', 'owner', 'due_by']) {
      requireText(entry.next_action[field], `${label}.next_action.${field}`);
    }
  }
}

for (const category of ['application_data', 'authentication', 'transport', 'storage', 'integrity', 'release_supply_chain']) {
  if (!categories.has(category)) fail(`Cryptographic inventory is missing required category: ${category}`);
}

const serialized = JSON.stringify({ inventory, edge });
for (const pattern of [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\bcz_(?:pat|sak|mobile)_[A-Za-z0-9_-]{20,}\b/,
  /"(?:password|secret_value|private_key|raw_token)"\s*:/i
]) {
  if (pattern.test(serialized)) fail(`Readiness artifacts contain forbidden secret-shaped content: ${pattern}`);
}

if (edge.origin !== 'https://collect.krewson.org') fail('Production edge evidence origin is unexpected');
if (edge.client_to_edge?.tls_1_3?.key_exchange_group !== 'X25519MLKEM768') {
  fail('Production edge evidence must record the observed X25519MLKEM768 hybrid group');
}
if (edge.edge_to_origin?.verified !== false) {
  fail('Public edge evidence must not claim that the private edge-to-origin leg was verified');
}

function liveTlsCheck() {
  return new Promise((resolve) => {
    const socket = tls.connect({
      host: 'collect.krewson.org',
      port: 443,
      servername: 'collect.krewson.org',
      minVersion: 'TLSv1.3',
      rejectUnauthorized: true
    });
    socket.setTimeout(15000);
    socket.once('secureConnect', () => {
      const result = {
        authorized: socket.authorized,
        protocol: socket.getProtocol(),
        cipher: socket.getCipher()?.standardName || socket.getCipher()?.name || null,
        key_exchange_group: socket.getEphemeralKeyInfo()?.name || null,
        certificate_valid_to: socket.getPeerCertificate()?.valid_to || null
      };
      if (!result.authorized) fail('Live production certificate was not authorized');
      if (result.protocol !== 'TLSv1.3') fail(`Live production TLS protocol was ${result.protocol || 'unknown'}`);
      if (result.key_exchange_group !== 'X25519MLKEM768') {
        fail(`Live production TLS group was ${result.key_exchange_group || 'unknown'}, expected X25519MLKEM768`);
      }
      console.log(JSON.stringify({ live_production_edge: result }, null, 2));
      socket.end();
      resolve();
    });
    socket.once('timeout', () => {
      fail('Live production TLS check timed out');
      socket.destroy();
      resolve();
    });
    socket.once('error', (error) => {
      fail(`Live production TLS check failed: ${error.message}`);
      resolve();
    });
  });
}

(async () => {
  if (live) await liveTlsCheck();
  if (failures.length > 0) {
    for (const failure of failures) console.error(`- ${failure}`);
    process.exit(1);
  }
  console.log(`Cryptographic readiness check passed (${inventory.entries.length} boundaries${live ? ', live edge verified' : ''}).`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
