#!/usr/bin/env node

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { PERMISSIONS } = require('../services/authorizationPolicy');

const backendRoot = path.resolve(__dirname, '..');
const snapshotPath = path.join(backendRoot, 'config', 'workspace-ownership-contract.json');

const TABLE_CATEGORIES = Object.freeze([
  'installation_owned',
  'workspace_owned',
  'library_owned',
  'user_owned',
  'shared_reference',
  'authorization_control_plane'
]);

const TABLE_OVERRIDES = Object.freeze({
  'collectz_scope.brokers': ['authorization_control_plane', 'broker_role', 'Owner-only mapping from scope broker to runtime role; no runtime table grants.'],
  'collectz_scope.transactions': ['authorization_control_plane', 'backend_pid,transaction_id', 'Short-lived owner-only transaction grants minted by a separately authenticated broker.'],
  'collectz_scope.worker_transactions': ['authorization_control_plane', 'backend_pid,transaction_id', 'Short-lived owner-only durable-worker grants bounded by action, job type, and optional workspace scope.'],
  users: ['authorization_control_plane', 'id', 'Identity root; active scope is a pointer, not ownership.'],
  invites: ['authorization_control_plane', 'space_id', 'Invitation lifecycle is authorization state scoped to a workspace.'],
  spaces: ['authorization_control_plane', 'id', 'Workspace root.'],
  space_memberships: ['authorization_control_plane', 'space_id', 'Workspace authorization edge.'],
  library_memberships: ['authorization_control_plane', 'library_id', 'Library authorization edge; library must belong to the same workspace membership.'],
  activity_log: ['authorization_control_plane', 'user_id', 'Installation audit ledger; scoped entity identifiers must be independently authorized.'],
  user_sessions: ['authorization_control_plane', 'user_id', 'Authentication session and temporary support-scope state.'],
  password_reset_tokens: ['authorization_control_plane', 'user_id', 'Credential recovery state.'],
  email_verification_tokens: ['authorization_control_plane', 'user_id', 'Identity verification state.'],
  personal_access_tokens: ['authorization_control_plane', 'user_id', 'User authentication credential metadata.'],
  tv_device_authorizations: ['authorization_control_plane', 'user_id', 'Short-lived hashed device pairing grants; user ownership begins on browser approval.'],
  mobile_auth_sessions: ['authorization_control_plane', 'user_id', 'Mobile authentication credential metadata.'],
  service_account_keys: ['authorization_control_plane', 'owner_user_id', 'Service authentication credential metadata.'],
  support_requests: ['authorization_control_plane', 'requester_user_id', 'Support authorization workflow.'],
  support_request_messages: ['authorization_control_plane', 'support_request_id', 'Inherits support authorization from support_requests.'],
  app_settings: ['installation_owned', 'id', 'Installation runtime configuration.'],
  feature_flags: ['installation_owned', 'key', 'Installation capability configuration.'],
  schema_migrations: ['installation_owned', 'version', 'Database bootstrap control record.'],
  genres: ['shared_reference', 'id', 'Normalized shared metadata vocabulary.'],
  directors: ['shared_reference', 'id', 'Normalized shared metadata vocabulary.'],
  actors: ['shared_reference', 'id', 'Normalized shared metadata vocabulary.'],
  collectible_categories: ['shared_reference', 'id', 'Canonical shared collectible taxonomy.'],
  user_integrations: ['user_owned', 'user_id', 'Private integration configuration owned by one user.'],
  app_integrations: ['workspace_owned', 'space_id', 'Workspace provider configuration; a documented nullable installation compatibility row remains only for installation runtime settings.'],
  integration_credential_lifecycle_events: ['workspace_owned', 'space_id', 'Append-only value-redacted provider credential lifecycle evidence inherits the owning workspace.'],
  provider_connections: ['workspace_owned', 'space_id', 'Stable multi-instance provider configuration owned by one workspace.'],
  provider_sync_targets: ['workspace_owned', 'space_id', 'Relational provider-to-library scheduling targets with same-workspace foreign keys.'],
  provider_integration_bindings: ['workspace_owned', 'space_id', 'Legacy integration slots select one stable provider connection without collapsing the multi-instance registry.'],
  provider_connection_credentials: ['workspace_owned', 'space_id', 'Encrypted provider credentials inherit the owning connection workspace and are never ordinary readback.'],
  provider_source_observations: ['workspace_owned', 'space_id', 'Append-only normalized provider facts inherit one provider identity and workspace without retaining raw payloads.'],
  provider_observation_field_reviews: ['library_owned', 'library_id', 'Append-only field review decisions inherit exact media, observation, workspace, and library ownership.'],
  provider_observation_apply_events: ['library_owned', 'library_id', 'Append-only reviewed apply evidence inherits exact media, observation, workspace, and library ownership.'],
  provider_series_records: ['workspace_owned', 'space_id', 'Provider-scoped series identity and provenance owned by one workspace and provider connection.'],
  media_series_memberships: ['workspace_owned', 'space_id', 'Canonical-media series membership with provider-scoped provenance and lifecycle in the same workspace.'],
  external_media_identities: ['workspace_owned', 'space_id', 'Provider-instance identity attached to a canonical media target in the same workspace.'],
  external_media_identity_events: ['workspace_owned', 'space_id', 'Append-only identity lifecycle evidence inherits the external identity workspace.'],
  canonical_media_field_controls: ['workspace_owned', 'space_id', 'Per-field canonical authority and provider-refresh policy inherit the media workspace.'],
  sync_jobs: ['workspace_owned', 'space_id', 'Durable jobs persist relational workspace, optional library, and optional provider-connection ownership while retaining the structured scope payload for compatibility.']
});

const ROUTE_MODULE_POLICIES = Object.freeze({
  'admin.js': ['platform', PERMISSIONS.PLATFORM_READ, PERMISSIONS.PLATFORM_MANAGE, 'installation'],
  'auth.js': ['identity', PERMISSIONS.ACCOUNT_READ, PERMISSIONS.ACCOUNT_MANAGE, 'identity'],
  'captureBatches.js': ['workspace', PERMISSIONS.WORKSPACE_CONTENT_READ, PERMISSIONS.WORKSPACE_CONTENT_MANAGE, 'active_workspace_library'],
  'captureItems.js': ['workspace', PERMISSIONS.WORKSPACE_CONTENT_READ, PERMISSIONS.WORKSPACE_CONTENT_MANAGE, 'active_workspace_library'],
  'collectibleTraits.js': ['workspace', PERMISSIONS.WORKSPACE_CONTENT_READ, PERMISSIONS.WORKSPACE_CONTENT_MANAGE, 'active_workspace_library'],
  'collectibles.js': ['workspace', PERMISSIONS.WORKSPACE_CONTENT_READ, PERMISSIONS.WORKSPACE_CONTENT_MANAGE, 'active_workspace_library'],
  'core.js': ['public', null, null, 'none'],
  'dashboard.js': ['workspace', PERMISSIONS.WORKSPACE_CONTENT_READ, PERMISSIONS.WORKSPACE_CONTENT_MANAGE, 'active_workspace_library'],
  'events.js': ['workspace', PERMISSIONS.WORKSPACE_CONTENT_READ, PERMISSIONS.WORKSPACE_CONTENT_MANAGE, 'active_workspace_library'],
  'integrations.js': ['platform', PERMISSIONS.PLATFORM_READ, PERMISSIONS.PLATFORM_MANAGE, 'installation_or_token_resolved_workspace'],
  'libraries.js': ['workspace', PERMISSIONS.WORKSPACE_CONTENT_READ, PERMISSIONS.WORKSPACE_CONTENT_MANAGE, 'explicit_or_active_workspace_library'],
  'media.js': ['workspace', PERMISSIONS.WORKSPACE_CONTENT_READ, PERMISSIONS.WORKSPACE_CONTENT_MANAGE, 'active_workspace_library'],
  'mcp.js': ['workspace', PERMISSIONS.WORKSPACE_CONTENT_READ, null, 'credential_active_workspace_library'],
  'tvAuth.js': ['identity', PERMISSIONS.ACCOUNT_READ, PERMISSIONS.ACCOUNT_MANAGE, 'identity'],
  'tvArtwork.js': ['workspace', PERMISSIONS.WORKSPACE_CONTENT_READ, PERMISSIONS.WORKSPACE_CONTENT_MANAGE, 'explicit_or_active_workspace_library'],
  'mobileAuth.js': ['identity', PERMISSIONS.ACCOUNT_READ, PERMISSIONS.ACCOUNT_MANAGE, 'identity'],
  'objectRelationships.js': ['workspace', PERMISSIONS.WORKSPACE_CONTENT_READ, PERMISSIONS.WORKSPACE_CONTENT_MANAGE, 'owner_record_workspace'],
  'spaceIntegrations.js': ['workspace', PERMISSIONS.WORKSPACE_INTEGRATIONS_READ, PERMISSIONS.WORKSPACE_INTEGRATIONS_MANAGE, 'explicit_workspace'],
  'spaces.js': ['workspace', PERMISSIONS.WORKSPACE_MEMBERS_READ, PERMISSIONS.WORKSPACE_MEMBERS_MANAGE, 'explicit_workspace'],
  'support.js': ['identity', PERMISSIONS.ACCOUNT_READ, PERMISSIONS.ACCOUNT_MANAGE, 'requester_or_staff'],
  'wishlist.js': ['workspace', PERMISSIONS.WORKSPACE_CONTENT_READ, PERMISSIONS.WORKSPACE_CONTENT_MANAGE, 'active_workspace_library']
});

const GLOBALLY_AUTHENTICATED_MODULES = new Set([
  'admin.js', 'captureBatches.js', 'captureItems.js', 'collectibleTraits.js', 'collectibles.js', 'dashboard.js', 'events.js',
  'libraries.js', 'media.js', 'objectRelationships.js', 'spaces.js', 'wishlist.js'
]);

const EXECUTION_PATHS = Object.freeze([
  ['sync_jobs', 'services/durableJobs.js', /space_id|spaceId/, 'target_record_or_enqueued_scope'],
  ['plex_webhook', 'services/plexWebhookReceiver.js', /space_id|spaceId/, 'receiver_token_workspace'],
  ['plex_reconciliation', 'routes/media.js', /plex_reconciliation[\s\S]{0,5000}(spaceId|space_id)/, 'configured_workspace'],
  ['bookorbit_sync', 'routes/media.js', /bookorbit_sync[\s\S]{0,5000}(spaceId|space_id)/, 'configured_workspace_library_connection'],
  ['plex_readback', 'routes/media.js', /watch_state[\s\S]{0,5000}(spaceId|space_id)/, 'configured_workspace'],
  ['capture_ocr', 'routes/captureItems.js', /loadWorkspaceOcrIntegrationConfig/, 'capture_record_workspace'],
  ['valuation_refresh', 'routes/media.js', /loadWorkspaceValuationIntegrationConfig/, 'target_record_workspace'],
  ['workspace_export', 'routes/spaceIntegrations.js', /spaceId|space_id/, 'explicit_workspace'],
  ['media_search', 'routes/media.js', /scopeContext|space_id|library_id/, 'authenticated_scope_context'],
  ['cross_library_media_search', 'routes/media.js', /router\.get\('\/search\/libraries'[\s\S]*?library_memberships lm[\s\S]*?sm\.suspended_at IS NULL/, 'active_workspace_accessible_libraries'],
  ['mcp_read', 'routes/mcp.js', /scopeContext|spaceId|libraryId/, 'credential_active_workspace_library'],
  ['activity_audit', 'services/audit.js', /entityType|entity_id|userId/, 'actor_and_target_metadata'],
  ['comic_poster_repair', 'scripts/repair-comic-posters.js', /--space-id[\s\S]*loadWorkspace/, 'required_workspace_argument'],
  ['comic_identity_repair', 'scripts/repair-comic-issue-mismatches.js', /--space-id[\s\S]*loadWorkspace/, 'required_workspace_argument']
]);

function extractTables(sql) {
  const entries = [];
  const pattern = /CREATE TABLE IF NOT EXISTS\s+([a-z0-9_.]+)\s*\(([\s\S]*?)\n\);/gi;
  for (const match of sql.matchAll(pattern)) {
    const name = match[1].replace(/^public\./, '');
    const body = match[2];
    const columns = Array.from(body.matchAll(/^\s*([a-z][a-z0-9_]*)\s+[A-Z]/gm), (item) => item[1]);
    const inlineForeignKeys = Array.from(
      body.matchAll(/^\s*(?!FOREIGN\b|CONSTRAINT\b)([a-z][a-z0-9_]*)\s+[^\n]*REFERENCES\s+(?:public\.)?([a-z0-9_]+)\s*\(/gim),
      (item) => ({ column: item[1], referencesTable: item[2] })
    );
    const tableForeignKeys = Array.from(
      body.matchAll(/FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+(?:public\.)?([a-z0-9_]+)\s*\(/gim),
      (item) => item[1]
        .split(',')
        .map((column) => ({ column: column.trim().replace(/"/g, ''), referencesTable: item[2] }))
    ).flat();
    const foreignKeys = [...inlineForeignKeys, ...tableForeignKeys]
      .filter((entry, index, entries) => entries.findIndex((candidate) => (
        candidate.column === entry.column && candidate.referencesTable === entry.referencesTable
      )) === index);
    const references = foreignKeys.map((entry) => entry.referencesTable);
    entries.push({ name, body, columns, foreignKeys, references });
  }
  return entries;
}

function classifyTables(tables) {
  const byName = new Map(tables.map((table) => [table.name, table]));
  const resolved = new Map();
  const resolve = (table, stack = []) => {
    if (resolved.has(table.name)) return resolved.get(table.name);
    assert(!stack.includes(table.name), `Circular ownership inference for ${table.name}`);
    const override = TABLE_OVERRIDES[table.name];
    if (override) {
      const result = { category: override[0], ownershipKey: override[1], rationale: override[2] };
      resolved.set(table.name, result);
      return result;
    }
    let result = null;
    if (table.columns.includes('library_id')) {
      result = { category: 'library_owned', ownershipKey: 'library_id', rationale: 'Direct library ownership; the library supplies the workspace boundary.' };
    } else if (table.columns.includes('space_id')) {
      result = { category: 'workspace_owned', ownershipKey: 'space_id', rationale: 'Direct workspace ownership.' };
    } else if (table.columns.includes('user_id')) {
      result = { category: 'user_owned', ownershipKey: 'user_id', rationale: 'Direct user ownership.' };
    } else if (table.columns.includes('owner_user_id')) {
      result = { category: 'user_owned', ownershipKey: 'owner_user_id', rationale: 'Direct user ownership.' };
    } else {
      for (const reference of table.references) {
        const parent = byName.get(reference);
        if (!parent || stack.includes(reference)) continue;
        const parentPolicy = resolve(parent, [...stack, table.name]);
        if (['workspace_owned', 'library_owned', 'user_owned'].includes(parentPolicy.category)) {
          result = {
            category: parentPolicy.category,
            ownershipKey: `${reference}.${parentPolicy.ownershipKey}`,
            rationale: `Ownership inherited through the ${reference} foreign key.`
          };
          break;
        }
      }
    }
    assert(result, `Table ${table.name} has no ownership classification`);
    resolved.set(table.name, result);
    return result;
  };
  return tables.map((table) => {
    const policy = resolve(table);
    const sameWorkspaceForeignKeys = table.foreignKeys
      .filter(({ referencesTable }) => {
        const parent = byName.get(referencesTable);
        if (!parent) return false;
        const parentPolicy = resolve(parent);
        return referencesTable === 'spaces' || ['workspace_owned', 'library_owned'].includes(parentPolicy.category);
      })
      .map(({ column, referencesTable }) => ({
        column,
        referencesTable,
        expectation: 'same_workspace'
      }));
    return {
      name: table.name,
      ...policy,
      sameWorkspaceForeignKeys
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

function extractRoutes() {
  const routeDir = path.join(backendRoot, 'routes');
  const entries = [];
  for (const file of fs.readdirSync(routeDir).filter((name) => name.endsWith('.js')).sort()) {
    const policy = ROUTE_MODULE_POLICIES[file];
    const source = fs.readFileSync(path.join(routeDir, file), 'utf8');
    const pattern = /\b(router|commonRouter|sharedRouter|platformRouter)\.(get|post|put|patch|delete)\s*\(\s*([^,\n]+)/g;
    let ordinal = 0;
    for (const match of source.matchAll(pattern)) {
      assert(policy, `Route module ${file} has declarations but no route ownership policy`);
      ordinal += 1;
      const method = match[2].toUpperCase();
      const routeExpression = match[3].trim().replace(/\s+/g, ' ');
      const declaration = source.slice(match.index, match.index + 700).split('\n\n')[0];
      const explicitlyAuthenticated = /authenticateToken|requireSessionAuth|requireRole\(/.test(declaration);
      const authenticated = GLOBALLY_AUTHENTICATED_MODULES.has(file) || explicitlyAuthenticated;
      const mutation = !['GET', 'HEAD'].includes(method);
      entries.push({
        id: `${file}:${match[1]}:${method}:${routeExpression}:${ordinal}`,
        module: file,
        router: match[1],
        method,
        routeExpression,
        ownership: policy[0],
        permission: authenticated ? (mutation ? policy[2] : policy[1]) : null,
        scopeSource: file === 'media.js' && routeExpression === "'/search/libraries'" ? 'active_workspace_accessible_libraries' : policy[3],
        authentication: authenticated ? 'required' : 'public_or_token_authenticated',
        csrf: mutation ? 'global_cookie_policy' : 'not_applicable',
        reauthentication: /requireSessionAuth/.test(declaration) ? 'session_credential_required' : 'not_required',
        locality: policy[0] === 'platform' ? 'control_plane' : 'core_local'
      });
    }
  }
  return entries;
}

function certifyExecutionPaths({ deferPrerequisites = false } = {}) {
  return EXECUTION_PATHS.map(([id, relativePath, evidencePattern, scopeSource]) => {
    const absolutePath = path.join(backendRoot, relativePath);
    assert(fs.existsSync(absolutePath), `Maintained execution path is missing: ${relativePath}`);
    const source = fs.readFileSync(absolutePath, 'utf8');
    const certified = evidencePattern.test(source);
    if (!certified && !deferPrerequisites) {
      throw new Error(`Execution path ${id} lacks explicit workspace evidence in ${relativePath}`);
    }
    return { id, path: relativePath, scopeSource, status: certified ? 'certified' : 'pending_prerequisite' };
  });
}

function buildContract({ deferPrerequisites = false } = {}) {
  assert(fs.existsSync(snapshotPath), 'Workspace ownership contract snapshot is missing');
  const reviewedSnapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
  const tables = reviewedSnapshot.tables;
  for (const table of tables) assert(TABLE_CATEGORIES.includes(table.category), `Invalid category for ${table.name}`);
  const routes = extractRoutes();
  assert(routes.length >= 300, `Expected the maintained route inventory to contain at least 300 declarations; found ${routes.length}`);
  const executionPaths = certifyExecutionPaths({ deferPrerequisites });
  return {
    schemaVersion: 1,
    permissionKeys: Object.values(PERMISSIONS).sort(),
    tables,
    routes,
    executionPaths
  };
}

async function readCurrentTableNames() {
  const pool = require('../db/pool');
  try {
    const result = await pool.query(`
      SELECT CASE WHEN n.nspname = 'public' THEN c.relname ELSE n.nspname || '.' || c.relname END AS name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname IN ('public', 'collectz_scope')
        AND c.relkind IN ('r', 'p')
      ORDER BY name
    `);
    return result.rows.map(({ name }) => name);
  } finally {
    await pool.end();
  }
}

function stable(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

async function main() {
  const deferPrerequisites = process.argv.includes('--defer-prerequisites');
  const actual = buildContract({ deferPrerequisites });
  if (process.argv.includes('--write')) {
    fs.writeFileSync(snapshotPath, stable(actual), 'utf8');
    console.log(`Workspace ownership contract written: ${snapshotPath}`);
    return;
  }
  assert(fs.existsSync(snapshotPath), 'Workspace ownership contract snapshot is missing; review and generate it with --write');
  const expected = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
  assert.deepStrictEqual(actual, expected, 'Workspace ownership contract drifted; classify and review every changed table, route, permission, and execution path');
  const currentTableNames = await readCurrentTableNames();
  const reviewedTableNames = expected.tables.map(({ name }) => name).sort();
  assert.deepStrictEqual(currentTableNames, reviewedTableNames, 'Live migration-built table inventory drifted from the reviewed ownership contract');
  console.log(`Workspace ownership certification passed: ${actual.tables.length} tables, ${actual.routes.length} routes, ${actual.executionPaths.length} execution paths`);
}

if (require.main === module) {
  try {
    main().catch((error) => {
      console.error(`Workspace ownership certification failed: ${error.message}`);
      process.exit(1);
    });
  } catch (error) {
    console.error(`Workspace ownership certification failed: ${error.message}`);
    process.exit(1);
  }
}

module.exports = { buildContract, classifyTables, extractTables, extractRoutes, readCurrentTableNames };
