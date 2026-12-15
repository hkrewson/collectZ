'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { createAuthenticatedRequestContext, createFreshUserCredentials, postWithCsrf } = require('../helpers/auth');
const { signInThroughUi } = require('../helpers/session');

test.use({ storageState: { cookies: [], origins: [] } });

test.describe('import browser regressions', () => {
  test('end user moves among route-backed overview, review, source, and file import areas', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ role: 'admin', noCache: true });
    const queuedSourceImports = [];

    await signInThroughUi(page, credentials);
    await page.route('**/api/media/sync-jobs?limit=50', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            id: 999998,
            provider: 'plex',
            status: 'failed',
            created_at: '2026-11-29T19:00:00.000Z',
            updated_at: '2026-11-29T19:02:00.000Z',
            progress: { total: 4, processed: 2, created: 1, updated: 0, skipped: 0, errorCount: 1 },
            summary: { errorCount: 1 }
          },
          {
            id: 999999,
            provider: 'bookorbit',
            status: 'succeeded',
            created_at: '2026-11-29T18:00:00.000Z',
            updated_at: '2026-11-29T18:05:00.000Z',
            progress: { total: 12, processed: 12, created: 9, updated: 0, skipped: 2, errorCount: 1 },
            summary: { completedWithErrors: true, completedWithSkips: true, duplicateTitleReviewRows: 3 }
          },
          {
            id: 999997,
            provider: 'kavita',
            status: 'succeeded',
            created_at: '2026-11-29T17:00:00.000Z',
            updated_at: '2026-11-29T17:04:00.000Z',
            progress: { total: 8, processed: 8, created: 2, updated: 6, skipped: 0, errorCount: 0 }
          },
          {
            id: 999996,
            provider: 'metron',
            status: 'succeeded',
            created_at: '2026-11-29T16:00:00.000Z',
            updated_at: '2026-11-29T16:04:00.000Z',
            progress: { total: 6, processed: 6, created: 1, updated: 5, skipped: 0, errorCount: 0 }
          }
        ])
      });
    });
    await page.route('**/api/dashboard/summary', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          scope: { space_id: 1, library_id: 1 },
          generated_at: '2026-11-29T19:03:00.000Z',
          providers: [
            { id: 'plex', label: 'Plex', configured: true, last_received_at: '2026-11-29T18:55:00.000Z' },
            { id: 'kavita', label: 'Kavita', configured: true },
            { id: 'books', label: 'Google Books', configured: true },
            { id: 'barcode', label: 'Barcode', configured: false },
            { id: 'comics', label: 'Comics', configured: true }
          ]
        })
      });
    });
    await page.route(/\/api\/spaces\/\d+\/integrations$/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          cwaOpdsUrl: 'http://private-cwa.local/opds',
          comicsProvider: 'metron',
          comicsApiKeySet: true,
          plexReconciliationSyncSettings: { enabled: true, intervalMinutes: 180 },
          tmdbApiKeySet: true,
          audioApiKeySet: false,
          gamesClientId: 'configured',
          gamesClientSecretSet: true,
          visionEnabled: true,
          visionApiKeySet: true,
          valuationProviders: {
            pricecharting: { enabled: true, apiKeySet: true },
            ebayBrowse: { enabled: false, clientId: '', clientSecretSet: false }
          }
        })
      });
    });
    await page.route('**/api/capture-items?status=new&limit=1', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items: [], review_counts: { all: 4 } })
      });
    });
    await page.route('**/api/capture-batches?status=active', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ batches: [{ id: 'overview-batch', status: 'ready' }] })
      });
    });
    await page.route('**/api/media/bookorbit-connections', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ connections: [{ id: 'bookorbit-overview', displayName: 'BookOrbit' }] })
      });
    });
    await page.route('**/api/media/import-kavita?async=true', async (route) => {
      queuedSourceImports.push('kavita');
      await route.fulfill({
        status: 202,
        contentType: 'application/json',
        body: JSON.stringify({ job: { id: 1000001, provider: 'kavita', status: 'queued' } })
      });
    });
    await page.route('**/api/media/import-comics?async=true', async (route) => {
      queuedSourceImports.push('metron');
      await route.fulfill({
        status: 202,
        contentType: 'application/json',
        body: JSON.stringify({ job: { id: 1000002, provider: 'metron', status: 'queued' } })
      });
    });
    await page.evaluate(() => {
      localStorage.setItem(
        'collectz_import_jobs',
        JSON.stringify([
          {
            id: 999999,
            provider: 'bookorbit',
            status: 'succeeded',
            progress: { total: 12, processed: 12, created: 9, updated: 0, skipped: 2, errorCount: 1 },
            summary: { completedWithErrors: true, completedWithSkips: true, duplicateTitleReviewRows: 3 }
          }
        ])
      );
    });
    await page.reload();
    await page.goto('/library/import');

    await expect(page.getByRole('heading', { name: 'Import', exact: true })).toBeVisible();
    const workspaceTabs = page.getByRole('tablist', { name: 'Import workspace' });
    await expect(workspaceTabs).toBeVisible();

    await expect(workspaceTabs.getByRole('tab', { name: 'Overview', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(workspaceTabs.getByRole('tab', { name: 'Review Queue', exact: true })).toBeVisible();
    await expect(workspaceTabs.getByRole('tab', { name: 'Connected Sources', exact: true })).toBeVisible();
    await expect(workspaceTabs.getByRole('tab', { name: 'File Import', exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Import health summary' }).getByText('5')).toBeVisible();
    await expect(page.getByText('4 captures · 1 batch')).toBeVisible();
    await expect(page.getByText('BookOrbit').first()).toBeVisible();
    await expect(page.getByText('Plex').first()).toBeVisible();
    await expect(page.getByText('Attention needed')).toHaveCount(2);
    await expect(page.getByText('bookorbit · Job #999999')).toBeVisible();
    await expect(page.getByText('plex · Job #999998')).toBeVisible();
    await expect(page.getByText('3 provider records need audit review.')).toBeVisible();
    await page.locator('.fixed.bottom-6.left-6').getByRole('button').click();
    const evidenceDir = process.env.COLLECTZ_UI_EVIDENCE_DIR;
    if (evidenceDir) {
      fs.mkdirSync(evidenceDir, { recursive: true });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(evidenceDir, 'overview-desktop-1440x900.png'), fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(evidenceDir, 'overview-mobile-390x844.png'), fullPage: true });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.waitForTimeout(400);
    }

    await workspaceTabs.getByRole('tab', { name: 'Overview', exact: true }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page).toHaveURL(/\/library\/import\/review$/);
    await expect(page.getByRole('tab', { name: 'Review Queue', exact: true })).toBeFocused();
    await expect(page.getByRole('tablist', { name: 'Review queue status' })).toBeVisible();
    await expect(page.getByLabel('Search review queue')).toBeVisible();

    await page.getByRole('tablist', { name: 'Import workspace' }).getByRole('tab', { name: 'File Import', exact: true }).click();
    await expect(page).toHaveURL(/\/library\/import\/files$/);
    const collectzPreset = page.getByRole('radio', { name: /^CollectZ CSV/ });
    const deliciousPreset = page.getByRole('radio', { name: /^Delicious Library/ });
    await expect(collectzPreset).toBeChecked();
    await expect(page.getByRole('button', { name: 'Choose CollectZ CSV file', exact: true })).toBeVisible();
    await expect(page.getByLabel('Starter template')).toHaveValue('mixed');
    await expect(page.getByRole('link', { name: 'Download Mixed media template', exact: true })).toBeVisible();
    await deliciousPreset.focus();
    await page.keyboard.press('Space');
    await expect(deliciousPreset).toBeChecked();
    await expect(page.getByRole('button', { name: 'Choose Delicious Library CSV file', exact: true })).toBeVisible();
    await expect(page.getByLabel('Starter template')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Download Mixed media template', exact: true })).toHaveCount(0);
    await expect(page.getByText('UPC, ISBN, ASIN, and provider identity before title fallback.')).toBeVisible();
    await page.getByText('CollectZ CSV', { exact: true }).click();
    if (evidenceDir) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(evidenceDir, 'files-desktop-1440x900.png'), fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(evidenceDir, 'files-mobile-390x844.png'), fullPage: true });
    }

    await page.getByRole('tablist', { name: 'Import workspace' }).getByRole('tab', { name: 'Connected Sources', exact: true }).click();
    await expect(page).toHaveURL(/\/library\/import\/sources$/);
    await expect(page.getByLabel('BookOrbit server')).toHaveValue('bookorbit-overview');
    await expect(page.getByText('Attention needed')).toHaveCount(2);
    await expect(page.getByRole('heading', { name: 'Collection sources', exact: true })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Collection sources' }).getByText('Kavita', { exact: true })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Collection sources' }).getByText('Metron', { exact: true })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Collection sources' }).getByText('CWA OPDS', { exact: true })).toBeVisible();
    await expect(page.getByText('Automatic every 3 hours')).toBeVisible();
    await expect(page.getByText('Manual sync only')).toHaveCount(2);
    await expect(page.getByText('Manual collection sync; metadata lookup on demand')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Enrichment services', exact: true })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Enrichment services' }).getByText('TMDB', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Recent collection-source activity', exact: true })).toBeVisible();
    await expect(page.getByText('kavita · Job #999997')).toBeVisible();
    await expect(page.getByText('metron · Job #999996')).toBeVisible();
    await expect(page.getByText('private-cwa.local')).toHaveCount(0);
    const collectionSources = page.getByRole('list', { name: 'Collection sources' });
    const kavitaSourceRow = collectionSources.getByRole('listitem').filter({ hasText: 'Kavita' });
    const metronSourceRow = collectionSources.getByRole('listitem').filter({ hasText: 'Metron' });
    await kavitaSourceRow.getByRole('button', { name: 'Sync now', exact: true }).click();
    await expect.poll(() => queuedSourceImports).toContain('kavita');
    await expect(kavitaSourceRow.getByText('Running', { exact: true })).toBeVisible();
    await metronSourceRow.getByRole('button', { name: 'Sync now', exact: true }).click();
    await expect.poll(() => queuedSourceImports).toEqual(['kavita', 'metron']);
    await expect(metronSourceRow.getByText('Running', { exact: true })).toBeVisible();
    if (evidenceDir) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await kavitaSourceRow.scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(evidenceDir, 'sources-desktop-1440x900.png'), fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(evidenceDir, 'sources-mobile-390x844.png'), fullPage: true });
    }

    await page.getByRole('tablist', { name: 'Import workspace' }).getByRole('tab', { name: 'Review Queue', exact: true }).click();
    await expect(page).toHaveURL(/\/library\/import\/review$/);
    await expect(page.getByRole('heading', { name: 'Import', exact: true })).toBeVisible();
    if (evidenceDir) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(evidenceDir, 'review-mobile-390x844.png'), fullPage: true });
    }
  });

  test('overview preserves partial evidence and offers a retry when one readback fails', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ noCache: true });
    await signInThroughUi(page, credentials);
    await page.route('**/api/media/sync-jobs?limit=50', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Temporarily unavailable' }) });
    });
    await page.route('**/api/dashboard/summary', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ providers: [{ id: 'plex', label: 'Plex', configured: true }] })
      });
    });
    await page.route('**/api/capture-items?status=new&limit=1', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ review_counts: { all: 2 } })
      });
    });
    await page.route('**/api/capture-batches?status=active', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ batches: [] }) });
    });
    await page.route('**/api/media/bookorbit-connections', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ connections: [] }) });
    });
    await page.route(/\/api\/spaces\/\d+\/integrations$/, async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) });
    });

    await page.goto('/library/import');
    await expect(page.getByRole('region', { name: 'Partial import health evidence' })).toContainText('recent import jobs');
    await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
    await expect(page.getByText('2 captures · 0 batches')).toBeVisible();
    await expect(page.getByText('Never run')).toBeVisible();
    await expect(page.getByText('No recent import jobs', { exact: true })).toBeVisible();
    await page.getByRole('tablist', { name: 'Import workspace' }).getByRole('tab', { name: 'Connected Sources', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Partial connected source evidence' })).toContainText('recent import jobs');
    await expect(page.getByText('Configuration changes require workspace integration-management permission.')).toBeVisible();
    await expect(page.getByText('No recent collection-source jobs', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeDisabled();
  });

  test('manual source syncs stay behind workspace integration management', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ role: 'user', noCache: true });
    const requestContext = await createAuthenticatedRequestContext(credentials);
    try {
      const response = await postWithCsrf(requestContext, '/api/media/import-comics?async=true', {}, 403);
      await expect(response.json()).resolves.toMatchObject({ error: 'Metron collection import requires workspace admin access' });
    } finally {
      await requestContext.dispose();
    }

    await signInThroughUi(page, credentials);
    await page.route('**/api/media/sync-jobs?limit=50', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{ id: 1000010, provider: 'metron', status: 'succeeded', created_at: '2026-12-02T01:00:00.000Z' }])
      });
    });
    await page.route('**/api/dashboard/summary', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ providers: [{ id: 'kavita', label: 'Kavita', configured: true }] })
      });
    });
    await page.route('**/api/capture-items?status=new&limit=1', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ review_counts: { all: 0 } }) });
    });
    await page.route('**/api/capture-batches?status=active', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ batches: [] }) });
    });
    await page.route('**/api/media/bookorbit-connections', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ connections: [] }) });
    });

    await page.goto('/library/import/sources');
    const collectionSources = page.getByRole('list', { name: 'Collection sources' });
    await expect(collectionSources.getByRole('listitem').filter({ hasText: 'Kavita' })).toBeVisible();
    await expect(collectionSources.getByRole('listitem').filter({ hasText: 'Metron' })).toBeVisible();
    await expect(
      collectionSources.getByRole('listitem').filter({ hasText: 'Kavita' }).getByRole('button', { name: 'Sync now', exact: true })
    ).toHaveCount(0);
    await expect(
      collectionSources.getByRole('listitem').filter({ hasText: 'Metron' }).getByRole('button', { name: 'Sync now', exact: true })
    ).toHaveCount(0);
  });

  test('file preset keeps one staging action and reports a rejected file without canonical mutation', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ noCache: true });
    await signInThroughUi(page, credentials);
    const navigation = page.getByRole('navigation');
    await expect(navigation.getByRole('button', { name: 'Search', exact: true })).toBeVisible();
    let requestedPath = '';
    const stagingResponse = Promise.withResolvers();
    await page.route('**/api/media/import-staging', async (route) => {
      requestedPath = new URL(route.request().url()).pathname;
      await stagingResponse.promise;
      await route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ error: 'Calibre file rejected' }) });
    });

    await navigation.getByRole('button', { name: 'Import', exact: true }).click();
    await page.getByRole('tab', { name: 'File Import' }).click();
    const calibrePreset = page.getByRole('radio', { name: /^Calibre / });
    try {
      await page.getByText('Calibre', { exact: true }).click();
      await expect(calibrePreset).toBeChecked();
      await page
        .getByLabel('Calibre file', { exact: true })
        .setInputFiles({ name: 'calibre-export.csv', mimeType: 'text/csv', buffer: Buffer.from('title,authors\nExample,Author') });
      await expect(page.getByRole('button', { name: 'Staging Calibre…', exact: true })).toBeDisabled();
    } finally {
      stagingResponse.resolve();
    }
    await expect(page.locator('pre[aria-live="polite"]')).toHaveText('Calibre file rejected');
    expect(requestedPath).toBe('/api/media/import-staging');
    await expect(page.getByRole('button', { name: 'Choose Calibre CSV file', exact: true })).toBeEnabled();
  });

  test('Blu-ray Import Review opens an ambiguous Work comparison and reloads matches on return', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ role: 'admin', noCache: true });
    await signInThroughUi(page, credentials);
    const batchId = '74657876-2222-4333-8444-555555555555';
    const batch = {
      id: batchId,
      source_provider: 'blu-ray.com',
      status: 'ready',
      received_item_count: 1,
      enriched_item_count: 1,
      applied_item_count: 0
    };
    const dvd = { media_id: 901, title: '300', year: 2007, owned_formats: ['dvd'] };
    const bluray = { media_id: 902, title: '300', year: 2007, owned_formats: ['bluray'] };
    let resolved = false;
    let comparisonOpened = false;
    let batchWrites = 0;
    await page.route('**/api/capture-batches?status=active', (route) => route.fulfill({ json: { batches: [batch] } }));
    await page.route(`**/api/capture-batches/${batchId}`, (route) =>
      route.fulfill({
        json: {
          batch,
          items: [
            {
              id: 801,
              title: '300 Blu-ray capture',
              classification: resolved ? 'existing_work' : 'needs_choice',
              decision: 'pending',
              status: 'new',
              disposition: 'owned',
              source_status: 'Owned',
              selected_media_id: resolved ? dvd.media_id : null,
              candidates: resolved ? [dvd] : [dvd, bluray],
              source_context: { enrichment_status: 'enriched', identifiers: { bluray_product_id: '700' } }
            }
          ]
        }
      })
    );
    await page.route(`**/api/capture-batches/${batchId}/items/*`, (route) => {
      batchWrites += 1;
      return route.fulfill({ status: 500, json: { error: 'Unexpected batch write' } });
    });
    await page.route('**/api/media/901/consolidation?candidate_id=902', (route) => {
      comparisonOpened = true;
      return route.fulfill({
        json: {
          survivor: { ...dvd, id: dvd.media_id },
          comparison: { ...bluray, id: bluray.media_id },
          plan: {
            survivor_title: '300',
            edition_count: 0,
            owned_copy_count: 0,
            warnings: [],
            editions: [],
            fields_to_review: [],
            legacy_record_ids: [],
            blockers: []
          }
        }
      });
    });

    const navigation = page.getByRole('navigation');
    await expect(navigation.getByRole('button', { name: 'Search', exact: true })).toBeVisible();
    await navigation.getByRole('button', { name: 'Import', exact: true }).click();
    await page.getByRole('tab', { name: 'Review Queue' }).click();
    await page.getByRole('button', { name: /Blu-ray collection/ }).click();
    const batchDrawer = page.getByTestId('capture-batch-review-drawer');
    await expect(batchDrawer.getByRole('list', { name: 'Edition results' }).getByText(/Multiple Work matches/)).toBeVisible();
    await expect(batchDrawer.getByRole('button', { name: 'Include', exact: true })).toHaveCount(0);
    await batchDrawer.getByLabel('Search editions').fill('300 700');
    await batchDrawer.getByLabel('Library match').selectOption('needs_choice');
    await batchDrawer.getByRole('button', { name: 'Compare in Library' }).click();
    const drawer = page.getByRole('dialog', { name: 'Library Consolidation' });
    await expect(drawer.getByRole('heading', { name: 'One Work with distinct Editions' })).toBeVisible();
    expect(comparisonOpened).toBe(true);
    resolved = true;
    await drawer.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(batchDrawer.getByLabel('Search editions')).toHaveValue('300 700');
    await expect(batchDrawer.getByLabel('Library match')).toHaveValue('needs_choice');
    await expect(batchDrawer.getByRole('button', { name: /Review selected edition.*300 Blu-ray capture/ })).toBeVisible();
    await batchDrawer.getByLabel('Library match').selectOption('existing_work');
    await expect(batchDrawer.getByRole('button', { name: '300 Blu-ray capture' })).toHaveAttribute('aria-current', 'true');
    await expect(batchDrawer.getByText(/Existing Work match/)).toBeVisible();
    await expect(batchDrawer.getByText(/Add a new Edition to the Work/)).toBeVisible();
    await expect(batchDrawer.getByRole('button', { name: 'Compare in Library' })).toHaveCount(0);
    await expect(batchDrawer.getByRole('button', { name: 'Apply included items' })).toBeDisabled();
    expect(batchWrites).toBe(0);
    await expect(page).toHaveURL(/\/library\/import\/review$/);
  });

  test('Blu-ray batch Apply leaves unreviewed editions in the list', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ noCache: true });
    await signInThroughUi(page, credentials);
    const batchId = '74657876-2222-4333-8444-777777777777';
    const batch = {
      id: batchId,
      source_provider: 'blu-ray.com',
      status: 'ready',
      received_item_count: 5,
      enriched_item_count: 5,
      applied_item_count: 0
    };
    const rows = ['DVD release', 'Blu-ray release', '4K release', 'Another edition', 'Another movie'].map((title, index) => ({
      id: index + 20,
      title,
      classification: index === 3 ? 'existing_work' : 'new_work',
      status: 'new',
      decision: 'pending',
      disposition: 'owned',
      source_status: 'Owned',
      candidates: index === 3 ? [{ media_id: 500, title: 'Matched film', year: 2007 }] : [],
      source_context: { enrichment_status: 'enriched', identifiers: { bluray_product_id: String(index + 700) } }
    }));
    await page.route('**/api/capture-batches?status=active', (route) => route.fulfill({ json: { batches: [batch] } }));
    await page.route(`**/api/capture-batches/${batchId}`, (route) => route.fulfill({ json: { batch, items: rows } }));
    await page.route(`**/api/capture-batches/${batchId}/items/*`, (route) => {
      const id = Number(new URL(route.request().url()).pathname.split('/').at(-1));
      const row = rows.find((entry) => entry.id === id);
      expect(route.request().postDataJSON()).toEqual({ decision: 'include' });
      row.decision = 'include';
      return route.fulfill({ json: { item: row } });
    });
    await page.route(`**/api/capture-batches/${batchId}/apply`, (route) => {
      const included = rows.filter(({ decision }) => decision === 'include');
      expect(included.map(({ id }) => id)).toEqual([20, 21, 22]);
      included.forEach((row) => {
        row.status = 'converted';
      });
      batch.applied_item_count = included.length;
      return route.fulfill({ json: { ok: true, results: included.map(({ id }) => ({ id, ok: true })) } });
    });
    await page.goto('/library/import/review');
    await page.getByRole('button', { name: /Blu-ray collection/ }).click();
    const drawer = page.getByTestId('capture-batch-review-drawer');
    const list = drawer.getByRole('list', { name: 'Edition results' });
    await expect(list.getByRole('listitem')).toHaveCount(5);
    await expect(list.getByText(/Existing Work match · Matched film/)).toBeVisible();
    for (const title of ['DVD release', 'Blu-ray release', '4K release']) {
      await list.getByRole('button', { name: title, exact: true }).click();
      const include = drawer.getByRole('button', { name: 'Include', exact: true });
      await include.click();
      await expect(include).toBeDisabled();
      await drawer.getByRole('button', { name: 'Back to editions' }).click();
    }
    await drawer.getByLabel('Review status').selectOption('include');
    await expect(list.getByRole('listitem')).toHaveCount(3);
    await drawer.getByRole('button', { name: 'Apply included items' }).click();
    await expect(drawer.getByLabel('Review status')).toHaveValue('unapplied');
    await expect(list.getByRole('listitem')).toHaveCount(2);
    await expect(list.getByRole('button', { name: 'Another edition' })).toBeVisible();
    await expect(list.getByRole('button', { name: 'Another movie' })).toBeVisible();
    await drawer.getByLabel('Review status').selectOption('applied');
    await expect(list.getByRole('listitem')).toHaveCount(3);
    await expect(drawer.getByRole('button', { name: 'Apply included items' })).toBeDisabled();
  });

  test('collection batch review filters evidence and requires explicit additional-copy confirmation', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ noCache: true });
    const batchId = '11111111-2222-4333-8444-555555555555';
    const batch = {
      id: batchId,
      source_provider: 'blu-ray.com',
      source_url: 'https://www.blu-ray.com/community/collection.php',
      status: 'collecting',
      review_status: 'ready_with_issues',
      current_page: 2,
      total_pages: 2,
      expected_item_count: null,
      received_item_count: 2,
      enriched_item_count: 1,
      enrichment_failed_item_count: 1,
      applied_item_count: 0,
      failed_item_count: 0
    };
    const editionId = '22222222-2222-4222-8222-222222222222';
    let visibleEditionId = editionId;
    let ownedDecision = 'pending';
    let additionalCopyEditionId = null;
    const staged = [];

    await signInThroughUi(page, credentials);
    await page.route('**/api/capture-batches?status=active', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ batches: [batch] }) });
    });
    await page.route(`**/api/capture-batches/${batchId}`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          batch,
          items: [
            {
              id: 801,
              title: 'Unconfirmed collection row',
              source_status: null,
              status: 'new',
              classification: 'needs_review',
              decision: 'pending',
              candidates: [],
              disposition: 'unknown',
              planned_outcome: 'The provider collection status is not recognized and needs review.',
              reason: 'The provider collection status is not recognized and needs review.',
              source_context: {
                enrichment_status: 'failed',
                enrichment_error: 'detail_challenge_detected_after_retry',
                identifiers: { bluray_product_id: '700' },
                page_metadata: { release_title: 'Unconfirmed collection row Blu-ray' }
              }
            },
            {
              id: 802,
              title: 'Explicitly owned edition',
              source_status: 'Owned',
              status: 'new',
              classification: 'exact_edition',
              disposition: 'owned',
              planned_outcome: 'Keep the existing copies and record the source details.',
              existing_edition_id: visibleEditionId,
              existing_owned_copy_count: 1,
              additional_copy_edition_id: additionalCopyEditionId,
              decision: ownedDecision,
              candidates: [],
              source_context: {
                url: 'https://www.blu-ray.com/movies/Explicitly-Owned-Edition/701/',
                captured_at: '2026-11-26T00:00:00.000Z',
                extension_version: '0.3.1',
                enrichment_status: 'enriched',
                ownership_basis: 'collection_page',
                identifiers: {
                  bluray_product_id: '701',
                  bluray_content_id: '1701',
                  upc: '012345678905',
                  asin: 'B012345678',
                  imdb_id: 'tt1234567'
                },
                page_metadata: {
                  release_title: 'Explicitly owned edition 4K Blu-ray',
                  media_format: '4K Ultra HD + Blu-ray',
                  edition: 'SteelBook',
                  country: 'United States',
                  release_details: {
                    studio: 'Example Studio',
                    year: '2026',
                    runtime: '120 min',
                    rating: 'Rated PG-13',
                    release_date: 'Nov 26, 2026'
                  },
                  specs: { video: '2160p HDR', audio: 'Dolby Atmos' },
                  ratings: { video: '4.5/5' }
                }
              }
            }
          ]
        })
      });
    });
    await page.route(`**/api/capture-batches/${batchId}/items/802`, async (route) => {
      const decision = route.request().postDataJSON();
      staged.push(decision);
      ownedDecision = decision.decision;
      additionalCopyEditionId = decision.additional_copy_edition_id || null;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ item: { id: 802, decision: 'include' } })
      });
    });

    await page.goto('/dashboard?tab=library-capture');
    await expect(page.getByRole('heading', { name: 'Collection batches' })).toBeVisible();
    await expect(page.getByText(/1 of 2 enriched · 1 need retry/i)).toBeVisible();
    await page.getByRole('button', { name: /Blu-ray collection/ }).click();

    await expect(page.getByRole('heading', { name: 'Blu-ray edition review' })).toBeVisible();
    const reviewDrawer = page.getByTestId('capture-batch-review-drawer');
    await expect(reviewDrawer.getByText(/Ready with issues/)).toBeVisible();
    await reviewDrawer.getByLabel('Library match').selectOption('unresolved');
    await reviewDrawer.getByRole('button', { name: 'Unconfirmed collection row', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Include', exact: true })).toBeDisabled();
    await reviewDrawer.getByRole('button', { name: 'Back to editions' }).click();
    await reviewDrawer.getByLabel('Library match').selectOption('exact_edition');
    await reviewDrawer.getByLabel('Search editions').fill('012345678905');
    await expect(reviewDrawer.getByText(/Exact Edition match · SteelBook/)).toBeVisible();
    await expect(reviewDrawer.getByText('Keep the existing copies and record the source details.')).toBeVisible();
    await reviewDrawer.getByRole('button', { name: 'Explicitly owned edition', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Explicitly owned edition', exact: true })).toBeVisible();
    await expect(reviewDrawer.getByText(/Exact Edition match/)).toBeVisible();
    await expect(page.getByText('4K Ultra HD + Blu-ray')).toBeVisible();
    await expect(page.getByText('SteelBook')).toBeVisible();
    await expect(page.getByText('012345678905')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Include', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Apply included items' })).toBeDisabled();
    await expect(reviewDrawer.getByText('1 copy already recorded.')).toBeVisible();
    await page.getByRole('button', { name: 'Include and add a copy', exact: true }).click();
    await expect(reviewDrawer.getByText('Add one physical copy to this Edition.')).toBeVisible();
    visibleEditionId = '33333333-3333-4333-8333-333333333333';
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(reviewDrawer.getByText('The Edition changed. Choose Include or confirm the additional copy again.')).toBeVisible();
    await page.getByRole('button', { name: 'Include and add a copy', exact: true }).click();
    await expect(reviewDrawer.getByText('Add one physical copy to this Edition.')).toBeVisible();
    await page.getByRole('button', { name: 'Include', exact: true }).click();
    await expect(reviewDrawer.getByText('Keep the existing copies and record the source details.')).toBeVisible();
    expect(staged).toEqual([
      { decision: 'include', additional_copy_edition_id: editionId },
      { decision: 'include', additional_copy_edition_id: visibleEditionId },
      { decision: 'include' }
    ]);
    await expect(page.getByText('Wait for collection traversal to finish before applying.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Apply included items' })).toBeDisabled();
    batch.status = 'ready';
    batch.current_page = 2;
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Apply included items' })).toBeEnabled();
    const evidenceDir = process.env.COLLECTZ_UI_EVIDENCE_DIR;
    if (evidenceDir) {
      fs.mkdirSync(evidenceDir, { recursive: true });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.screenshot({ path: path.join(evidenceDir, 'desktop-1440x900.png'), fullPage: true });
    }
    await reviewDrawer.getByRole('tab', { name: 'Technical' }).click();
    await expect(page.getByText('2160p HDR')).toBeVisible();
    await expect(page.getByText('Dolby Atmos')).toBeVisible();
    await reviewDrawer.getByRole('tab', { name: 'Source', exact: true }).click();
    await expect(page.getByText('B012345678')).toBeVisible();
    await expect(page.getByText('tt1234567')).toBeVisible();
    await reviewDrawer.getByRole('tab', { name: 'Provenance' }).click();
    await expect(page.getByText(/collection page established the provider collection state/i)).toBeVisible();
    if (evidenceDir) {
      await page.setViewportSize({ width: 768, height: 1024 });
      await reviewDrawer.getByRole('tab', { name: 'Overview' }).click();
      await page.screenshot({ path: path.join(evidenceDir, 'tablet-768x1024.png'), fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 });
      await reviewDrawer.getByRole('tab', { name: 'Editions' }).click();
      await expect(page.getByText('4K Ultra HD + Blu-ray')).toBeVisible();
      await page.screenshot({ path: path.join(evidenceDir, 'mobile-390x844.png'), fullPage: true });
    }
  });
});
