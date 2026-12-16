#!/usr/bin/env node

'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const bcrypt = require('bcrypt');
const pool = require('../db/pool');
const { withAuthorizedScopeTransaction } = require('../db/scopeBroker');
const { setCanonicalFieldControl } = require('../services/canonicalMediaFieldControls');
const { createProviderSyncTargetStore } = require('../services/providerSyncTargets');
const { appendProviderSourceObservation } = require('../services/providerSourceObservations');
const { createMetronImportIdentityModule } = require('../services/metronImportIdentity');
const { createScopedSmokeUser } = require('./helpers/scopedSmokeUser');
const { runLibraryIntakeRepair } = require('./library-intake-repair');
const mediaRouter = require('../routes/media');

const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';

class HttpClient {
  constructor(name) {
    this.name = name;
    this.cookies = new Map();
    this.csrfToken = '';
  }

  applySetCookies(headers) {
    const raw = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
    for (const cookieLine of raw) {
      const firstPart = String(cookieLine).split(';')[0] || '';
      const index = firstPart.indexOf('=');
      if (index > 0) this.cookies.set(firstPart.slice(0, index).trim(), firstPart.slice(index + 1).trim());
    }
  }

  cookieHeader() {
    return Array.from(this.cookies.entries()).map(([key, value]) => `${key}=${value}`).join('; ');
  }

  async request(path, { method = 'GET', body, status = 200, csrf = false } = {}) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (csrf) {
      if (!this.csrfToken) await this.fetchCsrf();
      headers['x-csrf-token'] = this.csrfToken;
    }
    const cookie = this.cookieHeader();
    if (cookie) headers.Cookie = cookie;
    if (path.includes('/import-bookorbit')) headers['x-valuation-refresh-mode'] = 'fixture';
    const response = await fetch(`${BASE_URL}${path}`, { method, headers, body });
    this.applySetCookies(response.headers);
    const text = await response.text();
    let data;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    assert.equal(response.status, status, `${this.name} ${method} ${path} returned ${response.status}: ${JSON.stringify(data)}`);
    return data;
  }

  async fetchCsrf() {
    const data = await this.request('/api/auth/csrf-token');
    assert.ok(data?.csrfToken, 'BookOrbit smoke did not receive a CSRF token');
    this.csrfToken = data.csrfToken;
  }
}

function randomIsbn13() {
  const stem = `978${String(crypto.randomInt(0, 1000000000)).padStart(9, '0')}`;
  const weighted = [...stem].reduce((sum, digit, index) => sum + Number(digit) * (index % 2 === 0 ? 1 : 3), 0);
  return `${stem}${(10 - (weighted % 10)) % 10}`;
}

function entry({ id, title, isbn, mime = 'application/epub+zip', extension = 'epub', series = null, seriesIndex = null }) {
  return [
    '<entry>',
    `<id>urn:bookorbit:book:${id}</id>`,
    `<title>${title}</title>`,
    '<updated>2026-11-10T20:00:00.000Z</updated>',
    '<author><name>BookOrbit Smoke Author</name></author>',
    `<dc:identifier>urn:isbn:${isbn}</dc:identifier>`,
    ...(series ? [`<link rel="http://opds-spec.org/sort/series" href="/series/${id}" title="${series}${seriesIndex ? ` #${seriesIndex}` : ''}"/>`] : []),
    `<link rel="http://opds-spec.org/acquisition" type="${mime}" href="/download/${id}.${extension}"/>`,
    '</entry>'
  ].join('');
}

async function waitForDurableBookOrbitJob({ connectionId, spaceId, libraryId, actorId }) {
  const deadline = Date.now() + 30000;
  let row = null;
  while (Date.now() < deadline) {
    const result = await withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, actorId, (client) => client.query(
      `SELECT id, public_id, status, attempt_count, max_attempts, space_id, library_id,
              provider_connection_id, target_ref, summary, error, lease_owner, lease_expires_at
         FROM sync_jobs
        WHERE job_type = 'bookorbit_sync' AND provider_connection_id = $1
        ORDER BY id DESC LIMIT 1`,
      [connectionId]
    ));
    row = result.rows[0] || null;
    if (row && ['succeeded', 'failed', 'cancelled'].includes(row.status)) return row;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for durable BookOrbit job: ${JSON.stringify(row)}`);
}

function feed(entries) {
  return `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/terms/"><id>urn:bookorbit:smoke</id><title>BookOrbit Smoke</title><updated>2026-11-10T20:00:00.000Z</updated>${entries.join('')}</feed>`;
}

async function startBookOrbitServer(instances) {
  const server = http.createServer((req, res) => {
    const nativeCoverMatch = String(req.url || '').match(/^\/api\/v1\/books\/(\d+)\/cover$/);
    if (nativeCoverMatch) {
      const instance = Object.values(instances).find((candidate) => candidate.apiKey === req.headers['x-api-key']);
      if (!instance) {
        res.writeHead(401, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: 'unauthorized' }));
      }
      res.writeHead(200, {
        'content-type': 'image/png',
        etag: `"bookorbit-cover-${nativeCoverMatch[1]}"`,
        'cache-control': 'private, max-age=60'
      });
      return res.end(Buffer.from('89504e470d0a1a0a', 'hex'));
    }
    const nativeMatch = String(req.url || '').match(/^\/api\/v1\/books\/(\d+)$/);
    if (nativeMatch) {
      const instance = Object.values(instances).find((candidate) => candidate.apiKey === req.headers['x-api-key']);
      if (!instance) {
        res.writeHead(401, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: 'unauthorized' }));
      }
      const id = Number(nativeMatch[1]);
      const primarySeriesId = id === 43 ? 90043 : 90000 + id;
      const seriesMemberships = [{
        seriesId: primarySeriesId,
        seriesName: id === 43 ? 'Orbit Native Comics' : 'Orbit Saga',
        seriesIndex: id === 43 ? '3' : '2',
        displayOrder: 0,
        expectedBookCount: 6
      }];
      if (id === 43 && instance.includeCrossover !== false) {
        seriesMemberships.push({
          seriesId: 91043,
          seriesName: 'Orbit Crossover',
          seriesIndex: '1',
          displayOrder: 1,
          expectedBookCount: 2
        });
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({
        id,
        seriesName: id === 43 ? 'Orbit Native Comics' : 'Orbit Saga',
        seriesIndex: id === 43 ? '3' : '2',
        seriesMemberships,
        providerIds: id === 43 ? { comicvine: '315507', goodreads: '123777928' } : {},
        metadataSource: id === 43 ? { provider: 'comicvine', providerItemId: '315507' } : null,
        editionName: id === 43 ? 'Direct Market Edition' : null,
        originalPublishedYear: id === 43 ? 1987 : null,
        linkGroupId: id === 43 ? 7043 : null,
        linkIsLead: id === 43,
        linkSelf: id === 43 ? {
          bookId: 43, libraryName: 'Comics', title: 'Shared BookOrbit Title', formats: ['cbz'], mediaKind: 'comic',
          status: 'available', isLead: true, editionName: 'Direct Market Edition', publisher: 'Marvel/Epic',
          publishedYear: 1987, originalPublishedYear: 1987, narrators: [], coverUpdatedAt: null
        } : null,
        linkedBooks: id === 43 ? [{
          bookId: 46, libraryName: 'Books', title: 'Shared BookOrbit Title', formats: ['epub'], mediaKind: 'ebook',
          status: 'available', isLead: false, editionName: 'Collected Edition', publisher: 'Dark Horse',
          publishedYear: 2007, originalPublishedYear: 1987, narrators: [], coverUpdatedAt: null,
          progress: { percentage: 25, finished: false }, lastReadAt: '2026-11-20T12:00:00Z'
        }] : [],
        comicMetadata: id === 43
          ? { issueNumber: '3', pencillers: ['Native Pencil Artist'], letterers: ['Native Letterer'] }
          : {},
        coverMedia: ['ebook'],
        coverSource: 'custom',
        coverVersion: `ebook:smoke:${id}`,
        covers: {
          ebook: { source: 'custom', updatedAt: '2026-11-13T00:43:41.757Z', width: 986, height: 1503 },
          audio: null
        },
        updatedAt: '2026-11-13T00:43:41.757Z'
      }));
    }
    const key = String(req.url || '').split('/')[1];
    const instance = instances[key];
    if (!instance || req.url !== `/${key}/api/v1/opds`) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      return res.end('not found');
    }
    const expected = `Basic ${Buffer.from(`${instance.username}:${instance.password}`).toString('base64')}`;
    if (req.headers.authorization !== expected) {
      res.writeHead(401, { 'content-type': 'application/atom+xml' });
      return res.end(feed([]));
    }
    res.writeHead(200, { 'content-type': 'application/atom+xml; charset=utf-8' });
    return res.end(feed(instance.entries()));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string', 'BookOrbit smoke server did not start');
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

async function scopeContext(client) {
  const scope = await client.request('/api/auth/scope');
  const libraryId = Number(scope?.active_library_id || 0);
  const spaceId = Number(scope?.active_space_id || 0);
  assert.ok(spaceId && libraryId, `BookOrbit smoke scope bootstrap failed: ${JSON.stringify(scope)}`);
  return { spaceId, libraryId };
}

async function retireActor(userId) {
  if (!userId) return;
  await pool.query('DELETE FROM user_sessions WHERE user_id = $1', [userId]).catch(() => {});
  await pool.query('DELETE FROM personal_access_tokens WHERE user_id = $1', [userId]).catch(() => {});
  const passwordHash = await bcrypt.hash(crypto.randomBytes(48).toString('hex'), 12);
  await pool.query(
    `UPDATE users
        SET email = $2, password = $3, name = 'Retired BookOrbit smoke actor', role = 'user',
            active_space_id = NULL, active_library_id = NULL
      WHERE id = $1`,
    [userId, `retired-bookorbit-smoke-${userId}@example.invalid`, passwordHash]
  ).catch(() => {});
}

async function main() {
  const suffix = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const email = `bookorbit-import-${suffix}@example.com`;
  const password = `Orbit!${crypto.randomBytes(18).toString('base64url')}`;
  const one = {
    username: `one-${suffix}`,
    password: crypto.randomBytes(24).toString('base64url'),
    apiKey: `bok_${crypto.randomBytes(24).toString('hex')}`
  };
  const two = {
    username: `two-${suffix}`,
    password: crypto.randomBytes(24).toString('base64url'),
    apiKey: `bok_${crypto.randomBytes(24).toString('hex')}`
  };
  let firstIsbn = randomIsbn13();
  let firstMime = 'application/epub+zip';
  let firstExtension = 'epub';
  const secondIsbn = randomIsbn13();
  const comicIsbn = randomIsbn13();
  const duplicateTitleIsbn = randomIsbn13();
  one.entries = () => [
    entry({ id: 42, title: 'BookOrbit Instance One', isbn: firstIsbn, mime: firstMime, extension: firstExtension, series: 'Orbit Saga', seriesIndex: '2' }),
    entry({ id: 43, title: 'BookOrbit Instance One Comic', isbn: comicIsbn, mime: 'application/vnd.comicbook+zip', extension: 'cbz', series: 'Orbit Saga', seriesIndex: '3' }),
    entry({ id: 44, title: 'BookOrbit Alternate Edition', isbn: firstIsbn }),
    entry({ id: 45, title: 'BookOrbit Audiobook', isbn: randomIsbn13(), mime: 'audio/mp4', extension: 'm4b' }),
    entry({ id: 46, title: 'BookOrbit Instance One Comic', isbn: duplicateTitleIsbn, mime: 'application/vnd.comicbook+zip', extension: 'cbz' })
  ];
  two.entries = () => [entry({ id: 42, title: 'BookOrbit Instance Two', isbn: secondIsbn })];
  const client = new HttpClient('bookorbit-authoritative-import-smoke');
  let userId = null;
  let fake = null;

  try {
    fake = await startBookOrbitServer({ one, two });
    userId = await createScopedSmokeUser({
      pool,
      email,
      password,
      name: 'BookOrbit Authoritative Import Smoke',
      role: 'user',
      slugPrefix: 'bookorbit-import-smoke'
    });
    await client.request('/api/auth/login', {
      method: 'POST',
      csrf: true,
      body: JSON.stringify({ email, password })
    });
    await client.fetchCsrf();
    const { spaceId, libraryId } = await scopeContext(client);

    const createConnection = async (key, instance) => {
      const response = await client.request(`/api/spaces/${spaceId}/integrations/bookorbit-connections`, {
        method: 'POST',
        status: 201,
        csrf: true,
        body: JSON.stringify({
          name: `BookOrbit ${key}`,
          baseUrl: fake.baseUrl,
          settings: { catalogPath: `/${key}/api/v1/opds`, timeoutMs: 5000, maxPages: 5 },
          credentials: { username: instance.username, password: instance.password, apiKey: instance.apiKey }
        })
      });
      assert.equal(response?.connection?.providerType, 'bookorbit');
      assert.equal(response?.connection?.credentialsConfigured, true);
      assert.equal(JSON.stringify(response).includes(instance.password), false);
      assert.equal(JSON.stringify(response).includes(instance.username), false);
      return response.connection.id;
    };

    const firstConnectionId = await createConnection('one', one);
    const secondConnectionId = await createConnection('two', two);
    const scheduledTarget = await client.request(`/api/spaces/${spaceId}/integrations/bookorbit-connections/${firstConnectionId}/sync-target`, {
      method: 'PUT',
      csrf: true,
      body: JSON.stringify({ libraryId, enabled: true, intervalMinutes: 360 })
    });
    assert.equal(scheduledTarget.target.enabled, true);
    assert.equal(scheduledTarget.target.libraryId, libraryId);
    const rescheduledTarget = await client.request(`/api/spaces/${spaceId}/integrations/bookorbit-connections/${firstConnectionId}/sync-target`, {
      method: 'PUT',
      csrf: true,
      body: JSON.stringify({ libraryId, enabled: true, intervalMinutes: 720 })
    });
    assert.equal(rescheduledTarget.target.id, scheduledTarget.target.id);
    assert.equal(rescheduledTarget.target.intervalMinutes, 720);
    const restoredTarget = await client.request(`/api/spaces/${spaceId}/integrations/bookorbit-connections/${firstConnectionId}/sync-target`, {
      method: 'PUT',
      csrf: true,
      body: JSON.stringify({ libraryId, enabled: true, intervalMinutes: 360 })
    });
    assert.equal(restoredTarget.target.id, scheduledTarget.target.id);
    const syncTargets = await client.request(`/api/spaces/${spaceId}/integrations/bookorbit-connections/${firstConnectionId}/sync-targets`);
    assert.equal(syncTargets.targets.length, 1);
    const listed = await client.request(`/api/spaces/${spaceId}/integrations/bookorbit-connections`);
    assert.equal(listed.connections.length, 2);
    assert.equal(JSON.stringify(listed).includes(one.password), false);
    assert.equal(JSON.stringify(listed).includes(two.username), false);
    const importChoices = await client.request('/api/media/bookorbit-connections');
    assert.equal(importChoices.connections.length, 2);
    assert.deepEqual(Object.keys(importChoices.connections[0]).sort(), ['displayName', 'id']);
    assert.equal(JSON.stringify(importChoices).includes(fake.baseUrl), false);
    assert.equal(JSON.stringify(importChoices).includes(one.username), false);

    const tested = await client.request(`/api/spaces/${spaceId}/integrations/bookorbit-connections/${firstConnectionId}/test`, {
      method: 'POST',
      csrf: true
    });
    assert.equal(tested.ok, true);
    assert.equal(tested.publications, 5);
    assert.deepEqual(tested.nativeMetadata, {
      configured: true,
      available: true,
      providerIdentifiers: false,
      metadataSource: false,
      editionRelationships: false
    });

    const rotatedPassword = crypto.randomBytes(24).toString('base64url');
    const rotated = await client.request(`/api/spaces/${spaceId}/integrations/bookorbit-connections/${firstConnectionId}/credentials`, {
      method: 'PUT',
      csrf: true,
      body: JSON.stringify({ credentials: { username: one.username, password: rotatedPassword } })
    });
    assert.equal(rotated.credentialsConfigured, true);
    assert.equal(JSON.stringify(rotated).includes(rotatedPassword), false);
    one.password = rotatedPassword;
    const retested = await client.request(`/api/spaces/${spaceId}/integrations/bookorbit-connections/${firstConnectionId}/test`, {
      method: 'POST',
      csrf: true
    });
    assert.equal(retested.ok, true);
    assert.equal(retested.nativeMetadata.available, true, 'OPDS rotation must preserve the native API key');
    const partial = await client.request(`/api/spaces/${spaceId}/integrations/bookorbit-connections`);
    assert.deepEqual(partial.connections.find((connection) => connection.id === firstConnectionId).credentialFields,
      { username: true, password: true, apiKey: true });
    assert.equal(JSON.stringify(partial).includes(one.apiKey), false);

    one.apiKey = `bok_${crypto.randomBytes(24).toString('hex')}`;
    await client.request(`/api/spaces/${spaceId}/integrations/bookorbit-connections/${firstConnectionId}/credentials`, {
      method: 'PUT',
      csrf: true,
      body: JSON.stringify({ credentials: { apiKey: one.apiKey } })
    });
    const afterKeyOnlyUpdate = await client.request(`/api/spaces/${spaceId}/integrations/bookorbit-connections/${firstConnectionId}/test`, {
      method: 'POST',
      csrf: true
    });
    assert.equal(afterKeyOnlyUpdate.ok, true, 'Updating the native API key must preserve the OPDS login');
    assert.equal(afterKeyOnlyUpdate.nativeMetadata.available, true);

    const disabled = await client.request(`/api/spaces/${spaceId}/integrations/bookorbit-connections/${firstConnectionId}/status`, {
      method: 'PUT',
      csrf: true,
      body: JSON.stringify({ status: 'disabled' })
    });
    assert.equal(disabled.connection.status, 'disabled');
    const refused = await client.request(`/api/spaces/${spaceId}/integrations/bookorbit-connections/${firstConnectionId}/test`, {
      method: 'POST',
      status: 409,
      csrf: true
    });
    assert.equal(refused.code, 'PROVIDER_CONNECTION_INACTIVE');
    const reactivated = await client.request(`/api/spaces/${spaceId}/integrations/bookorbit-connections/${firstConnectionId}/status`, {
      method: 'PUT',
      csrf: true,
      body: JSON.stringify({ status: 'active' })
    });
    assert.equal(reactivated.connection.status, 'active');

    const importConnection = (connectionId) => client.request('/api/media/import-bookorbit?sync=1', {
      method: 'POST',
      csrf: true,
      body: JSON.stringify({ connectionId })
    });
    const legacyBarcodeBook = await client.request('/api/media', {
      method: 'POST',
      status: 201,
      csrf: true,
      body: JSON.stringify({ title: 'Legacy barcode book', media_type: 'book', upc: firstIsbn })
    });
    const firstImport = await importConnection(firstConnectionId);
    assert.equal(firstImport.summary.created, 3);
    assert.equal(firstImport.summary.updated, 1);
    assert.equal(firstImport.summary.skipped_invalid, 1);
    assert.equal(firstImport.summary.errors.length, 0);
    assert.equal(firstImport.summary.completedWithErrors, false);
    assert.equal(firstImport.summary.completedWithSkips, true);
    assert.equal(firstImport.summary.skippedCount, 1);
    assert.deepEqual(firstImport.summary.nativeMetadata, {
      configured: true,
      attempted: 4,
      enriched: 4,
      fallback: 0,
      providerIdentifierRows: 1,
      metadataSourceRows: 1,
      membershipRows: 5,
      coverRows: 4,
      editionRelationshipRows: 1
    });
    assert.ok(firstImport.summary.matchModes.strong_identifier_conflict_guarded >= 1);
    assert.equal(firstImport.summary.duplicateTitleReviewRows, 2);
    assert.ok(firstImport.summary.diagnosticsFlagged >= 3);
    const duplicateTitleRows = firstImport.auditRows
      .filter((row) => Array.isArray(row.review_reasons) && row.review_reasons.length > 0);
    assert.equal(duplicateTitleRows.length, 2);
    assert.deepEqual(
      duplicateTitleRows.map((row) => row.provider_item_id).sort(),
      ['urn:bookorbit:book:43', 'urn:bookorbit:book:46']
    );
    const audioAudit = firstImport.auditRows.find((row) => row.title === 'BookOrbit Audiobook');
    assert.equal(audioAudit?.status, 'skipped_invalid');
    assert.match(audioAudit?.detail || '', /audio acquisitions are not supported/i);
    const firstMediaId = await withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, async (db) => {
      const identity = await db.query(
        `SELECT media_id FROM external_media_identities
          WHERE space_id = $1 AND provider_connection_id = $2
            AND identity_kind = 'book' AND external_id_normalized = 'urn:bookorbit:book:42' AND active`,
        [spaceId, firstConnectionId]
      );
      const mediaId = Number(identity.rows[0]?.media_id || 0);
      assert.ok(mediaId, 'BookOrbit smoke could not resolve the first canonical row');
      assert.equal(mediaId, Number(legacyBarcodeBook.id), 'BookOrbit must attach to the existing ISBN barcode row');
      await db.query(
        'UPDATE media SET title = $3, poster_path = $4 WHERE id = $1 AND space_id = $2',
        [mediaId, spaceId, 'Manual BookOrbit Title', '/uploads/manual-bookorbit-cover.jpg']
      );
      await setCanonicalFieldControl(db, {
        spaceId,
        mediaId,
        fieldPath: 'media.title',
        authority: 'manual',
        providerWriteMode: 'preserve',
        locked: true,
        providerConnectionId: null,
        actorId: userId
      });
      await setCanonicalFieldControl(db, {
        spaceId,
        mediaId,
        fieldPath: 'media.poster_path',
        authority: 'manual',
        providerWriteMode: 'preserve',
        locked: false,
        providerConnectionId: null,
        actorId: userId
      });
      // This scenario explicitly delegates the type of the previously manual
      // barcode row to BookOrbit before exercising provider-led transitions.
      await setCanonicalFieldControl(db, {
        spaceId,
        mediaId,
        fieldPath: 'media.media_type',
        authority: 'provider',
        providerWriteMode: 'refresh',
        locked: false,
        providerConnectionId: firstConnectionId,
        actorId: userId
      });
      return mediaId;
    });
    const originalIsbn = firstIsbn;
    firstIsbn = randomIsbn13();
    one.includeCrossover = false;
    const repeated = await importConnection(firstConnectionId);
    assert.equal(repeated.summary.created, 0);
    assert.equal(repeated.summary.updated, 4);
    assert.equal(repeated.summary.skipped_invalid, 1);
    assert.equal(repeated.summary.matchModes.matched_by_provider_identity, 4);
    firstMime = 'application/vnd.comicbook+zip';
    firstExtension = 'cbz';
    const typeTransition = await importConnection(firstConnectionId);
    assert.equal(typeTransition.summary.created, 0);
    assert.equal(typeTransition.summary.updated, 4);
    assert.equal(typeTransition.summary.errors.length, 0);
    const transitionedAudit = typeTransition.auditRows.find((row) => row.provider_item_id === 'urn:bookorbit:book:42');
    assert.equal(transitionedAudit?.provider_type_transition?.action, 'refresh');
    assert.equal(transitionedAudit?.provider_type_transition?.from, 'book');
    assert.equal(transitionedAudit?.provider_type_transition?.to, 'comic_book');
    const atomicTargetStore = createProviderSyncTargetStore({ pool });
    await assert.rejects(
      atomicTargetStore.enqueueDue({
        spaceId,
        actorId: userId,
        targetId: scheduledTarget.target.id,
        providerType: 'bookorbit',
        buildJob: () => ({})
      }),
      /jobType must use a stable lowercase identifier/
    );
    const failedEnqueueState = await withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, async (db) => {
      const targetState = await db.query(
        'SELECT last_enqueued_at FROM provider_sync_targets WHERE space_id = $1 AND id = $2',
        [spaceId, scheduledTarget.target.id]
      );
      const jobState = await db.query(
        `SELECT COUNT(*)::int AS count FROM sync_jobs
          WHERE space_id = $1 AND provider_connection_id = $2 AND job_type = 'bookorbit_sync'`,
        [spaceId, firstConnectionId]
      );
      return { target: targetState.rows[0], jobCount: Number(jobState.rows[0]?.count || 0) };
    });
    assert.equal(failedEnqueueState.target?.last_enqueued_at, null);
    assert.equal(failedEnqueueState.jobCount, 0);

    const atomicProbeKey = `bookorbit-sync:atomic-smoke:${crypto.randomUUID()}`;
    const atomicProbe = await atomicTargetStore.enqueueDue({
      spaceId,
      actorId: userId,
      targetId: scheduledTarget.target.id,
      providerType: 'bookorbit',
      buildJob: () => ({
        jobType: 'bookorbit_sync',
        maxAttempts: 3,
        idempotencyKey: atomicProbeKey,
        availableAt: new Date(Date.now() + 60 * 60 * 1000),
        targetRef: { reason: 'atomic_smoke' },
        progress: { total: 0, processed: 0 }
      })
    });
    assert.equal(atomicProbe.status, 'enqueued');
    const atomicWriteState = await withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, async (db) => {
      const result = await db.query(
        `SELECT t.xmin::text AS target_xid, j.xmin::text AS job_xid
           FROM provider_sync_targets t
           JOIN sync_jobs j ON j.id = $3
          WHERE t.space_id = $1 AND t.id = $2`,
        [spaceId, scheduledTarget.target.id, atomicProbe.job.id]
      );
      await db.query('DELETE FROM sync_jobs WHERE id = $1', [atomicProbe.job.id]);
      await db.query(
        'UPDATE provider_sync_targets SET last_enqueued_at = NULL WHERE space_id = $1 AND id = $2',
        [spaceId, scheduledTarget.target.id]
      );
      return result.rows[0];
    });
    assert.equal(atomicWriteState?.target_xid, atomicWriteState?.job_xid);
    const concurrentAt = new Date();
    const concurrentKey = `bookorbit-sync:concurrent-smoke:${crypto.randomUUID()}`;
    const concurrentSpec = {
      spaceId,
      actorId: userId,
      targetId: scheduledTarget.target.id,
      providerType: 'bookorbit',
      at: concurrentAt,
      buildJob: () => ({
        jobType: 'bookorbit_sync',
        maxAttempts: 3,
        idempotencyKey: concurrentKey,
        availableAt: new Date(Date.now() + 60 * 60 * 1000),
        targetRef: { reason: 'concurrent_smoke' },
        progress: { total: 0, processed: 0 }
      })
    };
    const concurrentResults = await Promise.all([
      atomicTargetStore.enqueueDue(concurrentSpec),
      atomicTargetStore.enqueueDue(concurrentSpec)
    ]);
    assert.deepEqual(concurrentResults.map((result) => result.status).sort(), ['enqueued', 'not_due']);
    await withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, async (db) => {
      const jobs = await db.query('SELECT id FROM sync_jobs WHERE space_id = $1 AND idempotency_key = $2', [spaceId, concurrentKey]);
      assert.equal(jobs.rowCount, 1);
      await db.query('DELETE FROM sync_jobs WHERE id = $1', [jobs.rows[0].id]);
      await db.query(
        'UPDATE provider_sync_targets SET last_enqueued_at = NULL WHERE space_id = $1 AND id = $2',
        [spaceId, scheduledTarget.target.id]
      );
    });
    const scheduled = await mediaRouter.runBookOrbitSyncSchedulerOnce({ spaceId });
    assert.equal(scheduled.targetCount, 1);
    assert.equal(scheduled.jobsQueued, 1);
    const durableJob = await waitForDurableBookOrbitJob({
      connectionId: firstConnectionId,
      spaceId,
      libraryId,
      actorId: userId
    });
    assert.equal(durableJob.status, 'succeeded');
    assert.equal(durableJob.attempt_count, 1);
    assert.equal(durableJob.max_attempts, 3);
    assert.equal(durableJob.space_id, spaceId);
    assert.equal(durableJob.library_id, libraryId);
    assert.equal(durableJob.provider_connection_id, firstConnectionId);
    assert.equal(durableJob.summary?.comicSeriesRows, 3);
    assert.equal(durableJob.summary?.comicSeriesOrderedRows, 3);
    assert.equal(durableJob.lease_owner, null);
    assert.equal(durableJob.lease_expires_at, null);
    assert.equal(JSON.stringify(durableJob.target_ref).includes(one.password), false);
    await withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, (db) => db.query(
      'UPDATE provider_sync_targets SET last_enqueued_at = NULL WHERE space_id = $1 AND provider_connection_id = $2',
      [spaceId, firstConnectionId]
    ));
    const duplicateCadence = await mediaRouter.runBookOrbitSyncSchedulerOnce({ spaceId });
    assert.equal(duplicateCadence.jobsQueued, 0);
    assert.equal(duplicateCadence.jobsReused, 1);
    await withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, async (db) => {
      await setCanonicalFieldControl(db, {
        spaceId,
        mediaId: firstMediaId,
        fieldPath: 'media.media_type',
        authority: 'manual',
        providerWriteMode: 'preserve',
        locked: true,
        providerConnectionId: null,
        actorId: userId
      });
    });
    firstMime = 'application/epub+zip';
    firstExtension = 'epub';
    const reviewRequired = await importConnection(firstConnectionId);
    assert.equal(reviewRequired.summary.created, 0);
    assert.equal(reviewRequired.summary.updated, 3);
    assert.equal(reviewRequired.summary.skipped_invalid, 2);
    assert.equal(reviewRequired.summary.errors.length, 0);
    assert.equal(reviewRequired.summary.typeTransitionReviewRows, 1);
    const reviewAudit = reviewRequired.auditRows.find((row) => row.provider_item_id === 'urn:bookorbit:book:42');
    assert.equal(reviewAudit?.status, 'review_required');
    assert.equal(reviewAudit?.audit_outcome, 'type_transition_review');
    assert.equal(reviewAudit?.current_media_type, 'comic_book');
    assert.equal(reviewAudit?.proposed_media_type, 'book');
    assert.equal(reviewAudit?.transition_reason, 'locked');
    const secondImport = await importConnection(secondConnectionId);
    assert.equal(secondImport.summary.created, 1);

    const { identityRows, sameIsbnRows, mediaRows, seriesMembershipRows, sourceObservationRows } = await withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, async (db) => {
      const scopedIdentityRows = await db.query(
        `SELECT provider_connection_id, media_id, external_id_normalized
           FROM external_media_identities
          WHERE space_id = $1 AND identity_kind = 'book'
            AND external_id_normalized = 'urn:bookorbit:book:42' AND active
          ORDER BY provider_connection_id`,
        [spaceId]
      );
      const scopedMediaRows = await db.query(
        `SELECT id, public_id, title, media_type, poster_path, type_details
           FROM media
          WHERE space_id = $1 AND library_id = $2
            AND import_source = 'bookorbit'
          ORDER BY id`,
        [spaceId, libraryId]
      );
      const scopedSameIsbnRows = await db.query(
        `SELECT external_id_normalized, media_id
           FROM external_media_identities
          WHERE space_id = $1 AND provider_connection_id = $2 AND active
            AND external_id_normalized IN ('urn:bookorbit:book:42', 'urn:bookorbit:book:44')
          ORDER BY external_id_normalized`,
        [spaceId, firstConnectionId]
      );
      const scopedSeriesMembershipRows = await db.query(
        `SELECT msm.media_id, msm.series_index, msm.volume, msm.issue_number,
                msm.display_order, msm.expected_item_count, msm.source_kind,
                msm.source_updated_at, msm.first_seen_at, msm.last_seen_at,
                msm.active, msm.deactivated_at,
                psr.provider_series_id, psr.name AS series_name, psr.active AS series_active
           FROM media_series_memberships msm
           JOIN provider_series_records psr
             ON psr.space_id = msm.space_id
            AND psr.provider_connection_id = msm.provider_connection_id
            AND psr.id = msm.provider_series_record_id
          WHERE msm.space_id = $1 AND msm.provider_connection_id = $2
          ORDER BY msm.media_id, msm.display_order, psr.provider_series_id`,
        [spaceId, firstConnectionId]
      );
      const scopedSourceObservationRows = await db.query(
        `SELECT pso.*, emi.external_id_normalized
           FROM provider_source_observations pso
           JOIN external_media_identities emi
             ON emi.space_id = pso.space_id
            AND emi.provider_connection_id = pso.provider_connection_id
            AND emi.id = pso.external_identity_id
          WHERE pso.space_id = $1 AND pso.provider_connection_id = $2
          ORDER BY pso.observed_at, pso.id`,
        [spaceId, firstConnectionId]
      );
      return {
        identityRows: scopedIdentityRows,
        sameIsbnRows: scopedSameIsbnRows,
        mediaRows: scopedMediaRows,
        seriesMembershipRows: scopedSeriesMembershipRows,
        sourceObservationRows: scopedSourceObservationRows
      };
    });
    assert.equal(identityRows.rowCount, 2);
    assert.notEqual(identityRows.rows[0].provider_connection_id, identityRows.rows[1].provider_connection_id);
    assert.notEqual(Number(identityRows.rows[0].media_id), Number(identityRows.rows[1].media_id));

    assert.equal(sameIsbnRows.rowCount, 2);
    assert.notEqual(Number(sameIsbnRows.rows[0].media_id), Number(sameIsbnRows.rows[1].media_id));

    assert.equal(mediaRows.rowCount, 5);
    const firstBook = mediaRows.rows.find((row) => Number(row.id) === firstMediaId);
    const comic = mediaRows.rows.find((row) => row.type_details?.provider_item_id === 'urn:bookorbit:book:43');
    assert.equal(firstBook?.type_details?.provider_item_id, 'urn:bookorbit:book:42');
    assert.equal(firstBook?.media_type, 'comic_book');
    assert.equal(firstBook?.type_details?.isbn, firstIsbn);
    assert.notEqual(firstBook?.type_details?.isbn, originalIsbn);
    assert.equal(firstBook?.title, 'Manual BookOrbit Title');
    assert.equal(firstBook?.poster_path, '/uploads/manual-bookorbit-cover.jpg');
    assert.equal(firstBook?.type_details?.series, 'Orbit Saga');
    assert.equal(firstBook?.type_details?.series_index, '2');
    assert.equal(firstBook?.type_details?.issue_number || null, null);
    assert.equal(comic?.type_details?.provider_item_id, 'urn:bookorbit:book:43');
    assert.equal(comic?.type_details?.provider_name, 'bookorbit');
    assert.equal(comic?.type_details?.bookorbit_book_id, '43');
    assert.equal(comic?.type_details?.bookorbit_comicvine_id, '315507');
    assert.equal(comic?.type_details?.bookorbit_goodreads_id, '123777928');
    assert.equal(comic?.type_details?.bookorbit_metadata_source_provider, 'comicvine');
    assert.equal(comic?.type_details?.bookorbit_metadata_source_item_id, '315507');
    assert.equal(comic?.type_details?.issue_number, '3');
    assert.equal(comic?.type_details?.artist, 'Native Pencil Artist');
    assert.equal(comic?.type_details?.bookorbit_letterer, 'Native Letterer');
    assert.match(comic?.poster_path || '', /^\/api\/media\/bookorbit-cover\//);
    assert.equal(comic?.type_details?.bookorbit_cover_version, 'ebook:smoke:43');
    assert.equal(comic?.type_details?.bookorbit_cover_source, 'custom');
    assert.equal(comic?.type_details?.bookorbit_cover_width, '986');
    const comicObservations = sourceObservationRows.rows.filter((row) => row.external_id_normalized === 'urn:bookorbit:book:43');
    assert.ok(comicObservations.length >= 4);
    assert.ok(comicObservations.every((row) => row.source_kind === 'bookorbit_native'));
    assert.ok(comicObservations.every((row) => row.observed_media_public_id === comic.public_id));
    assert.ok(comicObservations.every((row) => row.normalized_facts?.providerIdentifiers?.comicvine === '315507'));
    assert.ok(comicObservations.every((row) => row.normalized_facts?.metadataSource?.provider === 'comicvine'));
    assert.ok(comicObservations.every((row) => row.normalized_facts?.metadataSource?.providerItemId === '315507'));
    assert.ok(comicObservations.every((row) => row.normalized_facts?.seriesMemberships?.[0]?.name === 'Orbit Native Comics'));
    assert.ok(comicObservations.every((row) => row.normalized_facts?.edition?.name === 'Direct Market Edition'));
    assert.ok(comicObservations.every((row) => row.normalized_facts?.editionGroup?.providerGroupId === 7043));
    assert.ok(comicObservations.every((row) => row.normalized_facts?.editionGroup?.currentExternalId === 'urn:bookorbit:book:43'));
    assert.ok(comicObservations.every((row) => row.normalized_facts?.editionGroup?.members?.[0]?.externalId === 'urn:bookorbit:book:46'));
    assert.equal(JSON.stringify(comicObservations).includes('lastReadAt'), false);
    assert.equal(JSON.stringify(comicObservations).includes('progress'), false);
    const serializedObservations = JSON.stringify(sourceObservationRows.rows);
    assert.equal(serializedObservations.includes(one.password), false);
    assert.equal(serializedObservations.includes(one.apiKey), false);
    const comicMemberships = seriesMembershipRows.rows.filter((row) => Number(row.media_id) === Number(comic.id));
    assert.equal(comicMemberships.length, 2);
    assert.equal(comicMemberships.filter((row) => row.active).length, 1);
    assert.equal(comicMemberships.filter((row) => !row.active).length, 1);
    assert.equal(comicMemberships.find((row) => row.active)?.series_name, 'Orbit Native Comics');
    assert.equal(comicMemberships.find((row) => row.active)?.series_index, '3');
    assert.equal(comicMemberships.find((row) => row.active)?.issue_number, '3');
    assert.equal(comicMemberships.find((row) => row.active)?.source_kind, 'bookorbit_native');
    assert.equal(comicMemberships.find((row) => row.active)?.series_active, true);
    assert.ok(comicMemberships.find((row) => !row.active)?.deactivated_at);
    assert.equal(comicMemberships.find((row) => !row.active)?.series_active, false);
    const mediaDetail = await client.request(`/api/media/${comic.id}`);
    assert.equal(mediaDetail.id, comic.id);
    assert.equal(mediaDetail.series_memberships.length, 1);
    assert.equal(mediaDetail.series_memberships[0].name, 'Orbit Native Comics');
    assert.equal(mediaDetail.series_memberships[0].series_index, '3');
    assert.equal(mediaDetail.series_memberships[0].issue_number, '3');
    assert.equal(mediaDetail.series_memberships[0].source_kind, 'bookorbit_native');
    const observationReadbackPageOne = await client.request(`/api/media/${comic.id}/provider-observations?page=1&limit=2`);
    const observationReadbackPageTwo = await client.request(`/api/media/${comic.id}/provider-observations?page=2&limit=2`);
    assert.equal(observationReadbackPageOne.media.id, comic.id);
    assert.equal(observationReadbackPageOne.media.publicId, comic.public_id);
    assert.ok(observationReadbackPageOne.pagination.total >= 4);
    assert.equal(observationReadbackPageOne.observations.length, 2);
    assert.ok(observationReadbackPageOne.observations.every((observation) => observation.sourceKind === 'bookorbit_native'));
    assert.ok(observationReadbackPageOne.observations.every((observation) => observation.providerConnection.providerType === 'bookorbit'));
    assert.ok(observationReadbackPageOne.observations.every((observation) => observation.identity.kind === 'book'));
    assert.ok(observationReadbackPageOne.observations.every((observation) => observation.facts?.providerIdentifiers?.comicvine === '315507'));
    assert.ok(observationReadbackPageOne.observations.every((observation) => observation.facts?.metadataSource?.provider === 'comicvine'));
    assert.ok(observationReadbackPageOne.observations.every((observation) => observation.facts?.metadataSource?.providerItemId === '315507'));
    assert.ok(observationReadbackPageOne.observations.every((observation) => observation.facts?.editionGroup?.providerGroupId === 7043));
    assert.ok(observationReadbackPageOne.observations.every((observation) => /^[0-9a-f]{64}$/.test(observation.fingerprint)));
    assert.ok(observationReadbackPageTwo.observations.length >= 1);
    assert.equal(observationReadbackPageTwo.observations.some((observation) => observationReadbackPageOne.observations.some((first) => first.id === observation.id)), false);
    const serializedObservationReadback = JSON.stringify(observationReadbackPageOne);
    assert.equal(serializedObservationReadback.includes(one.password), false);
    assert.equal(serializedObservationReadback.includes(one.apiKey), false);
    assert.equal(serializedObservationReadback.includes(fake.baseUrl), false);
    assert.equal(serializedObservationReadback.includes('idempotencyKey'), false);
    assert.equal(serializedObservationReadback.includes('actorUserId'), false);
    assert.equal(serializedObservationReadback.includes('spaceId'), false);
    assert.ok(observationReadbackPageOne.observations.every((observation) => observation.comparison));
    assert.equal(serializedObservationReadback.includes('sourceProviderConnectionId'), false);
    const rematchTargetId = await withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, async (db) => {
      const inserted = await db.query(
        `INSERT INTO media
           (title, media_type, year, type_details, library_id, space_id, added_by, import_source)
         VALUES ($1, 'comic_book', 2026, $2::jsonb, $3, $4, $5, 'manual')
         RETURNING id`,
        [
          `BookOrbit Rematch Candidate ${suffix}`,
          JSON.stringify({
            series: 'Orbit Native Comics',
            issue_number: '3',
            bookorbit_comicvine_id: '315507'
          }),
          libraryId,
          spaceId,
          userId
        ]
      );
      return Number(inserted.rows[0].id);
    });
    const rematchPreview = await client.request(
      `/api/media/${comic.id}/provider-observations/${observationReadbackPageOne.observations[0].id}/rematch-preview?limit=5`
    );
    assert.equal(rematchPreview.status, 'candidates');
    assert.equal(rematchPreview.mutationEnabled, false);
    assert.equal(rematchPreview.eligibleCount, 1);
    assert.equal(rematchPreview.candidates[0].media.id, rematchTargetId);
    assert.equal(rematchPreview.candidates[0].confidence, 'high');
    assert.equal(rematchPreview.candidates[0].eligible, true);
    assert.ok(rematchPreview.candidates[0].evidence.some((entry) => entry.code === 'selected_provider_id'));
    assert.equal(JSON.stringify(rematchPreview).includes('external_identity_id'), false);
    assert.equal(JSON.stringify(rematchPreview).includes(fake.baseUrl), false);
    await withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, (db) => db.query(
      'DELETE FROM media WHERE id = $1 AND space_id = $2 AND library_id = $3',
      [rematchTargetId, spaceId, libraryId]
    ));
    const lockedTitleReadback = await client.request(`/api/media/${firstBook.id}/provider-observations?page=1&limit=10`);
    const lockedTitleObservation = lockedTitleReadback.observations.find((observation) => (
      observation.comparison?.fields?.some((field) => field.fieldPath === 'media.title')
    ));
    const lockedTitleDifference = lockedTitleObservation?.comparison?.fields
      .find((field) => field.fieldPath === 'media.title');
    const coverDifference = lockedTitleObservation?.comparison?.fields
      .find((field) => field.fieldPath === 'media.poster_path');
    assert.equal(lockedTitleReadback.observations.some((observation) => observation.comparison?.status === 'differs'), true);
    assert.equal(lockedTitleDifference?.currentValue, 'Manual BookOrbit Title');
    assert.equal(lockedTitleDifference?.control?.authority, 'manual');
    assert.equal(lockedTitleDifference?.control?.locked, true);
    assert.equal(lockedTitleDifference?.control?.sameProvider, false);
    assert.equal(lockedTitleDifference?.review, null);
    assert.equal(coverDifference?.currentValue, '/uploads/manual-bookorbit-cover.jpg');
    assert.match(coverDifference?.observedValue || '', /^\/api\/media\/bookorbit-cover\//);
    assert.equal(coverDifference?.control?.locked, false);
    const titleReview = await client.request(
      `/api/media/${firstBook.id}/provider-observations/${lockedTitleObservation.id}/reviews`,
      {
        method: 'POST',
        csrf: true,
        body: JSON.stringify({ fieldPath: 'media.title', decision: 'approved', note: 'Smoke review' }),
        status: 201
      }
    );
    assert.equal(titleReview.review.decision, 'approved');
    assert.equal(titleReview.review.current, true);
    assert.equal(titleReview.review.note, 'Smoke review');
    assert.equal(JSON.stringify(titleReview).includes('decidedBy'), false);
    const reviewedReadback = await client.request(`/api/media/${firstBook.id}/provider-observations?page=1&limit=10`);
    const reviewedTitle = reviewedReadback.observations
      .find((observation) => observation.id === lockedTitleObservation.id)
      ?.comparison?.fields?.find((field) => field.fieldPath === 'media.title');
    assert.equal(reviewedTitle?.review?.decision, 'approved');
    assert.equal(reviewedTitle?.review?.current, true);
    const lockedApplyPreview = await client.request(
      `/api/media/${firstBook.id}/provider-observations/${lockedTitleObservation.id}/apply-preview`
    );
    const lockedApplyTitle = lockedApplyPreview.fields.find((field) => field.fieldPath === 'media.title');
    assert.equal(lockedApplyPreview.status, 'blocked');
    assert.equal(lockedApplyPreview.eligibleCount, 0);
    assert.ok(lockedApplyPreview.blockedCount >= 1);
    assert.equal(lockedApplyPreview.mutationEnabled, false);
    assert.equal(lockedApplyTitle?.currentValue, 'Manual BookOrbit Title');
    assert.equal(lockedApplyTitle?.eligible, false);
    assert.equal(lockedApplyTitle?.blocker, 'field_locked');
    assert.equal(JSON.stringify(lockedApplyPreview).includes('decidedBy'), false);
    assert.equal(JSON.stringify(lockedApplyPreview).includes('spaceId'), false);
    await withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, async (db) => {
      await setCanonicalFieldControl(db, {
        spaceId,
        mediaId: firstMediaId,
        fieldPath: 'media.title',
        authority: 'reviewed',
        providerWriteMode: 'refresh',
        locked: false,
        providerConnectionId: firstConnectionId,
        actorId: userId
      });
    });
    const coverReview = await client.request(
      `/api/media/${firstBook.id}/provider-observations/${lockedTitleObservation.id}/reviews`,
      {
        method: 'POST',
        csrf: true,
        body: JSON.stringify({ fieldPath: 'media.poster_path', decision: 'approved', note: 'Visual cover review' }),
        status: 201
      }
    );
    assert.equal(coverReview.review.decision, 'approved');
    assert.equal(coverReview.review.current, true);
    const eligibleApplyPreview = await client.request(
      `/api/media/${firstBook.id}/provider-observations/${lockedTitleObservation.id}/apply-preview`
    );
    const eligibleApplyTitle = eligibleApplyPreview.fields.find((field) => field.fieldPath === 'media.title');
    const eligibleApplyCover = eligibleApplyPreview.fields.find((field) => field.fieldPath === 'media.poster_path');
    assert.equal(eligibleApplyPreview.status, 'ready');
    assert.ok(eligibleApplyPreview.eligibleCount >= 1);
    assert.equal(eligibleApplyPreview.mutationEnabled, true);
    assert.match(eligibleApplyPreview.planFingerprint, /^[0-9a-f]{64}$/);
    assert.equal(eligibleApplyTitle?.currentValue, 'Manual BookOrbit Title');
    assert.notEqual(eligibleApplyTitle?.proposedValue, 'Manual BookOrbit Title');
    assert.equal(eligibleApplyTitle?.eligible, true);
    assert.equal(eligibleApplyTitle?.blocker, null);
    assert.equal(eligibleApplyCover?.currentValue, '/uploads/manual-bookorbit-cover.jpg');
    assert.match(eligibleApplyCover?.proposedValue || '', /^\/api\/media\/bookorbit-cover\//);
    assert.equal(eligibleApplyCover?.eligible, true);
    assert.equal(eligibleApplyCover?.blocker, null);
    const unchangedTitle = await client.request(`/api/media/${firstBook.id}`);
    assert.equal(unchangedTitle.title, 'Manual BookOrbit Title');
    const applied = await client.request(
      `/api/media/${firstBook.id}/provider-observations/${lockedTitleObservation.id}/apply`,
      {
        method: 'POST',
        csrf: true,
        body: JSON.stringify({ planFingerprint: eligibleApplyPreview.planFingerprint })
      }
    );
    assert.equal(applied.applyEvent.fieldCount, eligibleApplyPreview.eligibleCount);
    assert.equal(JSON.stringify(applied).includes('reviewId'), false);
    assert.equal(JSON.stringify(applied).includes('appliedBy'), false);
    const appliedTitle = await client.request(`/api/media/${firstBook.id}`);
    assert.equal(appliedTitle.title, eligibleApplyTitle.proposedValue);
    assert.equal(appliedTitle.poster_path, eligibleApplyCover.proposedValue);
    const appliedHistory = await client.request(`/api/media/${firstBook.id}/provider-observations?page=1&limit=10`);
    const appliedObservation = appliedHistory.observations.find((observation) => observation.id === lockedTitleObservation.id);
    assert.equal(appliedObservation.applies[0].id, applied.applyEvent.id);
    assert.equal(appliedObservation.applies[0].fields.some((field) => field.fieldPath === 'media.title'), true);
    assert.equal(appliedObservation.applies[0].fields.some((field) => field.fieldPath === 'media.poster_path'), true);
    assert.equal(JSON.stringify(appliedObservation.applies).includes('reviewId'), false);
    const titleControl = await withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, async (db) => {
      const selected = await db.query(
        `SELECT authority, provider_write_mode, locked, source_provider_connection_id
           FROM canonical_media_field_controls
          WHERE space_id = $1 AND media_id = $2 AND field_path = 'media.title'`,
        [spaceId, firstMediaId]
      );
      return selected.rows[0];
    });
    assert.equal(titleControl.authority, 'reviewed');
    assert.equal(titleControl.provider_write_mode, 'preserve');
    assert.equal(titleControl.locked, false);
    assert.equal(titleControl.source_provider_connection_id, firstConnectionId);
    const coverControl = await withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, async (db) => {
      const selected = await db.query(
        `SELECT authority, provider_write_mode, locked, source_provider_connection_id
           FROM canonical_media_field_controls
          WHERE space_id = $1 AND media_id = $2 AND field_path = 'media.poster_path'`,
        [spaceId, firstMediaId]
      );
      return selected.rows[0];
    });
    assert.equal(coverControl.authority, 'reviewed');
    assert.equal(coverControl.provider_write_mode, 'preserve');
    assert.equal(coverControl.locked, false);
    assert.equal(coverControl.source_provider_connection_id, firstConnectionId);
    await client.request(
      `/api/media/${firstBook.id}/provider-observations/${lockedTitleObservation.id}/apply`,
      {
        method: 'POST',
        csrf: true,
        body: JSON.stringify({ planFingerprint: eligibleApplyPreview.planFingerprint }),
        status: 409
      }
    );
    const reviewRow = await withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, async (db) => {
      const selected = await db.query(
        `SELECT id FROM provider_observation_field_reviews
          WHERE provider_observation_id = $1 AND field_path = 'media.title'
          ORDER BY created_at DESC, id DESC LIMIT 1`,
        [lockedTitleObservation.id]
      );
      return selected.rows[0];
    });
    await assert.rejects(
      withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, (db) => db.query(
        'UPDATE provider_observation_field_reviews SET decision = $2 WHERE id = $1',
        [reviewRow.id, 'rejected']
      )),
      /(append-only|scope access denied)/
    );
    await assert.rejects(
      withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, (db) => db.query(
        'DELETE FROM provider_observation_field_reviews WHERE id = $1',
        [reviewRow.id]
      )),
      /(append-only|scope access denied)/
    );
    const unscopedReviews = await pool.query(
      'SELECT COUNT(*)::int AS count FROM provider_observation_field_reviews WHERE id = $1',
      [reviewRow.id]
    );
    assert.equal(Number(unscopedReviews.rows[0]?.count || 0), 0);
    await assert.rejects(
      withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, (db) => db.query(
        'UPDATE provider_observation_apply_events SET plan_fingerprint = $2 WHERE id = $1',
        [applied.applyEvent.id, '0'.repeat(64)]
      )),
      /(append-only|scope access denied)/
    );
    await assert.rejects(
      withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, (db) => db.query(
        'DELETE FROM provider_observation_apply_events WHERE id = $1',
        [applied.applyEvent.id]
      )),
      /(append-only|scope access denied)/
    );
    const unscopedApplies = await pool.query(
      'SELECT COUNT(*)::int AS count FROM provider_observation_apply_events WHERE id = $1',
      [applied.applyEvent.id]
    );
    assert.equal(Number(unscopedApplies.rows[0]?.count || 0), 0);
    const coverResponse = await fetch(`${BASE_URL}${comic.poster_path}`, {
      headers: { Cookie: client.cookieHeader(), Accept: 'image/png' }
    });
    assert.equal(coverResponse.status, 200);
    assert.equal(coverResponse.headers.get('content-type'), 'image/png');
    assert.equal((await coverResponse.arrayBuffer()).byteLength, 8);
    assert.equal(mediaRows.rows.some((row) => row.type_details?.provider_item_id === 'urn:bookorbit:book:45'), false);

    const idempotencyProof = await withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, async (db) => {
      const identity = await db.query(
        `SELECT id FROM external_media_identities
          WHERE space_id = $1 AND provider_connection_id = $2
            AND external_id_normalized = 'urn:bookorbit:book:43' AND active`,
        [spaceId, firstConnectionId]
      );
      const spec = {
        spaceId,
        providerConnectionId: firstConnectionId,
        externalIdentityId: identity.rows[0].id,
        actorId: userId,
        sourceKind: 'bookorbit_native',
        sourceUpdatedAt: '2026-11-13T00:43:41.757Z',
        batchKey: `bookorbit-observation-smoke:${suffix}`,
        facts: { identity: { kind: 'book', externalId: 'urn:bookorbit:book:43' }, nativeMetadata: true }
      };
      const created = await appendProviderSourceObservation(db, spec);
      const reused = await appendProviderSourceObservation(db, spec);
      assert.equal(created.created, true);
      assert.equal(reused.created, false);
      assert.equal(reused.id, created.id);
      await assert.rejects(
        appendProviderSourceObservation(db, { ...spec, batchKey: `${spec.batchKey}:forbidden`, facts: { apiKey: 'must-not-persist' } }),
        /forbidden key/
      );
      return created;
    });
    await assert.rejects(
      withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, (db) => db.query(
        'UPDATE provider_source_observations SET source_kind = $2 WHERE id = $1',
        [idempotencyProof.id, 'bookorbit_opds']
      )),
      /(append-only|scope access denied)/
    );
    await assert.rejects(
      withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, (db) => db.query(
        'DELETE FROM provider_source_observations WHERE id = $1',
        [idempotencyProof.id]
      )),
      /(append-only|scope access denied)/
    );
    const unscopedObservations = await pool.query(
      'SELECT COUNT(*)::int AS count FROM provider_source_observations WHERE space_id = $1',
      [spaceId]
    );
    assert.equal(Number(unscopedObservations.rows[0]?.count || 0), 0);

    await createMetronImportIdentityModule({ pool }).open({ spaceId, libraryId, actorId: userId, endpointUrl: 'https://metron.example.invalid/api/issue/' });
    const { rows: [legacyRepair] } = await pool.query(
      `INSERT INTO media (title, media_type, library_id, space_id, added_by, import_source, type_details)
       VALUES ('Legacy Metron issue', 'comic_book', $1, $2, $3, 'metron', '{"provider_issue_id":"1403"}') RETURNING id`,
      [libraryId, spaceId, userId]
    );
    const { rows: [legacyTitle] } = await pool.query(
      `INSERT INTO media (title, media_type, library_id, space_id, added_by, import_source, type_details, poster_path)
       VALUES ('(1987) Death of Groo The Wanderer', 'comic_book', $1, $2, $3, 'kavita',
               '{"kavita_chapter_id":3487,"kavita_chapter_title":"(1987) Death of Groo The Wanderer"}',
               'http://books.google.com/books?id=fixture') RETURNING id`,
      [libraryId, spaceId, userId]
    );
    const libraryRepairScope = { spaceId, libraryId, actorId: userId };
    const plan = await runLibraryIntakeRepair(libraryRepairScope);
    assert.equal(plan.mode, 'dry-run');
    assert.equal(plan.counts.metron_registry_attach, 1);
    assert.equal(plan.counts.kavita_year_prefix, 1);
    assert.equal(plan.counts.google_books_https, 1);
    assert.equal((await pool.query('SELECT year FROM media WHERE id=$1', [legacyTitle.id])).rows[0].year, null);
    await runLibraryIntakeRepair({ ...libraryRepairScope, apply: plan.fingerprint });
    const { rows: [updatedTitle] } = await pool.query('SELECT title, year, poster_path FROM media WHERE id=$1', [legacyTitle.id]);
    assert.deepEqual(updatedTitle, {
      title: 'Death of Groo The Wanderer', year: 1987, poster_path: 'https://books.google.com/books?id=fixture'
    });
    const binding = await withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, userId, (client) => client.query(
      'SELECT external_id_normalized FROM external_media_identities WHERE space_id=$1 AND media_id=$2 AND active',
      [spaceId, legacyRepair.id]
    ));
    assert.deepEqual(binding.rows, [{ external_id_normalized: '1403' }]);
    const repeatedPlan = await runLibraryIntakeRepair(libraryRepairScope);
    assert.equal(repeatedPlan.counts.metron_registry_attach + repeatedPlan.counts.kavita_year_prefix + repeatedPlan.counts.google_books_https, 0);

    const repairIsbn = randomIsbn13();
    const repairBook = await client.request('/api/media', {
      method: 'POST',
      status: 201,
      csrf: true,
      body: JSON.stringify({ title: 'Keep the library title', media_type: 'book', upc: repairIsbn })
    });
    two.entries = () => [entry({ id: 99, title: 'BookOrbit source title', isbn: repairIsbn })];
    const repairScope = { spaceId, libraryId, actorId: userId, connectionId: secondConnectionId };
    const repairPlan = await runLibraryIntakeRepair(repairScope);
    assert.deepEqual(repairPlan.bookorbit.candidates, [{ media_id: repairBook.id, bookorbit_id: 'urn:bookorbit:book:99' }]);
    await assert.rejects(runLibraryIntakeRepair({ ...repairScope, applyBookOrbit: '0'.repeat(64) }), /fresh BookOrbit dry run/);
    const appliedRepair = await runLibraryIntakeRepair({ ...repairScope, applyBookOrbit: repairPlan.bookorbit.fingerprint });
    assert.equal(appliedRepair.bookorbit.status, 'applied');
    const repairedMedia = await client.request(`/api/media/${repairBook.id}/provider-observations`);
    assert.equal(repairedMedia.media.title, 'Keep the library title');
    assert.equal(repairedMedia.observations.length, 1);
    assert.equal((await runLibraryIntakeRepair(repairScope)).bookorbit.exact_isbn_matches, 0);

    console.log(JSON.stringify({
      passed: true,
      connections: listed.connections.length,
      firstCreated: firstImport.summary.created,
      repeatUpdated: repeated.summary.updated,
      typeTransition: 'book-to-comic-same-canonical',
      durableScheduledSync: 'one-leased-attempt',
      stableRelationalSyncTarget: true,
      atomicScheduledEnqueue: 'rollback-shared-transaction-and-concurrency-proven',
      scheduledCadenceDeduplicated: true,
      comicSeriesOrderingPreserved: true,
      nativeMetadataEnrichment: 'provider-ids-preserved',
      explicitMetadataSource: 'comicvine:315507-verified-without-inference',
      immutableSourceObservations: 'normalized-idempotent-append-only-and-rls-proven',
      providerObservationReadback: 'paginated-sanitized-and-workspace-authorized',
      providerObservationComparison: 'read-only-current-observed-and-lock-context-proven',
      providerObservationFieldReviews: 'append-only-approved-review-with-safe-readback-proven',
      providerObservationApplyPreview: 'locked-blocker-and-approved-current-eligibility-proven',
      providerObservationApply: 'atomic-reviewed-preserve-only-update-with-immutable-safe-history-proven',
      providerCoverApply: 'credential-safe-visual-candidate-reviewed-and-preserved',
      providerIdentityRematchPreview: 'same-library-evidence-bound-and-read-only',
      providerEditionRelationship: 'bounded-progress-free-observation-provenance',
      normalizedSeriesMemberships: 'multi-series-retirement-proven',
      nativeCoverProxy: 'authenticated-and-versioned',
      lockedTypeTransition: 'review-required-existing-preserved',
      secondCreated: secondImport.summary.created,
      canonicalRows: mediaRows.rowCount,
      sameIsbnDistinctProviderRows: sameIsbnRows.rowCount,
      unsupportedAudio: 'skipped',
      duplicateTitleReviewRows: 2,
      overlappingIdentityRows: identityRows.rowCount,
      credentialReadback: 'redacted',
      lifecycle: 'disabled-refused-reactivated',
      lockedTitle: 'preserved'
    }));
  } finally {
    if (fake?.server) await new Promise((resolve) => fake.server.close(resolve));
    await retireActor(userId);
    await pool.end().catch(() => {});
  }
}

main().catch((error) => {
  console.error(error?.stack || error?.message || String(error));
  process.exitCode = 1;
});
