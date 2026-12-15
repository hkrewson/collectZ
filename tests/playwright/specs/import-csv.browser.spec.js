'use strict';

const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { test, expect } = require('@playwright/test');
const {
  createFreshUserCredentials,
  createAuthenticatedRequestContext,
  patchWithCsrf,
  postWithCsrf,
  requestWithCsrf
} = require('../helpers/auth');
const { deleteMediaByExactTitle, findExactMediaByTitle } = require('../helpers/media');
const { signInThroughUi } = require('../helpers/session');

async function stageBook(requestContext, { title, format, isbn, edition = '', region = '', asin = '' }) {
  const csrf = await requestContext.get('/api/auth/csrf-token');
  const response = await requestContext.post('/api/media/import-staging', {
    headers: { 'x-csrf-token': (await csrf.json()).csrfToken },
    multipart: {
      preset: 'collectz',
      file: {
        name: `${title} ${edition || region || format}.csv`,
        mimeType: 'text/csv',
        buffer: Buffer.from(
          `title,media_type,format,isbn,edition,region,asin\n"${title}",book,${format},${isbn},${edition},${region},${asin}`
        )
      }
    }
  });
  expect(response.status()).toBe(201);
  const { batch } = await response.json();
  const row = batch.rows[0];
  const endpoint = `/api/media/import-staging/${batch.id}`;
  const rowEndpoint = `${endpoint}/rows/${row.id}`;
  const review = (selectedCandidateKey, expected = 200) =>
    patchWithCsrf(
      requestContext,
      rowEndpoint,
      {
        expectedRowRevision: row.rowRevision,
        expectedMappingRevision: batch.mappingRevision,
        selectedCandidateKey
      },
      expected
    );
  const apply = (reviewed, idempotencyKey, expected = 200) =>
    postWithCsrf(
      requestContext,
      `${endpoint}/apply`,
      {
        idempotencyKey,
        expectedMappingRevision: batch.mappingRevision,
        rows: [{ id: row.id, expectedRowRevision: reviewed.rowRevision }]
      },
      expected
    );
  return { batch, rowEndpoint, review, apply };
}

test.use({ storageState: { cookies: [], origins: [] } });

test.describe('csv import browser regressions', () => {
  test('CollectZ preset offers valid type-specific starter templates', async ({ page }) => {
    const credentials = await createFreshUserCredentials();
    const requestContext = await createAuthenticatedRequestContext(credentials);

    try {
      await signInThroughUi(page, credentials);
      await page.goto('/library/import/files');

      const templateSelect = page.getByLabel('Starter template');
      await expect(templateSelect).toHaveValue('mixed');
      await expect(templateSelect.locator('option')).toHaveText(['Mixed media', 'Movies and TV', 'Books and comics', 'Audio', 'Games']);
      await templateSelect.selectOption('books-comics');

      const downloadLink = page.getByRole('link', { name: 'Download Books and comics template' });
      await expect(downloadLink).toHaveAttribute('href', /\/api\/media\/import\/template-csv\?template=books-comics$/);
      const evidenceDir = path.resolve(__dirname, '..', '..', '..', 'artifacts', 'ui-evidence', 'file-import-templates-v3.33.10');
      await fs.mkdir(evidenceDir, { recursive: true });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.screenshot({ path: path.join(evidenceDir, 'template-selector-desktop-1440x900.png') });
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(templateSelect).toBeVisible();
      await expect(downloadLink).toBeVisible();
      await templateSelect.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(evidenceDir, 'template-selector-mobile-390x844.png') });

      const response = await requestContext.get('/api/media/import/template-csv?template=books-comics');
      expect(response.status()).toBe(200);
      expect(response.headers()['content-type']).toContain('text/csv');
      expect(response.headers()['content-disposition']).toContain('collectz-books-comics-template.csv');
      const csv = await response.text();
      expect(csv).toContain('title,media_type');
      expect(csv).toContain('Groo: Death and Taxes 03,comic_book');

      const backwardCompatible = await requestContext.get('/api/media/import/template-csv');
      expect(backwardCompatible.status()).toBe(200);
      expect(backwardCompatible.headers()['content-disposition']).toContain('collectz-mixed-media-template.csv');
      expect(await backwardCompatible.text()).toContain('The Matrix,movie');

      const unsupported = await requestContext.get('/api/media/import/template-csv?template=events');
      expect(unsupported.status()).toBe(400);
      expect((await unsupported.json()).error).toBe('Unknown CollectZ CSV template');
    } finally {
      await requestContext.dispose();
    }
  });

  test('Delicious staging normalizes source types and pages beyond 500 rows', async ({ page }) => {
    const credentials = await createFreshUserCredentials();
    const requestContext = await createAuthenticatedRequestContext(credentials);
    const suffix = Date.now();
    const filename = `playwright-delicious-${suffix}.csv`;
    const typeCycle = ['Movie', 'VideoGame', 'Music', 'Book'];
    const rows = Array.from({ length: 525 }, (_, index) => {
      const type = typeCycle[index % typeCycle.length];
      return `"Delicious ${type} ${index}",${type},${String(100000000000 + index)},Nintendo NES,4`;
    });
    const csvBody = ['title,item type,EAN,platform,rating', ...rows].join('\n');
    let batchId = null;
    const existingTitle = 'Delicious Movie 0';

    try {
      await postWithCsrf(requestContext, '/api/media', { title: existingTitle, media_type: 'movie', owned_formats: ['digital'] }, 201);
      const csrfResponse = await requestContext.get('/api/auth/csrf-token');
      const csrfToken = (await csrfResponse.json()).csrfToken;
      const stageResponse = await requestContext.post('/api/media/import-staging', {
        headers: { 'x-csrf-token': csrfToken },
        multipart: {
          preset: 'delicious',
          file: { name: filename, mimeType: 'text/csv', buffer: Buffer.from(csvBody) }
        }
      });
      expect(stageResponse.status()).toBe(201);
      const staged = (await stageResponse.json()).batch;
      batchId = staged.id;
      expect(staged.validRowCount).toBe(525);
      expect(staged.invalidRowCount).toBe(0);
      expect(staged.rows).toHaveLength(25);
      expect(staged.rowPage).toMatchObject({ page: 1, pageSize: 25, pageCount: 21, totalRows: 525 });
      expect(staged.rows.slice(0, 4).map((row) => row.proposed.media_type)).toEqual(['movie', 'game', 'audio', 'book']);

      const invalidPreview = await postWithCsrf(
        requestContext,
        `/api/media/import-staging/${batchId}/rows/${staged.rows[0].id}/enrichment-preview`,
        {
          expectedRowRevision: staged.rows[0].rowRevision,
          expectedMappingRevision: staged.mappingRevision,
          proposed: { ...staged.rows[0].proposed, title: '' }
        },
        400
      );
      expect(invalidPreview.status()).toBe(400);
      expect((await invalidPreview.json()).error).toBe('A title is required.');

      const lastPageResponse = await requestContext.get(`/api/media/import-staging/${batchId}?page=21&pageSize=25`);
      expect(lastPageResponse.status()).toBe(200);
      const lastPage = (await lastPageResponse.json()).batch;
      expect(lastPage.rows).toHaveLength(25);
      expect(lastPage.rows[0].rowNumber).toBe(502);
      expect(lastPage.rows[24].rowNumber).toBe(526);

      await signInThroughUi(page, credentials);
      await page.goto('/library/import/files');
      await expect(page.getByText('Bring collection records into this library and review what needs a decision.')).toHaveCount(0);
      await expect(page.getByText('Editable review plan')).toHaveCount(0);
      await page.goto('/dashboard/review/intake?kind=files');
      await page.getByRole('link', { name: new RegExp(filename) }).click();
      await page.getByRole('button', { name: existingTitle, exact: true }).click();
      const drawer = page.getByTestId('staged-row-review-drawer');
      await expect(drawer).not.toContainText('Edit the normalized values');
      await expect(drawer).not.toContainText('Choose whether Apply should create a new record');
      await expect(drawer).not.toContainText('Changes stay staged until Apply');
      const proposedTab = drawer.getByRole('tab', { name: 'Proposed' });
      const suggestionsTab = drawer.getByRole('tab', { name: 'Suggestions' });
      const sourceTab = drawer.getByRole('tab', { name: 'Source' });
      const allFieldsTab = drawer.getByRole('tab', { name: 'All Fields' });
      await expect(proposedTab).toHaveAttribute('aria-selected', 'true');
      await proposedTab.press('ArrowRight');
      await expect(suggestionsTab).toHaveAttribute('aria-selected', 'true');
      await suggestionsTab.press('ArrowRight');
      await expect(sourceTab).toHaveAttribute('aria-selected', 'true');
      await expect(drawer).toContainText('item type: Movie → movie');
      await sourceTab.press('End');
      await expect(allFieldsTab).toHaveAttribute('aria-selected', 'true');
      await expect(drawer.getByText('Nintendo NES', { exact: true })).toBeVisible();
      await allFieldsTab.press('Home');
      await expect(proposedTab).toHaveAttribute('aria-selected', 'true');
      const mergeTarget = drawer.getByRole('radio', { name: /Merge with existing/ });
      await expect(mergeTarget).toBeEnabled();
      await mergeTarget.check();
      const exactCandidate = drawer.getByRole('radio', { name: new RegExp(`Merge with ${existingTitle}`) });
      await expect(exactCandidate).toBeVisible();
      await exactCandidate.check();
      await page.getByRole('button', { name: 'Close row review' }).click();

      const searchResponse = page.waitForResponse(
        (response) => response.url().includes(`/api/media/import-staging/${batchId}`) && response.url().includes('q=Delicious+Movie+524')
      );
      await page.getByPlaceholder('Search rows').fill('Delicious Movie 524');
      expect((await searchResponse).status()).toBe(200);
      await expect(page.getByRole('button', { name: 'Delicious Movie 524', exact: true })).toBeVisible();
      await expect(page.getByText('1–1 of 1')).toBeVisible();

      await page.getByPlaceholder('Search rows').fill('no staged row has this title');
      await expect(page.getByText('No rows match this view.')).toBeVisible();
      await expect(page.getByPlaceholder('Search rows')).toBeVisible();
    } finally {
      if (batchId) await requestWithCsrf(requestContext, 'DELETE', `/api/media/import-staging/${batchId}`, undefined).catch(() => {});
      await deleteMediaByExactTitle(requestContext, existingTitle).catch(() => {});
      await requestContext.dispose();
    }
  });

  test('end user can edit, match, and idempotently Apply a staged CSV row', async ({ page }) => {
    const credentials = await createFreshUserCredentials();
    const requestContext = await createAuthenticatedRequestContext(credentials);
    const title = `Playwright CSV Import ${Date.now()}`;
    const csvPath = path.resolve(__dirname, '..', '..', '..', 'tmp', `playwright-import-${Date.now()}.csv`);
    const csvBody = [
      'title,media_type,release_date,year,owned_formats,format,director,user_rating,overview,runtime,image_url,region,location,signed_by,notes',
      `"${title.replace(/"/g, '""')}",movie,2024-03-15,2024,"dvd|bluray|digital",Blu-ray,"Reviewed Director",9,"Reviewed staged metadata",123,https://example.test/poster.jpg,US,"Shelf A","Signer Name","Seeded browser CSV import coverage row."`
    ].join('\n');

    await fs.mkdir(path.dirname(csvPath), { recursive: true });
    await fs.writeFile(csvPath, csvBody, 'utf8');
    await deleteMediaByExactTitle(requestContext, title).catch(() => {});

    try {
      await signInThroughUi(page, credentials);
      await page.goto('/library/import/files');
      await expect(page.getByRole('heading', { name: 'Import', exact: true })).toBeVisible();
      const chooseFileButton = page.getByRole('button', { name: 'Choose CollectZ CSV file', exact: true });
      await expect(chooseFileButton).toBeEnabled();

      const importResponsePromise = page.waitForResponse(
        (response) => response.url().includes('/api/media/import-staging') && response.request().method() === 'POST'
      );
      const fileChooserPromise = page.waitForEvent('filechooser');
      await chooseFileButton.click();
      const fileChooser = await fileChooserPromise;
      await fileChooser.setFiles(csvPath);
      const importResponse = await importResponsePromise;
      expect(importResponse.status()).toBe(201);
      const importPayload = await importResponse.json();
      expect(importPayload?.batch?.id).toBeTruthy();
      await expect(page).toHaveURL(new RegExp(`/dashboard/review/file\\?file=${importPayload.batch.id}$`));
      await expect(page.getByRole('tablist', { name: 'Import workspace' })).toHaveCount(0);
      expect(importPayload?.originalUploadRetained).toBe(false);
      const evidenceDir = path.resolve(__dirname, '..', '..', '..', 'artifacts', 'ui-evidence', 'file-import-review-v3.33.9');
      await fs.mkdir(evidenceDir, { recursive: true });
      await expect(page).toHaveURL(new RegExp(`file=${importPayload.batch.id}`));
      await page.reload();
      const previewHeading = page.getByRole('heading', { name: path.basename(csvPath) });
      await expect(previewHeading).toBeVisible();
      await expect(page.getByRole('cell', { name: title, exact: true })).toBeVisible();
      await expect(page.getByRole('region', { name: 'Staged import summary' })).toContainText('1');

      const mappingResponse = page.waitForResponse(
        (response) =>
          response.url().endsWith(`/api/media/import-staging/${importPayload.batch.id}/mapping`) && response.request().method() === 'PATCH'
      );
      await page.getByRole('button', { name: 'Review mapping' }).click();
      await page.getByRole('button', { name: 'Save mapping r1' }).click();
      expect((await mappingResponse).status()).toBe(200);
      await expect(page.getByRole('button', { name: 'Save mapping r2' })).toBeVisible();

      await page.getByRole('button', { name: title, exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Review proposed record' })).toBeVisible();
      const reviewDrawer = page.getByTestId('staged-row-review-drawer');
      await expect(reviewDrawer).toBeVisible();
      await page.route(`**/api/media/import-staging/${importPayload.batch.id}/rows/*/enrichment-preview`, async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            preview: {
              status: 'suggestions',
              provider: { id: 'tmdb', label: 'TMDB' },
              confidence: 'medium',
              lookupPath: 'title_fallback',
              lookupStatus: 'tmdb:hit',
              providerItemId: 42,
              sourceUrl: 'https://www.themoviedb.org/movie/42',
              suggestions: [
                {
                  field: 'genre',
                  label: 'Genre',
                  currentValue: null,
                  suggestedValue: 'Action, Adventure',
                  provider: 'tmdb',
                  providerLabel: 'TMDB',
                  confidence: 'medium',
                  lookupPath: 'title_fallback',
                  sourceUrl: 'https://www.themoviedb.org/movie/42',
                  providerItemId: 42
                }
              ]
            }
          })
        });
      });
      const suggestionsTab = reviewDrawer.getByRole('tab', { name: 'Suggestions', exact: true });
      await suggestionsTab.click();
      await reviewDrawer.getByRole('button', { name: 'Find suggestions' }).click();
      await expect(reviewDrawer.getByText('TMDB · medium confidence')).toBeVisible();
      await expect(reviewDrawer.getByText('Action, Adventure', { exact: true })).toBeVisible();
      await page.screenshot({ path: path.join(evidenceDir, 'provider-suggestions-desktop-1440x900.png') });
      await reviewDrawer.getByRole('button', { name: 'Accept', exact: true }).click();
      await expect(reviewDrawer.getByText('Accepted values are in the proposal. Save the row review to keep them.')).toBeVisible();
      await reviewDrawer.getByRole('tab', { name: 'Proposed', exact: true }).click();
      const recordTab = reviewDrawer.getByRole('tab', { name: 'Record', exact: true });
      const metadataTab = reviewDrawer.getByRole('tab', { name: 'Metadata', exact: true });
      const editionTab = reviewDrawer.getByRole('tab', { name: 'Edition', exact: true });
      const identifiersTab = reviewDrawer.getByRole('tab', { name: 'Identifiers', exact: true });
      await expect(recordTab).toHaveAttribute('aria-selected', 'true');
      await expect(reviewDrawer.getByLabel('Proposed Release date')).toHaveValue('2024-03-15');
      const mediaTypeSelect = reviewDrawer.getByLabel('Proposed Media type');
      const formatSelect = reviewDrawer.getByLabel('Proposed Format');
      await expect(mediaTypeSelect).toHaveValue('movie');
      await expect(formatSelect).toHaveValue('bluray');
      await expect(reviewDrawer.getByRole('button', { name: 'DVD', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect(reviewDrawer.getByRole('button', { name: 'Blu-ray', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect(reviewDrawer.getByRole('button', { name: 'Digital', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await formatSelect.selectOption('dvd');
      await mediaTypeSelect.selectOption('book');
      await expect(formatSelect).toHaveValue('digital');
      await expect(reviewDrawer.getByRole('button', { name: 'Digital', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect(reviewDrawer.getByRole('button', { name: 'Paperback', exact: true })).toBeVisible();
      await expect(reviewDrawer.getByRole('button', { name: 'DVD', exact: true })).toHaveCount(0);
      await formatSelect.selectOption('epub');
      await expect(formatSelect).toHaveValue('epub');
      await expect(reviewDrawer.getByRole('button', { name: 'Digital', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await formatSelect.selectOption('pdf');
      await expect(formatSelect).toHaveValue('pdf');
      await mediaTypeSelect.selectOption('movie');
      await formatSelect.selectOption('bluray');
      await reviewDrawer.getByRole('button', { name: 'DVD', exact: true }).click();
      await expect(reviewDrawer.getByRole('button', { name: 'Digital', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await recordTab.press('ArrowRight');
      await expect(metadataTab).toHaveAttribute('aria-selected', 'true');
      await expect(reviewDrawer.getByLabel('Proposed Genre')).toHaveValue('Action, Adventure');
      await expect(reviewDrawer.getByLabel('Proposed Director')).toHaveValue('Reviewed Director');
      await expect(reviewDrawer.getByLabel('Proposed Your rating')).toHaveValue('9');
      await metadataTab.press('ArrowRight');
      await expect(editionTab).toHaveAttribute('aria-selected', 'true');
      await expect(reviewDrawer.getByLabel('Proposed Region')).toHaveValue('US');
      await editionTab.press('End');
      await expect(identifiersTab).toHaveAttribute('aria-selected', 'true');
      await expect(reviewDrawer).not.toContainText('Source and ownership');
      await identifiersTab.press('Home');
      await expect(recordTab).toHaveAttribute('aria-selected', 'true');
      await page.screenshot({ path: path.join(evidenceDir, 'proposal-record-desktop-1440x900.png') });
      await page.getByLabel('Include row 2', { exact: true }).click();
      await expect(page.getByLabel('Include row 2', { exact: true })).toBeChecked();
      await page.getByRole('radio', { name: /New record/ }).check();
      const notesTitle = `${title} Reviewed`;
      await page.getByLabel('Proposed Title', { exact: true }).fill(notesTitle);
      const rowSaveResponse = page.waitForResponse(
        (response) =>
          response.url().includes('/api/media/import-staging/') &&
          response.url().includes('/rows/') &&
          response.request().method() === 'PATCH'
      );
      await page.getByRole('button', { name: 'Save row review' }).click();
      const savedRowResponse = await rowSaveResponse;
      expect(savedRowResponse.status(), savedRowResponse.ok() ? undefined : (await savedRowResponse.json()).reason).toBe(200);
      await expect(page.getByRole('button', { name: notesTitle, exact: true })).toBeVisible();

      await previewHeading.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(evidenceDir, 'staged-preview-desktop-1440x900.png') });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/library/import?file=${importPayload.batch.id}`);
      await expect(page).toHaveURL(new RegExp(`/dashboard/review/file\\?file=${importPayload.batch.id}$`));
      const mobilePreviewHeading = page.getByRole('heading', { name: path.basename(csvPath) });
      await expect(mobilePreviewHeading).toBeVisible();
      await page.getByRole('button', { name: new RegExp(`^${notesTitle}`) }).click();
      const mobileReviewDrawer = page.getByTestId('staged-row-review-drawer');
      await expect(mobileReviewDrawer.getByRole('tab', { name: 'Record', exact: true })).toHaveAttribute('aria-selected', 'true');
      await expect(mobileReviewDrawer).toBeInViewport({ ratio: 0.9 });
      await expect(mobileReviewDrawer).toHaveCSS('opacity', '1');
      await page.screenshot({ path: path.join(evidenceDir, 'proposal-record-mobile-390x844.png') });
      await page.getByRole('button', { name: 'Close row review' }).click();
      await mobilePreviewHeading.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(evidenceDir, 'staged-preview-mobile-390x844.png') });
      const applyResponsePromise = page.waitForResponse(
        (response) =>
          response.url().endsWith(`/api/media/import-staging/${importPayload.batch.id}/apply`) && response.request().method() === 'POST'
      );
      await page.getByRole('button', { name: 'Apply ready (1)' }).click();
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
      await expect(page).toHaveURL(new RegExp(`file=${importPayload.batch.id}`));
      await page.reload();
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
      const detailResponse = await requestContext.get(`/api/media/${stored.id}`);
      expect(detailResponse.status()).toBe(200);
      const detail = await detailResponse.json();
      expect(String(detail.release_date).slice(0, 10)).toBe('2024-03-15');
      expect(detail.director).toBe('Reviewed Director');
      expect(Number(detail.user_rating)).toBe(9);
      expect(Number(detail.runtime)).toBe(123);
      expect(detail.poster_path).toBe('https://example.test/poster.jpg');
      expect(detail.owned_formats).toEqual(['dvd', 'bluray', 'digital']);
      expect(detail.location).toBe('Shelf A');
      expect(detail.signed_by).toBe('Signer Name');
      const editionsResponse = await requestContext.get(`/api/media/${stored.id}/editions`);
      expect(editionsResponse.status()).toBe(200);
      const editionsPayload = await editionsResponse.json();
      expect(editionsPayload.editions).toHaveLength(1);
      expect(String(editionsPayload.editions[0].release_date).slice(0, 10)).toBe('2024-03-15');
      expect(editionsPayload.editions[0].technical_facts?.region).toBe('US');
      expect(editionsPayload.editions[0].owned_copies[0].location).toBe('Shelf A');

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

  test('staged PDF can add a separate Edition to an EPUB Work with the same ISBN', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ noCache: true });
    const requestContext = await createAuthenticatedRequestContext(credentials);
    const title = `Staged ebook formats ${Date.now()}`;
    const isbn = '9780140328721';

    const stage = (format) => stageBook(requestContext, { title, format, isbn });

    try {
      const epub = await stage('EPUB');
      const createdReview = (await (await epub.review('create:new')).json()).row;
      const created = (await (await epub.apply(createdReview, crypto.randomUUID())).json()).run;
      expect(created.createdCount).toBe(1);
      const mediaId = created.outcomes[0].mediaId;
      const readEditions = async () => (await (await requestContext.get(`/api/media/${mediaId}/editions`)).json()).editions;
      const [originalEdition] = await readEditions();
      const originalCopy = originalEdition.owned_copies[0];

      const pdf = await stage('PDF');
      const { row } = await (await requestContext.get(pdf.rowEndpoint)).json();
      const [work] = row.match.candidates;
      const [blocked] = work.editions;
      expect(work.mediaId).toBe(mediaId);
      expect(work.confidence).toBe('high');
      expect(blocked).toMatchObject({ id: originalEdition.id, formatConflict: true, exactIdentifier: false });
      await pdf.review(blocked.candidateKey, 409);
      await pdf.review(blocked.ownedCopies[0].candidateKey, 409);

      await page.context().addCookies((await requestContext.storageState()).cookies);
      await page.goto('/dashboard/review/intake?kind=files');
      await page.getByRole('link', { name: new RegExp(pdf.batch.filename) }).click();
      await page.getByRole('button', { name: title, exact: true }).click();
      const drawer = page.getByTestId('staged-row-review-drawer');
      await drawer.getByRole('radio', { name: 'Merge with existing' }).check();
      await expect(drawer.getByRole('radio', { name: /Existing Edition: EPUB/i })).toBeDisabled();
      await expect(drawer.getByRole('radio', { name: /Owned Copy 1/ })).toBeDisabled();
      await expect(drawer.getByText(/Choose the Work to add a separate Edition/)).toBeVisible();
      await drawer.getByRole('radio', { name: `Merge with ${title}`, exact: true }).check();
      await drawer.getByRole('checkbox', { name: 'Include row 2' }).check();
      const saveResponse = page.waitForResponse(
        (response) => response.url().endsWith(pdf.rowEndpoint) && response.request().method() === 'PATCH'
      );
      await drawer.getByRole('button', { name: 'Save row review' }).click();
      const saved = await saveResponse;
      expect(saved.status()).toBe(200);
      const reviewed = (await saved.json()).row;
      expect(reviewed.selectedCandidateKey).toBe(work.candidateKey);

      const key = crypto.randomUUID();
      const applied = await (await pdf.apply(reviewed, key)).json();
      expect(applied.run.createdCount).toBe(0);
      expect(applied.run.outcomes[0].mediaId).toBe(mediaId);
      const editions = await readEditions();
      expect(editions).toHaveLength(2);
      expect(editions.find(({ id }) => id === originalEdition.id).owned_copies.map(({ id }) => id)).toEqual([originalCopy.id]);
      const pdfEdition = editions.find(({ format_label }) => format_label === 'PDF');
      expect(pdfEdition.owned_copies).toHaveLength(1);
      expect(pdfEdition.owned_copies[0].id).not.toBe(originalCopy.id);
      const replay = await (await pdf.apply(reviewed, key)).json();
      expect(replay.replayed).toBe(true);
      const editionInventory = (rows) => rows.map(({ id, owned_copies }) => [id, owned_copies.map((copy) => copy.id)]);
      expect(editionInventory(await readEditions())).toEqual(editionInventory(editions));

      const epubReplay = await stage('EPUB');
      const { row: replayRow } = await (await requestContext.get(epubReplay.rowEndpoint)).json();
      const [matchedWork] = replayRow.match.candidates;
      expect(matchedWork.editions.find(({ id }) => id === originalEdition.id).exactIdentifier).toBe(true);
      expect(matchedWork.editions.find(({ id }) => id === pdfEdition.id).formatConflict).toBe(true);
    } finally {
      await deleteMediaByExactTitle(requestContext, title).catch(() => {});
      await requestContext.dispose();
    }
  });

  test('staged copy links retain their original Edition through consolidation and Undo', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ role: 'admin', noCache: true });
    const requestContext = await createAuthenticatedRequestContext(credentials);
    const title = `Staged copy origins ${Date.now()}`;
    const input = { title, format: 'EPUB', isbn: '9780140328721' };
    try {
      const first = await stageBook(requestContext, { ...input, edition: 'First source' });
      const created = await (await first.review('create:new')).json();
      const { run } = await (await first.apply(created.row, crypto.randomUUID())).json();
      const mediaId = run.outcomes[0].mediaId;
      const readEditions = async () => (await (await requestContext.get(`/api/media/${mediaId}/editions`)).json()).editions;
      const [firstEdition] = await readEditions();
      const second = await stageBook(requestContext, { ...input, edition: 'Second source' });
      const secondMatch = (await (await requestContext.get(second.rowEndpoint)).json()).row.match;
      const work = secondMatch.candidates.find((entry) => entry.mediaId === mediaId);
      const secondReview = await (await second.review(work.candidateKey)).json();
      await second.apply(secondReview.row, crypto.randomUUID());
      const secondEdition = (await readEditions()).find(({ id }) => id !== firstEdition.id);
      const firstCopy = firstEdition.owned_copies[0].id;
      const secondCopy = secondEdition.owned_copies[0].id;

      const evidence = await stageBook(requestContext, { ...input, region: 'US', asin: 'B00STG3376' });
      const copyCandidateKey = `copy:${secondCopy}`;
      const reviewedBeforeGroup = (await (await evidence.review(copyCandidateKey)).json()).row;
      const endpoint = `/api/media/${mediaId}/edition-consolidation`;
      const pair = { survivor_id: firstEdition.id, compared_id: secondEdition.id };
      const preview = await (await requestContext.get(`${endpoint}?${new URLSearchParams(pair)}`)).json();
      expect(preview.review.blockers).toEqual([]);
      await postWithCsrf(requestContext, '/api/auth/reauthenticate', { password: credentials.password });
      const receipt = await (
        await postWithCsrf(requestContext, `${endpoint}/apply`, {
          ...pair,
          fingerprint: preview.review.fingerprint,
          confirmed_same_release: true
        })
      ).json();
      const rejected = await (await evidence.apply(reviewedBeforeGroup, crypto.randomUUID(), 207)).json();
      expect(rejected.run.outcomes[0].errorCode).toBe('STALE_TARGET');

      const grouped = await readEditions();
      expect(grouped).toHaveLength(1);
      expect(grouped[0].owned_copies.map(({ id }) => id).sort()).toEqual([firstCopy, secondCopy].sort());
      const current = (await (await requestContext.get(evidence.rowEndpoint)).json()).row;
      const [visibleEdition] = current.match.candidates.find((entry) => entry.mediaId === mediaId).editions;
      expect(visibleEdition.id).toBe(firstEdition.id);
      expect(visibleEdition.ownedCopies.find(({ id }) => id === secondCopy)).toMatchObject({
        sourceEditionId: secondEdition.id,
        sourceEditionName: 'Second source'
      });

      await page.context().addCookies((await requestContext.storageState()).cookies);
      await page.goto('/dashboard/review/intake?kind=files');
      await page.getByRole('link', { name: evidence.batch.filename, exact: false }).click();
      await page.getByRole('button', { name: title, exact: true }).click();
      const drawer = page.getByTestId('staged-row-review-drawer');
      await expect(drawer.getByRole('radio', { name: /Original Edition: Second source/ })).toBeChecked();
      const saved = page.waitForResponse(
        (response) => response.url().endsWith(evidence.rowEndpoint) && response.request().method() === 'PATCH'
      );
      await drawer.getByRole('button', { name: 'Save row review' }).click();
      const response = await saved;
      expect(response.status()).toBe(200);
      const reviewed = (await response.json()).row;
      const key = crypto.randomUUID();
      const applied = await (await evidence.apply(reviewed, key)).json();
      expect(applied.run.outcomes[0]).toMatchObject({ plannedAction: 'link_copy', mediaId });
      await postWithCsrf(requestContext, `${endpoint}/undo`, { operation_id: receipt.id });
      expect((await (await evidence.apply(reviewed, key)).json()).replayed).toBe(true);

      const restored = await readEditions();
      expect(restored).toHaveLength(2);
      const originalSurvivor = restored.find(({ id }) => id === firstEdition.id);
      const originalSource = restored.find(({ id }) => id === secondEdition.id);
      expect(originalSurvivor.technical_facts.region).toBeUndefined();
      expect(originalSource.technical_facts.region).toBe('US');
      const importedIdentifier = expect.objectContaining({ scheme: 'amazon.asin', normalized_value: 'b00stg3376' });
      expect(originalSurvivor.identifiers).not.toContainEqual(importedIdentifier);
      expect(originalSource.identifiers).toContainEqual(importedIdentifier);
      expect(originalSurvivor.owned_copies.map(({ id }) => id)).toEqual([firstCopy]);
      expect(originalSource.owned_copies.map(({ id }) => id)).toEqual([secondCopy]);
    } finally {
      await deleteMediaByExactTitle(requestContext, title).catch(() => {});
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
