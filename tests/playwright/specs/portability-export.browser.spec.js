'use strict';

const { test, expect } = require('@playwright/test');
const { randomBytes } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, readFileSync, unlinkSync, rmdirSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { createDirectUser, createDirectSpace } = require('../helpers/auth');
const { signInThroughUi } = require('../helpers/session');

// The passphrase and original export bytes are intentionally absent from browser test artifacts.
test.use({ trace: 'off', screenshot: 'off', video: 'off', storageState: { cookies: [], origins: [] } });

test('workspace JSON and CSV exports recover the exact downloaded bytes with optional browser encryption', async ({ page }) => {
  const suffix = randomBytes(8).toString('hex');
  const credentials = {
    email: `playwright-export-${suffix}@example.com`,
    password: randomBytes(32).toString('base64url'),
    name: 'Playwright Export Owner',
    role: 'user'
  };
  const user = await createDirectUser(credentials);
  const workspace = await createDirectSpace({
    name: 'Playwright Export Workspace',
    slug: `playwright-export-${suffix}`,
    ownerUserId: user.id
  });
  await signInThroughUi(page, credentials);
  await page.goto('/workspace/settings');
  const exportTab = page.getByRole('button', { name: 'Export', exact: true });
  await expect(exportTab).toBeVisible();
  await exportTab.click();
  const encrypt = page.getByRole('checkbox', { name: 'Encrypt download' });
  await expect(encrypt).not.toBeChecked();

  const directory = mkdtempSync(join(tmpdir(), 'collectz-export-evidence-'));
  const keyFile = join(directory, 'key');
  const wrongKeyFile = join(directory, 'wrong');
  const passphrase = ` ${randomBytes(24).toString('base64url')} café `;
  const cli = resolve(__dirname, '../../../backend/scripts/encrypted-postgres-backup.js');
  function recover(archive, mode, key = keyFile) {
    return spawnSync(process.execPath, [cli, mode, key], { input: archive });
  }

  async function fetchDownload(button, format, file) {
    const matchingResponse = page.waitForResponse((response) => {
      const request = response.request();
      if (!response.url().endsWith(`/api/spaces/${workspace.id}/portability/export`) || request.method() !== 'POST') return false;
      const body = request.postDataJSON();
      return body.format === format && body.file === file;
    });
    const downloading = page.waitForEvent('download');
    await button.click();
    const [response, download] = await Promise.all([matchingResponse, downloading]);
    try {
      expect(response.ok()).toBe(true);
      expect(JSON.stringify(response.request().postDataJSON()) === JSON.stringify(file ? { format, file } : { format })).toBe(true);
      return {
        name: download.suggestedFilename(),
        reference: await response.body(),
        bytes: readFileSync(await download.path())
      };
    } finally {
      await download.delete();
    }
  }

  writeFileSync(keyFile, passphrase, { mode: 0o600 });
  writeFileSync(wrongKeyFile, randomBytes(32), { mode: 0o600 });
  try {
    for (const format of ['json', 'csv']) {
      await page.getByLabel('Export format').selectOption(format);
      const file = format === 'csv' ? 'manifest' : undefined;
      const csvButton = page.getByRole('button', { name: 'Manifest', exact: true });
      const plainButton = format === 'csv' ? csvButton : page.getByRole('button', { name: 'Download JSON', exact: true });
      const plain = await fetchDownload(plainButton, format, file);
      expect(plain.name.endsWith(`.${format}`)).toBe(true);
      expect(plain.bytes.equals(plain.reference)).toBe(true);

      await encrypt.check();
      const encryptedButton = format === 'csv' ? csvButton : page.getByRole('button', { name: 'Download encrypted JSON', exact: true });
      await page.getByLabel('Export passphrase', { exact: true }).fill(passphrase);
      await expect(encryptedButton).toBeDisabled();
      await page.getByLabel('Confirm export passphrase').fill(passphrase);
      const encrypted = await fetchDownload(encryptedButton, format, file);
      expect(encrypted.name.endsWith(`.${format}.czb`)).toBe(true);
      expect(encrypted.bytes.subarray(0, 4).toString()).toBe('CZB1');
      const headerLength = encrypted.bytes.readUInt16BE(4);
      const header = JSON.parse(encrypted.bytes.subarray(6, 6 + headerLength).toString('utf8'));
      expect(header.payload).toBe(`portability-${format}`);
      expect(encrypted.bytes.includes(encrypted.reference)).toBe(false);
      const verified = recover(encrypted.bytes, 'verify-export');
      expect(verified.status).toBe(0);
      expect(JSON.parse(verified.stdout)).toEqual({ status: 'verified', payload: 'portability-export' });
      const result = recover(encrypted.bytes, 'recover-export');
      expect(result.status).toBe(0);
      expect(result.stdout.equals(encrypted.reference)).toBe(true);
      const wrongKey = recover(encrypted.bytes, 'recover-export', wrongKeyFile);
      expect(wrongKey.status).toBe(1);
      expect(wrongKey.stdout.length).toBe(0);
      const wrongPurpose = recover(encrypted.bytes, 'recover');
      expect(wrongPurpose.status).toBe(1);
      expect(wrongPurpose.stdout.length).toBe(0);
      const changed = Buffer.from(encrypted.bytes);
      changed[changed.length - 17] ^= 1;
      const tampered = recover(changed, 'recover-export');
      expect(tampered.status).toBe(1);
      expect(tampered.stdout.length).toBe(0);
      await expect(page.getByLabel('Export passphrase', { exact: true })).toHaveValue('');
      await expect(page.getByLabel('Confirm export passphrase')).toHaveValue('');
      await encrypt.uncheck();
    }
  } finally {
    unlinkSync(keyFile);
    unlinkSync(wrongKeyFile);
    rmdirSync(directory);
  }
});
