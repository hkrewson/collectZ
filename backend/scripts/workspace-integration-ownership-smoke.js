'use strict';

const bcrypt = require('bcrypt');
const crypto = require('crypto');
const pool = require('../db/pool');
const { withAuthorizedScopeTransaction } = require('../db/scopeBroker');
const {
  loadScopedIntegrationConfig,
  loadWorkspaceValuationIntegrationConfig,
  loadWorkspaceOcrIntegrationConfig
} = require('../services/integrations');
const { createAuthorizedDurableRequestStore } = require('../services/durableJobs');
const { createProviderConnectionService } = require('../services/providerConnections');
const { createBookOrbitAdapterRegistry } = require('../services/bookOrbitIdentity');

const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function assertRejects(work, pattern, message) {
  try {
    await work;
  } catch (error) {
    if (pattern.test(String(error?.message || error))) return;
    throw error;
  }
  throw new Error(message);
}

class HttpClient {
  constructor() {
    this.cookies = new Map();
    this.csrfToken = '';
  }

  applySetCookies(headers) {
    const values = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
    for (const line of values) {
      const pair = String(line || '').split(';')[0] || '';
      const separator = pair.indexOf('=');
      if (separator > 0) this.cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
  }

  async request(path, { method = 'GET', body, withCsrf = false, expectStatus = 200 } = {}) {
    if (withCsrf && !this.csrfToken) {
      const csrf = await this.request('/api/auth/csrf-token');
      this.csrfToken = csrf.data?.csrfToken || '';
    }
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (withCsrf) headers['x-csrf-token'] = this.csrfToken;
    if (this.cookies.size) {
      headers.Cookie = [...this.cookies.entries()].map(([key, value]) => `${key}=${value}`).join('; ');
    }
    const response = await fetch(`${BASE_URL}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    this.applySetCookies(response.headers);
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (response.status !== expectStatus) {
      throw new Error(`${method} ${path} expected ${expectStatus}, got ${response.status}: ${JSON.stringify(data)}`);
    }
    return { data, status: response.status };
  }
}

async function main() {
  const suffix = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
  const email = `workspace-provider-ownership-${suffix}@example.test`;
  const password = `WorkspaceProvider-${suffix}`;
  const secrets = {
    priceA: `price-a-${suffix}`,
    ebayA: `ebay-a-${suffix}`,
    visionA: `vision-a-${suffix}`,
    tmdbA: `tmdb-a-${suffix}`,
    tmdbReplacementA: `tmdb-a-replacement-${suffix}`,
    plexA: `plex-a-${suffix}`,
    priceB: `price-b-${suffix}`,
    ebayB: `ebay-b-${suffix}`,
    visionB: `vision-b-${suffix}`,
    tmdbB: `tmdb-b-${suffix}`,
    plexB: `plex-b-${suffix}`
  };
  let userId = null;
  const spaceIds = [];

  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const userResult = await pool.query(
      `INSERT INTO users (email, password, name, role, email_verified, email_verified_at)
       VALUES ($1, $2, 'Workspace Provider Ownership Smoke', 'admin', true, NOW())
       RETURNING id`,
      [email, passwordHash]
    );
    userId = Number(userResult.rows[0]?.id || 0);
    assert(userId > 0, 'Expected smoke user');

    for (const label of ['a', 'b']) {
      const spaceResult = await pool.query(
        `INSERT INTO spaces (name, slug, created_by, is_personal)
         VALUES ($1, $2, $3, false)
         RETURNING id`,
        [`Workspace Provider ${label.toUpperCase()} ${suffix}`, `workspace-provider-${label}-${suffix}`, userId]
      );
      const spaceId = Number(spaceResult.rows[0]?.id || 0);
      spaceIds.push(spaceId);
      await pool.query(
        `INSERT INTO space_memberships (space_id, user_id, role)
         VALUES ($1, $2, 'owner')`,
        [spaceId, userId]
      );
    }

    const client = new HttpClient();
    await client.request('/api/auth/login', {
      method: 'POST',
      body: { email, password }
    });

    const writeWorkspace = async (spaceId, key) => client.request(`/api/spaces/${spaceId}/integrations`, {
      method: 'PUT',
      withCsrf: true,
      body: {
        visionEnabled: true,
        visionPreset: 'ocrspace',
        visionApiKey: secrets[`vision${key}`],
        tmdbPreset: 'tmdb',
        tmdbApiKey: secrets[`tmdb${key}`],
        plexPreset: 'plex',
        plexApiUrl: `https://plex-${key.toLowerCase()}.example.test`,
        plexApiKey: secrets[`plex${key}`],
        plexLibrarySections: ['1'],
        priceChartingEnabled: true,
        priceChartingApiKey: secrets[`price${key}`],
        priceChartingRateLimitMs: 1100,
        eBayBrowseEnabled: true,
        eBayBrowseClientId: `client-${key.toLowerCase()}-${suffix}`,
        eBayBrowseClientSecret: secrets[`ebay${key}`],
        eBayBrowseMarketplaceId: 'EBAY_US'
      }
    });

    const writeA = await writeWorkspace(spaceIds[0], 'A');
    await writeWorkspace(spaceIds[1], 'B');
    await client.request(`/api/spaces/${spaceIds[0]}/integrations`, {
      method: 'PUT',
      withCsrf: true,
      body: {
        tmdbPreset: 'tmdb',
        tmdbApiUrl: 'https://api.themoviedb.org/3/search/movie'
      }
    });
    const readA = await client.request(`/api/spaces/${spaceIds[0]}/integrations`);
    const serializedReadA = JSON.stringify(readA.data);

    for (const rawSecret of Object.values(secrets)) {
      assert(!serializedReadA.includes(rawSecret), 'Workspace integration readback exposed a raw provider secret');
    }
    assert(writeA.data?.valuationProviders?.pricecharting?.credentialSource === 'workspace', 'PriceCharting readback did not identify workspace credential ownership');
    assert(writeA.data?.valuationProviders?.ebayBrowse?.credentialSource === 'workspace', 'eBay readback did not identify workspace credential ownership');
    assert(writeA.data?.visionApiKeySet === true, 'OCR readback did not report its workspace key as configured');
    assert(readA.data?.tmdbApiKeySet === true, 'A section-only TMDB save did not preserve the saved TMDB key');
    assert(readA.data?.plexApiKeySet === true, 'A section-only TMDB save cleared the saved Plex key');
    assert(readA.data?.integrationScope?.sections?.vision?.effective_source === 'workspace', 'OCR source metadata was not workspace-owned');
    assert(readA.data?.integrationScope?.sections?.pricecharting?.effective_source === 'workspace', 'PriceCharting source metadata was not workspace-owned');
    assert(readA.data?.integrationScope?.sections?.ebay?.effective_source === 'workspace', 'eBay source metadata was not workspace-owned');

    const [integrationA, integrationB, valuationA, valuationB, ocrA, ocrB] = await Promise.all([
      loadScopedIntegrationConfig(spaceIds[0]),
      loadScopedIntegrationConfig(spaceIds[1]),
      loadWorkspaceValuationIntegrationConfig(spaceIds[0]),
      loadWorkspaceValuationIntegrationConfig(spaceIds[1]),
      loadWorkspaceOcrIntegrationConfig(spaceIds[0]),
      loadWorkspaceOcrIntegrationConfig(spaceIds[1])
    ]);
    assert(integrationA.tmdbApiKey === secrets.tmdbA, 'Workspace A TMDB key did not survive a section-only update');
    assert(integrationA.plexApiKey === secrets.plexA, 'Workspace A Plex key did not survive a TMDB-only update');
    assert(integrationB.tmdbApiKey === secrets.tmdbB, 'Workspace B TMDB key did not resolve from workspace B');
    assert(integrationB.plexApiKey === secrets.plexB, 'Workspace B Plex key did not resolve from workspace B');
    assert(integrationA.plexApiKey !== integrationB.plexApiKey, 'Plex credentials crossed workspace boundaries');
    assert(valuationA.priceChartingApiKey === secrets.priceA, 'Workspace A PriceCharting key did not resolve from workspace A');
    assert(valuationA.eBayBrowseClientSecret === secrets.ebayA, 'Workspace A eBay secret did not resolve from workspace A');
    assert(valuationB.priceChartingApiKey === secrets.priceB, 'Workspace B PriceCharting key did not resolve from workspace B');
    assert(valuationB.eBayBrowseClientSecret === secrets.ebayB, 'Workspace B eBay secret did not resolve from workspace B');
    assert(ocrA.visionApiKey === secrets.visionA, 'Workspace A OCR key did not resolve from workspace A');
    assert(ocrB.visionApiKey === secrets.visionB, 'Workspace B OCR key did not resolve from workspace B');
    assert(valuationA.priceChartingApiKey !== valuationB.priceChartingApiKey, 'PriceCharting credentials crossed workspace boundaries');
    assert(ocrA.visionApiKey !== ocrB.visionApiKey, 'OCR credentials crossed workspace boundaries');

    await client.request(`/api/spaces/${spaceIds[0]}/integrations`, {
      method: 'PUT',
      withCsrf: true,
      body: { tmdbApiKey: '  ', plexApiKey: null, visionApiKey: '', eBayBrowseClientSecret: '••••••••' }
    });
    const preserved = await loadScopedIntegrationConfig(spaceIds[0]);
    const preservedValuation = await loadWorkspaceValuationIntegrationConfig(spaceIds[0]);
    const preservedOcr = await loadWorkspaceOcrIntegrationConfig(spaceIds[0]);
    assert(preserved.tmdbApiKey === secrets.tmdbA, 'Blank or masked settings must preserve the saved credential');
    assert(preserved.plexApiKey === secrets.plexA, 'Blank or masked settings must preserve the saved credential');
    assert(preservedValuation.eBayBrowseClientSecret === secrets.ebayA, 'Blank or masked settings must preserve the saved credential');
    assert(preservedOcr.visionApiKey === secrets.visionA, 'Blank or masked settings must preserve the saved credential');

    await client.request(`/api/spaces/${spaceIds[0]}/integrations`, {
      method: 'PUT',
      withCsrf: true,
      body: { tmdbApiKey: secrets.tmdbReplacementA }
    });
    await client.request(`/api/spaces/${spaceIds[0]}/integrations`, {
      method: 'PUT',
      withCsrf: true,
      body: { clearPlexApiKey: true }
    });
    const lifecycleA = await withAuthorizedScopeTransaction(
      pool,
      { spaceId: spaceIds[0] },
      userId,
      (scopedClient) => scopedClient.query(
        `SELECT provider, credential_kind, event_type, previous_present, current_present, reason
           FROM integration_credential_lifecycle_events
          WHERE space_id = $1
          ORDER BY occurred_at, provider, credential_kind`,
        [spaceIds[0]]
      )
    );
    const lifecycleBVisibleFromA = await withAuthorizedScopeTransaction(
      pool,
      { spaceId: spaceIds[0] },
      userId,
      (scopedClient) => scopedClient.query(
        'SELECT COUNT(*)::int AS count FROM integration_credential_lifecycle_events WHERE space_id = $1',
        [spaceIds[1]]
      )
    );
    assert(lifecycleA.rows.filter((row) => row.event_type === 'created').length === 5, 'Workspace A did not record every initial credential creation');
    assert(lifecycleA.rows.some((row) => row.provider === 'tmdb' && row.event_type === 'replaced' && row.previous_present && row.current_present), 'TMDB replacement lifecycle evidence was not recorded');
    assert(lifecycleA.rows.some((row) => row.provider === 'plex' && row.event_type === 'cleared' && row.previous_present && !row.current_present), 'Plex clear lifecycle evidence was not recorded');
    assert(Number(lifecycleBVisibleFromA.rows[0]?.count || 0) === 0, 'Credential lifecycle evidence crossed workspace scope');
    const serializedLifecycle = JSON.stringify(lifecycleA.rows);
    for (const rawSecret of Object.values(secrets)) {
      assert(!serializedLifecycle.includes(rawSecret), 'Credential lifecycle evidence exposed a raw provider secret');
    }
    const refreshedA = await loadScopedIntegrationConfig(spaceIds[0]);
    assert(refreshedA.tmdbApiKey === secrets.tmdbReplacementA, 'TMDB replacement did not persist');
    assert(!refreshedA.plexApiKey, 'Explicit Plex clear did not remove the stored key');
    const lifecycleEventId = await withAuthorizedScopeTransaction(
      pool,
      { spaceId: spaceIds[0] },
      userId,
      async (scopedClient) => {
        const result = await scopedClient.query(
          'SELECT id FROM integration_credential_lifecycle_events WHERE space_id = $1 ORDER BY occurred_at LIMIT 1',
          [spaceIds[0]]
        );
        return result.rows[0]?.id;
      }
    );
    await assertRejects(
      withAuthorizedScopeTransaction(pool, { spaceId: spaceIds[0] }, userId, (scopedClient) =>
        scopedClient.query('UPDATE integration_credential_lifecycle_events SET reason = reason WHERE id = $1', [lifecycleEventId])),
      /append-only|Database scope access denied/,
      'Credential lifecycle update unexpectedly succeeded'
    );
    await assertRejects(
      withAuthorizedScopeTransaction(pool, { spaceId: spaceIds[0] }, userId, (scopedClient) =>
        scopedClient.query('DELETE FROM integration_credential_lifecycle_events WHERE id = $1', [lifecycleEventId])),
      /append-only|Database scope access denied/,
      'Credential lifecycle delete unexpectedly succeeded'
    );

    const providerConnections = createProviderConnectionService({
      pool,
      adapterRegistry: createBookOrbitAdapterRegistry()
    });
    const bookOrbitConnection = await providerConnections.create({
      spaceId: spaceIds[0],
      actorId: userId,
      providerType: 'bookorbit',
      name: 'Credential lifecycle smoke',
      endpoint: 'https://bookorbit.example.test',
      settings: {},
      credentials: { username: 'fixture-user', password: `fixture-${suffix}` }
    });
    await providerConnections.setCredentials({
      spaceId: spaceIds[0],
      actorId: userId,
      connectionId: bookOrbitConnection.id,
      credentials: { username: 'fixture-user', password: `replacement-${suffix}` }
    });
    await withAuthorizedScopeTransaction(
      pool,
      { spaceId: spaceIds[0] },
      userId,
      (scopedClient) => scopedClient.query(
        `UPDATE provider_connection_credentials
            SET secret_payload_encrypted = 'invalid-fixture-payload'
          WHERE space_id = $1 AND provider_connection_id = $2`,
        [spaceIds[0], bookOrbitConnection.id]
      )
    );
    await assertRejects(
      providerConnections.loadRuntime({
        spaceId: spaceIds[0],
        actorId: userId,
        connectionId: bookOrbitConnection.id,
        providerType: 'bookorbit'
      }),
      /could not be loaded/,
      'Undecryptable Provider Connection credential unexpectedly loaded'
    );
    const providerConnectionLifecycle = await withAuthorizedScopeTransaction(
      pool,
      { spaceId: spaceIds[0] },
      userId,
      (scopedClient) => scopedClient.query(
        `SELECT event_type, provider, credential_kind
           FROM integration_credential_lifecycle_events
          WHERE space_id = $1 AND subject_type = 'provider_connection' AND subject_id = $2
          ORDER BY occurred_at`,
        [spaceIds[0], bookOrbitConnection.id]
      )
    );
    assert(providerConnectionLifecycle.rows.map((row) => row.event_type).join(',') === 'created,replaced,undecryptable', 'Provider Connection credential lifecycle was incomplete');
    assert(providerConnectionLifecycle.rows.every((row) => row.provider === 'bookorbit' && row.credential_kind === 'credential_payload'), 'Provider Connection lifecycle identity was incorrect');

    const durableJobs = createAuthorizedDurableRequestStore({
      pool,
      allowedJobTypes: ['bookorbit_sync']
    });
    const jobA = await durableJobs.enqueue({
      actorId: userId,
      jobType: 'bookorbit_sync',
      provider: 'bookorbit',
      createdBy: userId,
      spaceId: spaceIds[0],
      maxAttempts: 3,
      targetRef: { smoke: true },
      progress: { completed: 0 }
    });
    await durableJobs.enqueue({
      actorId: userId,
      jobType: 'bookorbit_sync',
      provider: 'bookorbit',
      createdBy: userId,
      spaceId: spaceIds[1],
      maxAttempts: 3,
      targetRef: { smoke: true },
      progress: { completed: 0 }
    });
    await withAuthorizedScopeTransaction(
      pool,
      { spaceId: spaceIds[0] },
      userId,
      (client) => client.query(
      `UPDATE sync_jobs
          SET error = $2,
              summary = jsonb_build_object('processed', 0, 'api_key', $3::text)
        WHERE public_id = $1`,
      [jobA.publicId, `Bearer ${secrets.priceA}`, secrets.priceA]
      )
    );

    const listA = await client.request(
      `/api/spaces/${spaceIds[0]}/integrations/jobs?provider=bookorbit&jobType=bookorbit_sync&limit=10`
    );
    assert(Array.isArray(listA.data?.jobs) && listA.data.jobs.length === 1, 'Workspace A durable-job list was not isolated');
    const readbackA = listA.data.jobs[0];
    assert(readbackA.publicId === jobA.publicId, 'Workspace A durable-job list returned the wrong job');
    assert(readbackA.failureReason === '[REDACTED]', 'Durable-job failure readback was not sanitized');
    assert(readbackA.summary?.api_key === '[REDACTED]', 'Durable-job summary readback was not sanitized');
    for (const internalField of ['id', 'spaceId', 'createdBy', 'targetRef', 'leaseOwner', 'idempotencyKey']) {
      assert(!Object.prototype.hasOwnProperty.call(readbackA, internalField), `Durable-job readback exposed ${internalField}`);
    }

    const detailA = await client.request(`/api/spaces/${spaceIds[0]}/integrations/jobs/${jobA.publicId}`);
    assert(detailA.data?.job?.publicId === jobA.publicId, 'Workspace A durable-job detail did not resolve');
    await client.request(`/api/spaces/${spaceIds[1]}/integrations/jobs/${jobA.publicId}`, { expectStatus: 404 });

    const cancelledA = await client.request(`/api/spaces/${spaceIds[0]}/integrations/jobs/${jobA.publicId}/cancel`, {
      method: 'POST',
      withCsrf: true,
      body: {}
    });
    assert(cancelledA.data?.job?.status === 'cancelled', 'Queued durable job did not cancel immediately');
    assert(cancelledA.data?.job?.canCancel === false, 'Cancelled durable job remained cancellable');
    await client.request(`/api/spaces/${spaceIds[0]}/integrations/jobs/${jobA.publicId}/cancel`, {
      method: 'POST',
      withCsrf: true,
      body: {},
      expectStatus: 409
    });

    console.log('Workspace integration ownership smoke passed');
  } finally {
    if (spaceIds.length) {
      if (userId) {
        for (const spaceId of spaceIds) {
          await withAuthorizedScopeTransaction(
            pool,
            { spaceId },
            userId,
            async (client) => {
              await client.query('DELETE FROM sync_jobs WHERE space_id = $1', [spaceId]);
              await client.query('DELETE FROM provider_connection_credentials WHERE space_id = $1', [spaceId]);
              await client.query('DELETE FROM provider_connections WHERE space_id = $1', [spaceId]);
            }
          ).catch(() => {});
        }
      }
      await pool.query('DELETE FROM app_integrations WHERE space_id = ANY($1::int[])', [spaceIds]).catch(() => {});
      await pool.query('DELETE FROM space_memberships WHERE space_id = ANY($1::int[])', [spaceIds]).catch(() => {});
      await pool.query('DELETE FROM spaces WHERE id = ANY($1::int[])', [spaceIds]).catch(() => {});
    }
    if (userId) await pool.query('DELETE FROM users WHERE id = $1', [userId]).catch(() => {});
    await pool.end().catch(() => {});
  }
}

main().catch((error) => {
  console.error('Workspace integration ownership smoke failed:', error?.message || error);
  process.exitCode = 1;
});
