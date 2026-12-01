#!/usr/bin/env node
'use strict';

const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const bcrypt = require('bcrypt');
const { Client, StreamableHTTPClientTransport } = require('@modelcontextprotocol/client');
const pool = require('../db/pool');
const { withAuthorizedScopeTransaction } = require('../db/scopeBroker');
const { createPersonalAccessToken, revokePersonalAccessToken } = require('../services/personalAccessTokens');
const { createServiceAccountKey, revokeServiceAccountKey } = require('../services/serviceAccountKeys');
const { createSession } = require('../services/sessions');
const { createMobileAuthSession } = require('../services/mobileAuthTokens');
const { appendProviderSourceObservation } = require('../services/providerSourceObservations');

const BASE_URL = String(process.env.BASE_URL || 'http://localhost:3001').replace(/\/+$/, '');

async function createScope(userId, suffix, label) {
  const space = await pool.query(
    `INSERT INTO spaces (name, slug, created_by, is_personal)
     VALUES ($1, $2, $3, false) RETURNING id`,
    [`MCP ${label} ${suffix}`, `mcp-${label.toLowerCase()}-${suffix}`, userId]
  );
  const spaceId = Number(space.rows[0].id);
  await pool.query(
    `INSERT INTO space_memberships (space_id, user_id, role, created_by)
     VALUES ($1, $2, 'owner', $2)`,
    [spaceId, userId]
  );
  const library = await pool.query(
    `INSERT INTO libraries (space_id, name, created_by)
     VALUES ($1, $2, $3) RETURNING id`,
    [spaceId, `MCP ${label} Library`, userId]
  );
  const libraryId = Number(library.rows[0].id);
  await pool.query(
    `INSERT INTO library_memberships (user_id, library_id, role)
     VALUES ($1, $2, 'owner')`,
    [userId, libraryId]
  );
  return { spaceId, libraryId };
}

async function createEditionFixture({ userId, spaceId, libraryId, title, providerId, upc }) {
  return withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, async (client) => {
    const media = await client.query(
      `INSERT INTO media
         (title, media_type, format, owned_formats, year, upc, library_id, space_id, added_by, import_source)
       VALUES ($1, 'movie', 'Blu-ray', ARRAY['bluray']::text[], 2026, $2, $3, $4, $5, 'mcp_smoke')
       RETURNING id, public_id`,
      [title, upc, libraryId, spaceId, userId]
    );
    const mediaId = Number(media.rows[0].id);
    const canonicalId = media.rows[0].public_id;
    const work = await client.query(
      `INSERT INTO collection_works (space_id, library_id, media_id, work_kind, created_by)
       VALUES ($1, $2, $3, 'movie', $4) RETURNING id`,
      [spaceId, libraryId, mediaId, userId]
    );
    const workId = work.rows[0].id;
    const edition = await client.query(
      `INSERT INTO collection_editions
         (space_id, library_id, work_id, source_provider, source_item_id, edition_name,
          release_title, release_date, format_label, owned_formats, reviewed_at, reviewed_by)
       VALUES ($1, $2, $3, 'blu-ray.com', $4, 'SteelBook', $5, '2026-11-30',
               '4K Ultra HD + Blu-ray', ARRAY['4K Ultra HD','Blu-ray']::text[], NOW(), $6)
       RETURNING id`,
      [spaceId, libraryId, workId, providerId, `${title} 4K SteelBook`, userId]
    );
    const editionId = edition.rows[0].id;
    await client.query(
      `INSERT INTO owned_copies
         (space_id, library_id, edition_id, ownership_status, source_kind, source_item_key,
          condition_label, location, created_by)
       VALUES ($1, $2, $3, 'owned', 'blu-ray.com', $4, 'Very Good', 'Media room', $5)`,
      [spaceId, libraryId, editionId, providerId, userId]
    );
    await client.query(
      `INSERT INTO collection_object_identifiers
         (space_id, library_id, target_kind, edition_id, identifier_scheme,
          identifier_value_raw, identifier_value_normalized, resolution_strength,
          source_provider, created_by, updated_by)
       VALUES ($1, $2, 'edition', $3, 'bluray.product', $4, $4, 'exclusive',
               'blu-ray.com', $5, $5)`,
      [spaceId, libraryId, editionId, providerId, userId]
    );
    return { mediaId, canonicalId, workId, editionId };
  });
}

async function createObservationFixture({ userId, spaceId, libraryId, item, suffix, title }) {
  return withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, async (client) => {
    const connection = await client.query(
      `INSERT INTO provider_connections (space_id, provider_type, display_name, status, created_by)
       VALUES ($1, 'mcp_contract', 'MCP Contract Provider', 'active', $2)
       RETURNING id`,
      [spaceId, userId]
    );
    const providerConnectionId = connection.rows[0].id;
    const identity = await client.query(
      `INSERT INTO external_media_identities
         (space_id, provider_connection_id, identity_kind, external_id_raw,
          external_id_normalized, media_id, active, created_by, updated_by)
       VALUES ($1, $2, 'movie', $3, $3, $4, true, $5, $5)
       RETURNING id`,
      [spaceId, providerConnectionId, `mcp-contract-${suffix}`, item.mediaId, userId]
    );
    return appendProviderSourceObservation(client, {
      spaceId,
      providerConnectionId,
      externalIdentityId: identity.rows[0].id,
      actorId: userId,
      sourceKind: 'mcp_contract',
      batchKey: `mcp-contract-${suffix}`,
      facts: {
        identity: { kind: 'movie', externalId: `mcp-contract-${suffix}` },
        bibliographic: {
          title: `${title} Remastered`,
          mediaType: 'movie',
          year: 2027,
          format: '4K Ultra HD'
        }
      }
    });
  });
}

function bearerTransport(token) {
  return new StreamableHTTPClientTransport(new URL(`${BASE_URL}/api/mcp`), {
    authProvider: { token: async () => token },
    onInsufficientScope: 'throw'
  });
}

async function connectClient(token, name) {
  const client = new Client({ name, version: '1.0.0' });
  await client.connect(bearerTransport(token));
  return client;
}

async function rawRequest(token, body, { headers = {} } = {}) {
  return fetch(`${BASE_URL}/api/mcp`, {
    method: 'POST',
    headers: {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers
    },
    body: JSON.stringify(body)
  });
}

async function rawNodeRequest(token, body, { headers = {} } = {}) {
  const endpoint = new URL(`${BASE_URL}/api/mcp`);
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: endpoint.hostname,
      port: endpoint.port,
      path: endpoint.pathname,
      method: 'POST',
      headers: {
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers
      }
    }, (response) => {
      response.resume();
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers }));
    });
    request.on('error', reject);
    request.end(payload);
  });
}

async function readProtocolResponse(response) {
  const text = await response.text();
  if (!text) return null;
  if (String(response.headers.get('content-type') || '').includes('text/event-stream')) {
    const dataLine = text.split('\n').find((line) => line.startsWith('data:'));
    if (!dataLine) throw new Error('MCP SSE response did not include a data event');
    return JSON.parse(dataLine.slice(5).trim());
  }
  return JSON.parse(text);
}

async function main() {
  const suffix = crypto.randomBytes(8).toString('hex');
  const email = `mcp-read-${suffix}@example.invalid`;
  const password = `M!${crypto.randomBytes(24).toString('base64url')}`;
  let userId;
  let activeScope;
  let siblingScope;
  let readTokenRecord;
  let serviceAccountRecord;
  let client;

  try {
    userId = Number((await pool.query(
      `INSERT INTO users (email, password, name, role, email_verified, email_verified_at)
       VALUES ($1, $2, 'MCP read contract', 'user', true, NOW()) RETURNING id`,
      [email, await bcrypt.hash(password, 12)]
    )).rows[0].id);
    activeScope = await createScope(userId, suffix, 'Active');
    siblingScope = await createScope(userId, suffix, 'Sibling');
    const activeItem = await createEditionFixture({
      userId,
      ...activeScope,
      title: `MCP Visible ${suffix}`,
      providerId: `visible-${suffix}`,
      upc: '043396439580'
    });
    const siblingItem = await createEditionFixture({
      userId,
      ...siblingScope,
      title: `MCP Hidden ${suffix}`,
      providerId: `hidden-${suffix}`,
      upc: '012345678905'
    });
    const activeObservation = await createObservationFixture({
      userId,
      ...activeScope,
      item: activeItem,
      suffix: `active-${suffix}`,
      title: `MCP Visible ${suffix}`
    });
    const siblingObservation = await createObservationFixture({
      userId,
      ...siblingScope,
      item: siblingItem,
      suffix: `sibling-${suffix}`,
      title: `MCP Hidden ${suffix}`
    });
    await pool.query(
      'UPDATE users SET active_space_id = $2, active_library_id = $3 WHERE id = $1',
      [userId, activeScope.spaceId, activeScope.libraryId]
    );

    const readToken = await createPersonalAccessToken({
      userId,
      name: 'MCP read smoke',
      scopes: ['mcp:read']
    });
    readTokenRecord = readToken.record;
    const insufficientToken = await createPersonalAccessToken({
      userId,
      name: 'MCP insufficient scope smoke',
      scopes: ['media:read']
    });
    const serviceAccount = await createServiceAccountKey({
      ownerUserId: userId,
      createdByUserId: userId,
      name: 'MCP service account smoke',
      scopes: ['mcp:read'],
      allowedPrefixes: ['/api/mcp']
    });
    serviceAccountRecord = serviceAccount.record;
    const disallowedServiceAccount = await createServiceAccountKey({
      ownerUserId: userId,
      createdByUserId: userId,
      name: 'MCP disallowed prefix smoke',
      scopes: ['mcp:read'],
      allowedPrefixes: ['/api/media']
    });

    const anonymous = await rawRequest(null, {
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'raw-smoke', version: '1' } }
    });
    assert.strictEqual(anonymous.status, 401);
    assert.match(String(anonymous.headers.get('www-authenticate') || ''), /resource_metadata=/);

    const oversized = await rawRequest(null, {
      jsonrpc: '2.0', id: 11, method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'raw-smoke', version: '1' },
        padding: 'x'.repeat(70 * 1024)
      }
    });
    assert.strictEqual(oversized.status, 413);

    const insufficient = await rawRequest(insufficientToken.token, {
      jsonrpc: '2.0', id: 2, method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'raw-smoke', version: '1' } }
    });
    assert.strictEqual(insufficient.status, 403);
    assert.match(String(insufficient.headers.get('www-authenticate') || ''), /insufficient_scope/);

    const disallowedPrefix = await rawRequest(disallowedServiceAccount.key, {
      jsonrpc: '2.0', id: 21, method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'raw-smoke', version: '1' } }
    });
    assert.strictEqual(disallowedPrefix.status, 403);

    const hostileOrigin = await rawRequest(readToken.token, {
      jsonrpc: '2.0', id: 22, method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'raw-smoke', version: '1' } }
    }, { headers: { Origin: 'https://untrusted.example.invalid' } });
    assert.strictEqual(hostileOrigin.status, 403);

    const hostileHost = await rawNodeRequest(readToken.token, {
      jsonrpc: '2.0', id: 24, method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'raw-smoke', version: '1' } }
    }, { headers: { Host: 'untrusted.example.invalid' } });
    assert.strictEqual(hostileHost.status, 403);

    const sessionToken = await createSession(userId);
    const csrfToken = crypto.randomBytes(24).toString('base64url');
    const cookieSession = await rawRequest(null, {
      jsonrpc: '2.0', id: 23, method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'raw-smoke', version: '1' } }
    }, {
      headers: {
        Cookie: `session_token=${sessionToken}; csrf_token=${csrfToken}`,
        'X-CSRF-Token': csrfToken
      }
    });
    assert.strictEqual(cookieSession.status, 403);

    const mobileSession = await createMobileAuthSession({
      userId,
      deviceName: 'MCP mobile denial smoke',
      platform: 'test'
    });
    const mobileDenied = await rawRequest(mobileSession.accessToken, {
      jsonrpc: '2.0', id: 25, method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'raw-smoke', version: '1' } }
    });
    assert.strictEqual(mobileDenied.status, 403);

    const rawInitialize = await rawRequest(readToken.token, {
      jsonrpc: '2.0', id: 3, method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'automation-smoke', version: '1' } }
    });
    assert.strictEqual(rawInitialize.status, 200);
    const rawInitializeBody = await readProtocolResponse(rawInitialize);
    assert.strictEqual(rawInitializeBody.result.serverInfo.name, 'collectz');

    const serviceAccountClient = await connectClient(serviceAccount.key, 'collectz-mcp-service-account');
    const serviceAccountContext = await serviceAccountClient.callTool({ name: 'collectz_get_context', arguments: {} });
    assert.strictEqual(serviceAccountContext.structuredContent.credential.type, 'service_account');
    assert.strictEqual(serviceAccountContext.structuredContent.scope.library_id, activeScope.libraryId);
    await serviceAccountClient.close();

    client = await connectClient(readToken.token, 'collectz-mcp-contract');
    const toolList = await client.listTools();
    assert.deepStrictEqual(
      toolList.tools.map((tool) => tool.name).sort(),
      [
        'collectz_get_context',
        'collectz_get_item',
        'collectz_list_libraries',
        'collectz_list_metadata_observations',
        'collectz_plan_metadata_update',
        'collectz_search_items'
      ]
    );
    assert.ok(toolList.tools.every((tool) => tool.annotations?.readOnlyHint === true));

    const context = await client.callTool({ name: 'collectz_get_context', arguments: {} });
    assert.strictEqual(context.structuredContent.contract_version, 'collectz.mcp.read.v1');
    assert.strictEqual(context.structuredContent.scope.library_id, activeScope.libraryId);

    const libraries = await client.callTool({ name: 'collectz_list_libraries', arguments: {} });
    assert.strictEqual(libraries.structuredContent.libraries.length, 2);
    assert.strictEqual(libraries.structuredContent.libraries.filter((library) => library.active).length, 1);

    const search = await client.callTool({
      name: 'collectz_search_items',
      arguments: { query: suffix, limit: 10 }
    });
    assert.strictEqual(search.isError, undefined);
    assert.strictEqual(search.structuredContent.count, 1);
    assert.strictEqual(search.structuredContent.items[0].canonical_id, activeItem.canonicalId);

    const identifierSearch = await client.callTool({
      name: 'collectz_search_items',
      arguments: { query: `visible-${suffix}` }
    });
    assert.strictEqual(identifierSearch.structuredContent.count, 1);

    const item = await client.callTool({
      name: 'collectz_get_item',
      arguments: { id: activeItem.canonicalId }
    });
    assert.strictEqual(item.structuredContent.item.work_id, activeItem.workId);
    assert.strictEqual(item.structuredContent.item.editions[0].id, activeItem.editionId);
    assert.strictEqual(item.structuredContent.item.owned_copies.length, 1);
    assert.ok(item.structuredContent.item.identifiers.some((identity) => identity.scheme === 'bluray.product'));

    const observations = await client.callTool({
      name: 'collectz_list_metadata_observations',
      arguments: { id: activeItem.canonicalId, limit: 10 }
    });
    assert.strictEqual(observations.structuredContent.observations.length, 1);
    assert.strictEqual(observations.structuredContent.observations[0].observation_id, activeObservation.id);
    assert.strictEqual(observations.structuredContent.observations[0].provider.type, 'mcp_contract');
    assert.ok(observations.structuredContent.observations[0].comparison.difference_count >= 1);
    assert.strictEqual(Object.hasOwn(observations.structuredContent.observations[0], 'facts'), false);
    assert.strictEqual(Object.hasOwn(observations.structuredContent.observations[0].provider, 'id'), false);

    const plan = await client.callTool({
      name: 'collectz_plan_metadata_update',
      arguments: { id: activeItem.canonicalId, observation_id: activeObservation.id }
    });
    assert.strictEqual(plan.structuredContent.read_only, true);
    assert.strictEqual(plan.structuredContent.plan.status, 'blocked');
    assert.strictEqual(plan.structuredContent.plan.canonical_apply_available, false);
    assert.strictEqual(
      Object.hasOwn(plan.structuredContent.plan, 'plan_fingerprint'),
      false,
      'MCP planning must not expose the internal Apply authorization fingerprint'
    );
    assert.ok(plan.structuredContent.plan.fields.every((field) => field.blocker === 'not_reviewed'));

    const siblingObservationDenied = await client.callTool({
      name: 'collectz_plan_metadata_update',
      arguments: { id: activeItem.canonicalId, observation_id: siblingObservation.id }
    });
    assert.strictEqual(siblingObservationDenied.isError, true);
    assert.strictEqual(siblingObservationDenied.structuredContent.error.code, 'MCP_ITEM_NOT_FOUND');

    const missingObservationDenied = await client.callTool({
      name: 'collectz_plan_metadata_update',
      arguments: { id: activeItem.canonicalId, observation_id: crypto.randomUUID() }
    });
    assert.strictEqual(missingObservationDenied.isError, true);
    assert.strictEqual(missingObservationDenied.structuredContent.error.code, 'MCP_ITEM_NOT_FOUND');

    const malformedObservationDenied = await client.callTool({
      name: 'collectz_plan_metadata_update',
      arguments: { id: activeItem.canonicalId, observation_id: 'not-an-observation-id' }
    });
    assert.strictEqual(malformedObservationDenied.isError, true);

    const hiddenSearch = await client.callTool({
      name: 'collectz_search_items',
      arguments: { query: `MCP Hidden ${suffix}` }
    });
    assert.strictEqual(hiddenSearch.structuredContent.count, 0);
    const hiddenItem = await client.callTool({
      name: 'collectz_get_item',
      arguments: { id: siblingItem.canonicalId }
    });
    assert.strictEqual(hiddenItem.isError, true);
    assert.strictEqual(hiddenItem.structuredContent.error.code, 'MCP_ITEM_NOT_FOUND');

    const malformedItem = await client.callTool({
      name: 'collectz_get_item',
      arguments: { id: 'not-a-collectz-id' }
    });
    assert.strictEqual(malformedItem.isError, true);
    assert.strictEqual(malformedItem.structuredContent.error.code, 'INVALID_MCP_ARGUMENT');

    const audit = await pool.query(
      `SELECT COUNT(*)::int AS count FROM activity_log
        WHERE user_id = $1 AND action = 'mcp.tool.read'`,
      [userId]
    );
    assert.ok(Number(audit.rows[0].count) >= 12);
    await client.close();
    client = null;
    await revokePersonalAccessToken({ userId, tokenId: readTokenRecord.id });
    let revokedDenied = false;
    try {
      const revokedClient = await connectClient(readToken.token, 'collectz-mcp-revoked');
      await revokedClient.close();
    } catch (_) {
      revokedDenied = true;
    }
    assert.strictEqual(revokedDenied, true);

    await revokeServiceAccountKey({ keyId: serviceAccountRecord.id });
    let revokedServiceAccountDenied = false;
    try {
      const revokedServiceAccountClient = await connectClient(serviceAccount.key, 'collectz-mcp-service-account-revoked');
      await revokedServiceAccountClient.close();
    } catch (_) {
      revokedServiceAccountDenied = true;
    }
    assert.strictEqual(revokedServiceAccountDenied, true);

    console.log('CollectZ MCP read contract smoke passed');
  } finally {
    if (client) await client.close().catch(() => {});
    if (userId) {
      await pool.query('DELETE FROM personal_access_tokens WHERE user_id = $1', [userId]).catch(() => {});
      await pool.query('DELETE FROM service_account_keys WHERE owner_user_id = $1', [userId]).catch(() => {});
      await pool.query('DELETE FROM user_sessions WHERE user_id = $1', [userId]).catch(() => {});
      await pool.query('DELETE FROM mobile_auth_sessions WHERE user_id = $1', [userId]).catch(() => {});
      await pool.query('DELETE FROM activity_log WHERE user_id = $1', [userId]).catch(() => {});
      for (const scope of [siblingScope, activeScope].filter(Boolean)) {
        await pool.query('DELETE FROM spaces WHERE id = $1', [scope.spaceId]).catch(() => {});
      }
      await pool.query('DELETE FROM users WHERE id = $1', [userId]).catch(() => {});
    }
    await pool.end().catch(() => {});
  }
}

main().catch((error) => {
  console.error(error.stack || error.message || error);
  process.exit(1);
});
