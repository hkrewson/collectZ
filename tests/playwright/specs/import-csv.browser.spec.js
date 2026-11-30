'use strict';

const fs = require('fs/promises');
const path = require('path');
const { test, expect } = require('@playwright/test');
const { createFreshUserCredentials, createAuthenticatedRequestContext } = require('../helpers/auth');
const { deleteMediaByExactTitle, findExactMediaByTitle } = require('../helpers/media');
const { signInThroughUi } = require('../helpers/session');

test.use({ storageState: { cookies: [], origins: [] } });

test.describe('csv import browser regressions', () => {
  test('end user can edit and match a staged CSV row, then cancel without changing the library', async ({ page }) => {
    const credentials = await createFreshUserCredentials();
    const requestContext = await createAuthenticatedRequestContext(credentials);
    const title = `Playwright CSV Import ${Date.now()}`;
    const csvPath = path.resolve(__dirname, '..', '..', '..', 'tmp', `playwright-import-${Date.now()}.csv`);
    const csvBody = [
      'title,media_type,year,owned_formats,format,notes',
      `"${title.replace(/"/g, '""')}",movie,2024,"dvd|bluray|digital",Blu-ray,"Seeded browser CSV import coverage row."`
    ].join('\n');

    await fs.mkdir(path.dirname(csvPath), { recursive: true });
    await fs.writeFile(csvPath, csvBody, 'utf8');
    await deleteMediaByExactTitle(requestContext, title).catch(() => {});

    try {
      await signInThroughUi(page, credentials);
      await page.goto('/library/import/files');
      await expect(page.getByRole('heading', { name: 'Import', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Choose CollectZ CSV file', exact: true })).toBeVisible();

      const importResponsePromise = page.waitForResponse(
        (response) => response.url().includes('/api/media/import-staging') && response.request().method() === 'POST'
      );
      await page.getByLabel('CollectZ CSV file', { exact: true }).setInputFiles(csvPath);
      const importResponse = await importResponsePromise;
      expect(importResponse.status()).toBe(201);
      const importPayload = await importResponse.json();
      expect(importPayload?.batch?.id).toBeTruthy();
      expect(importPayload?.originalUploadRetained).toBe(false);
      await page.reload();
      await page.getByRole('button', { name: new RegExp(path.basename(csvPath)) }).click();
      const previewHeading = page.getByRole('heading', { name: path.basename(csvPath) });
      await expect(previewHeading).toBeVisible();
      await expect(page.getByRole('cell', { name: title, exact: true })).toBeVisible();
      await expect(page.getByText(/1 rows · 1 valid · 0 need attention/)).toBeVisible();
      await page.getByRole('button', { name: title, exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Review proposed record' })).toBeVisible();
      const includeSaveResponse = page.waitForResponse(
        (response) =>
          response.url().includes('/api/media/import-staging/') &&
          response.url().includes('/rows/') &&
          response.request().method() === 'PATCH'
      );
      await page.getByLabel('Include row 2').click();
      expect((await includeSaveResponse).status()).toBe(200);
      await expect(page.getByLabel('Include row 2')).toBeChecked();
      await page.getByRole('radio', { name: 'Create a new Work during a future Apply' }).check();
      const notesTitle = `${title} Reviewed`;
      await page.getByLabel('Proposed Title', { exact: true }).fill(notesTitle);
      const rowSaveResponse = page.waitForResponse(
        (response) =>
          response.url().includes('/api/media/import-staging/') &&
          response.url().includes('/rows/') &&
          response.request().method() === 'PATCH'
      );
      await page.getByRole('button', { name: 'Save row review' }).click();
      expect((await rowSaveResponse).status()).toBe(200);
      await expect(page.getByRole('button', { name: notesTitle, exact: true })).toBeVisible();
      await expect(page.getByText('Row revision 3')).toBeVisible();

      const mappingResponse = page.waitForResponse(
        (response) =>
          response.url().endsWith(`/api/media/import-staging/${importPayload.batch.id}/mapping`) && response.request().method() === 'PATCH'
      );
      await page.getByRole('button', { name: 'Save mapping r1' }).click();
      expect((await mappingResponse).status()).toBe(200);
      await expect(page.getByRole('button', { name: 'Save mapping r2' })).toBeVisible();

      const evidenceDir = path.resolve(__dirname, '..', '..', '..', 'artifacts', 'ui-evidence', 'file-import-review-v3.32.5');
      await fs.mkdir(evidenceDir, { recursive: true });
      await previewHeading.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(evidenceDir, 'staged-preview-desktop-1440x900.png') });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload();
      await page.getByRole('button', { name: new RegExp(path.basename(csvPath)) }).click();
      const mobilePreviewHeading = page.getByRole('heading', { name: path.basename(csvPath) });
      await expect(mobilePreviewHeading).toBeVisible();
      await mobilePreviewHeading.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(evidenceDir, 'staged-preview-mobile-390x844.png') });
      const stored = await findExactMediaByTitle(requestContext, title);
      expect(stored).toBeNull();

      const cancelResponsePromise = page.waitForResponse(
        (response) =>
          response.url().includes(`/api/media/import-staging/${importPayload.batch.id}`) && response.request().method() === 'DELETE'
      );
      await page.getByRole('button', { name: 'Cancel staging' }).click();
      expect((await cancelResponsePromise).status()).toBe(200);
      await expect(page.getByText('cancelled', { exact: true }).first()).toBeVisible();

      const historyResponse = await requestContext.get('/api/media/import-staging?limit=10');
      expect(historyResponse.status()).toBe(200);
      const history = await historyResponse.json();
      expect(history.batches.some((batch) => batch.id === importPayload.batch.id && batch.status === 'cancelled')).toBe(true);
    } finally {
      await deleteMediaByExactTitle(requestContext, title).catch(() => {});
      await fs.unlink(csvPath).catch(() => {});
      await requestContext.dispose();
    }
  });
});
