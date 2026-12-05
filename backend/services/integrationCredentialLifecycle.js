'use strict';

const APP_INTEGRATION_CREDENTIALS = Object.freeze([
  { key: 'barcode', provider: 'barcode', credentialKind: 'api_key', column: 'barcode_api_key_encrypted' },
  { key: 'tmdb', provider: 'tmdb', credentialKind: 'api_key', column: 'tmdb_api_key_encrypted' },
  { key: 'plex', provider: 'plex', credentialKind: 'api_key', column: 'plex_api_key_encrypted' },
  { key: 'books', provider: 'books', credentialKind: 'api_key', column: 'books_api_key_encrypted' },
  { key: 'audio', provider: 'audio', credentialKind: 'api_key', column: 'audio_api_key_encrypted' },
  { key: 'games', provider: 'games', credentialKind: 'api_key', column: 'games_api_key_encrypted' },
  { key: 'gamesClientSecret', provider: 'games', credentialKind: 'client_secret', column: 'games_client_secret_encrypted' },
  { key: 'comics', provider: 'comics', credentialKind: 'api_key', column: 'comics_api_key_encrypted' },
  { key: 'cwaPassword', provider: 'cwa', credentialKind: 'password', column: 'cwa_password_encrypted' },
  { key: 'kavita', provider: 'kavita', credentialKind: 'api_key', column: 'kavita_api_key_encrypted' },
  { key: 'vision', provider: 'vision', credentialKind: 'api_key', column: 'vision_api_key_encrypted' },
  { key: 'pricecharting', provider: 'pricecharting', credentialKind: 'api_key', column: 'pricecharting_api_key_encrypted' },
  { key: 'ebayBrowseClientSecret', provider: 'ebay_browse', credentialKind: 'client_secret', column: 'ebay_browse_client_secret_encrypted' }
]);

const CREDENTIAL_BY_COLUMN = new Map(APP_INTEGRATION_CREDENTIALS.map((entry) => [entry.column, entry]));

function present(value) {
  return value !== null && value !== undefined && String(value).trim() !== '';
}

async function insertEvent(client, event) {
  await client.query(
    `INSERT INTO integration_credential_lifecycle_events
       (space_id, subject_type, subject_id, provider, credential_kind, event_type,
        previous_present, current_present, actor_user_id, reason)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      event.spaceId,
      event.subjectType,
      String(event.subjectId),
      event.provider,
      event.credentialKind,
      event.eventType,
      Boolean(event.previousPresent),
      Boolean(event.currentPresent),
      event.actorUserId || null,
      event.reason
    ]
  );
}

async function recordAppIntegrationCredentialTransitions(client, {
  spaceId,
  actorUserId,
  beforeRow,
  afterRow,
  keyUpdates = {},
  keyClears = {}
}) {
  const events = [];
  for (const credential of APP_INTEGRATION_CREDENTIALS) {
    const previousPresent = present(beforeRow?.[credential.column]);
    const currentPresent = present(afterRow?.[credential.column]);
    let eventType = null;
    let reason = null;
    if (keyClears[credential.key] && previousPresent && !currentPresent) {
      eventType = 'cleared';
      reason = 'workspace_settings_explicit_clear';
    } else if (keyUpdates[credential.key] && !previousPresent && currentPresent) {
      eventType = 'created';
      reason = 'workspace_settings_save';
    } else if (keyUpdates[credential.key] && previousPresent && currentPresent) {
      eventType = 'replaced';
      reason = 'workspace_settings_save';
    }
    if (!eventType) continue;
    const event = {
      spaceId,
      subjectType: 'app_integration',
      subjectId: afterRow.id,
      provider: credential.provider,
      credentialKind: credential.credentialKind,
      eventType,
      previousPresent,
      currentPresent,
      actorUserId,
      reason
    };
    await insertEvent(client, event);
    events.push(event);
  }
  return events;
}

async function recordProviderConnectionCredentialTransition(client, {
  spaceId,
  actorUserId,
  connectionId,
  provider,
  previousPresent,
  reason = 'provider_connection_credentials_save'
}) {
  const event = {
    spaceId,
    subjectType: 'provider_connection',
    subjectId: connectionId,
    provider,
    credentialKind: 'credential_payload',
    eventType: previousPresent ? 'replaced' : 'created',
    previousPresent: Boolean(previousPresent),
    currentPresent: true,
    actorUserId,
    reason
  };
  await insertEvent(client, event);
  return event;
}

async function recordUndecryptableEvent(client, {
  spaceId,
  actorUserId = null,
  subjectType,
  subjectId,
  provider,
  credentialKind
}) {
  const latest = await client.query(
    `SELECT event_type
       FROM integration_credential_lifecycle_events
      WHERE space_id = $1 AND subject_type = $2 AND subject_id = $3
        AND provider = $4 AND credential_kind = $5
      ORDER BY occurred_at DESC, id DESC
      LIMIT 1`,
    [spaceId, subjectType, String(subjectId), provider, credentialKind]
  );
  if (latest.rows[0]?.event_type === 'undecryptable') return false;
  await insertEvent(client, {
    spaceId,
    subjectType,
    subjectId,
    provider,
    credentialKind,
    eventType: 'undecryptable',
    previousPresent: true,
    currentPresent: true,
    actorUserId,
    reason: 'runtime_decryption_failure'
  });
  return true;
}

async function recordCredentialRotation(client, {
  spaceId, subjectType, subjectId, provider, credentialKind
}) {
  return insertEvent(client, {
    spaceId,
    subjectType,
    subjectId,
    provider,
    credentialKind,
    eventType: 'rotated',
    previousPresent: true,
    currentPresent: true,
    actorUserId: null,
    reason: 'encryption_key_rotation'
  });
}

async function recordAppIntegrationDecryptWarnings(client, {
  spaceId,
  actorUserId,
  integrationId,
  warnings = []
}) {
  let recorded = 0;
  for (const warning of warnings) {
    const credential = CREDENTIAL_BY_COLUMN.get(String(warning?.field || ''));
    if (!credential || warning?.code !== 'decrypt_failed') continue;
    const inserted = await recordUndecryptableEvent(client, {
      spaceId,
      actorUserId,
      subjectType: 'app_integration',
      subjectId: integrationId,
      provider: credential.provider,
      credentialKind: credential.credentialKind
    });
    if (inserted) recorded += 1;
  }
  return recorded;
}

async function getCredentialPresenceInventory(client, { spaceId = null } = {}) {
  const params = spaceId ? [Number(spaceId)] : [];
  const appWhere = spaceId ? 'WHERE ai.space_id = $1' : 'WHERE ai.space_id IS NOT NULL';
  const connectionWhere = spaceId ? 'WHERE c.space_id = $1' : '';
  const eventWhere = spaceId ? 'WHERE space_id = $1' : '';
  const app = await client.query(
    `SELECT COUNT(DISTINCT ai.space_id)::int AS workspace_count,
            COUNT(*) FILTER (WHERE slot.value IS NOT NULL)::int AS configured_count
       FROM app_integrations ai
       CROSS JOIN LATERAL (VALUES
         (ai.barcode_api_key_encrypted), (ai.tmdb_api_key_encrypted),
         (ai.plex_api_key_encrypted), (ai.books_api_key_encrypted),
         (ai.audio_api_key_encrypted), (ai.games_api_key_encrypted),
         (ai.games_client_secret_encrypted), (ai.comics_api_key_encrypted),
         (ai.cwa_password_encrypted), (ai.kavita_api_key_encrypted),
         (ai.vision_api_key_encrypted), (ai.pricecharting_api_key_encrypted),
         (ai.ebay_browse_client_secret_encrypted)
       ) slot(value)
       ${appWhere}`,
    params
  );
  const connections = await client.query(
    `SELECT COUNT(*)::int AS configured_count,
            COUNT(DISTINCT c.space_id)::int AS workspace_count
       FROM provider_connection_credentials cc
       JOIN provider_connections c
         ON c.space_id = cc.space_id AND c.id = cc.provider_connection_id
       ${connectionWhere}`,
    params
  );
  const lifecycle = await client.query(
    `SELECT COUNT(*)::int AS event_count,
            MAX(occurred_at) AS last_event_at,
            COUNT(*) FILTER (WHERE event_type = 'undecryptable')::int AS undecryptable_count,
            COUNT(*) FILTER (WHERE event_type = 'cleared')::int AS cleared_count
       FROM integration_credential_lifecycle_events
       ${eventWhere}`,
    params
  );
  return {
    configured_count: Number(app.rows[0]?.configured_count || 0) + Number(connections.rows[0]?.configured_count || 0),
    app_integration_configured_count: Number(app.rows[0]?.configured_count || 0),
    provider_connection_configured_count: Number(connections.rows[0]?.configured_count || 0),
    workspace_count: Math.max(Number(app.rows[0]?.workspace_count || 0), Number(connections.rows[0]?.workspace_count || 0)),
    lifecycle_event_count: Number(lifecycle.rows[0]?.event_count || 0),
    undecryptable_event_count: Number(lifecycle.rows[0]?.undecryptable_count || 0),
    cleared_event_count: Number(lifecycle.rows[0]?.cleared_count || 0),
    last_event_at: lifecycle.rows[0]?.last_event_at || null,
    contains_secret_values: false
  };
}

module.exports = {
  APP_INTEGRATION_CREDENTIALS,
  recordAppIntegrationCredentialTransitions,
  recordProviderConnectionCredentialTransition,
  recordCredentialRotation,
  recordUndecryptableEvent,
  recordAppIntegrationDecryptWarnings,
  getCredentialPresenceInventory
};
