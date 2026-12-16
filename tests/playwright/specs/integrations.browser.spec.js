'use strict';

const { randomBytes } = require('crypto');
const { test, expect } = require('@playwright/test');
const { ensureSavedAdminCredentials, createAuthenticatedRequestContext, getCurrentUser } = require('../helpers/auth');
const { getIntegrationSettings, snapshotIntegrationState, restoreIntegrationState } = require('../helpers/integrations');
const { signInThroughUi } = require('../helpers/session');

const INTEGRATION_PROVIDER_GROUPS = {
  BookOrbit: 'Books',
  'Google Books': 'Books',
  OPDS: 'Books',
  Kavita: 'Books',
  Comics: 'Books',
  Plex: 'Movies & TV',
  TMDB: 'Movies & TV',
  PriceCharting: 'Estimated Value',
  'eBay Browse': 'Estimated Value',
  Barcode: 'Capture',
  OCR: 'Capture'
};

async function openIntegrationsSection(page, name) {
  const group = INTEGRATION_PROVIDER_GROUPS[name] || name;
  const category = page.getByRole('tablist', { name: 'Integration sections' }).getByRole('tab', { name: group, exact: true });
  if ((await category.getAttribute('aria-selected')) !== 'true') await category.click();
  await expect(category).toHaveAttribute('aria-selected', 'true');
  if (group === name) return;
  const provider = page.getByRole('tablist', { name: `${group} providers` }).getByRole('tab', { name, exact: true });
  if ((await provider.getAttribute('aria-selected')) !== 'true') await provider.click();
  await expect(provider).toHaveAttribute('aria-selected', 'true');
}

async function expectPlatformRuntime(page) {
  await expect(page.getByRole('heading', { name: 'Integrations' })).toBeVisible();
  await expect(page.getByRole('tablist', { name: 'Integration sections' }).getByRole('tab')).toHaveText([
    'Browser Companion',
    'MCP',
    'External Logs',
    'Metrics'
  ]);
}

async function openLocalIntegrations(page) {
  await page.goto('/dashboard?tab=admin-integrations');
  await expect(page.getByRole('tablist', { name: 'Integration sections' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Workspace Integrations', exact: true })).toHaveCount(0);
}

async function ensurePlatformEdition(requestContext) {
  const currentUser = await getCurrentUser(requestContext);
  test.skip(
    String(currentUser?.product_edition || '')
      .trim()
      .toLowerCase() !== 'platform',
    'Platform-only integration coverage'
  );
}

async function ensureLocalEdition(requestContext) {
  const currentUser = await getCurrentUser(requestContext);
  test.skip(
    String(currentUser?.product_edition || '')
      .trim()
      .toLowerCase() === 'platform',
    'Local-edition integration coverage'
  );
}

function activeSectionRoot(page) {
  return page.locator('.space-y-4.min-w-0');
}

async function expectBrowserCompanionRelease(page) {
  await expect(page.getByRole('heading', { name: 'CollectZ Browser Companion', exact: true })).toBeVisible();
  await expect(page.getByText('Latest 0.3.4', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: /Chrome Web Store/ })).toHaveAttribute(
    'href',
    'https://chromewebstore.google.com/detail/collectz-browser-companio/amfngkbkggieofbfehpkdkhjnobnmbhj'
  );
  await expect(page.getByRole('link', { name: 'Download ZIP fallback', exact: true })).toHaveAttribute(
    'href',
    '/downloads/collectz-browser-companion-0.3.4-chrome.zip'
  );
}

async function openDisclosureSection(page, title) {
  const details = activeSectionRoot(page).locator('details').filter({ hasText: title }).first();
  await expect(details).toBeVisible();
  const isOpen = await details.evaluate((node) => node.hasAttribute('open'));
  if (!isOpen) {
    await details.locator('summary').click();
  }
  return details;
}

async function saveSection(page, sectionLabel) {
  const responsePromise = page.waitForResponse(
    (response) => response.url().includes('/api/admin/settings/integrations') && response.request().method() === 'PUT'
  );
  await page.getByRole('button', { name: `Save ${sectionLabel}` }).click();
  const response = await responsePromise;
  expect(response.ok()).toBeTruthy();
}

test.describe('integrations browser regressions', () => {
  test('browser companion release is available from CollectZ', async ({ page }) => {
    const adminCredentials = await ensureSavedAdminCredentials();
    await signInThroughUi(page, adminCredentials);
    await page.goto('/dashboard?tab=admin-integrations&integration=companion');
    await expectBrowserCompanionRelease(page);
  });

  test('workspace managers can configure multi-instance BookOrbit connections', async ({ page }) => {
    const adminCredentials = await ensureSavedAdminCredentials();
    await signInThroughUi(page, adminCredentials);
    await page.goto('/workspace/settings');

    await page.getByRole('button', { name: 'Integrations', exact: true }).click();
    await openIntegrationsSection(page, 'BookOrbit');
    await expect(page.getByRole('tablist', { name: 'Books providers' }).getByRole('tab')).toHaveText([
      'BookOrbit',
      'Google Books',
      'OPDS',
      'Kavita',
      'Comics'
    ]);

    await expect(page.getByText('BookOrbit connections', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'New connection', exact: true })).toBeVisible();
    await expect(page.getByLabel('OPDS catalog path')).toHaveValue('/api/v1/opds');
    await expect(page.getByLabel('Maximum pages')).toHaveValue('100');
    await expect(page.getByLabel('OPDS account username')).toBeVisible();
    await expect(page.getByLabel('OPDS account password')).toHaveAttribute('type', 'password');
    await expect(page.getByLabel('Native API key (optional)')).toHaveAttribute('type', 'password');
    await expect(page.getByText('upstream provider IDs')).toBeVisible();
    await expect(page.getByText('Use the separate OPDS account configured in BookOrbit')).toBeVisible();

    await openIntegrationsSection(page, 'Google Books');
    await expect(page.getByLabel('Google Books API URL')).toBeVisible();
    await openIntegrationsSection(page, 'OPDS');
    await expect(page.getByLabel('OPDS Feed URL')).toBeVisible();

    for (const provider of ['Audio', 'Games', 'Plex', 'PriceCharting', 'eBay Browse', 'Barcode']) {
      await openIntegrationsSection(page, provider);
      await expect(page.getByRole('button', { name: `Save ${provider}`, exact: true })).toBeVisible();
    }

    await page.setViewportSize({ width: 390, height: 844 });
    const category = page.getByRole('combobox', { name: 'Integration', exact: true });
    await category.selectOption('estimated-value');
    const valuation = page.getByRole('tablist', { name: 'Estimated Value providers' });
    await expect(valuation.getByRole('tab')).toHaveText(['PriceCharting', 'eBay Browse']);
    await valuation.getByRole('tab', { name: 'eBay Browse', exact: true }).click();
    await expect(page.getByLabel(/Client Secret/)).toBeVisible();

    await category.selectOption('capture');
    await page.getByRole('tablist', { name: 'Capture providers' }).getByRole('tab', { name: 'OCR', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Save OCR', exact: true })).toBeVisible();
  });

  test('MCP setup copies the endpoint and opens a read-only token draft', async ({ page, context }) => {
    await signInThroughUi(page, await ensureSavedAdminCredentials());
    await page.goto('/workspace/settings');
    await page.getByRole('button', { name: 'Integrations', exact: true }).click();
    await openIntegrationsSection(page, 'MCP');
    const endpoint = new URL('/api/mcp', page.url()).href;
    await expect(page.getByRole('textbox', { name: 'Server URL', exact: true })).toHaveValue(endpoint);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByRole('button', { name: 'Copy server URL' }).click();
    await expect(page.getByText('Server URL copied')).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(endpoint);
    await expect(page.getByText(/remote Streamable HTTP/)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Dashboard Review' })).toHaveAttribute('href', '/dashboard?section=review');
    await page.getByRole('link', { name: 'Create MCP token' }).click();
    await expect(page).toHaveURL(/\/profile\?setup=mcp$/);
    await expect(page.getByLabel('Token name')).toBeFocused();
    await expect(page.getByRole('checkbox', { name: 'mcp:read', exact: true })).toBeChecked();
    const propose = page.getByRole('checkbox', { name: 'mcp:propose', exact: true });
    await expect(propose).not.toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'media:read', exact: true })).toHaveCount(0);
    await propose.check();
    await expect(page.getByText('2 selected')).toBeVisible();
    await page.goto('/profile');
    await expect(page.getByRole('checkbox', { name: 'media:read', exact: true })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'mcp:read', exact: true })).not.toBeChecked();
  });

  test('BookOrbit Sync now runs from its selected connection in Settings', async ({ page }) => {
    await signInThroughUi(page, await ensureSavedAdminCredentials());
    const id = '55a73bea-c0f3-4b89-aed6-691243f96c30';
    await page.route('**/integrations/bookorbit-connections?includeArchived=true', (route) =>
      route.fulfill({
        json: {
          connections: [
            {
              id,
              displayName: 'Library BookOrbit',
              endpointUrl: 'https://bookorbit.example',
              status: 'active',
              credentialsConfigured: true,
              credentialFields: { username: true, password: true, apiKey: true }
            }
          ]
        }
      })
    );
    await page.route(`**/integrations/bookorbit-connections/${id}/sync-target**`, (route) => route.fulfill({ json: { target: null } }));
    await page.route('**/api/media/import-bookorbit?async=true', (route) => {
      expect(route.request().postDataJSON()).toEqual({ connectionId: id });
      return route.fulfill({ status: 202, json: { job: { id: 7301, status: 'queued' } } });
    });
    await page.goto('/workspace/settings');
    await page.getByRole('button', { name: 'Integrations', exact: true }).click();
    await openIntegrationsSection(page, 'BookOrbit');
    await page.getByRole('button', { name: /Library BookOrbit/ }).click();
    for (const label of ['OPDS account username', 'OPDS account password', 'Native API key (optional)']) {
      const field = page.getByLabel(label, { exact: true });
      await expect(field).toHaveAttribute('placeholder', '••••••••');
      await expect(field).toHaveValue('');
    }
    const clearNativeKey = page.getByRole('checkbox', { name: 'Clear saved value', exact: true });
    await clearNativeKey.check();
    await expect(page.getByLabel('Native API key (optional)')).toBeDisabled();
    await clearNativeKey.uncheck();
    await page.getByRole('button', { name: 'Sync now', exact: true }).click();
    await expect(page.getByText('BookOrbit sync queued.', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'View import activity' })).toHaveAttribute('href', '/library/import/activity');
  });

  test('BookOrbit scheduling uses the active library without a destination picker', async ({ page }) => {
    const adminCredentials = await ensureSavedAdminCredentials();
    const providerPassword = randomBytes(24).toString('base64url');
    const connection = { id: 'bookorbit-schedule-fixture', displayName: 'Schedule fixture', status: 'active', credentialsConfigured: true };
    let connectionCreates = 0;
    let scheduleAttempts = 0;
    let target = null;

    await signInThroughUi(page, adminCredentials);
    const scopeResponse = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/auth/scope' && response.request().method() === 'GET'
    );
    await page.goto('/workspace/settings');
    const authenticatedScope = await scopeResponse;
    expect(authenticatedScope.ok()).toBeTruthy();
    const sessionScope = await authenticatedScope.json();
    const activeLibraryId = Number(sessionScope.active_library_id);
    expect(activeLibraryId).toBeGreaterThan(0);
    await page.route('**/api/spaces/*/integrations/bookorbit-connections**', async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path.endsWith('/sync-target')) {
        const settings = request.postDataJSON();
        expect(settings.libraryId).toBe(activeLibraryId);
        scheduleAttempts += 1;
        if (scheduleAttempts === 1) {
          return route.fulfill({ status: 503, json: { error: 'Schedule service temporarily unavailable.' } });
        }
        target = settings;
        return route.fulfill({ json: { target } });
      }
      if (path.endsWith('/sync-targets')) return route.fulfill({ json: { targets: target ? [target] : [] } });
      if (request.method() === 'POST') {
        connectionCreates += 1;
        return route.fulfill({ status: 201, json: { connection } });
      }
      if (request.method() === 'PATCH') return route.fulfill({ json: { connection } });
      return route.fulfill({ json: { connections: connectionCreates ? [connection] : [] } });
    });

    await page.getByRole('button', { name: 'Integrations', exact: true }).click();
    await openIntegrationsSection(page, 'BookOrbit');
    await expect(page.getByLabel('Destination library')).toHaveCount(0);
    await page.getByLabel('Name', { exact: true }).fill(connection.displayName);
    await page.getByLabel('Server URL', { exact: true }).fill('https://bookorbit.example.test');
    await page.getByLabel('OPDS account username').fill('schedule-fixture');
    await page.getByLabel('OPDS account password').fill(providerPassword);
    const automatic = page.getByRole('checkbox', { name: 'Keep this BookOrbit server synchronized automatically' });
    await automatic.check();
    await page.getByLabel('Sync interval').selectOption('60');
    await page.getByRole('button', { name: 'Create connection' }).click();
    await expect(page.getByText('Schedule service temporarily unavailable.', { exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('BookOrbit connection updated.', { exact: true })).toBeVisible();
    expect(connectionCreates).toBe(1);
    expect(target).toEqual({ libraryId: activeLibraryId, enabled: true, intervalMinutes: 60 });

    await page.getByRole('button', { name: /Schedule fixture/ }).click();
    await expect(automatic).toBeChecked();
    await automatic.uncheck();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('BookOrbit connection updated.', { exact: true })).toBeVisible();
    expect(target).toEqual({ libraryId: activeLibraryId, enabled: false, intervalMinutes: 60 });
  });

  test('platform admin runtime integrations expose observability sections and log settings persist after reload', async ({ page }) => {
    const adminCredentials = await ensureSavedAdminCredentials();
    const requestContext = await createAuthenticatedRequestContext(adminCredentials);
    await ensurePlatformEdition(requestContext);
    const snapshot = await snapshotIntegrationState(requestContext);
    const suffix = Date.now();
    const logHost = `collector-${suffix}`;
    const logPort = '12201';

    try {
      await signInThroughUi(page, adminCredentials);
      await page.goto('/dashboard?tab=admin-integrations&integration=logs');
      await expectPlatformRuntime(page);

      await activeSectionRoot(page).locator('input[name="log_export_host"]').fill(logHost);
      await activeSectionRoot(page).locator('input[name="log_export_port"]').fill(logPort);
      await saveSection(page, 'External Logs');
      await expect(page.getByText('External Logs settings saved')).toBeVisible();

      await page.reload();
      await expectPlatformRuntime(page);
      await expect(activeSectionRoot(page).locator('input[name="log_export_host"]')).toHaveValue(logHost);
      await expect(activeSectionRoot(page).locator('input[name="log_export_port"]')).toHaveValue(logPort);
    } finally {
      await restoreIntegrationState(requestContext, snapshot).catch(() => {});
      await requestContext.dispose();
    }
  });

  test('metrics integration toggle persists after reload and platform integrations layout stays stable', async ({ page }) => {
    const adminCredentials = await ensureSavedAdminCredentials();
    const requestContext = await createAuthenticatedRequestContext(adminCredentials);
    await ensurePlatformEdition(requestContext);
    const snapshot = await snapshotIntegrationState(requestContext);

    try {
      await signInThroughUi(page, adminCredentials);
      await page.goto('/dashboard?tab=admin-integrations&integration=logs');
      await expectPlatformRuntime(page);

      await page.goto('/dashboard?tab=admin-integrations&integration=metrics');
      const metricsSwitch = page.getByRole('switch', { name: /Metrics Export/i });
      const initialChecked = await metricsSwitch.getAttribute('aria-checked');
      const nextChecked = initialChecked === 'true' ? 'false' : 'true';

      const toggleResponsePromise = page.waitForResponse(
        (response) => response.url().includes('/api/admin/feature-flags/metrics_enabled') && response.request().method() === 'PATCH'
      );
      await metricsSwitch.click();
      const toggleResponse = await toggleResponsePromise;
      expect(toggleResponse.ok()).toBeTruthy();
      await expect(metricsSwitch).toHaveAttribute('aria-checked', nextChecked);

      await page.reload();
      await expectPlatformRuntime(page);
      await expect(page.getByRole('switch', { name: /Metrics Export/i })).toHaveAttribute('aria-checked', nextChecked);
      await expect(page.getByRole('heading', { name: 'Runtime checks' })).toBeVisible();
      await expect(activeSectionRoot(page).getByText('/api/metrics', { exact: true })).toBeVisible();

      await page.goto('/dashboard?tab=admin-integrations&integration=logs');
      const logsRuntimeChecks = await openDisclosureSection(page, 'Runtime Checks');
      const logsRuntime = (await getIntegrationSettings(requestContext)).observabilityRuntime?.logs;
      expect(logsRuntime).toBeTruthy();
      await expect(logsRuntimeChecks.getByText(String(logsRuntime.backend), { exact: true })).toBeVisible();
      await expect(logsRuntimeChecks.getByText(`${logsRuntime.host}:${logsRuntime.port}`, { exact: true })).toBeVisible();
    } finally {
      await restoreIntegrationState(requestContext, snapshot).catch(() => {});
      await requestContext.dispose();
    }
  });

  test('Plex reconciliation sync surface displays durable conflict review actions', async ({ page }) => {
    const adminCredentials = await ensureSavedAdminCredentials();
    const requestContext = await createAuthenticatedRequestContext(adminCredentials);
    let conflictOpen = true;
    await page.route('**/api/media/plex-reconciliation-sync/scheduler', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          processingMode: 'scheduled_full_library_reconciliation_sync',
          runtime: { enabled: true, intervalMinutes: 360, limit: null },
          state: { lastFinishedAt: '2026-05-09T17:00:00.000Z', lastScanned: 1005, lastCreated: 1, lastUpdated: 1 }
        })
      });
    });
    await page.route('**/api/media/plex-reconciliation-preview', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          provider: 'plex',
          processingMode: 'full_library_reconciliation_preview',
          readOnly: true,
          plexWriteback: false,
          importMutation: false,
          summary: {
            scanned: 4,
            alreadyLinked: 1,
            wouldUpdate: 1,
            wouldCreate: 1,
            conflict: 1
          },
          buckets: {
            alreadyLinked: [
              {
                item: { title: 'Linked Movie', media_type: 'movie', year: 2024, sectionId: '1', plex_item_key: '1:1001' },
                existing: { id: 101, title: 'Linked Movie', media_type: 'movie', year: 2024, import_source: 'plex' },
                matchedBy: 'plex_item_key'
              }
            ],
            wouldUpdate: [
              {
                item: { title: 'TMDB Movie', media_type: 'movie', year: 2023, tmdb_id: 12345, sectionId: '1', plex_item_key: '1:1002' },
                existing: { id: 102, title: 'TMDB Movie', media_type: 'movie', year: 2023, tmdb_id: 12345, import_source: 'tmdb' },
                matchedBy: 'tmdb_id'
              }
            ],
            wouldCreate: [
              {
                item: { title: 'New Plex Movie', media_type: 'movie', year: 2022, sectionId: '1', plex_item_key: '1:1003' },
                existing: null,
                matchedBy: null
              }
            ],
            conflict: [
              {
                item: { title: 'Conflict Movie', media_type: 'movie', year: 2021, sectionId: '1', plex_item_key: '1:1004' },
                existing: { id: 104, title: 'Conflict Movie', media_type: 'movie', year: 2021, import_source: 'manual' },
                matchedBy: 'title_year_conflict',
                reason: 'A same-title row exists, but strong identifiers disagree.'
              }
            ]
          }
        })
      });
    });
    await page.route('**/api/media/plex-reconciliation-sync/run', async (route) => {
      await route.fulfill({
        status: 202,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 901,
          job: { id: 901, status: 'queued', progress: null },
          processingMode: 'full_library_reconciliation_sync',
          readOnly: false,
          plexWriteback: false,
          importMutation: true
        })
      });
    });
    await page.route('**/api/media/sync-jobs/901/result', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 901,
          status: 'succeeded',
          job_type: 'plex_reconciliation_sync',
          provider: 'plex',
          summary: {
            processingMode: 'full_library_reconciliation_sync',
            readOnly: false,
            plexWriteback: false,
            importMutation: true,
            scanned: 4,
            alreadyLinked: 1,
            wouldUpdate: 1,
            wouldCreate: 1,
            conflict: 1,
            autoApplied: { created: 1, updated: 1, skippedAlreadyLinked: 1 },
            conflictReviewCount: 1,
            conflictReview: [
              {
                item: { title: 'Conflict Movie', media_type: 'movie', year: 2021, sectionId: '1', plex_item_key: '1:1004' },
                existing: { id: 104, title: 'Conflict Movie', media_type: 'movie', year: 2021, import_source: 'manual' },
                matchedBy: 'title_year_conflict',
                reason: 'A same-title row exists, but strong identifiers disagree.'
              }
            ]
          }
        })
      });
    });
    await page.route('**/api/media/plex-reconciliation-conflicts*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          provider: 'plex',
          processingMode: 'plex_reconciliation_conflict_review',
          status: 'open',
          count: conflictOpen ? 1 : 0,
          reviews: conflictOpen
            ? [
                {
                  id: 77,
                  existingMediaId: 104,
                  item: { title: 'Conflict Movie', media_type: 'movie', year: 2021, sectionId: '1', plex_item_key: '1:1004' },
                  existing: { id: 104, title: 'Conflict Movie', media_type: 'movie', year: 2021, import_source: 'manual' },
                  matchedBy: 'title_year_conflict',
                  reason: 'A same-title row exists, but strong identifiers disagree.'
                }
              ]
            : []
        })
      });
    });
    await page.route('**/api/media/plex-reconciliation-conflicts/77/resolve', async (route) => {
      const requestBody = route.request().postDataJSON();
      expect(requestBody).toMatchObject({ action: 'attach_existing', targetMediaId: 104 });
      conflictOpen = false;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          provider: 'plex',
          processingMode: 'plex_reconciliation_conflict_resolution',
          plexWriteback: false,
          importMutation: true,
          review: {
            id: 77,
            status: 'resolved',
            resolution: 'attach_existing',
            item: { title: 'Conflict Movie', media_type: 'movie', year: 2021 }
          }
        })
      });
    });

    try {
      await ensureLocalEdition(requestContext);
      await signInThroughUi(page, adminCredentials);
      await openLocalIntegrations(page);
      await openIntegrationsSection(page, 'Plex');
      await expect(page.getByRole('tablist', { name: 'Plex settings sections' })).toBeVisible();
      await page.getByRole('tab', { name: 'Sync', exact: true }).click();
      await expect(page.getByText('Plex library sync', { exact: true })).toBeVisible();
      await expect(page.getByText('Automatic: on/360m', { exact: true })).toBeVisible();
      await expect(activeSectionRoot(page).getByRole('textbox', { name: 'Scan Limit' })).toBeVisible();

      await page.getByRole('button', { name: 'Check now' }).click();

      await expect(page.getByText('PLEX CHECK: scanned 4 item(s) without changes.')).toBeVisible();
      await activeSectionRoot(page).locator('details').filter({ hasText: 'Linked' }).first().locator('summary').click();
      await activeSectionRoot(page).locator('details').filter({ hasText: 'Creates' }).first().locator('summary').click();
      await expect(page.getByText('Linked Movie', { exact: true })).toBeVisible();
      await expect(page.getByText('New Plex Movie')).toBeVisible();
      await expect(page.getByText('A same-title row exists, but strong identifiers disagree.').first()).toBeVisible();

      await page.getByRole('button', { name: 'Sync Plex Library' }).click();
      await expect(page.getByText('PLEX SYNC: job #901 created 1, updated 1, review 1.')).toBeVisible();
      await expect(page.getByText('Sync issues')).toBeVisible();
      await expect(page.getByText('Created', { exact: true })).toBeVisible();
      await expect(page.getByText('Updated', { exact: true })).toBeVisible();
      await expect(page.getByText('Needs review', { exact: true })).toBeVisible();
      await expect(page.getByText('Conflict review', { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Attach to existing' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Create separate title' })).toBeVisible();
      await page.getByRole('button', { name: 'Attach to existing' }).click();
      await expect(page.getByText('PLEX CONFLICT: attached the Plex identity to the existing title.')).toBeVisible();
      await expect(page.getByText('No open Plex conflicts match this view.')).toBeVisible();
      await expect(page.getByRole('button', { name: /apply/i })).toHaveCount(0);
    } finally {
      await requestContext.dispose();
    }
  });

  test('workspace integrations expose valuation and OCR ownership controls', async ({ page }) => {
    const adminCredentials = await ensureSavedAdminCredentials();
    const requestContext = await createAuthenticatedRequestContext(adminCredentials);
    try {
      await ensureLocalEdition(requestContext);
      await signInThroughUi(page, adminCredentials);
      await openLocalIntegrations(page);

      const tabs = page.getByRole('tablist', { name: 'Integration sections' });
      await expect(tabs.getByRole('tab')).toHaveText([
        'Audio',
        'Books',
        'Browser Companion',
        'MCP',
        'Games',
        'Movies & TV',
        'Estimated Value',
        'Capture'
      ]);

      await openIntegrationsSection(page, 'Browser Companion');
      await expectBrowserCompanionRelease(page);

      await openIntegrationsSection(page, 'OCR');
      await expect(page.getByText('Enable workspace OCR', { exact: true })).toBeVisible();
      await expect(activeSectionRoot(page).getByLabel(/OCR API Key/)).toBeVisible();

      await openIntegrationsSection(page, 'PriceCharting');
      await expect(page.getByText('Enable PriceCharting', { exact: true })).toBeVisible();
      await expect(activeSectionRoot(page).getByLabel(/API Key/)).toBeVisible();

      await openIntegrationsSection(page, 'eBay Browse');
      await expect(page.getByText('Enable eBay Browse', { exact: true })).toBeVisible();
      await expect(activeSectionRoot(page).getByLabel(/Client Secret/)).toBeVisible();

      await openIntegrationsSection(page, 'BookOrbit');
      await expect(page.getByText('BookOrbit connections', { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'New connection', exact: true })).toBeVisible();
      await expect(page.getByLabel('OPDS catalog path')).toHaveValue('/api/v1/opds');
      await page.goto('/dashboard?tab=admin-integrations&integration=ebay');
      await expect(page.getByRole('tab', { name: 'Estimated Value', exact: true })).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByRole('tab', { name: 'eBay Browse', exact: true })).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByLabel(/Client Secret/)).toBeVisible();
      await page.reload();
      await expect(page.getByRole('tab', { name: 'eBay Browse', exact: true })).toHaveAttribute('aria-selected', 'true');
    } finally {
      await requestContext.dispose();
    }
  });

  test('integration action results stay with the integration that produced them', async ({ page }) => {
    const adminCredentials = await ensureSavedAdminCredentials();
    await signInThroughUi(page, adminCredentials);
    await page.goto('/workspace/settings');
    await page.getByRole('button', { name: 'Integrations', exact: true }).click();

    await page.route('**/api/spaces/*/integrations/test-tmdb', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ authenticated: true, detail: 'Received 3 result(s)' })
      });
    });
    await page.route('**/api/spaces/*/integrations/test-games', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ authenticated: true, detail: 'Received 1 result(s)' })
      });
    });

    const tmdbResult = page.getByText('TMDB: Connected — Received 3 result(s)', { exact: true });
    const gamesResult = page.getByText('GAMES: Connected — Received 1 result(s)', { exact: true });
    await openIntegrationsSection(page, 'TMDB');
    await page.getByRole('button', { name: 'Test', exact: true }).click();
    await expect(tmdbResult).toBeVisible();

    for (const sectionName of ['Plex', 'Kavita']) {
      await openIntegrationsSection(page, sectionName);
      await expect(tmdbResult).toHaveCount(0);
    }

    await openIntegrationsSection(page, 'Games');
    await expect(tmdbResult).toHaveCount(0);
    await page.getByRole('button', { name: 'Test', exact: true }).click();
    await expect(gamesResult).toBeVisible();

    await openIntegrationsSection(page, 'OCR');
    await expect(tmdbResult).toHaveCount(0);
    await expect(gamesResult).toHaveCount(0);

    await openIntegrationsSection(page, 'TMDB');
    await expect(tmdbResult).toBeVisible();
    await expect(gamesResult).toHaveCount(0);
  });

  test('sensitive integration saves use a masked password dialog and retry after reauthentication', async ({ page }) => {
    const adminCredentials = await ensureSavedAdminCredentials();
    const runtimePasswordProof = randomBytes(24).toString('base64url');
    let integrationWrites = 0;
    let reauthenticationMatched = false;

    await signInThroughUi(page, adminCredentials);
    await page.goto('/workspace/settings');
    await page.getByRole('button', { name: 'Integrations', exact: true }).click();
    await openIntegrationsSection(page, 'eBay Browse');

    await page.route('**/api/spaces/*/integrations', async (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      integrationWrites += 1;
      if (integrationWrites === 1) {
        return route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({
            error: 'Recent password confirmation required',
            code: 'recent_reauthentication_required'
          })
        });
      }
      const payload = route.request().postDataJSON();
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          valuationProviders: {
            pricecharting: {},
            ebayBrowse: {
              enabled: Boolean(payload.eBayBrowseEnabled),
              apiUrl: payload.eBayBrowseApiUrl,
              clientId: payload.eBayBrowseClientId,
              clientSecretSet: true,
              marketplaceId: payload.eBayBrowseMarketplaceId
            }
          }
        })
      });
    });
    await page.route('**/api/auth/reauthenticate', async (route) => {
      reauthenticationMatched = route.request().postDataJSON()?.password === runtimePasswordProof;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    });

    await page.getByRole('button', { name: 'Save eBay Browse' }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirm your password' });
    await expect(dialog).toBeVisible();
    const passwordInput = dialog.getByLabel('Password');
    await expect(passwordInput).toHaveAttribute('type', 'password');
    await passwordInput.fill(runtimePasswordProof);
    await dialog.getByRole('button', { name: 'Confirm' }).click();

    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('eBay Browse settings saved')).toBeVisible();
    expect(reauthenticationMatched).toBe(true);
    expect(integrationWrites).toBe(2);
  });
});
