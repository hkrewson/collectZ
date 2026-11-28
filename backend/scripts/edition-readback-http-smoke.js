#!/usr/bin/env node
'use strict';

const assert = require('assert');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const pool = require('../db/pool');
const { withAuthorizedScopeTransaction } = require('../db/scopeBroker');
const { buildBrowserCaptureMapping, applyBrowserCaptureMapping } = require('../services/browserCaptureMapping');

const BASE_URL = process.env.BASE_URL || 'http://localhost:3001';

class HttpClient {
  constructor() { this.cookies = new Map(); }
  applyCookies(headers) {
    const values = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
    for (const value of values) {
      const pair = String(value).split(';')[0];
      const separator = pair.indexOf('=');
      if (separator > 0) this.cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
  }
  async request(pathname, { method = 'GET', body, expected, csrf = false } = {}) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.cookies.size) headers.cookie = Array.from(this.cookies.entries()).map(([key, value]) => `${key}=${value}`).join('; ');
    if (csrf) {
      const token = await this.request('/api/auth/csrf-token', { expected: 200 });
      headers['x-csrf-token'] = token.csrfToken;
      headers.cookie = Array.from(this.cookies.entries()).map(([key, value]) => `${key}=${value}`).join('; ');
    }
    const response = await fetch(`${BASE_URL}${pathname}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    this.applyCookies(response.headers);
    const data = await response.json().catch(() => null);
    if (expected !== undefined && response.status !== expected) {
      throw new Error(`${method} ${pathname} expected ${expected}, got ${response.status}`);
    }
    return data;
  }
}

function fixtureMapping(productId) {
  return buildBrowserCaptureMapping({
    contract: 'collectz.browser_capture.v1',
    extension_version: '0.3.2',
    source: 'browser_extension',
    client_source: 'browser-extension',
    adapter: 'bluray',
    url: `https://www.blu-ray.com/movies/Edition-Readback/${productId}/`,
    canonical_url: `https://www.blu-ray.com/movies/Edition-Readback/${productId}/`,
    captured_at: '2026-11-28T12:00:00.000Z',
    identifiers: {
      bluray_product_id: productId,
      bluray_content_id: `content-${productId}`,
      imdb_id: `tt${productId}`,
      upc: '043396439580'
    },
    page_metadata: {
      release_title: 'Edition Readback 4K Blu-ray',
      edition: 'SteelBook',
      media_format: '4K Ultra HD + Blu-ray',
      country: 'United States',
      cover_image_url: 'https://images.example.test/edition-readback.jpg',
      release_details: {
        year: '2026', studio: 'Example Studio', runtime: '120 minutes', rating: 'PG-13', release_date: 'November 28, 2026'
      },
      specs: {
        video: 'Native 4K HDR10', audio: 'English Dolby Atmos', subtitles: 'English SDH', packaging: 'SteelBook', playback: 'Region A'
      },
      ratings: { blu_ray: '9.1', movie: '8.4' }
    }
  });
}

async function main() {
  const suffix = crypto.randomBytes(8).toString('hex');
  const email = `edition-readback-${suffix}@example.invalid`;
  const password = `Smoke-${crypto.randomBytes(18).toString('hex')}`;
  const productId = String(800000 + crypto.randomInt(100000));
  let userId;
  let spaceId;
  let libraryId;
  let mediaId;
  let captureId;
  try {
    userId = Number((await pool.query(
      `INSERT INTO users (email, password, name, role, email_verified, email_verified_at)
       VALUES ($1, $2, 'Edition readback smoke', 'admin', true, NOW()) RETURNING id`,
      [email, await bcrypt.hash(password, 12)]
    )).rows[0].id);
    spaceId = Number((await pool.query(
      `INSERT INTO spaces (name, slug, created_by, is_personal)
       VALUES ($1, $2, $3, false) RETURNING id`,
      [`Edition readback ${suffix}`, `edition-readback-${suffix}`, userId]
    )).rows[0].id);
    await pool.query(`INSERT INTO space_memberships (space_id, user_id, role, created_by) VALUES ($1,$2,'owner',$2)`, [spaceId, userId]);
    libraryId = Number((await pool.query(
      `INSERT INTO libraries (space_id, name, created_by) VALUES ($1, 'Edition readback library', $2) RETURNING id`,
      [spaceId, userId]
    )).rows[0].id);
    await pool.query(`INSERT INTO library_memberships (user_id, library_id, role) VALUES ($1,$2,'owner')`, [userId, libraryId]);
    await pool.query('UPDATE users SET active_space_id = $2, active_library_id = $3 WHERE id = $1', [userId, spaceId, libraryId]);

    await withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, async (db) => {
      mediaId = Number((await db.query(
        `INSERT INTO media (title, media_type, library_id, space_id, owned_formats, added_by)
         VALUES ('Edition Readback Smoke', 'movie', $1, $2, ARRAY['uhd']::text[], $3) RETURNING id`,
        [libraryId, spaceId, userId]
      )).rows[0].id);
      captureId = Number((await db.query(
        `INSERT INTO capture_items (title, capture_type, object_type, source_context, library_id, space_id, created_by)
         VALUES ('Edition Readback Smoke','manual_note','movie',$1::jsonb,$2,$3,$4) RETURNING id`,
        [JSON.stringify({ adapter: 'bluray', source: 'browser_extension' }), libraryId, spaceId, userId]
      )).rows[0].id);
      await applyBrowserCaptureMapping({ db, mediaId, mapping: fixtureMapping(productId), captureItemId: captureId, actorUserId: userId });
    });

    const http = new HttpClient();
    await http.request('/api/auth/login', { method: 'POST', body: { email, password }, expected: 200 });
    const response = await http.request(`/api/media/${mediaId}/editions`, { expected: 200 });
    assert.strictEqual(response.editions.length, 1);
    const edition = response.editions[0];
    assert.strictEqual(edition.provider_item_id, productId);
    assert.strictEqual(edition.release_title, 'Edition Readback 4K Blu-ray');
    assert.strictEqual(edition.studio, 'Example Studio');
    assert.strictEqual(edition.technical_facts.packaging, 'SteelBook');
    assert.deepStrictEqual(edition.latest_source_evidence.ratings, { blu_ray: '9.1', movie: '8.4' });
    assert.ok(edition.identifiers.some((identifier) => identifier.scheme === 'bluray.product' && identifier.target === 'edition'));
    assert.ok(edition.identifiers.some((identifier) => identifier.scheme === 'imdb.title' && identifier.target === 'work'));
    assert.ok(!Object.prototype.hasOwnProperty.call(edition, 'actor_user_id'));
    assert.ok(!Object.prototype.hasOwnProperty.call(edition, 'raw_json'));
    const deletedMedia = await http.request(`/api/media/${mediaId}`, { method: 'DELETE', csrf: true, expected: 200 });
    assert.strictEqual(deletedMedia.message, 'Media deleted');
    mediaId = null;
    const deletedCapture = await http.request(`/api/capture-items/${captureId}`, { method: 'DELETE', csrf: true, expected: 200 });
    assert.strictEqual(deletedCapture.ok, true);
    captureId = null;
    console.log(JSON.stringify({
      status: 'passed',
      checks: ['authenticated exact-library readback', 'edition metadata parity', 'scoped identifiers', 'provider rating evidence', 'bounded public projection', 'authorized media cascade delete', 'authorized capture cleanup']
    }, null, 2));
  } finally {
    if (mediaId && userId && spaceId && libraryId) {
      await withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, (db) => db.query('DELETE FROM media WHERE id = $1', [mediaId])).catch(() => {});
    }
    if (libraryId) await pool.query('DELETE FROM library_memberships WHERE library_id = $1', [libraryId]).catch(() => {});
    if (libraryId) await pool.query('DELETE FROM libraries WHERE id = $1', [libraryId]).catch(() => {});
    if (spaceId) await pool.query('DELETE FROM space_memberships WHERE space_id = $1', [spaceId]).catch(() => {});
    if (spaceId) await pool.query('DELETE FROM spaces WHERE id = $1', [spaceId]).catch(() => {});
    if (userId) await pool.query('DELETE FROM users WHERE id = $1', [userId]).catch(() => {});
    await pool.end().catch(() => {});
  }
}

main().catch((error) => {
  console.error(`Edition readback HTTP smoke failed: ${error.message}`);
  process.exitCode = 1;
});
