'use strict';

const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { test, expect } = require('@playwright/test');
const { createFreshUserCredentials, createAuthenticatedRequestContext, patchWithCsrf, postWithCsrf } = require('../helpers/auth');
const { deleteMediaByExactTitle, findExactMediaByTitle } = require('../helpers/media');
const { signInThroughUi } = require('../helpers/session');

test.use({ storageState: { cookies: [], origins: [] } });

test.describe('csv import browser regressions', () => {
  test('end user can edit, match, and idempotently Apply a staged CSV row', async ({ page }) => {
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

      const mappingResponse = page.waitForResponse(
        (response) =>
          response.url().endsWith(`/api/media/import-staging/${importPayload.batch.id}/mapping`) && response.request().method() === 'PATCH'
      );
      await page.getByRole('button', { name: 'Save mapping r1' }).click();
      expect((await mappingResponse).status()).toBe(200);
      await expect(page.getByRole('button', { name: 'Save mapping r2' })).toBeVisible();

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
      await expect(page.getByText('Row revision 4')).toBeVisible();

      const evidenceDir = path.resolve(__dirname, '..', '..', '..', 'artifacts', 'ui-evidence', 'file-import-apply-v3.32.6');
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
      const applyResponsePromise = page.waitForResponse(
        (response) =>
          response.url().endsWith(`/api/media/import-staging/${importPayload.batch.id}/apply`) && response.request().method() === 'POST'
      );
      await page.getByRole('button', { name: 'Apply reviewed rows' }).click();
      const applyResponse = await applyResponsePromise;
      expect(applyResponse.status()).toBe(200);
      const applyPayload = await applyResponse.json();
      expect(applyPayload?.run?.createdCount).toBe(1);
      const mobileHistoryHeading = page.getByRole('heading', { name: 'Apply history' });
      await expect(mobileHistoryHeading).toBeVisible();
      await expect(page.getByText(/Row 2 · created/)).toBeVisible();
      await mobileHistoryHeading.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(evidenceDir, 'apply-history-mobile-390x844.png') });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.reload();
      await page.getByRole('button', { name: new RegExp(path.basename(csvPath)) }).click();
      const desktopHistoryHeading = page.getByRole('heading', { name: 'Apply history' });
      await expect(desktopHistoryHeading).toBeVisible();
      await desktopHistoryHeading.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(evidenceDir, 'apply-history-desktop-1440x900.png') });

      const replayResponse = await postWithCsrf(
        requestContext,
        `/api/media/import-staging/${importPayload.batch.id}/apply`,
        applyResponse.request().postDataJSON()
      );
      expect(replayResponse.status()).toBe(200);
      expect((await replayResponse.json()).replayed).toBe(true);

      const stored = await findExactMediaByTitle(requestContext, notesTitle);
      expect(stored).not.toBeNull();

      const historyResponse = await requestContext.get(`/api/media/import-staging/${importPayload.batch.id}`);
      expect(historyResponse.status()).toBe(200);
      const history = await historyResponse.json();
      expect(history.batch.status).toBe('completed');
      expect(history.batch.applyRuns[0].outcomes[0].outcome).toBe('created');
    } finally {
      await deleteMediaByExactTitle(requestContext, title).catch(() => {});
      await deleteMediaByExactTitle(requestContext, `${title} Reviewed`).catch(() => {});
      await fs.unlink(csvPath).catch(() => {});
      await requestContext.dispose();
    }
  });

  test('successful staged rows stay committed while a failed row remains retryable', async () => {
    const credentials = await createFreshUserCredentials();
    const requestContext = await createAuthenticatedRequestContext(credentials);
    const suffix = Date.now();
    const titles = [`Playwright Partial Apply A ${suffix}`, `Playwright Partial Apply B ${suffix}`];
    const csvPath = path.resolve(__dirname, '..', '..', '..', 'tmp', `playwright-partial-apply-${suffix}.csv`);
    const csvBody = ['title,media_type,year,format', ...titles.map((title) => `"${title}",movie,2024,Blu-ray`)].join('\n');
    await fs.mkdir(path.dirname(csvPath), { recursive: true });
    await fs.writeFile(csvPath, csvBody, 'utf8');

    try {
      const csrfResponse = await requestContext.get('/api/auth/csrf-token');
      const csrfToken = (await csrfResponse.json()).csrfToken;
      const stageResponse = await requestContext.post('/api/media/import-staging', {
        headers: { 'x-csrf-token': csrfToken },
        multipart: {
          preset: 'collectz',
          file: { name: path.basename(csvPath), mimeType: 'text/csv', buffer: Buffer.from(csvBody) }
        }
      });
      expect(stageResponse.status()).toBe(201);
      const staged = (await stageResponse.json()).batch;
      expect(staged.rows).toHaveLength(2);

      const reviewedRows = [];
      for (const row of staged.rows) {
        const response = await patchWithCsrf(requestContext, `/api/media/import-staging/${staged.id}/rows/${row.id}`, {
          expectedRowRevision: row.rowRevision,
          expectedMappingRevision: staged.mappingRevision,
          proposed: row.proposed,
          included: true,
          selectedCandidateKey: 'create:new'
        });
        reviewedRows.push((await response.json()).row);
      }

      const partialResponse = await postWithCsrf(
        requestContext,
        `/api/media/import-staging/${staged.id}/apply`,
        {
          idempotencyKey: crypto.randomUUID(),
          expectedMappingRevision: staged.mappingRevision,
          rows: [
            { id: reviewedRows[0].id, expectedRowRevision: reviewedRows[0].rowRevision },
            { id: reviewedRows[1].id, expectedRowRevision: reviewedRows[1].rowRevision + 1 }
          ]
        },
        207
      );
      const partial = await partialResponse.json();
      expect(partial.run.createdCount).toBe(1);
      expect(partial.run.failedCount).toBe(1);

      const afterPartial = await requestContext.get(`/api/media/import-staging/${staged.id}`);
      const partialBatch = (await afterPartial.json()).batch;
      expect(partialBatch.rows.map((row) => row.applyStatus)).toEqual(['applied', 'failed']);

      const retryResponse = await postWithCsrf(requestContext, `/api/media/import-staging/${staged.id}/apply`, {
        idempotencyKey: crypto.randomUUID(),
        expectedMappingRevision: staged.mappingRevision,
        rows: [{ id: reviewedRows[1].id, expectedRowRevision: reviewedRows[1].rowRevision }]
      });
      expect((await retryResponse.json()).run.createdCount).toBe(1);

      const completedResponse = await requestContext.get(`/api/media/import-staging/${staged.id}`);
      const completed = (await completedResponse.json()).batch;
      expect(completed.status).toBe('completed');
      expect(completed.rows.every((row) => row.applyStatus === 'applied')).toBe(true);
      expect(completed.applyRuns).toHaveLength(2);
    } finally {
      for (const title of titles) await deleteMediaByExactTitle(requestContext, title).catch(() => {});
      await fs.unlink(csvPath).catch(() => {});
      await requestContext.dispose();
    }
  });
});
