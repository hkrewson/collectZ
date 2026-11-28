'use strict';

const release = require('../config/browser-companion-release.json');

function safeHttpsUrl(value) {
  const candidate = String(value || '').trim();
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

function buildBrowserCompanionRelease() {
  const configuredStoreUrl = safeHttpsUrl(process.env.BROWSER_COMPANION_CHROME_STORE_URL);
  return {
    ...release,
    chrome_store_url: configuredStoreUrl || safeHttpsUrl(release.chrome_store_url),
    install_mode: configuredStoreUrl || release.chrome_store_url ? 'chrome_web_store' : 'download',
    update_checks: 'browser_managed'
  };
}

module.exports = {
  buildBrowserCompanionRelease,
  safeHttpsUrl
};
