'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { createFreshUserCredentials } = require('../helpers/auth');
const { signInThroughUi } = require('../helpers/session');

test.use({ storageState: { cookies: [], origins: [] } });

test.describe('import browser regressions', () => {
  test('end user moves among route-backed overview, review, source, and file import areas', async ({ page }) => {
    const credentials = await createFreshUserCredentials();

    await signInThroughUi(page, credentials);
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
    await expect(page.getByText('Job #999999 · bookorbit · completed with errors')).toBeVisible();
    await expect(page.getByText('Review 3 provider records with duplicate or low-confidence metadata')).toBeVisible();
    const evidenceDir = process.env.COLLECTZ_UI_EVIDENCE_DIR;
    if (evidenceDir) {
      fs.mkdirSync(evidenceDir, { recursive: true });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.screenshot({ path: path.join(evidenceDir, 'overview-desktop-1440x900.png'), fullPage: true });
    }

    await workspaceTabs.getByRole('tab', { name: 'Overview', exact: true }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page).toHaveURL(/\/library\/import\/review$/);
    await expect(page.getByRole('tab', { name: 'Review Queue', exact: true })).toBeFocused();
    await expect(page.getByRole('tablist', { name: 'Review queue status' })).toBeVisible();
    await expect(page.getByLabel('Search review queue')).toBeVisible();

    await page.getByRole('tablist', { name: 'Import workspace' }).getByRole('tab', { name: 'File Import', exact: true }).click();
    await expect(page).toHaveURL(/\/library\/import\/files$/);
    await expect(page.getByRole('button', { name: 'Choose CSV File', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Choose Delicious CSV', exact: true })).toBeVisible();
    if (evidenceDir) {
      await page.setViewportSize({ width: 768, height: 1024 });
      await page.screenshot({ path: path.join(evidenceDir, 'files-tablet-768x1024.png'), fullPage: true });
    }

    await page.getByRole('tablist', { name: 'Import workspace' }).getByRole('tab', { name: 'Connected Sources', exact: true }).click();
    await expect(page).toHaveURL(/\/library\/import\/sources$/);
    await expect(page.getByText('A workspace administrator can add a BookOrbit connection under Integrations.')).toBeVisible();

    await page.getByRole('tablist', { name: 'Import workspace' }).getByRole('tab', { name: 'Review Queue', exact: true }).click();
    await expect(page).toHaveURL(/\/library\/import\/review$/);
    await expect(page.getByRole('heading', { name: 'Import', exact: true })).toBeVisible();
    if (evidenceDir) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: path.join(evidenceDir, 'review-mobile-390x844.png'), fullPage: true });
    }
  });

  test('collection batch review stays conflict-first and requires an importable collection state', async ({ page }) => {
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
    let ownedDecision = 'pending';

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
              planned_outcome: 'Create or reuse the exact edition, add an owned copy, and refresh valuation.',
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
      ownedDecision = 'include';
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
    await expect(page.getByRole('heading', { name: 'Unconfirmed collection row', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Include', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Next edition' })).toBeEnabled();
    await page.getByLabel('Show full collected set').check();
    await page.getByRole('button', { name: 'Next edition' }).click();
    await expect(page.getByRole('heading', { name: 'Explicitly owned edition', exact: true })).toBeVisible();
    await expect(page.getByText('4K Ultra HD + Blu-ray')).toBeVisible();
    await expect(page.getByText('SteelBook')).toBeVisible();
    await expect(page.getByText('012345678905')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Include', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Apply included items' })).toBeDisabled();
    await page.getByRole('button', { name: 'Include', exact: true }).click();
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
