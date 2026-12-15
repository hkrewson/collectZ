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
const { createLibraryInActiveScope } = require('../helpers/support');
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
      await search.press('Escape');
      await expect(dialog).toHaveCount(0);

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
