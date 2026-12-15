'use strict';
/* global document, window */
const fs = require('fs');
const { test, expect, request: playwrightRequest } = require('@playwright/test');
const {
  AUTH_STATE_PATH,
  createFreshUserCredentials,
  createAuthenticatedRequestContext,
  createRequestContextFromStorageState,
  ensureAuthenticatedAdminStorageState,
  fetchCsrfToken,
  patchWithCsrf,
  postWithCsrf,
  requestWithCsrf
} = require('../helpers/auth');
const { getWorkspaceIntegrationSettings, updateWorkspaceIntegrationSettings } = require('../helpers/integrations');
const { createLibraryInActiveScope, runBackendNodeScript, updateSupportSessionStateForRequestContext } = require('../helpers/support');
const { deleteMediaByExactTitle, findExactMediaByTitle } = require('../helpers/media');

const PLAYWRIGHT_BASE_URL = process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:3000';
const PLAYWRIGHT_E2E_BYPASS_TOKEN = String(process.env.PLAYWRIGHT_E2E_BYPASS_TOKEN || '').trim();
const LIBRARY_SEARCH_PLACEHOLDER = 'Search title, creator, or identifier…';

function buildBypassHeaders() {
  return PLAYWRIGHT_E2E_BYPASS_TOKEN ? { 'x-playwright-e2e-bypass': PLAYWRIGHT_E2E_BYPASS_TOKEN } : undefined;
}

async function createSavedAdminRequestContext() {
  const seedContext = await playwrightRequest.newContext({
    baseURL: PLAYWRIGHT_BASE_URL,
    extraHTTPHeaders: buildBypassHeaders()
  });
  try {
    const adminState = await ensureAuthenticatedAdminStorageState(seedContext);
    return createRequestContextFromStorageState(adminState.storageStatePath);
  } finally {
    await seedContext.dispose();
  }
}

async function addSavedAdminCookies(page, requestContext = null) {
  const storageState = requestContext ? await requestContext.storageState() : JSON.parse(fs.readFileSync(AUTH_STATE_PATH, 'utf8'));
  await page.context().addCookies(storageState.cookies || []);
}

function getLibrarySearchInput(page) {
  return page.getByPlaceholder(LIBRARY_SEARCH_PLACEHOLDER);
}

async function openAddMediaDrawer(page, buttonName) {
  const heading = page.getByRole('heading', { name: /add to library/i });
  await expect(async () => {
    const button = page.getByRole('button', { name: buttonName, exact: true });
    await expect(button).toBeVisible();
    await expect(button).toBeEnabled();
    await button.click();
    await expect(heading).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 10000 });
}

const seedEdition = (id, label, format, provider, upc = '', isbn = '', formatLabel = label) =>
  JSON.parse(
    runBackendNodeScript(
      `
  const pool = require('./db/pool');
  const { withAuthorizedScopeTransaction } = require('./db/scopeBroker');
  const { seedReviewedEdition } = require('./scripts/work-consolidation-smoke');
  (async () => {
    const mediaId = Number(process.argv[1]);
    const movie = (await pool.query('SELECT space_id, library_id, added_by, media_type FROM media WHERE id = $1', [mediaId])).rows[0];
    const scope = { spaceId: movie.space_id, libraryId: movie.library_id };
    const record = await withAuthorizedScopeTransaction(pool, scope, movie.added_by, (db) => seedReviewedEdition(
      db, scope, movie.added_by, mediaId,
      { label: process.argv[2], format: process.argv[3], provider: process.argv[4], upc: process.argv[5], isbn: process.argv[6], formatLabel: process.argv[7], workKind: movie.media_type }
    ));
    console.log(JSON.stringify(record));
  })().catch((error) => { console.error(error.message); process.exitCode = 1; }).finally(() => pool.end());
`,
      [String(id), label, format, provider, upc, isbn, formatLabel]
    )
  );

test.use({ storageState: { cookies: [], origins: [] } });

test.describe('library multi-format browser regressions', () => {
  test('movie duplicate preview stays in the Library and rejects sibling-library records', async ({ page, request }) => {
    const credentials = await createFreshUserCredentials({ role: 'admin', noCache: true });
    const context = await createAuthenticatedRequestContext(credentials);
    const title = `Playwright Library Consolidation ${Date.now()}`;
    const ids = [];
    let siblingLibrary;
    let siblingId;
    let homeLibrary;
    const createdLinks = [];
    const createMovie = async (format) => {
      const response = await postWithCsrf(context, '/api/media', { title, year: 2007, media_type: 'movie', owned_formats: [format] }, 201);
      return (await response.json()).id;
    };

    try {
      siblingLibrary = await createLibraryInActiveScope(context, `${title} sibling`);
      siblingId = await createMovie('digital');
      homeLibrary = await createLibraryInActiveScope(context, `${title} home`);
      const anchor = await createMovie('dvd');
      ids.push(anchor);
      ids.push(await createMovie('bluray'));
      const createLink = async (sourceId, targetId, label) => {
        const path = `/api/object-relationships/media/${sourceId}`;
        const result = await postWithCsrf(
          context,
          path,
          {
            target_type: 'media',
            target_id: targetId,
            relationship_type: 'companion_to',
            label
          },
          201
        );
        const { relationship } = await result.json();
        createdLinks.push(relationship.id);
        return relationship.id;
      };
      const visibleLink = await createLink(ids[1], anchor, 'Related movie');
      await createLink(ids[1], siblingId, 'Sibling-only relationship label');

      const endpoint = `/api/media/${anchor}/consolidation`;
      const response = await context.get(endpoint);
      expect(response.status()).toBe(200);
      expect((await response.json()).candidates.map((candidate) => candidate.id)).toEqual([ids[1]]);
      const comparison = await (await context.get(`${endpoint}?candidate_id=${ids[1]}`)).json();
      expect(comparison.plan.relationship_review).toEqual({
        links: [
          {
            id: visibleLink,
            kind: 'companion_to',
            label: 'Related movie',
            direction: 'outgoing',
            counterpart_title: title,
            outcome: 'self_link'
          }
        ],
        unavailable_count: 1
      });
      expect((await context.get(`${endpoint}?candidate_id=${siblingId}`)).status()).toBe(404);
      await requestWithCsrf(
        context,
        'POST',
        `${endpoint}/suggestion`,
        {
          decision: 'reject',
          compared_id: siblingId
        },
        404
      );
      expect((await context.get(`${endpoint}?candidate_id=2147483648`)).status()).toBe(400);
      expect((await request.get(endpoint)).status()).toBe(401);

      await page.context().addCookies((await context.storageState()).cookies);
      await page.goto('/dashboard?tab=library-movies');
      await getLibrarySearchInput(page).fill(title);
      await page.locator('article').filter({ hasText: title }).first().click();
      const trigger = page.getByRole('button', { name: 'Find possible duplicates' });
      await trigger.click();
      const drawer = page.getByRole('dialog', { name: 'Library Consolidation' });
      await expect(drawer.getByText('Matching title and year', { exact: false })).toBeVisible();
      await drawer.getByRole('button', { name: /Compare/ }).click();
      await expect(drawer.getByRole('heading', { name: 'One Work with distinct Editions' })).toBeVisible();
      await expect(drawer.getByText('Legacy formats need review', { exact: false })).toBeVisible();
      const relationships = drawer.getByRole('region', { name: 'Relationships to review' });
      await expect(relationships.getByText('Would link the surviving record to itself')).toBeVisible();
      await expect(relationships.getByText('Sibling-only relationship label', { exact: false })).toHaveCount(0);
      await expect(drawer.getByRole('button', { name: 'Apply consolidation' })).toHaveCount(0);
      await drawer.getByRole('button', { name: 'Keep the other record' }).click();
      await expect(drawer.getByRole('heading', { name: 'One Work with distinct Editions' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(drawer).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await expect(page).toHaveURL(/\/library\/movies$/);
      await page.getByTestId('media-detail-drawer').getByRole('button', { name: 'Close', exact: true }).click();
      const selectors = page.getByRole('button', { name: `Select ${title}`, exact: true });
      await expect(selectors).toHaveCount(2);
      await selectors.first().click();
      await selectors.last().click();
      await page.getByRole('button', { name: 'Compare records' }).click();
      await expect(drawer.getByRole('heading', { name: 'One Work with distinct Editions' })).toBeVisible();
      await drawer.getByRole('button', { name: 'Close', exact: true }).click();
      for (const id of ids) expect((await context.get(`/api/media/${id}`)).status()).toBe(200);
    } finally {
      try {
        if (createdLinks.length) {
          runBackendNodeScript(
            `
            const pool = require('./db/pool');
            const { withAuthorizedScopeTransaction } = require('./db/scopeBroker');
            const { archiveRelationship } = require('./services/objectRelationships');
            (async () => {
              const [mediaId, ...linkIds] = process.argv.slice(1).map(Number);
              const { rows: [movie] } = await pool.query('SELECT space_id, library_id, added_by FROM media WHERE id=$1', [mediaId]);
              const scope = { spaceId: movie.space_id, libraryId: movie.library_id };
              await withAuthorizedScopeTransaction(pool, scope, movie.added_by, async (db) => {
                for (const relationshipId of linkIds) {
                  await archiveRelationship(db, { owner: { owner_type: 'media', owner_id: mediaId }, relationshipId });
                }
              });
            })().catch((error) => { console.error(error.message); process.exitCode = 1; }).finally(() => pool.end());
            `,
            [String(ids[1]), ...createdLinks.map(String)]
          );
        }
        for (const id of ids)
          await requestWithCsrf(context, 'DELETE', `/api/media/${id}?library_id=${homeLibrary.id}`, undefined, [200, 404]);
        if (siblingId)
          await requestWithCsrf(context, 'DELETE', `/api/media/${siblingId}?library_id=${siblingLibrary.id}`, undefined, [200, 404]);
        for (const library of [homeLibrary, siblingLibrary].filter(Boolean)) {
          await postWithCsrf(context, `/api/libraries/${library.id}/archive`, { confirm_name: library.name }, 200);
        }
      } finally {
        await context.dispose();
      }
    }
  });

  for (const [mediaType, label, path] of [
    ['comic_book', 'comic', 'comics'],
    ['book', 'book', 'books']
  ]) {
    test(`${label} Library comparison discovers the same BookOrbit Work`, async ({ page }) => {
      const credentials = await createFreshUserCredentials({ role: 'admin', noCache: true });
      const context = await createAuthenticatedRequestContext(credentials);
      const library = await createLibraryInActiveScope(context, `BookOrbit ${label} consolidation ${Date.now()}`);
      const title = label === 'book' ? `BookOrbit Browser Book ${Date.now()}` : `Groo mini-series ${Date.now()} #3`;
      const records = [];
      let fixture;
      try {
        for (let index = 0; index < 2; index += 1) {
          const record = await (
            await postWithCsrf(
              context,
              '/api/media',
              {
                title,
                media_type: mediaType,
                ...(label === 'book' && { year: 2002 + index * 10, type_details: { author: 'Browser Fixture Author' } })
              },
              201
            )
          ).json();
          records.push(record.id);
        }
        fixture = JSON.parse(
          runBackendNodeScript(
            `
        const pool = require('./db/pool');
        const { withAuthorizedScopeTransaction } = require('./db/scopeBroker');
        (async () => {
          const id = Number(process.argv[1]);
          const { rows: [movie] } = await pool.query('SELECT space_id, library_id, added_by FROM media WHERE id=$1', [id]);
          const scope = { spaceId: movie.space_id, libraryId: movie.library_id };
          const connection = await withAuthorizedScopeTransaction(pool, scope, movie.added_by, async (db) => {
            const { rows: [connection] } = await db.query("INSERT INTO provider_connections (space_id,provider_type,display_name) VALUES ($1,'bookorbit','Browser BookOrbit fixture') RETURNING id", [scope.spaceId]);
            await db.query("INSERT INTO external_media_identities (space_id,provider_connection_id,identity_kind,external_id_raw,external_id_normalized,media_id) VALUES ($1,$2,'book',$3,$3,$4)", [scope.spaceId, connection.id, 'urn:bookorbit:book:' + id, id]);
            return connection.id;
          });
          console.log(JSON.stringify({ scope, connection, actorId: movie.added_by }));
        })().catch((error) => { console.error(error.message); process.exitCode = 1; }).finally(() => pool.end());
        `,
            [String(records[0])]
          )
        );
        await page.context().addCookies((await context.storageState()).cookies);
        await page.goto(`/library/${path}`);
        await getLibrarySearchInput(page).fill(title);
        await page.locator('article').filter({ hasText: title }).first().click();
        await page.getByRole('button', { name: 'Find possible duplicates' }).click();
        const drawer = page.getByRole('dialog', { name: 'Library Consolidation' });
        await expect(drawer.getByText(`Selected ${label}`, { exact: true })).toBeVisible();
        await drawer.getByRole('button', { name: /Compare/ }).click();
        await expect(drawer.getByRole('button', { name: 'Apply consolidation' })).toBeVisible();
      } finally {
        try {
          if (fixture) {
            runBackendNodeScript(
              `
            const pool = require('./db/pool');
            const { withAuthorizedScopeTransaction } = require('./db/scopeBroker');
            const { scope, connection, actorId } = JSON.parse(process.argv[1]);
            withAuthorizedScopeTransaction(pool, scope, actorId, async (db) => {
              await db.query('DELETE FROM external_media_identities WHERE provider_connection_id=$1 AND space_id=$2', [connection, scope.spaceId]);
              await db.query('DELETE FROM provider_connections WHERE id=$1 AND space_id=$2', [connection, scope.spaceId]);
            }).catch((error) => { console.error(error.message); process.exitCode = 1; }).finally(() => pool.end());
            `,
              [JSON.stringify(fixture)]
            );
          }
          for (const id of records)
            await requestWithCsrf(context, 'DELETE', `/api/media/${id}?library_id=${library.id}`, undefined, [200, 404]);
          await postWithCsrf(context, `/api/libraries/${library.id}/archive`, { confirm_name: library.name }, 200);
        } finally {
          await context.dispose();
        }
      }
    });
  }

  test('same-title movie suggestions can be deferred, restored, and dismissed without changing inventory', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ role: 'admin', noCache: true });
    const context = await createAuthenticatedRequestContext(credentials);
    const library = await createLibraryInActiveScope(context, `Playwright suggestion decisions ${Date.now()}`);
    const movies = [];
    const getJson = async (path) => {
      const response = await context.get(path);
      expect(response.status()).toBe(200);
      return response.json();
    };
    try {
      for (const [format, name] of [
        ['dvd', '300 DVD'],
        ['bluray', '300 Blu-ray']
      ]) {
        const movie = await postWithCsrf(
          context,
          '/api/media',
          {
            title: '300',
            year: 2007,
            media_type: 'movie',
            owned_formats: [format]
          },
          201
        );
        const { id } = await movie.json();
        movies.push({ id, ...seedEdition(id, name, format, 'manual') });
      }
      const [dvd, blu] = movies;
      const endpoint = (id) => `/api/media/${id}/consolidation`;
      const readInventory = async () => {
        const pair = await getJson(`${endpoint(dvd.id)}?candidate_id=${blu.id}`);
        return Promise.all(
          movies.map(async ({ id }, index) => ({
            work: (index === 0 ? pair.survivor : pair.comparison).work_id,
            editions: (await getJson(`/api/media/${id}/editions`)).editions.map(({ id, owned_copies }) => ({
              id,
              copies: owned_copies.map((copy) => copy.id)
            }))
          }))
        );
      };
      const initial = movies.map((movie) => ({
        work: movie.workId,
        editions: [{ id: movie.editionId, copies: [movie.copyId] }]
      }));
      expect(await readInventory()).toEqual(initial);
      await page.context().addCookies((await context.storageState()).cookies);
      const openReview = async (format) => {
        await page.goto('/library/movies');
        await page.locator('article').getByText(format, { exact: true }).click({ timeout: 10000 });
        await page.getByRole('button', { name: 'Find possible duplicates' }).click();
      };
      const drawer = page.getByRole('dialog', { name: 'Library Consolidation' });
      const compare = drawer.getByRole('button', { name: /Compare/ });
      const restore = drawer.getByRole('button', { name: 'Restore suggestion' });

      await openReview('DVD');
      await compare.click();
      await drawer.getByRole('button', { name: 'Defer', exact: true }).click();
      await expect(restore).toBeVisible();
      await expect(compare).toHaveCount(0);
      expect(await readInventory()).toEqual(initial);
      const {
        deferred_suggestions: [deferred]
      } = await getJson(endpoint(blu.id));
      expect(deferred.compared_id).toBe(dvd.id);
      await requestWithCsrf(
        context,
        'POST',
        `${endpoint(blu.id)}/suggestion`,
        {
          decision: 'restore',
          compared_id: dvd.id,
          feedback_id: deferred.feedback_id + 1
        },
        404
      );

      await openReview('Blu-ray');
      await expect(restore).toBeVisible();
      await restore.click();
      await expect(compare).toBeVisible();
      await expect(restore).toHaveCount(0);
      expect(await readInventory()).toEqual(initial);
      expect((await getJson(endpoint(dvd.id))).candidates.map(({ id }) => id)).toEqual([blu.id]);

      await compare.click();
      const reason = 'Keep the separately cataloged DVD and Blu-ray for review.';
      await drawer.getByLabel('Decision reason (optional)').fill(reason);
      await drawer.getByRole('button', { name: 'Not duplicates', exact: true }).click();
      await expect(drawer.getByText('Marked as not duplicates.', { exact: true })).toBeVisible();
      await expect(compare).toHaveCount(0);
      await openReview('DVD');
      await expect(drawer.getByText('No likely duplicates in this library.')).toBeVisible();
      const dismissed = drawer.getByRole('region', { name: 'Dismissed suggestions' });
      const {
        candidates,
        dismissed_suggestions: [saved]
      } = await getJson(endpoint(blu.id));
      expect(candidates).toEqual([]);
      expect(saved).toMatchObject({ compared_id: dvd.id, outcome: 'rejected', reason, reviewer_name: expect.any(String) });
      expect(saved).not.toHaveProperty('created_by');
      await expect(dismissed.getByText(saved.reviewer_name, { exact: false })).toBeVisible();
      await expect(dismissed.getByText(reason)).toBeVisible();
      await expect(dismissed.locator('time')).toHaveAttribute('datetime', saved.created_at);
      expect(await readInventory()).toEqual(initial);

      await postWithCsrf(
        context,
        '/api/media/merge-recommendations/defer',
        {
          canonical_id: dvd.id,
          duplicate_id: blu.id,
          reason_code: 'different_volume_or_edition'
        },
        200
      );
      await dismissed.getByRole('button', { name: 'Restore suggestion' }).click();
      const deferredSection = drawer.getByRole('region', { name: 'Deferred suggestions' });
      await expect(deferredSection.getByText('different volume or edition')).toBeVisible();
      await expect(drawer.getByText('Dismissal removed. The suggestion is still deferred.')).toBeVisible();
      await expect(compare).toHaveCount(0);
      await deferredSection.getByRole('button', { name: 'Restore suggestion' }).click();
      await expect(compare).toBeVisible();
      await expect(restore).toHaveCount(0);
      expect((await getJson(endpoint(blu.id))).candidates.map(({ id }) => id)).toEqual([dvd.id]);
      expect(await readInventory()).toEqual(initial);
    } finally {
      try {
        for (const movie of movies) {
          await requestWithCsrf(context, 'DELETE', `/api/media/${movie.id}?library_id=${library.id}`, undefined, [200, 404]);
        }
        await postWithCsrf(context, `/api/libraries/${library.id}/archive`, { confirm_name: library.name }, 200);
      } finally {
        await context.dispose();
      }
    }
  });

  for (const legacy of [false, true]) {
    test(
      legacy
        ? '300 legacy DVD adoption preserves the reviewed Blu-ray and undoes cleanly'
        : '300 Work consolidation applies and undoes with both owned editions intact',
      async ({ page }) => {
        const credentials = await createFreshUserCredentials({ role: 'admin', noCache: true });
        const context = await createAuthenticatedRequestContext(credentials);
        const ids = [];
        let library;
        const createMovie = async (format, metadata = {}) => {
          const response = await postWithCsrf(
            context,
            '/api/media',
            {
              title: '300',
              year: 2007,
              media_type: 'movie',
              owned_formats: [format],
              ...metadata
            },
            201
          );
          const { id } = await response.json();
          ids.push(id);
          return id;
        };
        const copiesFor = async (id) => {
          const response = await context.get(`/api/media/${id}/editions`);
          expect(response.status()).toBe(200);
          return (await response.json()).editions.flatMap((edition) => edition.owned_copies.map((copy) => copy.id));
        };

        try {
          library = await createLibraryInActiveScope(context, `Playwright 300 consolidation ${Date.now()}`);
          const dvd = await createMovie('dvd');
          const blu = await createMovie('bluray', legacy ? {} : { overview: 'The reviewed Blu-ray synopsis for 300.' });
          const dvdCopies = legacy ? [] : [seedEdition(dvd, 'DVD', 'dvd', 'manual').copyId];
          const bluEdition = seedEdition(blu, 'Blu-ray', 'bluray', 'blu-ray.com');
          const preview = await (await context.get(`/api/media/${dvd}/consolidation?candidate_id=${blu}`)).json();
          expect(preview.plan.owned_copy_count).toBe(legacy ? 1 : 2);
          expect(preview.plan.legacy_adoption?.format || null).toBe(legacy ? 'dvd' : null);
          await updateSupportSessionStateForRequestContext(context, { reauthenticated_at: null });

          await requestWithCsrf(
            context,
            'POST',
            `/api/media/${dvd}/consolidation/apply`,
            {
              compared_id: blu,
              fingerprint: preview.plan.fingerprint,
              adopt_legacy_edition: legacy
            },
            403
          );
          await page.context().addCookies((await context.storageState()).cookies);
          await page.goto('/library/movies');
          const dvdCard = page.locator('article').filter({ has: page.getByText('DVD', { exact: true }) });
          await dvdCard.getByText('DVD', { exact: true }).click();
          await page.getByRole('button', { name: 'Find possible duplicates' }).click();
          const drawer = page.getByRole('dialog', { name: 'Library Consolidation' });
          await drawer.getByRole('button', { name: /Compare/ }).click();
          if (legacy) {
            await expect(drawer.getByText(/Exact release and copy ownership are unknown/)).toBeVisible();
            await drawer.getByLabel('Create a legacy DVD Edition').check();
          } else {
            await expect(drawer.getByText('The reviewed Blu-ray synopsis for 300.')).toBeVisible();
            await drawer.getByLabel('Use compared overview').check();
          }
          await drawer.getByRole('button', { name: 'Apply consolidation' }).click();
          await expect(drawer.getByText(legacy ? /2 Editions and 1 Owned Copy/ : /2 Editions and 2 Owned Copies/)).toBeVisible();
          await drawer.getByLabel('Decision reason (optional)').fill('Verified both records describe 300.');
          await drawer.getByRole('button', { name: 'Confirm Apply' }).click();

          const passwordDialog = page.getByRole('dialog', { name: 'Confirm your password' });
          await expect(passwordDialog.getByLabel('Password')).toHaveAttribute('type', 'password');
          await passwordDialog.getByLabel('Password').fill(credentials.password);
          await passwordDialog.getByRole('button', { name: 'Confirm' }).click();

          await expect(drawer.getByText('Work consolidated.')).toBeVisible();
          const history = drawer.getByRole('region', { name: 'Consolidation history' });
          await expect(history.getByText('Verified both records describe 300.')).toBeVisible();
          const saved = (await (await context.get(`/api/media/${dvd}/consolidation`)).json()).history[0];
          expect(saved).toMatchObject({ reviewer_name: expect.any(String), reason: 'Verified both records describe 300.' });
          expect(saved).not.toHaveProperty('actor_id');
          expect((await context.get(`/api/media/${blu}`)).status()).toBe(404);
          if (!legacy) {
            expect((await (await context.get(`/api/media/${dvd}`)).json()).overview).toBe('The reviewed Blu-ray synopsis for 300.');
          }
          expect((await copiesFor(dvd)).sort()).toEqual([...dvdCopies, bluEdition.copyId].sort());
          if (legacy) {
            const { editions } = await (await context.get(`/api/media/${dvd}/editions`)).json();
            expect(editions).toHaveLength(2);
            expect(editions.find((edition) => edition.provider === 'legacy_media')).toMatchObject({
              format_label: 'DVD',
              owned_copy_count: 0,
              identifiers: []
            });
            expect(editions.some((edition) => edition.id === bluEdition.editionId)).toBe(true);
          }
          const later = seedEdition(dvd, 'Later 4K', 'uhd', 'manual');

          await drawer.getByRole('button', { name: 'Undo consolidation' }).click();
          await drawer.getByLabel('Decision reason (optional)').fill('Restore separate catalog records for this fixture.');
          await drawer.getByRole('button', { name: 'Confirm Undo' }).click();
          await expect(drawer.getByText('Work consolidation undone.')).toBeVisible();
          await expect(history.getByText('Restore separate catalog records for this fixture.')).toBeVisible();
          expect((await copiesFor(dvd)).sort()).toEqual([...dvdCopies, later.copyId].sort());
          expect(await copiesFor(blu)).toEqual([bluEdition.copyId]);
          if (!legacy) {
            expect((await (await context.get(`/api/media/${dvd}`)).json()).overview).toBeNull();
            expect((await (await context.get(`/api/media/${blu}`)).json()).overview).toBe('The reviewed Blu-ray synopsis for 300.');
          }
          if (legacy) {
            const { editions } = await (await context.get(`/api/media/${dvd}/editions`)).json();
            expect(editions.map(({ id }) => id)).toEqual([later.editionId]);
          }
        } finally {
          try {
            for (const id of ids) {
              await requestWithCsrf(context, 'DELETE', `/api/media/${id}?library_id=${library.id}`, undefined, [200, 404]);
            }
            if (library) await postWithCsrf(context, `/api/libraries/${library.id}/archive`, { confirm_name: library.name }, 200);
          } finally {
            await context.dispose();
          }
        }
      }
    );
  }

  test('300 Work history follows two merges and both Undo steps in the Library drawer', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ role: 'admin', noCache: true });
    const context = await createAuthenticatedRequestContext(credentials);
    const library = await createLibraryInActiveScope(context, `Playwright 300 Work history ${Date.now()}`);
    const movies = [];
    const openDrawer = async () => {
      await page
        .locator('article')
        .getByText(/4K UHD/)
        .click({ timeout: 10000 });
      await page.getByRole('button', { name: 'Find possible duplicates' }).click();
    };
    try {
      for (const [format, name] of [
        ['dvd', '300 DVD'],
        ['bluray', '300 Blu-ray'],
        ['uhd', '300 4K UHD']
      ]) {
        const response = await postWithCsrf(
          context,
          '/api/media',
          {
            title: '300',
            year: 2007,
            media_type: 'movie',
            owned_formats: [format]
          },
          201
        );
        const { id } = await response.json();
        movies.push({ id, ...seedEdition(id, name, format, 'manual') });
      }
      const [dvd, blu, uhd] = movies;
      await updateSupportSessionStateForRequestContext(context, { reauthenticated_at: new Date().toISOString() });
      for (const [survivor, compared] of [
        [dvd, blu],
        [uhd, dvd]
      ]) {
        const endpoint = `/api/media/${survivor.id}/consolidation`;
        const { plan } = await (await context.get(`${endpoint}?candidate_id=${compared.id}`)).json();
        expect(plan.blockers).toEqual([]);
        await postWithCsrf(
          context,
          `${endpoint}/apply`,
          {
            compared_id: compared.id,
            fingerprint: plan.fingerprint
          },
          200
        );
      }
      await page.context().addCookies((await context.storageState()).cookies);
      await page.goto('/library/movies');
      await openDrawer();
      const drawer = page.getByRole('dialog', { name: 'Library Consolidation' });
      const history = drawer.getByRole('region', { name: 'Consolidation history' });
      const events = history.locator('ol > li');
      const undo = { name: 'Undo consolidation' };
      await expect(events).toHaveCount(2);
      await expect(events.nth(0)).toContainText(`Kept 300 · #${dvd.id}`);
      await expect(events.nth(1)).toContainText(`Kept 300 · #${uhd.id}`);
      await expect(events.nth(1)).toContainText('300 DVD');
      await expect(events.nth(1)).toContainText('300 Blu-ray');
      await expect(events.nth(1)).toContainText('2 Owned Copies affected');
      await expect(events.nth(0).getByRole('button', undo)).toHaveCount(0);
      await events.nth(1).getByRole('button', undo).click();
      await drawer.getByRole('button', { name: 'Confirm Undo' }).click();
      await expect(events).toHaveCount(3);
      await expect(events.nth(2)).toContainText(`Restored 300 · #${dvd.id}`);
      await events.nth(0).getByRole('button', undo).click();
      await drawer.getByRole('button', { name: 'Confirm Undo' }).click();
      await expect(events).toHaveCount(4);
      await expect(events.nth(3)).toContainText(`Restored 300 · #${blu.id}`);
      await expect(events.nth(3)).toContainText('1 Owned Copy affected');
      await expect(history.getByRole('button', undo)).toHaveCount(0);
      await drawer.getByRole('button', { name: 'Close', exact: true }).click();
      await openDrawer();
      await expect(events).toHaveCount(4);
      for (const movie of movies) {
        const { editions } = await (await context.get(`/api/media/${movie.id}/editions`)).json();
        expect(editions.map(({ id }) => id)).toEqual([movie.editionId]);
        expect(editions[0].owned_copies.map(({ id }) => id)).toEqual([movie.copyId]);
      }
    } finally {
      try {
        for (const movie of movies) {
          await requestWithCsrf(context, 'DELETE', `/api/media/${movie.id}?library_id=${library.id}`, undefined, [200, 404]);
        }
        await postWithCsrf(context, `/api/libraries/${library.id}/archive`, { confirm_name: library.name }, 200);
      } finally {
        await context.dispose();
      }
    }
  });

  test('Books Library previews matching hardcover and EPUB Editions separately', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ role: 'admin', noCache: true });
    const context = await createAuthenticatedRequestContext(credentials);
    const title = `Reviewed book Editions ${Date.now()}`;
    const library = await createLibraryInActiveScope(context, title);
    let mediaId;
    try {
      const created = await postWithCsrf(context, '/api/media', { title, media_type: 'book' }, 201);
      mediaId = (await created.json()).id;
      const first = seedEdition(mediaId, 'Hardcover', 'hardcover', 'manual', '', '9780575077010');
      const second = seedEdition(mediaId, 'Hardcover duplicate', 'hardcover', 'file_import', '', '0575077018');
      const digital = seedEdition(mediaId, 'EPUB', 'EPUB', 'manual', '', '9780140328721');
      const epubDuplicate = seedEdition(mediaId, 'EPUB duplicate', 'epub', 'file_import', '', '9780140328721', 'epub');
      const pdf = seedEdition(mediaId, 'PDF', 'PDF', 'file_import', '', '9780140328721');
      await page.context().addCookies((await context.storageState()).cookies);
      await page.goto('/library/books');
      await getLibrarySearchInput(page).fill(title);
      await page.locator('article').filter({ hasText: title }).first().click();
      const detail = page.getByTestId('media-detail-drawer');
      await detail.getByRole('button', { name: 'Consolidate Editions' }).click();
      const drawer = page.getByRole('dialog', { name: 'Edition Consolidation' });
      await drawer.getByLabel('Edition to keep').selectOption(first.editionId);
      await drawer.getByLabel('Edition to consolidate').selectOption(digital.editionId);
      await drawer.getByRole('button', { name: 'Preview Editions' }).click();
      await expect(drawer.getByText('Choose Editions with the same reviewed format. Digital books require EPUB or PDF.')).toBeVisible();
      await drawer.getByLabel('Edition to consolidate').selectOption(second.editionId);
      await drawer.getByRole('button', { name: 'Preview Editions' }).click();
      await expect(drawer.getByText('2 Owned Copies · 2 source observations')).toBeVisible();
      const apply = drawer.getByRole('button', { name: 'Apply Edition consolidation' });
      await expect(apply).toBeDisabled();
      await drawer.getByLabel('These records represent the same release').check();
      await expect(apply).toBeEnabled();
      await drawer.getByLabel('Edition to keep').selectOption(digital.editionId);
      await drawer.getByLabel('Edition to consolidate').selectOption(pdf.editionId);
      await drawer.getByRole('button', { name: 'Preview Editions' }).click();
      await expect(drawer.getByText('Choose Editions with the same reviewed format. Digital books require EPUB or PDF.')).toBeVisible();
      await expect(apply).toHaveCount(0);
      await drawer.getByLabel('Edition to consolidate').selectOption(epubDuplicate.editionId);
      await drawer.getByRole('button', { name: 'Preview Editions' }).click();
      await expect(drawer.getByText('2 Owned Copies · 2 source observations')).toBeVisible();
      await expect(apply).toBeDisabled();
      await drawer.getByLabel('These records represent the same release').check();
      await expect(apply).toBeEnabled();
    } finally {
      if (mediaId) await requestWithCsrf(context, 'DELETE', `/api/media/${mediaId}?library_id=${library.id}`, undefined, [200, 404]);
      await postWithCsrf(context, `/api/libraries/${library.id}/archive`, { confirm_name: library.name }, 200);
      await context.dispose();
    }
  });

  test('Comics Library previews matching print Editions and blocks a distinct cover', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ role: 'admin', noCache: true });
    const context = await createAuthenticatedRequestContext(credentials);
    const title = `Reviewed comic Editions ${Date.now()}`;
    const library = await createLibraryInActiveScope(context, title);
    let mediaId;
    try {
      const created = await postWithCsrf(context, '/api/media', { title, media_type: 'comic_book' }, 201);
      mediaId = (await created.json()).id;
      const first = seedEdition(mediaId, 'Direct Market', 'paper', 'manual', '01234567890500311');
      const second = seedEdition(mediaId, 'Direct Market duplicate', 'paper', 'file_import', '001234567890500311');
      const variant = seedEdition(mediaId, 'Alternate cover', 'paper', 'manual', '01234567890500321');
      await page.context().addCookies((await context.storageState()).cookies);
      await page.goto('/library/comics');
      await getLibrarySearchInput(page).fill(title);
      await page.locator('article').filter({ hasText: title }).first().click();
      const detail = page.getByTestId('media-detail-drawer');
      await detail.getByRole('button', { name: 'Consolidate Editions' }).click();
      const drawer = page.getByRole('dialog', { name: 'Edition Consolidation' });
      await drawer.getByLabel('Edition to keep').selectOption(first.editionId);
      await drawer.getByLabel('Edition to consolidate').selectOption(variant.editionId);
      await drawer.getByRole('button', { name: 'Preview Editions' }).click();
      await expect(drawer.getByText('The comic Editions have conflicting release barcodes.')).toBeVisible();
      await drawer.getByLabel('Edition to consolidate').selectOption(second.editionId);
      await drawer.getByRole('button', { name: 'Preview Editions' }).click();
      await expect(drawer.getByText('2 Owned Copies · 2 source observations')).toBeVisible();
      const apply = drawer.getByRole('button', { name: 'Apply Edition consolidation' });
      await expect(apply).toBeDisabled();
      await drawer.getByLabel('These records represent the same release').check();
      await expect(apply).toBeEnabled();
    } finally {
      if (mediaId) await requestWithCsrf(context, 'DELETE', `/api/media/${mediaId}?library_id=${library.id}`, undefined, [200, 404]);
      await postWithCsrf(context, `/api/libraries/${library.id}/archive`, { confirm_name: library.name }, 200);
      await context.dispose();
    }
  });

  test('300 Edition consolidation preserves three chained Blu-ray copies and the separate DVD', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ role: 'admin', noCache: true });
    const context = await createAuthenticatedRequestContext(credentials);
    let library;
    let mediaId;
    try {
      library = await createLibraryInActiveScope(context, `Playwright 300 Edition consolidation ${Date.now()}`);
      const movie = await postWithCsrf(
        context,
        '/api/media',
        {
          title: '300',
          year: 2007,
          media_type: 'movie',
          owned_formats: ['dvd', 'bluray']
        },
        201
      );
      mediaId = (await movie.json()).id;
      const dvd = seedEdition(mediaId, '300 DVD', 'dvd', 'manual');
      const upc = '085391139041';
      const blu = seedEdition(mediaId, '300 Blu-ray', 'bluray', 'blu-ray.com', upc);
      const second = seedEdition(mediaId, '300 Blu-ray (second copy)', 'bluray', 'file_import', upc);
      const third = seedEdition(mediaId, '300 Blu-ray (third copy)', 'bluray', 'manual', upc);
      const endpoint = `/api/media/${mediaId}/edition-consolidation`;
      const params = new URLSearchParams({ survivor_id: blu.editionId, compared_id: second.editionId });
      const { review } = await (await context.get(`${endpoint}?${params}`)).json();
      await updateSupportSessionStateForRequestContext(context, { reauthenticated_at: null });
      await requestWithCsrf(
        context,
        'POST',
        `${endpoint}/apply`,
        {
          survivor_id: blu.editionId,
          compared_id: second.editionId,
          fingerprint: review.fingerprint,
          confirmed_same_release: true
        },
        403
      );

      const ownedCopies = async () => {
        const result = await context.get(`/api/media/${mediaId}/editions`);
        expect(result.status()).toBe(200);
        const { editions } = await result.json();
        return Object.fromEntries(editions.map((edition) => [edition.id, edition.owned_copies.map(({ id }) => id).sort()]));
      };

      await page.context().addCookies((await context.storageState()).cookies);
      await page.goto('/library/movies');
      const movieCard = page.locator('article').getByText('300', { exact: true }).last();
      await expect(movieCard).toBeVisible();
      await movieCard.click();
      const detail = page.getByTestId('media-detail-drawer');
      const trigger = detail.getByRole('button', { name: 'Consolidate Editions' });
      await trigger.click();
      const drawer = page.getByRole('dialog', { name: 'Edition Consolidation' });
      const history = drawer.getByRole('region', { name: 'Consolidation history' });
      const events = history.getByRole('listitem');
      const undoButton = { name: 'Undo Edition consolidation' };
      await drawer.getByLabel('Edition to keep').selectOption(blu.editionId);
      await drawer.getByLabel('Edition to consolidate').selectOption(second.editionId);
      await drawer.getByRole('button', { name: 'Preview Editions' }).click();
      await expect(drawer.getByText('2 Owned Copies · 2 source observations')).toBeVisible();
      const apply = drawer.getByRole('button', { name: 'Apply Edition consolidation' });
      await expect(apply).toBeDisabled();
      await drawer.getByLabel('These records represent the same release').check();
      await drawer.getByLabel('Decision reason (optional)').fill('Verified the disc release identifier.');
      await apply.click();
      const password = page.getByRole('dialog', { name: 'Confirm your password' });
      await password.getByLabel('Password').fill(credentials.password);
      await password.getByRole('button', { name: 'Confirm' }).click();
      await expect(drawer.getByText('Editions consolidated.')).toBeVisible();
      const afterFirstHop = {
        [blu.editionId]: [blu.copyId, second.copyId].sort(),
        [third.editionId]: [third.copyId],
        [dvd.editionId]: [dvd.copyId]
      };
      expect(await ownedCopies()).toEqual(afterFirstHop);
      await expect(events).toHaveCount(1);
      await expect(events.nth(0)).toContainText('Grouped 300 Blu-ray (second copy)');
      await expect(events.nth(0)).toContainText('2 copies affected');
      await expect(events.nth(0)).toContainText('Verified the disc release identifier.');
      await expect(events.nth(0).getByRole('button', undoButton)).toBeVisible();

      await drawer.getByLabel('Edition to keep').selectOption(third.editionId);
      await drawer.getByLabel('Edition to consolidate').selectOption(blu.editionId);
      await drawer.getByRole('button', { name: 'Preview Editions' }).click();
      await expect(drawer.getByText('3 Owned Copies · 3 source observations')).toBeVisible();
      await drawer.getByLabel('These records represent the same release').check();
      await apply.click();
      await expect(drawer.getByText('Editions consolidated.')).toBeVisible();
      expect(await ownedCopies()).toEqual({
        [third.editionId]: [blu.copyId, second.copyId, third.copyId].sort(),
        [dvd.editionId]: [dvd.copyId]
      });

      await expect(events).toHaveCount(2);
      await expect(events.nth(1)).toContainText('Kept 300 Blu-ray (third copy)');
      await expect(events.nth(1)).toContainText('300 Blu-ray (second copy)');
      await expect(events.nth(1)).toContainText('3 copies affected');
      await expect(events.nth(0).getByRole('button', undoButton)).toHaveCount(0);
      await expect(events.nth(1).getByRole('button', undoButton)).toBeVisible();
      const undo = drawer.getByRole('button', undoButton);
      await expect(undo).toHaveCount(1);
      await undo.click();
      await drawer.getByLabel('Decision reason (optional)').fill('Restore the earlier Edition grouping.');
      await drawer.getByRole('button', { name: 'Confirm Undo' }).click();
      await expect(drawer.getByText('Edition consolidation undone.')).toBeVisible();
      expect(await ownedCopies()).toEqual(afterFirstHop);
      await expect(events).toHaveCount(3);
      await expect(events.nth(2)).toContainText('Merge undone');
      await expect(events.nth(2)).toContainText('Separated from 300 Blu-ray (third copy)');
      await expect(events.nth(2)).toContainText('3 copies affected');
      await expect(events.nth(2)).toContainText('Restore the earlier Edition grouping.');
      await expect(events.nth(0).getByRole('button', undoButton)).toBeVisible();

      await undo.click();
      await drawer.getByRole('button', { name: 'Confirm Undo' }).click();
      await expect(drawer.getByText('Edition consolidation undone.')).toBeVisible();
      expect(await ownedCopies()).toEqual({
        [blu.editionId]: [blu.copyId],
        [second.editionId]: [second.copyId],
        [third.editionId]: [third.copyId],
        [dvd.editionId]: [dvd.copyId]
      });
      await expect(events).toHaveCount(4);
      await expect(events.nth(3)).toContainText('Restored 300 Blu-ray (second copy)');
      await expect(events.nth(3)).toContainText('2 copies affected');
      await expect(history.getByText('Editions merged', { exact: true })).toHaveCount(2);
      await expect(history.getByText('Merge undone', { exact: true })).toHaveCount(2);
      await expect(history.getByText('300 DVD', { exact: false })).toHaveCount(0);
      await expect(undo).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
      await trigger.click();
      await expect(events).toHaveCount(4);
      await page.keyboard.press('Escape');
    } finally {
      try {
        if (mediaId) await requestWithCsrf(context, 'DELETE', `/api/media/${mediaId}?library_id=${library.id}`, undefined, [200, 404]);
        if (library) await postWithCsrf(context, `/api/libraries/${library.id}/archive`, { confirm_name: library.name }, 200);
      } finally {
        await context.dispose();
      }
    }
  });

  test('movie aggregate count stays authoritative through deletion and stale collection responses', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ role: 'admin', noCache: true });
    const requestContext = await createAuthenticatedRequestContext(credentials);
    const suffix = Date.now();
    const title = `Playwright Aggregate Delete ${suffix}`;
    const collectionTitle = `Playwright Aggregate Collection ${suffix}`;
    const staleSearch = `Playwright Stale Collection ${suffix}`;
    let collectionId = null;

    try {
      const titleResponse = await postWithCsrf(
        requestContext,
        '/api/media',
        {
          title,
          media_type: 'movie',
          owned_formats: ['digital']
        },
        201
      );
      const titleRow = await titleResponse.json();
      expect(Number(titleRow?.id || 0)).toBeGreaterThan(0);

      const collectionSourceResponse = await postWithCsrf(
        requestContext,
        '/api/media',
        {
          title: collectionTitle,
          media_type: 'movie',
          owned_formats: ['digital']
        },
        201
      );
      const collectionSource = await collectionSourceResponse.json();
      const convertResponse = await postWithCsrf(requestContext, `/api/media/${collectionSource.id}/convert-to-collection`, {}, 200);
      const converted = await convertResponse.json();
      collectionId = Number(converted?.collection_id || 0) || null;
      expect(collectionId).toBeTruthy();

      const storageState = await requestContext.storageState();
      await page.context().addCookies(storageState.cookies || []);
      await page.goto('/dashboard?tab=library-movies');

      const moviesHeading = page.getByRole('heading', { name: 'Movies', exact: true });
      const totalBadge = moviesHeading.locator('..').locator('.badge').first();
      await expect(totalBadge).toHaveText('2');

      const resultCard = page
        .locator('article')
        .filter({
          has: page.getByText(title, { exact: true })
        })
        .first();
      await expect(resultCard).toBeVisible();
      await resultCard.click();

      page.once('dialog', (dialog) => dialog.accept());
      const deleteResponsePromise = page.waitForResponse(
        (response) => response.url().endsWith(`/api/media/${titleRow.id}`) && response.request().method() === 'DELETE'
      );
      await page.getByTestId('media-detail-delete-button').click();
      expect((await deleteResponsePromise).ok()).toBeTruthy();
      await expect(totalBadge).toHaveText('1');

      await page.reload();
      await expect(totalBadge).toHaveText('1');

      let delayedCollectionResponseCompleted = false;
      await page.route('**/api/media/collections?**', async (route) => {
        const requestUrl = new URL(route.request().url());
        if (requestUrl.searchParams.get('search') !== staleSearch) {
          await route.continue();
          return;
        }
        const response = await route.fetch();
        await new Promise((resolve) => setTimeout(resolve, 600));
        delayedCollectionResponseCompleted = true;
        await route.fulfill({ response });
      });

      const staleRequestPromise = page.waitForRequest((request) => {
        const requestUrl = new URL(request.url());
        return requestUrl.pathname === '/api/media/collections' && requestUrl.searchParams.get('search') === staleSearch;
      });
      const searchInput = getLibrarySearchInput(page);
      await searchInput.fill(staleSearch);
      await staleRequestPromise;
      await searchInput.fill('');
      await expect(totalBadge).toHaveText('1');
      await expect.poll(() => delayedCollectionResponseCompleted).toBe(true);
      await expect(totalBadge).toHaveText('1');
      await page.unroute('**/api/media/collections?**');

      await searchInput.fill(title);
      await expect(totalBadge).toHaveText('0');
      await expect(page.getByText(title, { exact: true })).toHaveCount(0);
    } finally {
      if (collectionId) {
        await postWithCsrf(requestContext, `/api/media/collections/${collectionId}/convert-to-individual`, {}, 200).catch(() => {});
      }
      await deleteMediaByExactTitle(requestContext, title).catch(() => {});
      await deleteMediaByExactTitle(requestContext, collectionTitle).catch(() => {});
      await requestContext.dispose();
    }
  });

  test('media can keep multiple signatures while projecting one primary legacy signer', async () => {
    const credentials = await createFreshUserCredentials({ role: 'admin', noCache: true });
    const requestContext = await createAuthenticatedRequestContext(credentials);
    const title = `Playwright Multi Signed Media ${Date.now()}`;
    let mediaId = null;

    await deleteMediaByExactTitle(requestContext, title).catch(() => {});

    try {
      const createResponse = await postWithCsrf(
        requestContext,
        '/api/media',
        {
          title,
          media_type: 'book',
          format: 'Hardcover',
          owned_formats: ['hardcover'],
          signed_by: 'Primary Playwright Author',
          signed_role: 'author',
          signed_on: '2026-04-26',
          signed_at: 'Original Signing Table'
        },
        201
      );
      const created = await createResponse.json();
      mediaId = Number(created?.id || 0) || null;
      expect(mediaId).toBeTruthy();
      expect(created.signatures).toHaveLength(1);
      expect(created.signed_by).toBe('Primary Playwright Author');

      const secondaryResponse = await postWithCsrf(
        requestContext,
        `/api/media/${mediaId}/signatures`,
        {
          signer_name: 'Secondary Playwright Cast',
          signer_role: 'cast',
          signed_on: '2026-04-27',
          signed_at: 'Second Signing Table'
        },
        201
      );
      const secondary = await secondaryResponse.json();
      expect(secondary.signatures).toHaveLength(2);
      expect(secondary.media.signed_by).toBe('Primary Playwright Author');

      const csrfToken = await fetchCsrfToken(requestContext);
      const proofResponse = await requestContext.post(`/api/media/${mediaId}/signatures/${secondary.signature.id}/proof`, {
        multipart: {
          proof_type: 'receipt',
          label: 'Book signing receipt',
          notes: 'Receipt proves the signing source.',
          proof: {
            name: 'media-signature-proof.png',
            mimeType: 'image/png',
            buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=', 'base64')
          }
        },
        headers: { 'x-csrf-token': csrfToken }
      });
      expect(proofResponse.ok()).toBeTruthy();
      const proof = await proofResponse.json();
      expect(proof.signature.proof_path).toBeTruthy();
      expect(proof.signature.proofs).toHaveLength(1);
      expect(proof.proof.proof_type).toBe('receipt');
      expect(proof.proof.label).toBe('Book signing receipt');
      expect(proof.media.signed_proof_path).toBeFalsy();

      const secondProofCsrfToken = await fetchCsrfToken(requestContext);
      const secondProofResponse = await requestContext.post(`/api/media/${mediaId}/signatures/${secondary.signature.id}/proof`, {
        multipart: {
          proof: {
            name: 'media-signature-proof-extra.png',
            mimeType: 'image/png',
            buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=', 'base64')
          }
        },
        headers: { 'x-csrf-token': secondProofCsrfToken }
      });
      expect(secondProofResponse.ok()).toBeTruthy();
      const secondProof = await secondProofResponse.json();
      expect(secondProof.signature.proofs).toHaveLength(2);
      const extraProof = secondProof.signature.proofs.find((entry) => !entry.is_primary);
      const metadataResponse = await patchWithCsrf(
        requestContext,
        `/api/media/${mediaId}/signatures/${secondary.signature.id}/proofs/${extraProof.id}`,
        {
          proof_type: 'artist_post',
          label: 'Publisher post',
          notes: 'Publisher post confirming the signature.'
        }
      );
      expect(metadataResponse.ok()).toBeTruthy();
      const metadata = await metadataResponse.json();
      expect(metadata.proof.proof_type).toBe('artist_post');
      expect(metadata.proof.label).toBe('Publisher post');
      const removeOneProofResponse = await requestWithCsrf(
        requestContext,
        'DELETE',
        `/api/media/${mediaId}/signatures/${secondary.signature.id}/proofs/${extraProof.id}`
      );
      expect(removeOneProofResponse.ok()).toBeTruthy();
      const removedOneProof = await removeOneProofResponse.json();
      expect(removedOneProof.signature.proofs).toHaveLength(1);

      const promoteResponse = await requestWithCsrf(
        requestContext,
        'POST',
        `/api/media/${mediaId}/signatures/${secondary.signature.id}/primary`
      );
      expect(promoteResponse.ok()).toBeTruthy();
      const promoted = await promoteResponse.json();
      expect(promoted.media.signed_by).toBe('Secondary Playwright Cast');
      expect(promoted.media.signed_proof_path).toBeTruthy();
      expect(promoted.signatures).toHaveLength(2);

      const detailResponse = await requestContext.get(`/api/media/${mediaId}`);
      expect(detailResponse.ok()).toBeTruthy();
      const detail = await detailResponse.json();
      expect(detail.signatures).toHaveLength(2);
      expect(detail.signed_by).toBe('Secondary Playwright Cast');

      const removeProofResponse = await requestWithCsrf(
        requestContext,
        'DELETE',
        `/api/media/${mediaId}/signatures/${secondary.signature.id}/proof`
      );
      expect(removeProofResponse.ok()).toBeTruthy();
      const proofRemoved = await removeProofResponse.json();
      expect(proofRemoved.removed).toBe(true);
      expect(proofRemoved.media.signed_proof_path).toBeFalsy();

      const archiveResponse = await requestWithCsrf(requestContext, 'DELETE', `/api/media/${mediaId}/signatures/${secondary.signature.id}`);
      expect(archiveResponse.ok()).toBeTruthy();
      const archived = await archiveResponse.json();
      expect(archived.signatures).toHaveLength(1);
      expect(archived.media.signed_by).toBe('Primary Playwright Author');
    } finally {
      await deleteMediaByExactTitle(requestContext, title).catch(() => {});
      await requestContext.dispose();
    }
  });

  test('loaned game cards open a loan-first drawer and keep the reminder action resilient', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ role: 'admin', noCache: true });
    const requestContext = await createAuthenticatedRequestContext(credentials);
    const title = `Playwright Loaned Game ${Date.now()}`;
    const overview = 'Loan-first drawer overview text';
    let mediaId = null;

    await deleteMediaByExactTitle(requestContext, title).catch(() => {});

    try {
      const createResponse = await postWithCsrf(
        requestContext,
        '/api/media',
        {
          title,
          overview,
          media_type: 'game',
          format: 'Disc',
          owned_formats: ['disc'],
          year: 2024
        },
        201
      );
      const created = await createResponse.json();
      mediaId = Number(created?.id || 0) || null;
      expect(mediaId).toBeTruthy();

      const today = new Date();
      const loanedAt = new Date(today);
      loanedAt.setDate(today.getDate() - 14);
      const dueAt = new Date(today);
      dueAt.setDate(today.getDate() - 1);

      await postWithCsrf(
        requestContext,
        `/api/media/${mediaId}/loans`,
        {
          borrower_name: 'Ted',
          borrower_email: 'ted@example.com',
          loaned_at: loanedAt.toISOString().slice(0, 10),
          due_at: dueAt.toISOString().slice(0, 10),
          loan_format: 'Disc',
          notes: 'Playwright reminder regression loan'
        },
        201
      );

      const storageState = await requestContext.storageState();
      await page.context().addCookies(storageState.cookies || []);
      await page.goto('/dashboard?tab=library-games');

      const searchInput = getLibrarySearchInput(page);
      await searchInput.fill(title);
      const resultCard = page
        .locator('article')
        .filter({
          has: page.getByText(title, { exact: true })
        })
        .first();
      await expect(resultCard).toBeVisible();
      await resultCard.click();

      await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
      await expect(page.getByText(/Loaned out.*Ted.*Due/i)).toBeVisible();
      await expect(page.getByText(overview, { exact: true })).toHaveCount(0);

      const showDetailsButton = page.getByRole('button', { name: 'Details', exact: true });
      await expect(showDetailsButton).toBeVisible();
      await showDetailsButton.click();
      await expect(page.getByRole('button', { name: 'Hide', exact: true })).toBeVisible();
      await expect(page.getByText(overview, { exact: true })).toBeVisible();

      const reminderButton = page.getByRole('button', { name: 'Send Reminder', exact: true });
      const reminderResponsePromise = page.waitForResponse(
        (response) => /\/api\/media\/loans\/\d+\/reminder$/.test(response.url()) && response.request().method() === 'POST'
      );
      await reminderButton.click();
      const reminderResponse = await reminderResponsePromise;

      expect([200, 502, 503]).toContain(reminderResponse.status());

      if (reminderResponse.status() === 200) {
        await expect(page.getByText('Reminder sent today', { exact: true })).toBeVisible();
        await expect(page.getByText(/Last sent/i)).toBeVisible();
      } else {
        const responseBody = await reminderResponse.json().catch(() => ({}));
        const expectedMessage = responseBody?.error || 'Failed to send reminder';
        await expect(page.getByText(expectedMessage, { exact: false })).toBeVisible();
        await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: /Send Reminder|Sending…/ })).toBeVisible();
      }
    } finally {
      await deleteMediaByExactTitle(requestContext, title).catch(() => {});
      await requestContext.dispose();
    }
  });

  test('media detail uses cover art as the header backdrop when no backdrop exists', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ noCache: true });
    const requestContext = await createAuthenticatedRequestContext(credentials);
    const title = `Playwright Cover Backdrop ${Date.now()}`;

    await deleteMediaByExactTitle(requestContext, title).catch(() => {});

    try {
      await postWithCsrf(
        requestContext,
        '/api/media',
        {
          title,
          media_type: 'comic_book',
          format: 'Comic Book',
          owned_formats: ['paper'],
          poster_path: '/uploads/playwright-cover-backdrop.png',
          backdrop_path: ''
        },
        201
      );

      const storageState = await requestContext.storageState();
      await page.context().addCookies(storageState.cookies || []);
      await page.goto('/library/comics');

      const resultCard = page
        .locator('article')
        .filter({
          has: page.getByText(title, { exact: true })
        })
        .first();
      await expect(resultCard).toBeVisible();
      await resultCard.locator('.poster').click();

      await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
      const headerBackdrop = page.getByTestId('media-detail-backdrop');
      await expect(headerBackdrop).toBeVisible();
      await expect(headerBackdrop.locator('img')).toHaveAttribute('src', /playwright-cover-backdrop\.png/);

      const backdropBox = await headerBackdrop.boundingBox();
      const posterBox = await page.locator('.poster').last().boundingBox();
      expect(backdropBox?.height).toBeGreaterThan(150);
      expect(posterBox?.y).toBeGreaterThan(backdropBox?.y || 0);
    } finally {
      await deleteMediaByExactTitle(requestContext, title).catch(() => {});
      await requestContext.dispose();
    }
  });

  test('media detail shows safe provider observation history', async ({ page }) => {
    const credentials = await createFreshUserCredentials();
    const requestContext = await createAuthenticatedRequestContext(credentials);
    const title = `Playwright Provider History ${Date.now()}`;
    const currentCoverPath = '/uploads/playwright-current-cover.svg';
    const observedCoverPath = '/api/media/bookorbit-cover/4915dc42-c0cc-41ba-bfa5-b037ab5ae5a2/1264?v=comicvine-315507';
    let mediaId = null;
    let applyEvent = null;
    let showPartialCoverState = false;
    let showEmptyRematchState = false;

    await deleteMediaByExactTitle(requestContext, title).catch(() => {});

    try {
      const createResponse = await postWithCsrf(
        requestContext,
        '/api/media',
        {
          title,
          media_type: 'comic_book',
          format: 'Comic Book',
          owned_formats: ['paper'],
          poster_path: currentCoverPath
        },
        201
      );
      const created = await createResponse.json();
      mediaId = Number(created?.id || 0) || null;
      expect(mediaId).toBeTruthy();

      await page.route(`**/api/media/${mediaId}/provider-observations?limit=10`, async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            media: { id: mediaId, publicId: 'bcb2b3a1-b97d-4b05-a236-cd264ac548da', title },
            observations: [
              {
                id: 'f95ae47d-ecf2-4984-bfdb-24d35ea9fdd5',
                providerConnection: {
                  id: '4915dc42-c0cc-41ba-bfa5-b037ab5ae5a2',
                  providerType: 'bookorbit',
                  displayName: 'BookOrbit Shelf'
                },
                identity: { kind: 'book', active: true },
                observedMediaPublicId: 'bcb2b3a1-b97d-4b05-a236-cd264ac548da',
                sourceKind: 'bookorbit_native',
                schemaVersion: 1,
                fingerprint: 'a'.repeat(64),
                proposals: [
                  {
                    id: '09ac1b9c-96a1-4d0b-a87e-2ca35d98e6ac',
                    fieldPath: 'media.title',
                    comparison: { label: 'Title', currentValue: title, proposedValue: 'Observed Provider Title', bookOrbitId: '1264' },
                    rationale: 'Review the title from the BookOrbit observation.',
                    credentialKind: 'pat',
                    submitterName: 'Catalog Reviewer',
                    createdAt: '2026-12-14T12:00:00.000Z'
                  }
                ],
                facts: {
                  identity: { kind: 'book', externalId: 'urn:bookorbit:book:1264' },
                  bibliographic: { title: 'Observed Provider Title' },
                  metadataSource: { provider: 'comicvine', providerItemId: '315507' },
                  providerIdentifiers: { comicvine: '315507' },
                  seriesMemberships: [{ name: 'Groo: Death and Taxes', issueNumber: '3' }],
                  edition: { name: 'Direct Market Edition', originalPublishedYear: 1987 },
                  editionGroup: {
                    providerGroupId: 7043,
                    currentExternalId: 'urn:bookorbit:book:1264',
                    leadExternalId: 'urn:bookorbit:book:1264',
                    current: {
                      externalId: 'urn:bookorbit:book:1264',
                      title: 'Groo: Death and Taxes #3',
                      libraryName: 'Comics',
                      formats: ['cbz'],
                      mediaKind: 'comic',
                      isLead: true,
                      editionName: 'Direct Market Edition',
                      publisher: 'Marvel/Epic',
                      publishedYear: 1987,
                      originalPublishedYear: 1987,
                      narrators: [],
                      coverUpdatedAt: null
                    },
                    members: [
                      {
                        externalId: 'urn:bookorbit:book:2264',
                        title: 'Groo: Death and Taxes',
                        libraryName: 'Books',
                        formats: ['epub'],
                        mediaKind: 'ebook',
                        isLead: false,
                        editionName: 'Collected Edition',
                        publisher: 'Dark Horse',
                        publishedYear: 2007,
                        originalPublishedYear: 1987,
                        narrators: [],
                        coverUpdatedAt: null
                      }
                    ]
                  },
                  cover: { source: 'comicvine', width: 600, height: 900 }
                },
                comparison:
                  applyEvent && !showPartialCoverState
                    ? { status: 'matches', comparedFieldCount: 2, differenceCount: 0, fields: [] }
                    : {
                        status: 'differs',
                        comparedFieldCount: 2,
                        differenceCount: 1,
                        fields: [
                          {
                            fieldPath: 'media.poster_path',
                            label: 'Cover',
                            currentValue: showPartialCoverState ? null : currentCoverPath,
                            observedValue: observedCoverPath,
                            control: {
                              authority: 'manual',
                              providerWriteMode: 'preserve',
                              locked: false,
                              sameProvider: false
                            },
                            review: null
                          }
                        ]
                      },
                applies: applyEvent ? [applyEvent] : [],
                sourceUpdatedAt: '2026-11-22T12:00:00Z',
                observedAt: '2026-11-22T12:01:00Z'
              }
            ],
            pagination: { page: 1, limit: 10, total: 1, totalPages: 1, hasMore: false }
          })
        });
      });
      await page.route(`**/api/media/${mediaId}/provider-observations/f95ae47d-ecf2-4984-bfdb-24d35ea9fdd5/reviews`, async (route) => {
        expect(route.request().method()).toBe('POST');
        expect(route.request().postDataJSON()).toEqual({ fieldPath: 'media.poster_path', decision: 'approved' });
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            observationId: 'f95ae47d-ecf2-4984-bfdb-24d35ea9fdd5',
            fieldPath: 'media.poster_path',
            review: {
              decision: 'approved',
              note: null,
              deferredUntil: null,
              createdAt: '2026-11-23T12:00:00Z',
              current: true
            }
          })
        });
      });
      await page.route(
        `**/api/media/${mediaId}/provider-observations/f95ae47d-ecf2-4984-bfdb-24d35ea9fdd5/apply-preview`,
        async (route) => {
          expect(route.request().method()).toBe('GET');
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              observationId: 'f95ae47d-ecf2-4984-bfdb-24d35ea9fdd5',
              observationFingerprint: 'a'.repeat(64),
              planFingerprint: 'b'.repeat(64),
              providerConnection: {
                id: '4915dc42-c0cc-41ba-bfa5-b037ab5ae5a2',
                providerType: 'bookorbit',
                displayName: 'BookOrbit Shelf'
              },
              status: 'ready',
              eligibleCount: 1,
              blockedCount: 0,
              mutationEnabled: true,
              fields: [
                {
                  fieldPath: 'media.poster_path',
                  label: 'Cover',
                  currentValue: currentCoverPath,
                  proposedValue: observedCoverPath,
                  eligible: true,
                  blocker: null,
                  control: {
                    authority: 'manual',
                    providerWriteMode: 'preserve',
                    locked: false,
                    sameProvider: false
                  },
                  review: {
                    decision: 'approved',
                    note: null,
                    deferredUntil: null,
                    createdAt: '2026-11-23T12:00:00Z',
                    current: true
                  }
                }
              ]
            })
          });
        }
      );
      await page.route(
        `**/api/media/${mediaId}/provider-observations/f95ae47d-ecf2-4984-bfdb-24d35ea9fdd5/rematch-preview?limit=5`,
        async (route) => {
          expect(route.request().method()).toBe('GET');
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              observationId: 'f95ae47d-ecf2-4984-bfdb-24d35ea9fdd5',
              observationFingerprint: 'a'.repeat(64),
              previewFingerprint: 'c'.repeat(64),
              providerConnection: {
                id: '4915dc42-c0cc-41ba-bfa5-b037ab5ae5a2',
                providerType: 'bookorbit',
                displayName: 'BookOrbit Shelf'
              },
              status: showEmptyRematchState ? 'no_candidates' : 'candidates',
              candidateCount: showEmptyRematchState ? 0 : 2,
              eligibleCount: showEmptyRematchState ? 0 : 1,
              blockedCount: showEmptyRematchState ? 0 : 1,
              mutationEnabled: false,
              candidates: showEmptyRematchState
                ? []
                : [
                    {
                      media: {
                        id: 1277,
                        publicId: '87ab48f4-6b20-4f12-bdd7-294cd7d23185',
                        title: 'Groo: Death and Taxes #3',
                        mediaType: 'comic_book',
                        year: 1994
                      },
                      confidence: 'high',
                      eligible: true,
                      evidence: [
                        { code: 'selected_provider_id', label: 'Selected comicvine record matches' },
                        { code: 'series_issue', label: 'Series and issue match' }
                      ],
                      blockers: [],
                      candidateFingerprint: 'd'.repeat(64)
                    },
                    {
                      media: {
                        id: 1278,
                        publicId: '9063ff45-266d-42c0-aa46-956792e270ed',
                        title: 'Groo: Death and Taxes, collected edition',
                        mediaType: 'comic_book',
                        year: 1995
                      },
                      confidence: 'high',
                      eligible: false,
                      evidence: [{ code: 'provider_id', label: 'comicvine identifier matches' }],
                      blockers: [{ code: 'comic_position_conflict', label: 'Series or issue conflicts with the candidate' }],
                      candidateFingerprint: 'e'.repeat(64)
                    }
                  ]
            })
          });
        }
      );
      await page.route(`**/api/media/${mediaId}/provider-observations/f95ae47d-ecf2-4984-bfdb-24d35ea9fdd5/apply`, async (route) => {
        expect(route.request().method()).toBe('POST');
        expect(route.request().postDataJSON()).toEqual({ planFingerprint: 'b'.repeat(64) });
        applyEvent = {
          id: '37cc5f46-f94f-45d4-9680-4162b20c6436',
          observationId: 'f95ae47d-ecf2-4984-bfdb-24d35ea9fdd5',
          observationFingerprint: 'a'.repeat(64),
          planFingerprint: 'b'.repeat(64),
          appliedAt: '2026-11-24T12:00:00Z',
          fieldCount: 1,
          fields: [{ fieldPath: 'media.poster_path', label: 'Cover', previousValue: currentCoverPath, appliedValue: observedCoverPath }]
        };
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            applyEvent,
            media: { id: mediaId, title, mediaType: 'comic_book', posterPath: observedCoverPath, typeDetails: {} }
          })
        });
      });
      const coverSvg = (label, color) =>
        `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300" fill="${color}"/><text x="100" y="150" fill="white" text-anchor="middle" font-size="18">${label}</text></svg>`;
      await page.route(`**${currentCoverPath}`, (route) =>
        route.fulfill({ status: 200, contentType: 'image/svg+xml', body: coverSvg('Current', '#334155') })
      );
      await page.route('**/api/media/bookorbit-cover/**', (route) =>
        showPartialCoverState
          ? route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'Cover unavailable' }) })
          : route.fulfill({ status: 200, contentType: 'image/svg+xml', body: coverSvg('Observed', '#9f1239') })
      );

      const storageState = await requestContext.storageState();
      await page.context().addCookies(storageState.cookies || []);
      await page.goto('/help');
      const navigation = page.getByRole('navigation');
      await expect(navigation.getByRole('button', { name: 'Search', exact: true })).toBeVisible();
      await navigation.getByRole('button', { name: 'Comics', exact: true }).click();
      await getLibrarySearchInput(page).fill(title);
      const resultCard = page
        .locator('article')
        .filter({ has: page.getByText(title, { exact: true }) })
        .first();
      const drawerHeading = page.getByTestId('media-detail-drawer').getByRole('heading', { name: title, exact: true });
      await expect(async () => {
        if (await drawerHeading.isVisible()) return;
        await resultCard.getByText(title, { exact: true }).first().click();
        await expect(drawerHeading).toBeVisible({ timeout: 1500 });
      }).toPass({ timeout: 10000 });

      await expect(page.getByText('Provider history', { exact: true })).toBeVisible();
      await expect(page.getByText('BookOrbit Shelf', { exact: true })).toBeVisible();
      await expect(page.getByText('MCP proposals', { exact: true })).toBeVisible();
      const proposal = page.getByRole('listitem').filter({ hasText: 'Catalog Reviewer' });
      await expect(proposal).toContainText('BookOrbit #1264');
      await expect(proposal).toContainText(`At submission: ${title}`);
      await expect(proposal).toContainText('Proposed: Observed Provider Title');
      await expect(proposal).toContainText('Review the title from the BookOrbit observation.');
      await expect(page.getByText(/Metadata source: ComicVine #315507/i)).toBeVisible();
      await expect(page.getByText(/ComicVine: 315507/i)).toBeVisible();
      await expect(page.getByText(/Provider ID urn:bookorbit:book:1264/i)).toBeVisible();
      await expect(page.getByText(/Series: Groo: Death and Taxes/i)).toBeVisible();
      await expect(page.getByText(/Cover: comicvine · 600×900/i)).toBeVisible();
      const editionGroup = page.getByLabel('BookOrbit editions');
      await expect(editionGroup).toBeVisible();
      await expect(editionGroup.getByText('Observed relationship', { exact: true })).toBeVisible();
      await expect(editionGroup.getByText(/Provider group #7043 · provenance only/i)).toBeVisible();
      await expect(editionGroup.getByText(/Direct Market Edition · urn:bookorbit:book:1264/i)).toBeVisible();
      await expect(editionGroup.getByText(/Collected Edition · urn:bookorbit:book:2264/i)).toBeVisible();
      await expect(editionGroup.getByText('Current record', { exact: true })).toBeVisible();
      await expect(editionGroup.getByText('BookOrbit lead', { exact: true })).toBeVisible();
      await expect(page.getByText('1 difference', { exact: true })).toBeVisible();
      await expect(page.getByText('manual', { exact: true })).toBeVisible();
      await expect(page.getByText('Current cover', { exact: true })).toBeVisible();
      await expect(page.getByText('Observed cover', { exact: true })).toBeVisible();
      await expect(page.getByAltText('Current cover preview')).toBeVisible();
      await expect(page.getByAltText('Observed cover preview')).toBeVisible();
      await page.getByRole('button', { name: 'Check identity match', exact: true }).click();
      await expect(page.getByLabel('Identity match preview')).toBeVisible();
      await expect(page.getByText('Read-only', { exact: true })).toBeVisible();
      await expect(page.getByText('1 reviewable · 1 blocked', { exact: true })).toBeVisible();
      await expect(page.getByLabel('Identity match preview').getByText('Groo: Death and Taxes #3', { exact: true })).toBeVisible();
      await expect(page.getByText('Selected comicvine record matches', { exact: true })).toBeVisible();
      await expect(page.getByText('Candidate for later review; nothing has moved.', { exact: true })).toBeVisible();
      await expect(page.getByText('Series or issue conflicts with the candidate', { exact: true })).toBeVisible();
      if (process.env.PROVIDER_REMATCH_UI_EVIDENCE_DIR) {
        fs.mkdirSync(process.env.PROVIDER_REMATCH_UI_EVIDENCE_DIR, { recursive: true });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.screenshot({
          path: `${process.env.PROVIDER_REMATCH_UI_EVIDENCE_DIR}/provider-rematch-preview-desktop.png`,
          fullPage: true
        });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.screenshot({
          path: `${process.env.PROVIDER_REMATCH_UI_EVIDENCE_DIR}/provider-rematch-preview-mobile.png`,
          fullPage: true
        });
        await page.setViewportSize({ width: 1440, height: 900 });
      }
      showEmptyRematchState = true;
      await page.getByRole('button', { name: 'Check identity match', exact: true }).click();
      await expect(page.getByText('No same-library records matched this observation.', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Approve', exact: true }).click();
      await expect(page.getByText('Review: approved', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Preview approved changes', exact: true }).click();
      await expect(page.getByText('Approved update preview', { exact: true })).toBeVisible();
      await expect(page.getByText('1 eligible · 0 blocked', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Continue to confirmation', exact: true }).click();
      await expect(page.getByText('Apply 1 approved field?', { exact: true })).toBeVisible();
      await expect(page.getByText(/Future provider syncs will not overwrite them automatically/i)).toBeVisible();
      if (process.env.PROVIDER_APPLY_UI_EVIDENCE_DIR) {
        fs.mkdirSync(process.env.PROVIDER_APPLY_UI_EVIDENCE_DIR, { recursive: true });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.screenshot({
          path: `${process.env.PROVIDER_APPLY_UI_EVIDENCE_DIR}/provider-cover-review-desktop.png`,
          fullPage: true
        });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.screenshot({
          path: `${process.env.PROVIDER_APPLY_UI_EVIDENCE_DIR}/provider-cover-review-mobile.png`,
          fullPage: true
        });
        await page.setViewportSize({ width: 1440, height: 900 });
      }
      await page.getByRole('button', { name: 'Apply approved fields', exact: true }).click();
      await expect(page.getByText('Applied changes', { exact: true })).toBeVisible();
      await expect(page.getByText('Previous cover', { exact: true })).toBeVisible();
      await expect(page.getByText('Applied cover', { exact: true })).toBeVisible();
      applyEvent = null;
      showPartialCoverState = true;
      await page.reload();
      await getLibrarySearchInput(page).fill(title);
      const reloadedResultCard = page
        .locator('article')
        .filter({ has: page.getByText(title, { exact: true }) })
        .first();
      await expect(reloadedResultCard).toBeVisible();
      await reloadedResultCard.click();
      await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
      await expect(page.getByText('Cover unavailable', { exact: true })).toBeVisible();
      await expect(page.getByText('No cover set', { exact: true })).toBeVisible();
    } finally {
      await deleteMediaByExactTitle(requestContext, title).catch(() => {});
      await requestContext.dispose();
    }
  });

  test('admin sees explicit Plex writeback controls on Plex-linked media detail', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ role: 'admin', noCache: true });
    const requestContext = await createAuthenticatedRequestContext(credentials);
    const title = `Playwright Plex Writeback ${Date.now()}`;
    let mediaId = null;
    let ratingPayload = null;
    let watchPayload = null;
    let spaceId = null;
    let originalWritebackSettings = null;

    await deleteMediaByExactTitle(requestContext, title).catch(() => {});

    try {
      const createResponse = await postWithCsrf(
        requestContext,
        '/api/media',
        {
          title,
          media_type: 'movie',
          format: 'Digital',
          owned_formats: ['digital'],
          user_rating: 8,
          year: 2026,
          type_details: {
            provider_name: 'plex',
            provider_item_id: 'playwright-plex-writeback'
          },
          import_source: 'plex'
        },
        201
      );
      const created = await createResponse.json();
      mediaId = Number(created?.id || 0) || null;
      expect(mediaId).toBeTruthy();
      // Core/homelab intentionally omits workspace identifiers from /api/auth/me.
      // Use the fixture's server-side scope so this test exercises the supported
      // workspace integration endpoint without weakening that product boundary.
      spaceId = Number(credentials.activeSpaceId || 0) || null;
      expect(spaceId).toBeTruthy();
      const originalIntegrationSettings = await getWorkspaceIntegrationSettings(requestContext, spaceId);
      originalWritebackSettings = originalIntegrationSettings?.plexWritebackSettings || null;
      await updateWorkspaceIntegrationSettings(requestContext, spaceId, {
        plexWritebackSettings: {
          ratingEnabled: true,
          watchStateEnabled: true
        }
      });

      await page.route('**/api/media/write-plex-rating', async (route) => {
        ratingPayload = route.request().postDataJSON();
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true })
        });
      });
      await page.route('**/api/media/write-plex-watch-state', async (route) => {
        watchPayload = route.request().postDataJSON();
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true })
        });
      });

      const storageState = await requestContext.storageState();
      await page.context().addCookies(storageState.cookies || []);
      await page.goto('/dashboard?tab=library-movies');

      await getLibrarySearchInput(page).fill(title);
      const resultCard = page
        .locator('article')
        .filter({
          has: page.getByText(title, { exact: true })
        })
        .first();
      await expect(resultCard).toBeVisible();
      await resultCard.click();

      await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
      await expect(page.getByTestId('plex-writeback-controls')).toBeVisible();
      await expect(page.getByTestId('plex-rating-writeback-button')).toBeVisible();
      await expect(page.getByTestId('plex-watch-scrobble-button')).toBeVisible();
      await expect(page.getByTestId('plex-watch-unscrobble-button')).toBeVisible();

      await page.getByTestId('plex-rating-writeback-button').click();
      await expect.poll(() => ratingPayload).toMatchObject({ mediaId, rating: 8 });

      await page.getByTestId('plex-watch-scrobble-button').click();
      await expect.poll(() => watchPayload).toMatchObject({ mediaId, action: 'scrobble' });
    } finally {
      if (spaceId && originalWritebackSettings) {
        await updateWorkspaceIntegrationSettings(requestContext, spaceId, {
          plexWritebackSettings: originalWritebackSettings
        }).catch(() => {});
      }
      await deleteMediaByExactTitle(requestContext, title).catch(() => {});
      await requestContext.dispose();
    }
  });

  test('poster cards stay browse-first and open detail without inline action chrome', async ({ page }) => {
    const credentials = await createFreshUserCredentials();
    const requestContext = await createAuthenticatedRequestContext(credentials);
    const title = `Playwright Browse First ${Date.now()}`;

    await deleteMediaByExactTitle(requestContext, title).catch(() => {});

    try {
      await postWithCsrf(
        requestContext,
        '/api/media',
        {
          title,
          media_type: 'movie',
          owned_formats: ['digital']
        },
        201
      );

      const storageState = await requestContext.storageState();
      await page.context().addCookies(storageState.cookies || []);
      await page.goto('/dashboard?tab=library-movies');

      const searchInput = getLibrarySearchInput(page);
      await searchInput.fill(title);

      const resultCard = page
        .locator('article')
        .filter({
          has: page.getByText(title, { exact: true })
        })
        .first();

      await expect(resultCard).toBeVisible();
      await resultCard.hover();
      await expect(resultCard.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
      await expect(resultCard.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
      await resultCard.click();
      await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    } finally {
      await deleteMediaByExactTitle(requestContext, title).catch(() => {});
      await requestContext.dispose();
    }
  });

  test('media detail renders valuation data after a fixture-backed valuation refresh', async ({ page }) => {
    const credentials = await createFreshUserCredentials();
    const requestContext = await createAuthenticatedRequestContext(credentials);
    const title = `Playwright Valuation ${Date.now()}`;

    await deleteMediaByExactTitle(requestContext, title).catch(() => {});

    try {
      const createResponse = await postWithCsrf(
        requestContext,
        '/api/media',
        {
          title,
          media_type: 'game',
          owned_formats: ['digital']
        },
        201
      );
      const created = await createResponse.json();

      const refreshResponse = await postWithCsrf(
        requestContext,
        `/api/media/${created.id}/valuation-refresh`,
        {
          async: false,
          mode: 'fixture'
        },
        200
      );
      const refreshPayload = await refreshResponse.json();
      expect(refreshPayload.matched).toBeTruthy();
      expect(refreshPayload.valuation?.mid).toBeGreaterThan(0);

      const storageState = await requestContext.storageState();
      await page.context().addCookies(storageState.cookies || []);
      await page.goto('/dashboard?tab=library-games');

      const searchInput = getLibrarySearchInput(page);
      await searchInput.fill(title);
      const resultCard = page
        .locator('article')
        .filter({
          has: page.getByText(title, { exact: true })
        })
        .first();
      await expect(resultCard).toBeVisible();
      await resultCard.click();

      await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
      await expect(page.getByText('Valuation', { exact: true })).toBeVisible();
      await expect(page.getByText('Mid', { exact: true })).toBeVisible();
      await expect(page.getByText('PriceCharting (fixture)', { exact: true })).toBeVisible();
    } finally {
      await deleteMediaByExactTitle(requestContext, title).catch(() => {});
      await requestContext.dispose();
    }
  });

  test('end user can create and edit a movie with multiple owned formats', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ noCache: true });
    const requestContext = await createAuthenticatedRequestContext(credentials);
    const title = `Playwright Multi-Format ${Date.now()}`;

    await deleteMediaByExactTitle(requestContext, title).catch(() => {});

    try {
      const storageState = await requestContext.storageState();
      await page.context().addCookies(storageState.cookies || []);
      await page.goto('/dashboard?tab=library-movies');
      await openAddMediaDrawer(page, 'Add Media');
      await page.getByPlaceholder('Movie title').fill(title);
      await page.getByRole('button', { name: 'DVD', exact: true }).click();
      await page.getByRole('button', { name: 'Digital', exact: true }).click();

      const createResponsePromise = page.waitForResponse(
        (response) => response.url().includes('/api/media') && response.request().method() === 'POST'
      );
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      const createResponse = await createResponsePromise;
      expect(createResponse.status()).toBe(201);
      const createdPayload = await createResponse.json();
      expect(createdPayload.owned_formats).toEqual(['dvd', 'bluray', 'digital']);
      expect(createdPayload.format).toBe('Blu-ray');

      await page.goto('/dashboard?tab=library-movies');
      const resultCard = page
        .locator('article')
        .filter({
          has: page.getByText(title, { exact: true })
        })
        .first();
      await expect(resultCard).toBeVisible();
      await resultCard.click();
      await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
      await page.getByTestId('media-detail-edit-button').click();

      await expect(page.getByRole('heading', { name: /edit media/i })).toBeVisible();
      await page.getByRole('button', { name: 'Blu-ray', exact: true }).click();
      await page.getByRole('button', { name: '4K UHD', exact: true }).click();

      const editResponsePromise = page.waitForResponse(
        (response) => /\/api\/media\/\d+$/.test(response.url()) && response.request().method() === 'PATCH'
      );
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      const editResponse = await editResponsePromise;
      expect(editResponse.status()).toBe(200);
      const editedPayload = await editResponse.json();
      expect(editedPayload.owned_formats).toEqual(['dvd', 'uhd', 'digital']);
      expect(editedPayload.format).toBe('4K UHD');

      const stored = await findExactMediaByTitle(requestContext, title);
      expect(stored).not.toBeNull();
      expect(stored.owned_formats).toEqual(['dvd', 'uhd', 'digital']);
      expect(stored.format).toBe('4K UHD');
    } finally {
      await deleteMediaByExactTitle(requestContext, title).catch(() => {});
      await requestContext.dispose();
    }
  });

  test('book add form keeps mobile controls at iOS-safe font size without horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const credentials = await createFreshUserCredentials();
    const requestContext = await createAuthenticatedRequestContext(credentials);

    try {
      const storageState = await requestContext.storageState();
      await page.context().addCookies(storageState.cookies || []);
      await page.goto('/dashboard?tab=library-books');
      await openAddMediaDrawer(page, 'Add Media');
      const metrics = await page.evaluate(() => {
        const visibleControls = Array.from(document.querySelectorAll('input:not([type="hidden"]), select, textarea')).filter((element) => {
          const rect = element.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        });
        return {
          innerWidth: window.innerWidth,
          documentWidth: document.documentElement.scrollWidth,
          bodyWidth: document.body.scrollWidth,
          minControlFontSize: Math.min(
            ...visibleControls.map((element) => Number.parseFloat(window.getComputedStyle(element).fontSize) || 0)
          )
        };
      });

      expect(metrics.minControlFontSize).toBeGreaterThanOrEqual(16);
      expect(metrics.documentWidth).toBeLessThanOrEqual(metrics.innerWidth + 1);
      expect(metrics.bodyWidth).toBeLessThanOrEqual(metrics.innerWidth + 1);
    } finally {
      await requestContext.dispose();
    }
  });

  test('media drawer collapses only long overviews', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ role: 'admin', noCache: true });
    const requestContext = await createAuthenticatedRequestContext(credentials);
    const longTitle = `Playwright Long Overview ${Date.now()}`;
    const shortTitle = `Playwright Short Overview ${Date.now()}`;
    const longOverview = Array.from(
      { length: 18 },
      (_, index) => `Long drawer overview sentence ${index + 1} keeps practical details from being pushed too far down the drawer.`
    ).join(' ');
    const shortOverview = 'Short drawer overview stays fully visible without extra controls.';

    await deleteMediaByExactTitle(requestContext, longTitle).catch(() => {});
    await deleteMediaByExactTitle(requestContext, shortTitle).catch(() => {});

    try {
      await postWithCsrf(
        requestContext,
        '/api/media',
        {
          title: longTitle,
          overview: longOverview,
          media_type: 'movie',
          format: 'Blu-ray',
          owned_formats: ['bluray'],
          year: 2026
        },
        201
      );
      await postWithCsrf(
        requestContext,
        '/api/media',
        {
          title: shortTitle,
          overview: shortOverview,
          media_type: 'movie',
          format: 'Blu-ray',
          owned_formats: ['bluray'],
          year: 2026
        },
        201
      );

      const storageState = await requestContext.storageState();
      await page.context().addCookies(storageState.cookies || []);
      await page.goto('/dashboard?tab=library-movies');

      const searchInput = getLibrarySearchInput(page);
      await searchInput.fill(longTitle);
      const longResultCard = page
        .locator('article')
        .filter({
          has: page.getByText(longTitle, { exact: true })
        })
        .first();
      await expect(longResultCard).toBeVisible();
      await longResultCard.click();

      await expect(page.getByRole('heading', { name: longTitle, exact: true })).toBeVisible();
      const showMoreButton = page.getByRole('button', { name: 'Show more', exact: true });
      await expect(showMoreButton).toBeVisible();
      await expect(showMoreButton).toHaveAttribute('aria-expanded', 'false');
      await showMoreButton.click();
      const showLessButton = page.getByRole('button', { name: 'Show less', exact: true });
      await expect(showLessButton).toBeVisible();
      await expect(showLessButton).toHaveAttribute('aria-expanded', 'true');
      await showLessButton.click();
      await expect(showMoreButton).toBeVisible();

      await page.goto('/dashboard?tab=library-movies');
      const nextSearchInput = getLibrarySearchInput(page);
      await nextSearchInput.fill(shortTitle);
      const shortResultCard = page
        .locator('article')
        .filter({
          has: page.getByText(shortTitle, { exact: true })
        })
        .first();
      await expect(shortResultCard).toBeVisible();
      await shortResultCard.click();

      await expect(page.getByRole('heading', { name: shortTitle, exact: true })).toBeVisible();
      await expect(page.getByText(shortOverview, { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Show more', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Show less', exact: true })).toHaveCount(0);
    } finally {
      await deleteMediaByExactTitle(requestContext, longTitle).catch(() => {});
      await deleteMediaByExactTitle(requestContext, shortTitle).catch(() => {});
      await requestContext.dispose();
    }
  });

  test('media drawer can save book edition variant details', async ({ page }) => {
    const credentials = await createFreshUserCredentials();
    const requestContext = await createAuthenticatedRequestContext(credentials);
    const title = `Playwright Edition Book ${Date.now()}`;

    await deleteMediaByExactTitle(requestContext, title).catch(() => {});

    try {
      await postWithCsrf(
        requestContext,
        '/api/media',
        {
          title,
          media_type: 'book',
          format: 'Hardcover',
          owned_formats: ['hardcover'],
          type_details: {
            author: 'Edition Test Author'
          }
        },
        201
      );

      const storageState = await requestContext.storageState();
      await page.context().addCookies(storageState.cookies || []);
      await page.goto('/dashboard?tab=library-books');
      await getLibrarySearchInput(page).fill(title);

      const resultCard = page
        .locator('article')
        .filter({
          has: page.getByText(title, { exact: true })
        })
        .first();
      await expect(resultCard).toBeVisible();
      await resultCard.click();

      const bookEditionRow = page.getByTestId('drawer-metadata-edition');
      await bookEditionRow.getByRole('button', { name: 'Add', exact: true }).click();
      const editionSection = page.getByTestId('edition-variant-editor');
      await expect(editionSection).toBeVisible();
      await editionSection.getByRole('textbox', { name: 'Edition' }).fill('First edition');
      await editionSection.getByRole('textbox', { name: 'Printing' }).fill('Second printing');
      await editionSection.getByRole('checkbox', { name: 'ARC / advance copy' }).check();
      await editionSection.getByRole('textbox', { name: 'Number' }).fill('42');
      await editionSection.getByRole('textbox', { name: 'Run' }).fill('500');

      const saveResponsePromise = page.waitForResponse(
        (response) =>
          response.url().includes(`/api/collectible-traits/media/`) &&
          response.url().includes('/edition_variant') &&
          response.request().method() === 'PUT'
      );
      await editionSection.getByRole('button', { name: 'Save' }).click();
      const saveResponse = await saveResponsePromise;
      expect(saveResponse.status()).toBe(200);

      await expect(bookEditionRow.getByText('First edition · Second printing · ARC / advance copy · #42/500')).toBeVisible();
      await expect(bookEditionRow.getByText('Edition: First edition · Printing: Second printing', { exact: false })).toBeVisible();

      const stored = await findExactMediaByTitle(requestContext, title);
      const editionTrait = (stored?.collectible_traits || []).find((trait) => trait.family === 'edition_variant');
      expect(editionTrait).toBeTruthy();
      expect(editionTrait.summary).toContain('First edition');
      expect(editionTrait.summary).toContain('#42/500');
    } finally {
      await deleteMediaByExactTitle(requestContext, title).catch(() => {});
      await requestContext.dispose();
    }
  });

  test('add drawer uses one live universal search panel instead of barcode-only lookup buttons', async ({ page }) => {
    const requestContext = await createSavedAdminRequestContext();
    const title = `Playwright Universal Search Seed ${Date.now()}`;

    try {
      await postWithCsrf(
        requestContext,
        '/api/media',
        {
          title,
          media_type: 'movie',
          owned_formats: ['digital'],
          year: 2024
        },
        201
      );

      await addSavedAdminCookies(page, requestContext);
      await page.goto('/dashboard?tab=library-movies');
      await expect(page.locator('article').first()).toBeVisible();
      const toolbarAdd = page.getByRole('button', { name: /Add/ }).first();
      await expect(toolbarAdd).toBeVisible();
      await expect(toolbarAdd).toBeEnabled();
      await toolbarAdd.click();

      await expect(page.getByRole('heading', { name: /add to library/i })).toBeVisible();
      await expect(page.locator('[aria-label="Search panel"]')).toBeVisible();
      const editor = page.getByRole('tabpanel', { name: /Core Details/ });
      await expect(editor.getByRole('button', { name: 'Search', exact: true })).toHaveCount(0);
      await expect(editor.getByRole('button', { name: 'Lookup', exact: true })).toHaveCount(0);

      await page.getByRole('button', { name: 'Book', exact: true }).click();
      await expect(page.getByPlaceholder('055357275X, 9780553572755, or 012345678901')).toBeVisible();
      await expect(editor.getByRole('button', { name: 'Search', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Scan', exact: true })).toBeVisible();
      await expect(editor.getByRole('button', { name: 'Lookup', exact: true })).toHaveCount(0);
    } finally {
      await deleteMediaByExactTitle(requestContext, title).catch(() => {});
      await requestContext.dispose();
    }
  });

  test('edit drawer starts with collapsed search summary and reopens with Search again', async ({ page }) => {
    const requestContext = await createSavedAdminRequestContext();
    const title = `Playwright Edit Search Summary ${Date.now()}`;

    await deleteMediaByExactTitle(requestContext, title).catch(() => {});

    try {
      await postWithCsrf(
        requestContext,
        '/api/media',
        {
          title,
          media_type: 'movie',
          owned_formats: ['digital'],
          year: 2022,
          overview: 'Populated movie for edit search summary',
          genre: 'Drama',
          upc: '4006381333931'
        },
        201
      );

      await addSavedAdminCookies(page, requestContext);
      await page.goto('/dashboard?tab=library-movies');
      await expect(page.getByRole('button', { name: 'All Movies', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Add media' })).toBeVisible();
      await expect(page.locator('article').first()).toBeVisible();

      const resultCard = page
        .locator('article')
        .filter({
          has: page.getByText(title, { exact: true })
        })
        .first();
      await expect(resultCard).toBeVisible();
      await resultCard.click();
      await page.getByRole('button', { name: 'Edit', exact: true }).click();

      await expect(page.getByRole('heading', { name: /edit media/i })).toBeVisible();
      await expect(page.locator('[aria-label="Search summary"]')).toBeVisible();
      const editor = page.getByRole('tabpanel', { name: /Core Details/ });
      await expect(editor.getByRole('button', { name: 'Search', exact: true })).toHaveCount(0);
      await editor.getByRole('button', { name: 'Search again', exact: true }).click();
      await expect(page.locator('[aria-label="Search panel"]')).toBeVisible();
      await expect(editor.getByRole('button', { name: 'Search', exact: true })).toHaveCount(0);
      await expect(page.getByPlaceholder('Movie title')).toHaveValue(title);
      await expect(page.getByPlaceholder('012345678901')).toHaveValue('4006381333931');
    } finally {
      await deleteMediaByExactTitle(requestContext, title).catch(() => {});
      await requestContext.dispose();
    }
  });

  test('add drawer combines title and identifier search results into one picker', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ noCache: true });
    const requestContext = await createAuthenticatedRequestContext(credentials);
    const title = `Playwright Dual Search ${Date.now()}`;
    const alternateTitle = `${title} Alternate`;
    const upc = `012345${Date.now().toString().slice(-6)}`;
    let sawTitleLookup = false;
    let sawIdentifierLookup = false;
    let titleLookupCount = 0;

    try {
      await page.route('**/api/media/search-tmdb', async (route) => {
        sawTitleLookup = true;
        titleLookupCount += 1;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([
            {
              id: 551122,
              title,
              original_title: title,
              release_date: '2024-03-02',
              release_year: 2024,
              tmdb_media_type: 'movie',
              overview: 'Title search result',
              genre_names: ['Drama']
            }
          ])
        });
      });

      await page.route('**/api/media/lookup-upc', async (route) => {
        sawIdentifierLookup = true;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            provider: 'playwright-stub',
            upc,
            matches: [
              {
                upc,
                title,
                normalizedTitle: title,
                tmdb: {
                  id: 551122,
                  title,
                  original_title: title,
                  release_date: '2024-03-02',
                  release_year: 2024,
                  tmdb_media_type: 'movie',
                  overview: 'Identifier search result',
                  genre_names: ['Drama']
                }
              },
              {
                upc: `${upc}9`,
                title: alternateTitle,
                normalizedTitle: alternateTitle,
                tmdb: {
                  id: 551133,
                  title: alternateTitle,
                  original_title: alternateTitle,
                  release_date: '2023-01-04',
                  release_year: 2023,
                  tmdb_media_type: 'movie',
                  overview: 'Identifier-only result',
                  genre_names: ['Sci-Fi']
                }
              }
            ]
          })
        });
      });

      const storageState = await requestContext.storageState();
      await page.context().addCookies(storageState.cookies || []);
      await page.goto('/dashboard?tab=library-movies');
      await openAddMediaDrawer(page, 'Add Media');
      const titleResponsePromise = page.waitForResponse(
        (response) => response.url().includes('/api/media/search-tmdb') && response.request().method() === 'POST'
      );
      const identifierResponsePromise = page.waitForResponse(
        (response) => response.url().includes('/api/media/lookup-upc') && response.request().method() === 'POST'
      );
      await page.getByPlaceholder('Movie title').fill(title);
      await page.getByPlaceholder('012345678901').fill(upc);
      const [titleResponse, identifierResponse] = await Promise.all([titleResponsePromise, identifierResponsePromise]);
      expect(titleResponse.ok()).toBeTruthy();
      expect(identifierResponse.ok()).toBeTruthy();
      expect(sawTitleLookup).toBeTruthy();
      expect(sawIdentifierLookup).toBeTruthy();

      const mergedResult = page
        .locator('button')
        .filter({ has: page.getByText(title, { exact: true }) })
        .first();
      await expect(mergedResult).toBeVisible();
      await expect(mergedResult.getByText('Title', { exact: true })).toBeVisible();
      await expect(mergedResult.getByText('Identifier', { exact: true })).toBeVisible();

      const identifierOnlyResult = page
        .locator('button')
        .filter({ has: page.getByText(alternateTitle, { exact: true }) })
        .first();
      await expect(identifierOnlyResult).toBeVisible();
      await expect(identifierOnlyResult.getByText('Identifier', { exact: true })).toBeVisible();
      await expect(identifierOnlyResult.getByText('Title', { exact: true })).toHaveCount(0);

      await identifierOnlyResult.click();
      expect(titleLookupCount).toBe(1);
    } finally {
      await requestContext.dispose();
    }
  });

  test('comic books use the shared footer and page size selector instead of a full-load-only footer exception', async ({ page }) => {
    const credentials = await createFreshUserCredentials();
    const requestContext = await createAuthenticatedRequestContext(credentials);
    const stamp = Date.now();
    const seriesName = `Playwright Comics Footer ${stamp}`;
    const titles = Array.from({ length: 30 }, (_, index) => `${seriesName} #${index + 1}`);

    try {
      for (let index = 0; index < titles.length; index += 1) {
        await postWithCsrf(
          requestContext,
          '/api/media',
          {
            title: titles[index],
            media_type: 'comic_book',
            owned_formats: ['paper'],
            comic_series: seriesName,
            comic_issue_number: String(index + 1)
          },
          201
        );
      }

      const storageState = await requestContext.storageState();
      await page.context().addCookies(storageState.cookies || []);
      await page.goto('/library/comics');

      await expect(page.locator('article').filter({ hasText: titles[29] }).first()).toBeVisible();
      await page
        .locator('select')
        .filter({ has: page.locator('option[value="25"]') })
        .last()
        .selectOption('25');
      await expect(page.getByText('Page 1 / 2', { exact: true })).toBeVisible();
      await expect(page.getByLabel('Previous page')).toBeVisible();
      await expect(page.getByLabel('Next page')).toBeVisible();
      await expect(page.locator('article').filter({ hasText: titles[0] }).first()).toBeVisible();
      await expect(page.locator('article').filter({ hasText: titles[29] })).toHaveCount(0);

      await page.getByLabel('Next page').click();
      await expect(page.getByText('Page 2 / 2', { exact: true })).toBeVisible();
      await expect(page.locator('article').filter({ hasText: titles[29] }).first()).toBeVisible();

      await page
        .locator('select')
        .filter({ has: page.locator('option[value="100"]') })
        .last()
        .selectOption('100');
      await expect(page.getByText('Page 2 / 2', { exact: true })).toHaveCount(0);
      await expect(page.getByLabel('Previous page')).toHaveCount(0);
      await expect(page.getByLabel('Next page')).toHaveCount(0);
      await expect(page.locator('article').filter({ hasText: titles[0] }).first()).toBeVisible();
      await expect(page.locator('article').filter({ hasText: titles[29] }).first()).toBeVisible();
    } finally {
      for (const title of titles) {
        await deleteMediaByExactTitle(requestContext, title).catch(() => {});
      }
      await requestContext.dispose();
    }
  });

  test('choosing an identifier-only movie result triggers follow-up title enrichment before apply', async ({ page }) => {
    const title = `Playwright Follow Up ${Date.now()}`;
    const alternateTitle = `${title} Identifier`;
    const seedTitle = `${title} Seed`;
    const upc = `065432${Date.now().toString().slice(-6)}`;
    const requestContext = await createSavedAdminRequestContext();
    let initialTitleLookupCount = 0;
    let followUpLookupCount = 0;

    try {
      await postWithCsrf(
        requestContext,
        '/api/media',
        {
          title: seedTitle,
          media_type: 'movie',
          owned_formats: ['digital'],
          year: 2024
        },
        201
      );

      await page.route('**/api/media/search-tmdb', async (route) => {
        const payload = route.request().postDataJSON();
        if (payload?.title === title) {
          initialTitleLookupCount += 1;
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify([
              {
                id: 661100,
                title,
                original_title: title,
                release_date: '2024-02-01',
                release_year: 2024,
                tmdb_media_type: 'movie',
                overview: 'Initial title result',
                genre_names: ['Drama']
              }
            ])
          });
          return;
        }

        if (payload?.title === alternateTitle) {
          followUpLookupCount += 1;
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify([
              {
                id: 661144,
                title: alternateTitle,
                original_title: alternateTitle,
                release_date: '2023-07-12',
                release_year: 2023,
                tmdb_media_type: 'movie',
                overview: 'Follow-up title enrichment result',
                genre_names: ['Sci-Fi']
              }
            ])
          });
          return;
        }

        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([])
        });
      });

      await page.route('**/api/media/lookup-upc', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            provider: 'playwright-stub',
            upc,
            matches: [
              {
                upc,
                title: alternateTitle,
                normalizedTitle: alternateTitle,
                description: 'Identifier-only candidate'
              }
            ]
          })
        });
      });

      await page.route('**/api/media/tmdb/661144/details?mediaType=movie', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            director: 'Pat Example',
            cast: 'A. One, B. Two',
            runtime: 123,
            tmdb_url: 'https://www.themoviedb.org/movie/661144',
            trailer_url: 'https://example.com/trailer'
          })
        });
      });

      await addSavedAdminCookies(page, requestContext);
      await page.goto('/dashboard?tab=library-movies');
      await expect(page.getByRole('heading', { name: 'Movies', exact: true })).toBeVisible();
      await expect(page.locator('article').first()).toBeVisible();
      await openAddMediaDrawer(page, 'Add media');
      const titleResponsePromise = page.waitForResponse(
        (response) => response.url().includes('/api/media/search-tmdb') && response.request().method() === 'POST'
      );
      const identifierResponsePromise = page.waitForResponse(
        (response) => response.url().includes('/api/media/lookup-upc') && response.request().method() === 'POST'
      );
      await page.getByPlaceholder('Movie title').fill(title);
      await page.getByPlaceholder('012345678901').fill(upc);
      await Promise.all([titleResponsePromise, identifierResponsePromise]);
      await expect(page.getByText(alternateTitle, { exact: true })).toBeVisible();

      await page
        .locator('button')
        .filter({ has: page.getByText(alternateTitle, { exact: true }) })
        .first()
        .click();
      await expect.poll(() => followUpLookupCount).toBe(1);
      expect(initialTitleLookupCount).toBe(1);
      expect(followUpLookupCount).toBe(1);

      await expect(page.getByPlaceholder('2024')).toHaveValue('2023');
      await expect(page.getByPlaceholder('Action, Drama…')).toHaveValue('Sci-Fi');
      await expect(page.locator('[aria-label="Search summary"]')).toBeVisible();
      await expect(page.locator('[aria-label="Search summary"]')).toContainText(alternateTitle);
      const editor = page.getByRole('tabpanel', { name: /Core Details/ });
      await expect(editor.getByRole('button', { name: 'Search', exact: true })).toHaveCount(0);
      await editor.getByRole('button', { name: 'Search again', exact: true }).click();
      await expect(page.locator('[aria-label="Search panel"]')).toBeVisible();
      await expect(page.getByPlaceholder('Movie title')).toHaveValue(alternateTitle);
      await expect(page.getByText(alternateTitle, { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Clear match', exact: true })).toBeVisible();
    } finally {
      await deleteMediaByExactTitle(requestContext, seedTitle).catch(() => {});
      await deleteMediaByExactTitle(requestContext, title).catch(() => {});
      await deleteMediaByExactTitle(requestContext, alternateTitle).catch(() => {});
      await requestContext.dispose();
    }
  });

  test('end user can shift-select a visible card range in alphabetical card view', async ({ page }) => {
    const credentials = await createFreshUserCredentials();
    const requestContext = await createAuthenticatedRequestContext(credentials);
    const batchId = Date.now();
    const searchPrefix = `Playwright Shift Range ${batchId}`;
    const titles = [`${searchPrefix} A`, `${searchPrefix} B`, `${searchPrefix} C`];

    await Promise.all(titles.map((title) => deleteMediaByExactTitle(requestContext, title).catch(() => {})));

    try {
      for (const title of titles) {
        await postWithCsrf(
          requestContext,
          '/api/media',
          {
            title,
            media_type: 'movie',
            owned_formats: ['digital']
          },
          201
        );
      }

      const storageState = await requestContext.storageState();
      await page.context().addCookies(storageState.cookies || []);
      await page.goto('/dashboard?tab=library-movies');

      const searchInput = getLibrarySearchInput(page);
      await searchInput.fill(searchPrefix);

      const firstSelector = page.getByRole('button', { name: `Select ${titles[0]}` });
      const middleSelector = page.getByRole('button', { name: `Select ${titles[1]}` });
      const lastSelector = page.getByRole('button', { name: `Select ${titles[2]}` });

      await expect(firstSelector).toBeVisible();
      await expect(middleSelector).toBeVisible();
      await expect(lastSelector).toBeVisible();

      await firstSelector.click();
      await lastSelector.click({ modifiers: ['Shift'] });

      await expect(page.getByText('3 selected', { exact: true })).toBeVisible();
      await expect(firstSelector).toHaveAttribute('aria-pressed', 'true');
      await expect(middleSelector).toHaveAttribute('aria-pressed', 'true');
      await expect(lastSelector).toHaveAttribute('aria-pressed', 'true');
    } finally {
      await Promise.all(titles.map((title) => deleteMediaByExactTitle(requestContext, title).catch(() => {})));
      await requestContext.dispose();
    }
  });

  test('bulk selection can escalate from the current page to all matching titles in the active library type', async ({ page }) => {
    const credentials = await createFreshUserCredentials();
    const requestContext = await createAuthenticatedRequestContext(credentials);
    const searchPrefix = `Playwright Select All Scope ${Date.now()}`;
    const titles = Array.from({ length: 52 }, (_, index) => `${searchPrefix} ${String(index + 1).padStart(2, '0')}`);

    await Promise.all(titles.map((title) => deleteMediaByExactTitle(requestContext, title).catch(() => {})));

    try {
      for (const title of titles) {
        await postWithCsrf(
          requestContext,
          '/api/media',
          {
            title,
            media_type: 'movie',
            owned_formats: ['digital']
          },
          201
        );
      }

      const storageState = await requestContext.storageState();
      await page.context().addCookies(storageState.cookies || []);
      await page.goto('/dashboard?tab=library-movies');

      const searchInput = getLibrarySearchInput(page);
      await searchInput.fill(searchPrefix);

      const firstSelector = page.getByRole('button', { name: `Select ${titles[0]}` });
      await expect(firstSelector).toBeVisible();
      await firstSelector.click();
      await expect(page.getByText('1 selected', { exact: true })).toBeVisible();

      const selectPageButton = page.getByRole('button', { name: /^Select page \(\d+\)$/ });
      await expect(selectPageButton).toBeVisible();
      const selectPageLabel = (await selectPageButton.getAttribute('aria-label')) || (await selectPageButton.textContent());
      const visibleCountMatch = String(selectPageLabel || '').match(/Select page \((\d+)\)/);
      const visibleCount = Number(visibleCountMatch?.[1] || 0);
      await selectPageButton.click();

      await expect(page.getByText(`${visibleCount} selected`, { exact: true })).toBeVisible();
      const selectAllMatchingButton = page.getByRole('button', { name: /^Select all \d+ movies$/ });
      await expect(selectAllMatchingButton).toBeVisible();
      await expect(selectAllMatchingButton).toBeEnabled();
      const selectAllLabel = await selectAllMatchingButton.textContent();
      const totalCountMatch = String(selectAllLabel || '').match(/Select all (\d+) movies/);
      const totalCount = Number(totalCountMatch?.[1] || 0);
      await selectAllMatchingButton.click();

      await expect(page.getByText(`${totalCount} selected`, { exact: true })).toBeVisible();
      await expect(page.getByText(`All ${totalCount} movies selected`, { exact: true })).toBeVisible();
    } finally {
      await Promise.all(titles.map((title) => deleteMediaByExactTitle(requestContext, title).catch(() => {})));
      await requestContext.dispose();
    }
  });
});
