'use strict';

const { test, expect } = require('@playwright/test');
const {
  addDirectSpaceMembership,
  ensureSavedAdminCredentials,
  createAuthenticatedRequestContext,
  createFreshUserCredentials,
  postWithCsrf,
  requestWithCsrf
} = require('../helpers/auth');
const { createLibraryInActiveScope, runBackendNodeScript } = require('../helpers/support');
const { getFeatureFlags, updateFeatureFlag } = require('../helpers/integrations');

test.use({ storageState: { cookies: [], origins: [] } });

async function listLibraries(requestContext) {
  const response = await requestContext.get('/api/libraries');
  if (!response.ok()) {
    throw new Error(`Failed to list libraries (${response.status()})`);
  }
  const payload = await response.json();
  return Array.isArray(payload?.libraries) ? payload.libraries : [];
}

async function getCurrentUser(requestContext) {
  const response = await requestContext.get('/api/auth/me');
  if (!response.ok()) {
    throw new Error(`Failed to load current user (${response.status()})`);
  }
  return response.json();
}

function getReplacementLibrary(libraries, removedLibraryId) {
  const replacement = libraries.find((library) => Number(library?.id || 0) !== Number(removedLibraryId || 0)) || null;
  if (!replacement) {
    throw new Error('Expected a surviving accessible replacement library');
  }
  return replacement;
}

async function expectImportLibraryContext(page, { libraryName }) {
  await page.goto('/dashboard?tab=library-import');
  await expect(page.getByRole('heading', { name: 'Import', exact: true })).toBeVisible();
  await expect(page.getByRole('tablist', { name: 'Import workspace' })).toBeVisible();
  await expect(page.getByText(`Bring titles into “${libraryName}” from files or connected services.`, { exact: true })).toHaveCount(0);
}

test.describe('library lifecycle browser regressions', () => {
  test('library search finds media across types and opens a scoped record from desktop and mobile', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ noCache: true });
    const requestContext = await createAuthenticatedRequestContext(credentials);
    const prefix = `Library Search ${Date.now()}`;
    const movie = `${prefix} Movie`;
    const book = `${prefix} Book`;
    const outside = `${prefix} Sibling`;
    const isbn = '9780140328721';
    const upc = '043396439580';
    const fixtures = [];
    const select = (library) => postWithCsrf(requestContext, '/api/libraries/select', { library_id: library.id });
    const seed = async (library, data) => {
      const response = await postWithCsrf(requestContext, '/api/media', data, 201);
      const item = await response.json();
      fixtures.push({ library, id: item.id });
    };

    let active;
    let sibling;
    try {
      active = await createLibraryInActiveScope(requestContext, `${prefix} Active`);
      sibling = await createLibraryInActiveScope(requestContext, `${prefix} Other`);
      await select(sibling);
      await seed(sibling, { title: outside, media_type: 'movie' });
      await select(active);
      await seed(active, { title: movie, media_type: 'movie', year: 2008, upc });
      await seed(active, { title: book, media_type: 'book', type_details: { isbn } });

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.context().addCookies((await requestContext.storageState()).cookies);
      await page.goto('/help');
      const launcher = page.getByRole('button', { name: 'Search', exact: true });
      await launcher.click();
      const dialog = page.getByRole('dialog', { name: 'Search' });
      const search = dialog.getByRole('searchbox');
      await expect(search).toBeFocused();
      await expect(dialog.getByText(active.name, { exact: true })).toHaveCount(0);
      await expect(dialog.getByRole('combobox')).toHaveCount(0);
      await expect(page.getByRole('navigation').getByRole('combobox')).toHaveCount(0);
      await search.fill(prefix);
      await expect(dialog.getByRole('button', { name: new RegExp(movie) })).toContainText('Movie · 2008');
      await expect(dialog.getByRole('button', { name: new RegExp(book) })).toContainText('Book');
      await expect(dialog.getByText(outside, { exact: true })).toHaveCount(0);
      await dialog.getByRole('button', { name: 'Save search', exact: true }).click();
      await dialog.getByLabel('Search name').fill(`${prefix} saved`);
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(dialog.getByText('Search saved', { exact: true })).toBeVisible();
      await search.press('Escape');
      await expect(dialog).toHaveCount(0);

      await select(sibling);
      expect((await (await requestContext.get('/api/libraries/saved-views?media_type=search')).json()).views).toEqual([]);
      await select(active);
      await page.goto('/library/saved-views');
      await expect(page).toHaveURL(/\/library$/);
      await expect(page.getByRole('navigation').getByText('Saved Views', { exact: true })).toHaveCount(0);
      await page.goto('/library/movies');
      await page.getByRole('button', { name: /^Filter Movies/ }).click();
      await page.getByRole('button', { name: `${prefix} saved`, exact: true }).click();
      await expect(search).toHaveValue(prefix);
      await expect(dialog.getByRole('button', { name: new RegExp(book) })).toBeVisible();
      await dialog.getByRole('button', { name: 'Update saved search' }).click();
      await dialog.getByLabel('Search name').fill(`${prefix} renamed`);
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(dialog.getByText('Search saved', { exact: true })).toBeVisible();
      await dialog.getByRole('button', { name: 'Delete saved search' }).click();
      await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
      await expect(dialog.getByText('Saved search deleted')).toBeVisible();
      await search.press('Escape');
      await expect(page.getByRole('button', { name: `${prefix} renamed`, exact: true })).toHaveCount(0);

      await page.keyboard.press('Control+k');
      await search.fill('978-0-14-032872-1');
      await expect(dialog.getByRole('button', { name: new RegExp(book) })).toBeVisible();
      await search.press('Enter');
      await expect(page).toHaveURL(/\/library$/);
      await expect(page.getByTestId('media-detail-drawer').getByRole('heading', { name: book, exact: true })).toBeVisible();

      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/help');
      await page.getByTestId('mobile-nav-toggle').click();
      await expect(page.getByRole('navigation').getByRole('combobox')).toHaveCount(0);
      await page.getByTestId('navigation-menu-top').getByRole('button', { name: 'Close navigation' }).click();
      await page.getByTestId('mobile-app-header').getByRole('button', { name: 'Search', exact: true }).click();
      await search.fill(upc);
      await expect(dialog.getByRole('button', { name: new RegExp(movie) })).toBeVisible();
      await dialog.getByRole('button', { name: new RegExp(movie) }).click();
      await expect(page.getByTestId('media-detail-drawer').getByRole('heading', { name: movie, exact: true })).toBeVisible();
    } finally {
      for (const library of [active, sibling].filter(Boolean)) {
        await select(library);
        for (const item of fixtures.filter((entry) => entry.library.id === library.id)) {
          await requestWithCsrf(requestContext, 'DELETE', `/api/media/${item.id}`, undefined, [200, 404]);
        }
        await postWithCsrf(requestContext, `/api/libraries/${library.id}/archive`, { confirm_name: library.name });
      }
      await requestContext.dispose();
    }
  });

  test('search and direct record lookup isolate two users with separate libraries', async ({ page }) => {
    const owner = await createAuthenticatedRequestContext(await createFreshUserCredentials({ noCache: true }));
    const other = await createAuthenticatedRequestContext(await createFreshUserCredentials({ noCache: true }));
    const prefix = `Private Search ${Date.now()}`;
    const seed = async (context, title) => {
      const response = await postWithCsrf(context, '/api/media', { title, media_type: 'movie' }, 201);
      return response.json();
    };
    const search = async (context) => {
      const response = await context.get('/api/media/search/libraries', { params: { search: prefix, scope: 'current' } });
      expect(response.status()).toBe(200);
      return (await response.json()).items;
    };

    let ownItem;
    let otherItem;
    try {
      ownItem = await seed(owner, `${prefix} Own Record`);
      otherItem = await seed(other, `${prefix} Other Record`);
      expect(ownItem.library_id).not.toBe(otherItem.library_id);
      expect((await search(owner)).map(({ id }) => id)).toEqual([ownItem.id]);
      expect((await search(other)).map(({ id }) => id)).toEqual([otherItem.id]);
      expect((await owner.get(`/api/media/${otherItem.id}`)).status()).toBe(404);
      expect((await other.get(`/api/media/${ownItem.id}`)).status()).toBe(404);
      const forged = await owner.get('/api/media/search/libraries', {
        params: { search: prefix, scope: 'current', library_id: otherItem.library_id }
      });
      expect(forged.status()).toBe(403);

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.context().addCookies((await owner.storageState()).cookies);
      await page.goto('/help');
      await page.getByRole('button', { name: 'Search', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Search', exact: true });
      await dialog.getByRole('searchbox').fill(prefix);
      await expect(dialog.getByRole('list', { name: 'Search results' }).getByRole('button')).toHaveCount(1);
      await expect(dialog.getByText(ownItem.title, { exact: true })).toBeVisible();
      await expect(dialog.getByText(otherItem.title, { exact: true })).toHaveCount(0);
    } finally {
      for (const [context, item] of [
        [owner, ownItem],
        [other, otherItem]
      ]) {
        if (item) await requestWithCsrf(context, 'DELETE', `/api/media/${item.id}`, undefined, [200, 404]);
        await context.dispose();
      }
    }
  });

  test('provider ID search opens the right records and stays in the current library', async ({ page }) => {
    const owner = await createAuthenticatedRequestContext(await createFreshUserCredentials({ noCache: true }));
    const other = await createAuthenticatedRequestContext(await createFreshUserCredentials({ noCache: true }));
    const providerId = String(Date.now());
    const title = 'Provider Search ' + providerId;
    const records = [];
    const seed = async (context, mediaType, year, name = title) => {
      const response = await postWithCsrf(context, '/api/media', { title: name, media_type: mediaType, year }, 201);
      const record = await response.json();
      records.push({ context, id: record.id });
      return record.id;
    };
    const search = async (context, query) => {
      const response = await context.get('/api/media/search/libraries', {
        params: { search: query, scope: 'current', include: 'collection' }
      });
      expect(response.status(), await response.text()).toBe(200);
      return (await response.json()).items;
    };

    let connection;
    try {
      const book = await seed(owner, 'book', 2002);
      const movie = await seed(owner, 'movie', 2007);
      const unrelated = await seed(owner, 'book', 2021, 'A title with ' + providerId);
      const foreign = await seed(other, 'movie', 2005);
      connection = JSON.parse(
        runBackendNodeScript(
          `
          const pool = require('./db/pool');
          const { withAuthorizedScopeTransaction } = require('./db/scopeBroker');
          const { seedReviewedEdition } = require('./scripts/work-consolidation-smoke');
          const [book, movie, foreign, product] = process.argv.slice(1);
          async function scoped(id, work) {
            const { rows: [m] } = await pool.query('SELECT space_id, library_id, added_by FROM media WHERE id = $1', [id]);
            const scope = { spaceId: m.space_id, libraryId: m.library_id };
            return withAuthorizedScopeTransaction(pool, scope, m.added_by, db => work(db, scope, m.added_by));
          }
          (async () => {
            for (const id of [movie, foreign]) {
              await scoped(id, async (db, scope, actorId) => {
                const { identifierId } = await seedReviewedEdition(db, scope, actorId, id, {
                  label: 'Blu-ray fixture', format: 'bluray', provider: 'blu-ray.com'
                });
                await db.query("UPDATE collection_object_identifiers SET identifier_scheme = 'bluray.product', identifier_value_raw = $2, identifier_value_normalized = $2 WHERE id = $1", [identifierId, product]);
              });
            }
            const connection = await scoped(book, async (db, scope, actorId) => {
              const { rows: [row] } = await db.query("INSERT INTO provider_connections (space_id, provider_type, display_name) VALUES ($1, 'bookorbit', 'Search fixture') RETURNING id", [scope.spaceId]);
              await db.query("INSERT INTO external_media_identities (space_id, provider_connection_id, identity_kind, external_id_raw, external_id_normalized, media_id) VALUES ($1, $2, 'book', $3, $3, $4)", [scope.spaceId, row.id, 'urn:bookorbit:book:' + product, book]);
              return { scope, actorId, id: row.id };
            });
            console.log(JSON.stringify(connection));
          })().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => pool.end());
          `,
          [String(book), String(movie), String(foreign), providerId]
        )
      );

      const raw = await search(owner, providerId);
      expect(
        raw
          .slice(0, 2)
          .map(({ id }) => id)
          .sort()
      ).toEqual([book, movie].sort());
      expect(raw[2].id).toBe(unrelated);
      expect((await search(owner, 'BookOrbit:' + providerId)).map(({ id }) => id)).toEqual([book]);
      expect((await search(owner, 'blu-ray.com:' + providerId)).map(({ id }) => id)).toEqual([movie]);
      expect((await search(other, 'bluray:' + providerId)).map(({ id }) => id)).toEqual([foreign]);
      expect(await search(other, 'bookorbit:' + providerId)).toEqual([]);
      expect(await search(owner, 'bluray:' + providerId.slice(1))).toEqual([]);

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.context().addCookies((await owner.storageState()).cookies);
      await page.goto('/help');
      const dialog = page.getByRole('dialog', { name: 'Search' });
      const desktop = page.getByRole('navigation').getByRole('button', { name: 'Search', exact: true });
      await desktop.click();
      await dialog.getByRole('searchbox').fill(providerId);
      await dialog.getByRole('button', { name: /BookOrbit ID match/ }).click();
      const drawer = page.getByTestId('media-detail-drawer');
      await expect(drawer.getByRole('heading', { name: title, exact: true })).toBeVisible();
      await expect(drawer.getByText('2002', { exact: true }).first()).toBeVisible();
      await expect(page).toHaveURL(/\/library$/);

      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/help');
      await page.getByTestId('mobile-app-header').getByRole('button', { name: 'Search', exact: true }).click();
      await dialog.getByRole('searchbox').fill('bluray:' + providerId);
      await dialog.getByRole('button', { name: /Blu-ray\.com ID match/ }).click();
      await expect(page).toHaveURL(/\/library$/);
      await expect(drawer.getByRole('heading', { name: title, exact: true })).toBeVisible();
      await expect(drawer.getByText('2007', { exact: true }).first()).toBeVisible();
    } finally {
      try {
        if (connection) {
          runBackendNodeScript(
            `
            const pool = require('./db/pool');
            const { withAuthorizedScopeTransaction } = require('./db/scopeBroker');
            const { scope, actorId, id } = JSON.parse(process.argv[1]);
            withAuthorizedScopeTransaction(pool, scope, actorId, async db => {
              await db.query('DELETE FROM external_media_identities WHERE provider_connection_id = $1 AND space_id = $2', [id, scope.spaceId]);
              await db.query('DELETE FROM provider_connections WHERE id = $1 AND space_id = $2', [id, scope.spaceId]);
            }).catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => pool.end());
            `,
            [JSON.stringify(connection)]
          );
        }
        for (const { context, id } of records) await requestWithCsrf(context, 'DELETE', `/api/media/${id}`, undefined, [200, 404]);
      } finally {
        await owner.dispose();
        await other.dispose();
      }
    }
  });

  test('BookOrbit comic link requires comparison and one explicit confirmation', async ({ page }) => {
    const context = await createAuthenticatedRequestContext(await createFreshUserCredentials({ role: 'admin', noCache: true }));
    const connectionId = require('node:crypto').randomUUID();
    const local = {
      id: 1293,
      title: 'Alpha Flight #21: Love Wrought New Alchemy...',
      series: 'Alpha Flight',
      issue: '21',
      metronId: '37028'
    };
    const provider = { id: 587, title: 'Love Wrought New Alchemy...', series: 'Alpha Flight', issue: '21', comicVineId: '25378' };
    const alternate = { ...provider, id: 588, title: 'Another issue' };
    const fingerprint = 'a'.repeat(64);
    const endpoint = '**/api/media/bookorbit-comic-links';
    const confirmations = [];
    try {
      await page.route('**/api/media/bookorbit-connections', (route) =>
        route.fulfill({ json: { connections: [{ id: connectionId, displayName: 'BookOrbit' }] } })
      );
      await page.route(`${endpoint}?*`, (route) =>
        route.fulfill({
          json: {
            items: confirmations.length
              ? []
              : [alternate, provider].map((comic) => ({
                  local,
                  provider: comic,
                  titleEvidence: 'Series and issue match',
                  alternatives: 2,
                  localMatches: 1
                })),
            pagination: { page: 1, hasMore: false, total: confirmations.length ? 0 : 2 }
          }
        })
      );
      await page.route(`${endpoint}/compare`, (route) => {
        const alternateSelected = route.request().postDataJSON().bookOrbitId === alternate.id;
        return route.fulfill({
          json: {
            local,
            provider: alternateSelected ? alternate : provider,
            fingerprint,
            evidence: ['Series and issue match in the catalog'],
            blockers: alternateSelected ? ['The Comic Vine IDs conflict.'] : []
          }
        });
      });
      await page.route(`${endpoint}/confirm`, (route) => {
        confirmations.push(route.request().postDataJSON());
        return route.fulfill({ status: 201, json: { mediaId: local.id, bookOrbitId: provider.id } });
      });
      await page.context().addCookies((await context.storageState()).cookies);
      await page.goto('/workspace/review?section=bookorbit-links');
      await expect(page.getByRole('tab', { name: 'BookOrbit comic links' })).toHaveAttribute('aria-selected', 'true');
      await page.getByRole('button', { name: 'Find matches' }).click();
      const candidates = page.getByRole('region', { name: 'BookOrbit comic links' });
      const compare = (id) =>
        candidates
          .getByRole('listitem')
          .filter({ hasText: `BookOrbit #${id} ·` })
          .getByRole('button', { name: 'Compare' });
      await compare(alternate.id).click();
      const drawer = page.getByRole('dialog', { name: 'Compare comic' });
      await expect(drawer.getByText('The Comic Vine IDs conflict.')).toBeVisible();
      await expect(drawer.getByRole('button', { name: 'Confirm link' })).toBeDisabled();
      await drawer.getByRole('button', { name: 'Cancel' }).click();
      await compare(provider.id).click();
      await expect(drawer.getByText(local.title, { exact: true })).toBeVisible();
      await expect(drawer.getByText(provider.title, { exact: true })).toBeVisible();
      await expect(drawer.getByText(provider.comicVineId)).toBeVisible();
      expect(confirmations).toEqual([]);
      await drawer.getByRole('button', { name: 'Confirm link' }).click();
      await expect(candidates.getByText('Linked CollectZ #1293 to BookOrbit #587.')).toBeVisible();
      await expect(candidates.getByRole('button', { name: 'Compare' })).toHaveCount(0);
      expect(confirmations).toEqual([{ connectionId, mediaId: local.id, bookOrbitId: provider.id, fingerprint }]);
    } finally {
      await context.dispose();
    }
  });

  test('Comic Vine identity review shows the other record and confirms only an unlinked issue', async ({ page }) => {
    const context = await createAuthenticatedRequestContext(await createFreshUserCredentials({ role: 'admin', noCache: true }));
    const conflicted = {
      mediaId: 1293,
      title: 'Alpha Flight #21',
      issueId: '25378',
      status: 'conflict',
      reason: 'linked_elsewhere',
      bookOrbit: [{ bookOrbitId: '587', issueId: '25378' }],
      directIssueIds: [],
      linkedRecords: [{ id: 888, title: 'Other comic' }],
      linkedOutsideLibrary: false
    };
    const unlinked = {
      ...conflicted,
      mediaId: 1294,
      title: 'Alpha Flight #22',
      issueId: '25379',
      status: 'unlinked',
      reason: null,
      bookOrbit: [],
      linkedRecords: []
    };
    const confirmations = [];
    try {
      await page.route('**/api/media/comicvine-identity-review', (route) =>
        route.fulfill({ json: { items: confirmations.length ? [conflicted] : [conflicted, unlinked] } })
      );
      await page.route('**/api/media/comicvine-identity-review/confirm', (route) => {
        confirmations.push(route.request().postDataJSON());
        return route.fulfill({ json: confirmations[0] });
      });
      await page.context().addCookies((await context.storageState()).cookies);
      await page.goto('/workspace/review?section=comicvine-identities');
      const review = page.getByRole('region', { name: 'Comic Vine identities' });
      await expect(review.getByText('BookOrbit #587 reports Comic Vine #25378')).toBeVisible();
      const conflict = review.getByRole('listitem').filter({ hasText: 'Alpha Flight #21' });
      await expect(conflict.getByRole('button', { name: 'Other comic · CollectZ #888' })).toBeVisible();
      await expect(conflict.getByRole('button', { name: 'Confirm link' })).toHaveCount(0);
      await review.getByRole('button', { name: 'Confirm link' }).click();
      await expect(review.getByText('Linked Comic Vine #25379 to CollectZ #1294.')).toBeVisible();
      expect(confirmations).toEqual([{ mediaId: 1294, issueId: '25379' }]);
    } finally {
      await context.dispose();
    }
  });

  test('Alpha Flight first-click observation survives session scope loading', async ({ page }) => {
    const context = await createAuthenticatedRequestContext(await createFreshUserCredentials({ role: 'admin', noCache: true }));
    const title = 'Alpha Flight #21: Love Wrought New Alchemy...';
    const storyTitle = 'Love Wrought New Alchemy...';
    const { randomUUID } = require('node:crypto');
    const observationId = randomUUID();
    let finishScope;
    const scopeReady = new Promise((resolve) => {
      finishScope = resolve;
    });
    let finishMedia;
    const mediaReady = new Promise((resolve) => {
      finishMedia = resolve;
    });
    let item;
    try {
      item = await (await postWithCsrf(context, '/api/media', { title, media_type: 'comic_book' }, 201)).json();
      await page.route('**/api/auth/scope', async (route) => {
        const response = await route.fetch();
        await scopeReady;
        await route.fulfill({ response });
      });
      await page.route(`**/api/media/${item.id}`, async (route) => {
        const response = await route.fetch();
        await mediaReady;
        await route.fulfill({ response });
      });
      await page.route('**/api/media/provider-observation-proposals?page=1', (route) =>
        route.fulfill({
          json: {
            items: [
              {
                id: randomUUID(),
                mediaId: item.id,
                mediaType: 'comic_book',
                title,
                observationId,
                fieldLabel: 'Title',
                proposedValue: storyTitle,
                bookOrbitId: '587',
                submitterName: 'Catalog Reviewer',
                status: 'pending',
                canOpen: true
              }
            ],
            pagination: { page: 1, hasMore: false }
          }
        })
      );
      await page.route(`**/api/media/${item.id}/provider-observations?*`, (route) => {
        const isExact = new URL(route.request().url()).searchParams.get('observation_id') === observationId;
        return route.fulfill({
          json: {
            observations: [
              {
                id: isExact ? observationId : randomUUID(),
                sourceKind: 'bookorbit_native',
                providerConnection: { providerType: 'bookorbit', displayName: isExact ? 'BookOrbit #587' : 'Other observation' },
                identity: { kind: 'book', active: true },
                comparison: {
                  status: 'differs',
                  differenceCount: 1,
                  fields: [{ fieldPath: 'media.title', label: 'Title', currentValue: title, observedValue: storyTitle }]
                }
              }
            ],
            pagination: { total: 1 }
          }
        });
      });

      await page.context().addCookies((await context.storageState()).cookies);
      await page.goto('/workspace/review?section=mcp-proposals');
      const proposal = page.getByRole('listitem').filter({ hasText: title });
      await expect(proposal.getByText('Pending', { exact: true })).toBeVisible();
      const recordRequest = page.waitForRequest((request) => new URL(request.url()).pathname === `/api/media/${item.id}`);
      await proposal.getByRole('button', { name: 'Open observation' }).click();
      await expect(page).toHaveURL(/\/library\/comics$/);
      await recordRequest;

      // Let the initial library context arrive while the record requested by the click is still loading.
      const resolvedScope = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/auth/scope');
      finishScope();
      await resolvedScope;
      await expect(page.getByRole('button', { name: 'Search', exact: true }).filter({ visible: true })).toBeVisible();
      finishMedia();

      const observation = page.getByRole('region', { name: 'Provider observation for Title' });
      await expect(observation).toBeFocused();
      await expect(observation.getByText('BookOrbit #587')).toBeVisible();
      await expect(observation.getByText(`Observed: ${storyTitle}`)).toBeVisible();
      await expect(page.getByText('Other observation', { exact: true })).toHaveCount(0);
    } finally {
      finishScope();
      finishMedia();
      if (item?.id) await requestWithCsrf(context, 'DELETE', `/api/media/${item.id}`, undefined, [200, 404]);
      await context.dispose();
    }
  });

  for (const [label, mediaType, libraryPath] of [
    ['comic', 'comic_book', 'comics'],
    ['book', 'book', 'books']
  ]) {
    test(`Review opens the exact BookOrbit ${label} observation from an MCP proposal`, async ({ page }) => {
      const context = await createAuthenticatedRequestContext(await createFreshUserCredentials({ role: 'admin', noCache: true }));
      const title = `BookOrbit Review ${label} ${Date.now()}`;
      const { randomUUID } = require('node:crypto');
      const targetId = randomUUID();
      let item;
      try {
        item = await (await postWithCsrf(context, '/api/media', { title, media_type: mediaType }, 201)).json();
        const pending = {
          id: randomUUID(),
          mediaId: item.id,
          mediaType,
          title,
          observationId: targetId,
          fieldLabel: 'Title',
          proposedValue: 'Proposed title',
          bookOrbitId: '1264',
          submitterName: 'Catalog Reviewer',
          status: 'pending',
          canOpen: true
        };
        let isPending = true;
        await page.route('**/api/dashboard/attention*', (route) => {
          const ids = new URL(route.request().url()).searchParams.get('media_ids');
          return route.fulfill({
            json: ids
              ? {
                  records: ids.split(',').map(Number).includes(item.id)
                    ? [
                        {
                          id: item.id,
                          findings: [],
                          proposals: isPending ? [{ id: pending.id, observationId: targetId, fieldLabel: 'Title' }] : []
                        }
                      ]
                    : []
                }
              : {
                  captures: 0,
                  batches: 0,
                  files: 0,
                  proposals: isPending ? 1 : 0,
                  jobs: [{ id: 4242, provider: 'bookorbit', status: 'failed' }]
                }
          });
        });
        await page.route('**/api/media/sync-jobs/4242/result', (route) =>
          route.fulfill({ json: { id: 4242, provider: 'bookorbit', status: 'failed', error: 'BookOrbit unavailable' } })
        );
        await page.route(`**/api/media/${item.id}/provider-observations/${targetId}/reviews`, (route) => {
          isPending = false;
          return route.fulfill({ json: { review: { decision: 'approved', current: true } } });
        });
        await page.route('**/api/media/provider-observation-proposals?page=1', (route) =>
          route.fulfill({
            json: {
              items: [
                pending,
                { ...pending, id: randomUUID(), status: 'stale', canOpen: false },
                { ...pending, id: randomUUID(), status: 'decided', decision: 'approved' }
              ],
              pagination: { page: 1, hasMore: false }
            }
          })
        );
        await page.route(`**/api/media/${item.id}/provider-observations?*`, (route) => {
          const exact = new URL(route.request().url()).searchParams.get('observation_id') === targetId;
          return route.fulfill({
            json: {
              observations: [
                {
                  id: exact ? targetId : randomUUID(),
                  sourceKind: 'bookorbit_native',
                  providerConnection: {
                    providerType: 'bookorbit',
                    displayName: exact ? 'BookOrbit exact observation' : 'Other observation'
                  },
                  identity: { kind: 'book', active: true },
                  comparison: {
                    status: 'differs',
                    differenceCount: 1,
                    fields: [{ fieldPath: 'media.title', label: 'Title', currentValue: title, observedValue: 'Proposed title' }]
                  }
                }
              ],
              pagination: { total: 1 }
            }
          });
        });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.context().addCookies((await context.storageState()).cookies);
        await page.goto('/help');
        const navigation = page.getByRole('navigation');
        await expect(navigation.getByRole('button', { name: 'Search', exact: true })).toBeVisible();
        await expect(navigation.getByRole('button', { name: 'Review', exact: true })).toHaveCount(0);
        await page.getByLabel('Notifications', { exact: true }).filter({ visible: true }).click();
        await expect(page.getByRole('link', { name: /Items need review/ })).toBeVisible();
        await expect(page.getByRole('link', { name: /bookorbit sync.*failed/i })).toBeVisible();
        await page.getByRole('link', { name: /Items need review/ }).click();
        await page.getByRole('link', { name: /^Metadata proposals · 1$/ }).click();
        await page.getByRole('tab', { name: 'MCP proposals' }).click();
        const queue = page.getByRole('region', { name: 'MCP proposals' });
        await expect(queue.getByText('Stale', { exact: true })).toBeVisible();
        await expect(queue.getByText('Decided · approved')).toBeVisible();
        const pendingRow = queue.getByRole('listitem').filter({ has: page.getByText('Pending', { exact: true }) });
        await expect(pendingRow.getByText('BookOrbit #1264 · Catalog Reviewer')).toBeVisible();
        await pendingRow.getByRole('button', { name: 'Open observation' }).click();
        await expect(page).toHaveURL(new RegExp(`/library/${libraryPath}$`));
        const observation = page.getByRole('region', { name: 'Provider observation for Title' });
        await expect(observation).toBeFocused();
        await expect(observation.getByText('BookOrbit exact observation')).toBeVisible();
        await expect(observation.getByText('Observed: Proposed title')).toBeVisible();
        await expect(observation.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
        await expect(page.getByText('Other observation', { exact: true })).toHaveCount(0);
        const drawer = page.getByTestId('media-detail-drawer');
        await expect(drawer.getByRole('region', { name: 'Record review' })).toBeVisible();
        await observation.getByRole('button', { name: 'Approve', exact: true }).click();
        await expect(drawer.getByRole('region', { name: 'Record review' })).toHaveCount(0);
        await page.goto('/dashboard');
        await page.getByLabel('Notifications', { exact: true }).filter({ visible: true }).click();
        await expect(page.getByRole('link', { name: /Items need review/ })).toHaveCount(0);
        await page.getByRole('link', { name: /bookorbit sync.*failed/i }).click();
        await expect(page.getByTestId('sync-job-detail-drawer')).toContainText('BookOrbit unavailable');
      } finally {
        if (item) await requestWithCsrf(context, 'DELETE', `/api/media/${item.id}`, undefined, [200, 404]);
        await context.dispose();
      }
    });
  }

  test('search opens art, collectibles, and events alongside media', async ({ page }) => {
    const admin = await createAuthenticatedRequestContext(await ensureSavedAdminCredentials());
    const owner = await createAuthenticatedRequestContext(await createFreshUserCredentials({ noCache: true }));
    const prefix = `Search Objects ${Date.now()}`;
    const definitions = [
      { type: 'art', path: 'art', label: 'Art', payload: { medium: 'print', artist: 'Search Fixture Artist' } },
      { type: 'collectible', path: 'collectibles', label: 'Collectible', payload: { category: 'Toys' } },
      {
        type: 'event',
        path: 'events',
        label: 'Event',
        payload: { url: 'https://example.test/search', location: 'Search Hall', date_start: '2099-07-23' }
      }
    ];
    const fixtures = [];
    const originalFlags = (await getFeatureFlags(admin)).flags;
    const flagKeys = ['collectibles_enabled', 'events_enabled'];
    const previouslyEnabled = (key) => Boolean(originalFlags.find((flag) => flag.key === key)?.enabled);
    const getSearch = async () => {
      const response = await owner.get('/api/media/search/libraries', {
        params: { search: prefix, scope: 'current', include: 'collection' }
      });
      expect(response.status()).toBe(200);
      return (await response.json()).items;
    };

    let movieId;
    try {
      for (const key of flagKeys) {
        if (!previouslyEnabled(key)) await updateFeatureFlag(admin, key, true);
      }
      const movie = await postWithCsrf(owner, '/api/media', { title: `${prefix} Movie`, media_type: 'movie' }, 201);
      movieId = Number((await movie.json()).id);
      for (const definition of definitions) {
        const title = `${prefix} ${definition.label}`;
        const response = await postWithCsrf(owner, `/api/${definition.path}`, { title, ...definition.payload }, 201);
        fixtures.push({ ...definition, title, id: Number((await response.json()).id) });
      }

      const archived = await postWithCsrf(owner, '/api/collectibles', { title: `${prefix} Archived`, category: 'Toys' }, 201);
      await requestWithCsrf(owner, 'DELETE', `/api/collectibles/${(await archived.json()).id}`, undefined, 200);
      expect((await getSearch()).map(({ entity_type, id }) => [entity_type, Number(id)])).toEqual([
        ...fixtures.map(({ type, id }) => [type, id]),
        ['media', movieId]
      ]);
      await updateFeatureFlag(admin, 'collectibles_enabled', false);
      try {
        expect((await getSearch()).map(({ entity_type }) => entity_type)).toEqual(['event', 'media']);
      } finally {
        await updateFeatureFlag(admin, 'collectibles_enabled', true);
      }

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.context().addCookies((await owner.storageState()).cookies);
      const dialog = page.getByRole('dialog', { name: 'Search' });
      for (const { type, path, label, title } of fixtures) {
        await page.goto('/help');
        await page.getByRole('button', { name: 'Search', exact: true }).click();
        await dialog.getByRole('searchbox').fill(prefix);
        const result = dialog.getByRole('button', { name: new RegExp(title) });
        await expect(result).toContainText(`${label}${type === 'event' ? ' · 2099' : ''}`);
        await result.click();
        await expect(page).toHaveURL(new RegExp(`/library/${path}$`));
        await expect(page.getByTestId(`${type}-detail-drawer`).getByRole('heading', { name: title, exact: true })).toBeVisible();
      }
    } finally {
      try {
        for (const { id, path } of fixtures) await requestWithCsrf(owner, 'DELETE', `/api/${path}/${id}`, undefined, [200, 204]);
        if (movieId) await requestWithCsrf(owner, 'DELETE', `/api/media/${movieId}`, undefined, 200);
      } finally {
        for (const key of flagKeys) {
          if (!previouslyEnabled(key)) await updateFeatureFlag(admin, key, false);
        }
        await Promise.all([owner.dispose(), admin.dispose()]);
      }
    }
  });

  test('archiving the active library falls back the browser shell onto a surviving accessible library', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ noCache: true });
    const requestContext = await createAuthenticatedRequestContext(credentials);
    const suffix = Date.now();

    try {
      const archiveTarget = await createLibraryInActiveScope(requestContext, `Playwright Archive Target ${suffix}`);
      const librariesBefore = await listLibraries(requestContext);
      const expectedFallback = getReplacementLibrary(librariesBefore, archiveTarget.id);

      await postWithCsrf(requestContext, '/api/libraries/select', { library_id: archiveTarget.id }, 200);

      const storageState = await requestContext.storageState();
      await page.context().addCookies(storageState.cookies || []);
      await expectImportLibraryContext(page, {
        libraryId: archiveTarget.id,
        libraryName: archiveTarget.name
      });

      await postWithCsrf(
        requestContext,
        `/api/libraries/${archiveTarget.id}/archive`,
        {
          confirm_name: archiveTarget.name
        },
        200
      );

      await page.reload();
      await expectImportLibraryContext(page, {
        libraryId: expectedFallback.id,
        libraryName: expectedFallback.name
      });
      await expect(page.getByText(archiveTarget.name, { exact: true })).toHaveCount(0);
    } finally {
      await requestContext.dispose();
    }
  });

  test('transferring the active library away from the previous owner falls back the browser shell onto a surviving accessible library', async ({
    page
  }) => {
    const ownerCredentials = await createFreshUserCredentials({ noCache: true });
    const recipientCredentials = await createFreshUserCredentials({ noCache: true });
    const ownerContext = await createAuthenticatedRequestContext(ownerCredentials);
    const recipientContext = await createAuthenticatedRequestContext(recipientCredentials);
    const suffix = Date.now();

    try {
      const ownerUser = await getCurrentUser(ownerContext);
      const recipientUser = await getCurrentUser(recipientContext);
      const ownerSpaceId = Number(ownerCredentials?.activeSpaceId || ownerUser?.active_space_id || 0) || null;
      const recipientUserId = Number(recipientUser?.id || 0) || null;
      expect(ownerSpaceId).toBeTruthy();
      expect(recipientUserId).toBeTruthy();

      await addDirectSpaceMembership({
        spaceId: ownerSpaceId,
        userId: recipientUserId,
        role: 'member',
        createdBy: Number(ownerUser.id)
      });

      const transferTarget = await createLibraryInActiveScope(ownerContext, `Playwright Transfer Target ${suffix}`);
      const librariesBefore = await listLibraries(ownerContext);
      const expectedFallback = getReplacementLibrary(librariesBefore, transferTarget.id);

      await postWithCsrf(ownerContext, '/api/libraries/select', { library_id: transferTarget.id }, 200);

      const storageState = await ownerContext.storageState();
      await page.context().addCookies(storageState.cookies || []);
      await expectImportLibraryContext(page, {
        libraryId: transferTarget.id,
        libraryName: transferTarget.name
      });

      await postWithCsrf(
        ownerContext,
        `/api/libraries/${transferTarget.id}/transfer`,
        {
          new_owner_user_id: recipientUserId
        },
        200
      );

      await page.reload();
      await expectImportLibraryContext(page, {
        libraryId: expectedFallback.id,
        libraryName: expectedFallback.name
      });
      await expect(page.getByText(transferTarget.name, { exact: true })).toHaveCount(0);
    } finally {
      await recipientContext.dispose();
      await ownerContext.dispose();
    }
  });
});
