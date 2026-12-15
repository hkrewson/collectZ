'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { createAuthenticatedRequestContext, createFreshUserCredentials, postWithCsrf } = require('../helpers/auth');
const { signInThroughUi } = require('../helpers/session');

test.use({ storageState: { cookies: [], origins: [] } });

test.describe('import browser regressions', () => {
  test('Import opens on file upload and Dashboard is the home for review', async ({ page }) => {
    await signInThroughUi(page, await createFreshUserCredentials({ role: 'admin', noCache: true }));
    await page.route('**/api/media/sync-jobs?limit=50', (route) =>
      route.fulfill({ json: [{ id: 999998, provider: 'plex', status: 'failed', updated_at: '2026-11-29T19:02:00.000Z' }] })
    );
    await page.route('**/api/media/sync-jobs/999998/result', (route) =>
      route.fulfill({ json: { id: 999998, provider: 'plex', status: 'failed', error: 'Connection unavailable' } })
    );
    await page.getByRole('navigation').getByRole('button', { name: 'Import', exact: true }).click();
    const tabs = page.getByRole('tablist', { name: 'Import workspace' });
    await expect(tabs.getByRole('tab', { name: 'File import' })).toHaveAttribute('aria-selected', 'true');
    await expect(tabs.getByRole('tab')).toHaveText(['File import', 'Activity']);
    await tabs.getByRole('tab', { name: 'File import' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(tabs.getByRole('tab', { name: 'Activity' })).toBeFocused();
    const sourceFilter = page.getByRole('combobox', { name: 'Run source' });
    const statusFilter = page.getByRole('combobox', { name: 'Run status' });
    await statusFilter.selectOption('failed');
    const failedJob = page.getByRole('button', { name: /plex.*999998/i });
    await expect(failedJob).toBeVisible();
    const [sourceBox, statusBox] = await Promise.all([sourceFilter.boundingBox(), statusFilter.boundingBox()]);
    expect(sourceBox.y).toBe(statusBox.y);
    await failedJob.click();
    const syncDetail = page.getByTestId('sync-job-detail-drawer');
    await expect(syncDetail).toContainText('Connection unavailable');
    await syncDetail.getByText('JSON', { exact: true }).click();
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await syncDetail.getByRole('button', { name: 'Copy JSON' }).click();
    await expect(syncDetail.getByText('Copied JSON', { exact: true })).toBeVisible();
    expect(JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))).toMatchObject({ id: 999998, status: 'failed' });
    await page.goBack();
    await expect(tabs.getByRole('tab', { name: 'File import' })).toHaveAttribute('aria-selected', 'true');

    await page.getByRole('navigation').getByRole('button', { name: 'Dashboard', exact: true }).click();
    await page.getByRole('tab', { name: 'Review', exact: true }).click();
    await page.getByRole('link', { name: /^Staged files/ }).click();
    await expect(page).toHaveURL(/\/dashboard\/review\/intake\?kind=files$/);
    await expect(page.getByRole('tab', { name: 'Staged files' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('textbox', { name: 'Search staged files' })).toBeVisible();
    await expect(tabs).toHaveCount(0);
    await page.getByRole('link', { name: 'Back to Review', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'Review', exact: true })).toHaveAttribute('aria-selected', 'true');
    await page.goto('/library/import/sources');
    await expect(page).toHaveURL(/\/library\/import\/activity$/);
    await expect(page.getByRole('button', { name: 'Manage integrations' })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(tabs.getByRole('tab', { name: 'Activity' })).toBeVisible();
  });

  test('Activity retains file history when runs are unavailable and can refresh', async ({ page }) => {
    await signInThroughUi(page, await createFreshUserCredentials({ noCache: true }));
    let available = false;
    await page.route('**/api/media/sync-jobs?limit=50', (route) =>
      available ? route.fulfill({ json: [] }) : route.fulfill({ status: 500, json: { error: 'Unavailable' } })
    );
    await page.route('**/api/media/import-staging?limit=50', (route) =>
      route.fulfill({ json: { batches: [{ id: 'file-fixture', filename: 'Library export.csv', rowCount: 2, status: 'completed' }] } })
    );
    await page.goto('/library/import/activity');
    await expect(page.getByRole('alert')).toContainText('Could not load import runs.');
    await page.getByRole('tab', { name: 'Files', exact: true }).click();
    await expect(page.getByRole('link', { name: /Library export.csv/ })).toHaveAttribute(
      'href',
      '/dashboard/review/file?file=file-fixture'
    );
    available = true;
    await page.getByRole('button', { name: 'Refresh' }).click();
    await page.getByRole('tab', { name: 'Runs', exact: true }).click();
    await expect(page.getByText('No matching import runs.')).toBeVisible();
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
    await page.goto('/library/import/sources');
    await expect(page.getByRole('tab', { name: 'Activity' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('button', { name: 'Manage integrations' })).toHaveCount(0);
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
    await page.getByRole('tab', { name: 'File import' }).click();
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
    await page.route('**/api/capture-batches?status=active&**', (route) => route.fulfill({ json: { batches: [batch] } }));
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
    await navigation.getByRole('button', { name: 'Dashboard', exact: true }).click();
    await page.getByRole('link', { name: /^Collection batches/ }).click();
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
    await expect(page).toHaveURL(/\/dashboard\/review\/intake\?kind=batches$/);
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
    await page.route('**/api/capture-batches?status=active&**', (route) => route.fulfill({ json: { batches: [batch] } }));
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
    await page.goto('/library/import/review?kind=batches');
    await expect(page).toHaveURL(/\/dashboard\/review\/intake\?kind=batches$/);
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
    await page.route('**/api/capture-batches?status=active&**', async (route) => {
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
    await page.getByRole('tab', { name: 'Collection batches' }).click();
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
