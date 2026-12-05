'use strict';

const {
  appIntegrationSecretContext,
  providerConnectionSecretContext,
  eventPersonalIcsSecretContext,
  SMTP_PASSWORD_CONTEXT,
  decryptSecretWithStatus,
  rewrapSecret
} = require('./crypto');
const { APP_INTEGRATION_CREDENTIALS, recordCredentialRotation } = require('./integrationCredentialLifecycle');

async function rotateCredentialEnvelopes(client, { apply = false } = {}) {
  const summary = {
    apply: Boolean(apply), inspected: 0, rotationRequired: 0, rotated: 0,
    current: 0, blocked: 0, blockedByCode: {},
    appIntegrations: 0, providerConnections: 0, smtp: 0, personalIcs: 0
  };

  async function processSecret({ encrypted, context, update, lifecycle, category }) {
    if (!encrypted) return;
    summary.inspected += 1;
    const status = decryptSecretWithStatus(encrypted, context);
    if (status.error) {
      summary.blocked += 1;
      summary.blockedByCode[status.code || 'DECRYPT_FAILED'] =
        Number(summary.blockedByCode[status.code || 'DECRYPT_FAILED'] || 0) + 1;
      if (apply) throw Object.assign(new Error('Credential rotation preflight failed'), { code: status.code });
      return;
    }
    if (!status.needsRotation) {
      summary.current += 1;
      return;
    }
    summary.rotationRequired += 1;
    if (!apply) return;
    const wrapped = rewrapSecret(encrypted, context);
    await update(wrapped.encrypted);
    if (lifecycle) await recordCredentialRotation(client, lifecycle);
    summary.rotated += 1;
    summary[category] += 1;
  }

  const appRows = await client.query('SELECT * FROM app_integrations ORDER BY id FOR UPDATE');
  for (const row of appRows.rows) {
    for (const credential of APP_INTEGRATION_CREDENTIALS) {
      await processSecret({
        encrypted: row[credential.column],
        context: appIntegrationSecretContext(row.space_id || 0, credential.provider, credential.credentialKind),
        update: (encrypted) => client.query(
          `UPDATE app_integrations SET ${credential.column} = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
          [row.id, encrypted]
        ),
        lifecycle: row.space_id ? {
          spaceId: row.space_id, subjectType: 'app_integration', subjectId: row.id,
          provider: credential.provider, credentialKind: credential.credentialKind
        } : null,
        category: 'appIntegrations'
      });
    }
  }

  const connectionRows = await client.query(
    `SELECT c.space_id, c.id, c.provider_type, cc.secret_payload_encrypted
       FROM provider_connections c
       JOIN provider_connection_credentials cc
         ON cc.space_id = c.space_id AND cc.provider_connection_id = c.id
      ORDER BY c.space_id, c.id FOR UPDATE OF cc`
  );
  for (const row of connectionRows.rows) {
    await processSecret({
      encrypted: row.secret_payload_encrypted,
      context: providerConnectionSecretContext(row.space_id, row.id, row.provider_type),
      update: (encrypted) => client.query(
        `UPDATE provider_connection_credentials
            SET secret_payload_encrypted = $3, updated_at = CURRENT_TIMESTAMP
          WHERE space_id = $1 AND provider_connection_id = $2`,
        [row.space_id, row.id, encrypted]
      ),
      lifecycle: {
        spaceId: row.space_id, subjectType: 'provider_connection', subjectId: row.id,
        provider: row.provider_type, credentialKind: 'credential_payload'
      },
      category: 'providerConnections'
    });
  }

  const smtp = await client.query('SELECT id, smtp_password_encrypted FROM app_settings WHERE smtp_password_encrypted IS NOT NULL FOR UPDATE');
  for (const row of smtp.rows) {
    await processSecret({
      encrypted: row.smtp_password_encrypted,
      context: SMTP_PASSWORD_CONTEXT,
      update: (encrypted) => client.query(
        'UPDATE app_settings SET smtp_password_encrypted = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1',
        [row.id, encrypted]
      ),
      category: 'smtp'
    });
  }

  const feeds = await client.query(
    'SELECT id, event_id, user_id, feed_url_encrypted FROM event_personal_ics_sources WHERE feed_url_encrypted IS NOT NULL ORDER BY id FOR UPDATE'
  );
  for (const row of feeds.rows) {
    await processSecret({
      encrypted: row.feed_url_encrypted,
      context: eventPersonalIcsSecretContext(row.event_id, row.user_id),
      update: (encrypted) => client.query(
        'UPDATE event_personal_ics_sources SET feed_url_encrypted = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1',
        [row.id, encrypted]
      ),
      category: 'personalIcs'
    });
  }

  return summary;
}

module.exports = { rotateCredentialEnvelopes };
