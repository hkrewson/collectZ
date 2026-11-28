'use strict';

const fs = require('fs');
const { test, expect } = require('@playwright/test');
const { AUTH_CREDENTIALS_PATH, ensureSavedAdminCredentials } = require('../helpers/auth');
const { signInThroughUi } = require('../helpers/session');

test.use({ storageState: { cookies: [], origins: [] } });

test('web app manifest owns the full CollectZ route scope', async ({ page }) => {
  const manifestResponse = await page.request.get('/manifest.webmanifest');
  expect(manifestResponse.ok()).toBeTruthy();
  expect(manifestResponse.headers()['content-type']).toContain('application/manifest+json');

  const manifest = await manifestResponse.json();
  expect(manifest).toMatchObject({
    id: '/',
    start_url: '/dashboard',
    scope: '/',
    display: 'standalone',
    background_color: '#080b10',
    theme_color: '#080b10'
  });
  expect(manifest.icons).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ src: '/icons/collectz-192.png', sizes: '192x192', type: 'image/png' }),
      expect.objectContaining({ src: '/icons/collectz-512.png', sizes: '512x512', type: 'image/png' })
    ])
  );

  for (const iconPath of ['/icons/collectz-192.png', '/icons/collectz-512.png', '/icons/apple-touch-icon.png']) {
    const iconResponse = await page.request.get(iconPath);
    expect(iconResponse.ok()).toBeTruthy();
    expect(iconResponse.headers()['content-type']).toContain('image/png');
  }

  await page.goto('/login');
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest');
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', '/icons/apple-touch-icon.png');
  await expect(page.getByRole('link', { name: 'Privacy', exact: true })).toHaveAttribute('href', '/browser-companion/privacy/');
  await expect(page.getByRole('link', { name: 'EULA', exact: true })).toHaveAttribute('href', '/legal/eula/');

  const privacyResponse = await page.request.get('/browser-companion/privacy/');
  expect(privacyResponse.ok()).toBeTruthy();
  const privacyPolicy = await privacyResponse.text();
  expect(privacyPolicy).toContain('Chrome Web Store Limited Use');
  expect(privacyPolicy).toContain('Public revision 1');
  expect(privacyPolicy).toMatch(/not currently\s+equivalent to complete erasure/);

  const eulaResponse = await page.request.get('/legal/eula/');
  expect(eulaResponse.ok()).toBeTruthy();
  expect(await eulaResponse.text()).toContain('End User License Agreement');
});

test('admin can sign in and sign out through the browser UI', async ({ page }) => {
  const credentials = fs.existsSync(AUTH_CREDENTIALS_PATH)
    ? JSON.parse(fs.readFileSync(AUTH_CREDENTIALS_PATH, 'utf8'))
    : await ensureSavedAdminCredentials();

  await signInThroughUi(page, credentials);
  await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible();

  await page.getByRole('button', { name: 'Account menu' }).click();
  await expect(page.getByRole('menu', { name: 'Account' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Privacy', exact: true })).toHaveAttribute('href', '/browser-companion/privacy/');
  await expect(page.getByRole('menuitem', { name: 'EULA', exact: true })).toHaveAttribute('href', '/legal/eula/');
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page.locator('button[type="submit"]')).toHaveText('Sign in');
  await expect(page).toHaveURL(/\/login$/);
});

test('login screen exposes the forgot-password request flow', async ({ page }) => {
  await page.goto('/login');

  await expect(page.getByRole('button', { name: 'Forgot password?' })).toBeVisible();
  await page.getByRole('button', { name: 'Forgot password?' }).click();

  await expect(page).toHaveURL(/\/forgot-password$/);
  await expect(page.getByText('Let’s get you back in')).toBeVisible();
  await expect(page.locator('input[type="email"]')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send reset email' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Back to Sign In' })).toBeVisible();
});

test('login screen exposes self-registration when public registration is available', async ({ page }) => {
  await page.goto('/login');

  const authConfigResponse = await page.request.get('/api/auth/config');
  expect(authConfigResponse.ok()).toBeTruthy();
  const authConfig = await authConfigResponse.json();

  if (authConfig.register_available) {
    await expect(page.getByRole('button', { name: 'Register' })).toBeVisible();
    await page.getByRole('button', { name: 'Register' }).click();

    await expect(page).toHaveURL(/\/register$/);
    await expect(page.getByText('Name')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Register' })).toBeVisible();
  } else {
    await expect(page.getByRole('button', { name: 'Register' })).toHaveCount(0);
    await expect(page).toHaveURL(/\/login$/);
  }
});

test('verify-email route handles invalid tokens gracefully', async ({ page }) => {
  await page.goto('/verify-email#token=invalid-token');

  await expect(page.getByText('Confirm your email')).toBeVisible();
  await expect(page.getByText('Invalid or expired verification token')).toBeVisible();
  await expect(page).toHaveURL(/\/verify-email$/);
  await expect(page.getByRole('button', { name: 'Back to Sign In' })).toBeVisible();
});

test('reset and invitation fragments are scrubbed before auth forms render', async ({ page }) => {
  await page.goto('/reset-password#token=invalid-reset-token');
  await expect(page).toHaveURL(/\/reset-password$/);
  await expect(page.getByText('Choose a new password')).toBeVisible();
  await expect(page.locator('input[type="email"]')).toHaveCount(0);

  await page.goto('/register#invite=invalid-invite-token');
  await expect(page).toHaveURL(/\/register$/);
  await expect(page.getByText('Invite link detected for this account.')).toBeVisible();
});
