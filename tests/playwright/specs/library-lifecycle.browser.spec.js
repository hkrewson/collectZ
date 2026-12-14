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
      const launcher = page.getByRole('button', { name: 'Search library', exact: true });
      await launcher.click();
      const dialog = page.getByRole('dialog', { name: 'Search library' });
      const search = dialog.getByRole('searchbox');
      await expect(search).toBeFocused();
      await expect(dialog.getByText(active.name, { exact: true })).toBeVisible();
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
      await page.getByTestId('mobile-app-header').getByRole('button', { name: 'Search library', exact: true }).click();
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

  test('all accessible libraries searches sibling libraries and rechecks access when opening a result', async ({ page }) => {
    const credentials = await createFreshUserCredentials({ noCache: true });
    const recipient = await createFreshUserCredentials({ noCache: true });
    const ownerContext = await createAuthenticatedRequestContext(credentials);
    const recipientContext = await createAuthenticatedRequestContext(recipient);
    const prefix = `Accessible Search ${Date.now()}`;
    const activeTitle = `${prefix} Active Record`;
    const siblingTitle = `${prefix} Sibling Record`;
    const restrictedTitle = `${prefix} Restricted Record`;
    const fixtures = [];
    const select = (context, libraryId) => postWithCsrf(context, '/api/libraries/select', { library_id: libraryId }, 200);
    const seed = async (name, title) => {
      const library = await createLibraryInActiveScope(ownerContext, name);
      const fixture = { library, context: ownerContext, id: null };
      fixtures.push(fixture);
      await select(ownerContext, library.id);
      const record = await postWithCsrf(ownerContext, '/api/media', { title, media_type: 'movie' }, 201);
      fixture.id = (await record.json()).id;
      return fixture;
    };

    try {
      const ownerUser = await getCurrentUser(ownerContext);
      const recipientUser = await getCurrentUser(recipientContext);
      await addDirectSpaceMembership({
        spaceId: credentials.activeSpaceId || ownerUser.active_space_id,
        userId: recipientUser.id,
        createdBy: ownerUser.id
      });
      const active = await seed(`${prefix} Active Library`, activeTitle);
      const sibling = await seed(`${prefix} Sibling Library`, siblingTitle);
      const restricted = await seed(`${prefix} Restricted Library`, restrictedTitle);
      const transfer = async (fixture) => {
        await postWithCsrf(ownerContext, `/api/libraries/${fixture.library.id}/transfer`, { new_owner_user_id: recipientUser.id }, 200);
        fixture.context = recipientContext;
      };
      await transfer(restricted);
      await select(ownerContext, active.library.id);

      const endpoint = '/api/media/search/libraries';
      const response = await ownerContext.get(endpoint, { params: { search: prefix } });
      expect(response.status()).toBe(200);
      const expectedIds = [active.id, sibling.id].map(Number).sort((a, b) => a - b);
      expect((await response.json()).items.map(({ id }) => Number(id)).sort((a, b) => a - b)).toEqual(expectedIds);
      const forgedRequest = await ownerContext.get(endpoint, { params: { search: prefix, library_id: restricted.library.id } });
      expect(forgedRequest.status()).toBe(403);

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.context().addCookies((await ownerContext.storageState()).cookies);
      await page.goto('/help');
      const launcher = page.getByRole('button', { name: 'Search library', exact: true });
      const dialog = page.getByRole('dialog', { name: 'Search library' });
      const search = dialog.getByRole('searchbox');
      const scope = dialog.getByRole('combobox', { name: 'Search scope' });
      const result = (title) => dialog.getByRole('button', { name: new RegExp(title) });
      const drawer = page.getByTestId('media-detail-drawer');
      await launcher.click();
      await expect(scope).toHaveValue('current');
      await search.fill(prefix);
      await expect(result(activeTitle)).toBeVisible();
      await expect(result(siblingTitle)).toHaveCount(0);
      await scope.selectOption('all');
      await expect(result(siblingTitle)).toContainText(sibling.library.name);
      await expect(dialog.getByText(restrictedTitle, { exact: true })).toHaveCount(0);
      await result(siblingTitle).click();
      await expect(page).toHaveURL(/\/library$/);
      await expect(drawer.getByRole('heading', { name: siblingTitle, exact: true })).toBeVisible();
      const currentScope = await ownerContext.get('/api/auth/scope');
      expect(Number((await currentScope.json()).active_library_id)).toBe(Number(sibling.library.id));

      await select(ownerContext, active.library.id);
      await page.goto('/help');
      await launcher.click();
      await expect(scope).toHaveValue('current');
      await scope.selectOption('all');
      await search.fill(prefix);
      await expect(result(siblingTitle)).toBeVisible();
      await transfer(sibling);
      await result(siblingTitle).click();
      await expect(page.getByText(/^(Library|Scope) access denied$/)).toBeVisible();
      await expect(page).toHaveURL(/\/help$/);
      await expect(drawer).toHaveCount(0);
      const refreshed = await ownerContext.get(endpoint, { params: { search: prefix } });
      expect((await refreshed.json()).items.map(({ id }) => Number(id))).toEqual([Number(active.id)]);
    } finally {
      for (const { context, library, id } of fixtures) {
        if (context === recipientContext) {
          const ownerUser = await getCurrentUser(ownerContext);
          await postWithCsrf(recipientContext, `/api/libraries/${library.id}/transfer`, { new_owner_user_id: ownerUser.id }, 200);
        }
        await select(ownerContext, library.id);
        if (id) await requestWithCsrf(ownerContext, 'DELETE', `/api/media/${id}`, undefined, [200, 404]);
        await postWithCsrf(ownerContext, `/api/libraries/${library.id}/archive`, { confirm_name: library.name });
      }
      await recipientContext.dispose();
      await ownerContext.dispose();
    }
  });

  test('library search opens art, collectibles, and events in their owning library', async ({ page }) => {
    const admin = await createAuthenticatedRequestContext(await ensureSavedAdminCredentials());
    const credentials = await createFreshUserCredentials({ noCache: true });
    const owner = await createAuthenticatedRequestContext(credentials);
    const recipient = await createAuthenticatedRequestContext(await createFreshUserCredentials({ noCache: true }));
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
    const select = (context, library) => postWithCsrf(context, '/api/libraries/select', { library_id: library.id }, 200);
    const getSearch = async (scope) => {
      const response = await owner.get('/api/media/search/libraries', { params: { search: prefix, scope, include: 'collection' } });
      expect(response.status()).toBe(200);
      return (await response.json()).items;
    };

    let home;
    let sibling;
    let movieId;
    let ownerUser;
    let transferred = false;
    try {
      for (const key of flagKeys) {
        if (!previouslyEnabled(key)) await updateFeatureFlag(admin, key, true);
      }
      ownerUser = await (await owner.get('/api/auth/me')).json();
      const recipientUser = await (await recipient.get('/api/auth/me')).json();
      await addDirectSpaceMembership({
        spaceId: credentials.activeSpaceId || ownerUser.active_space_id,
        userId: recipientUser.id,
        createdBy: ownerUser.id
      });
      home = await createLibraryInActiveScope(owner, `${prefix} Home`);
      sibling = await createLibraryInActiveScope(owner, `${prefix} Sibling`);
      await select(owner, home);
      const movie = await postWithCsrf(owner, '/api/media', { title: `${prefix} Movie`, media_type: 'movie' }, 201);
      movieId = Number((await movie.json()).id);
      await select(owner, sibling);
      for (const definition of definitions) {
        const title = `${prefix} ${definition.label}`;
        const response = await postWithCsrf(owner, `/api/${definition.path}`, { title, ...definition.payload }, 201);
        fixtures.push({ ...definition, title, id: Number((await response.json()).id) });
      }

      const archived = await postWithCsrf(owner, '/api/collectibles', { title: `${prefix} Archived`, category: 'Toys' }, 201);
      await requestWithCsrf(owner, 'DELETE', `/api/collectibles/${(await archived.json()).id}`, undefined, 200);
      await select(owner, home);
      expect((await getSearch('current')).map(({ id }) => Number(id))).toEqual([movieId]);
      expect((await getSearch('accessible')).map(({ entity_type, id }) => [entity_type, Number(id)])).toEqual([
        ...fixtures.map(({ type, id }) => [type, id]),
        ['media', movieId]
      ]);
      await updateFeatureFlag(admin, 'collectibles_enabled', false);
      try {
        expect((await getSearch('accessible')).map(({ entity_type }) => entity_type)).toEqual(['event', 'media']);
      } finally {
        await updateFeatureFlag(admin, 'collectibles_enabled', true);
      }

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.context().addCookies((await owner.storageState()).cookies);
      const dialog = page.getByRole('dialog', { name: 'Search library' });
      for (const { type, path, label, title } of fixtures) {
        await select(owner, home);
        await page.goto('/help');
        await page.getByRole('button', { name: 'Search library', exact: true }).click();
        const scope = dialog.getByRole('combobox', { name: 'Search scope' });
        await expect(scope).toHaveValue('current');
        await scope.selectOption('all');
        await dialog.getByRole('searchbox').fill(prefix);
        const result = dialog.getByRole('button', { name: new RegExp(title) });
        await expect(result).toContainText(`${label}${type === 'event' ? ' · 2099' : ''} · ${sibling.name}`);
        await result.click();
        await expect(page).toHaveURL(new RegExp(`/library/${path}$`));
        await expect(page.getByTestId(`${type}-detail-drawer`).getByRole('heading', { name: title, exact: true })).toBeVisible();
      }

      await select(owner, home);
      await postWithCsrf(owner, `/api/libraries/${sibling.id}/transfer`, { new_owner_user_id: recipientUser.id }, 200);
      transferred = true;
      expect((await getSearch('accessible')).map(({ id }) => Number(id))).toEqual([movieId]);
    } finally {
      try {
        if (transferred) {
          await postWithCsrf(recipient, `/api/libraries/${sibling.id}/transfer`, { new_owner_user_id: ownerUser.id }, 200);
        }
        if (sibling) {
          await select(owner, sibling);
          for (const { id, path } of fixtures) await requestWithCsrf(owner, 'DELETE', `/api/${path}/${id}`, undefined, [200, 204]);
        }
        if (movieId) {
          await select(owner, home);
          await requestWithCsrf(owner, 'DELETE', `/api/media/${movieId}`, undefined, 200);
        }
        for (const library of [home, sibling].filter(Boolean)) {
          await postWithCsrf(owner, `/api/libraries/${library.id}/archive`, { confirm_name: library.name }, 200);
        }
      } finally {
        for (const key of flagKeys) {
          if (!previouslyEnabled(key)) await updateFeatureFlag(admin, key, false);
        }
        await Promise.all([owner.dispose(), recipient.dispose(), admin.dispose()]);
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
