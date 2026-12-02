#!/usr/bin/env node

'use strict';

const bcrypt = require('bcrypt');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const pool = require('../db/pool');

const BASE_URL = process.env.BASE_URL || 'http://frontend:3000';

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
      const separator = firstPart.indexOf('=');
      if (separator <= 0) continue;
      this.cookies.set(firstPart.slice(0, separator).trim(), firstPart.slice(separator + 1).trim());
    }
  }

  cookieHeader() {
    return Array.from(this.cookies.entries())
      .map(([key, value]) => `${key}=${value}`)
      .join('; ');
  }

  async request(path, { method = 'GET', body, formData, withCsrf = false } = {}) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined && !formData) headers['Content-Type'] = 'application/json';
    if (withCsrf) {
      if (!this.csrfToken) await this.fetchCsrfToken();
      headers['x-csrf-token'] = this.csrfToken;
    }
    const cookie = this.cookieHeader();
    if (cookie) headers.Cookie = cookie;

    const response = await fetch(`${BASE_URL}${path}`, {
      method,
      headers,
      body: formData || (body === undefined ? undefined : JSON.stringify(body))
    });
    this.applySetCookies(response.headers);
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: response.status, data };
  }

  async fetchCsrfToken() {
    const response = await this.request('/api/auth/csrf-token');
    assert(response.status === 200 && response.data?.csrfToken, `${this.name} CSRF bootstrap failed`);
    this.csrfToken = response.data.csrfToken;
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function countFiles(root) {
  if (!fs.existsSync(root)) return 0;
  return fs.readdirSync(root, { withFileTypes: true }).reduce((count, entry) => {
    const entryPath = path.join(root, entry.name);
    return count + (entry.isDirectory() ? countFiles(entryPath) : 1);
  }, 0);
}

async function createUser({ email, password, name }) {
  const passwordHash = await bcrypt.hash(password, 12);
  const result = await pool.query(
    `INSERT INTO users (email, password, name, role, email_verified, email_verified_at)
     VALUES ($1, $2, $3, 'user', true, NOW())
     RETURNING id`,
    [email, passwordHash, name]
  );
  return Number(result.rows[0].id);
}

async function login(client, email, password) {
  await client.fetchCsrfToken();
  const response = await client.request('/api/auth/login', {
    method: 'POST',
    withCsrf: true,
    body: { email, password }
  });
  assert(response.status === 200, `${client.name} login failed with ${response.status}`);
  client.csrfToken = '';
  await client.fetchCsrfToken();
}

async function main() {
  const suffix = `${Date.now()}-${crypto.randomBytes(5).toString('hex')}`;
  const password = `R!${crypto.randomBytes(24).toString('base64url')}`;
  const memberEmail = `viewer-write-member-${suffix}@example.com`;
  const viewerEmail = `viewer-write-viewer-${suffix}@example.com`;
  const memberTitle = `Viewer authorization member control ${suffix}`;
  const viewerTitle = `Viewer authorization denied ${suffix}`;
  const member = new HttpClient('member');
  const viewer = new HttpClient('viewer');
  let memberId = null;
  let viewerId = null;
  let spaceId = null;
  let libraryId = null;
  let siblingSpaceId = null;
  let siblingLibraryId = null;
  let collectionId = null;

  try {
    memberId = await createUser({ email: memberEmail, password, name: 'Viewer Write Member' });
    viewerId = await createUser({ email: viewerEmail, password, name: 'Viewer Write Viewer' });

    const space = await pool.query(
      `INSERT INTO spaces (name, slug, description, created_by, is_personal)
       VALUES ($1, $2, 'Workspace viewer write authorization smoke', $3, false)
       RETURNING id`,
      [`Viewer Write ${suffix}`, `viewer-write-${suffix}`, memberId]
    );
    spaceId = Number(space.rows[0].id);
    const library = await pool.query(
      `INSERT INTO libraries (name, created_by, space_id)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [`Viewer Write Library ${suffix}`, memberId, spaceId]
    );
    libraryId = Number(library.rows[0].id);

    await pool.query(
      `INSERT INTO space_memberships (space_id, user_id, role, created_by)
       VALUES ($1, $2, 'member', $2), ($1, $3, 'viewer', $2)`,
      [spaceId, memberId, viewerId]
    );
    await pool.query(
      `INSERT INTO library_memberships (user_id, library_id, role)
       VALUES ($1, $3, 'member'), ($2, $3, 'viewer')`,
      [memberId, viewerId, libraryId]
    );
    await pool.query(
      `UPDATE users
       SET active_space_id = $1, active_library_id = $2
       WHERE id = ANY($3::int[])`,
      [spaceId, libraryId, [memberId, viewerId]]
    );

    await login(member, memberEmail, password);
    await login(viewer, viewerEmail, password);

    const viewerLibrarySelect = await viewer.request('/api/libraries/select', {
      method: 'POST',
      withCsrf: true,
      body: { library_id: libraryId }
    });
    assert(viewerLibrarySelect.status === 200, `viewer library select expected 200, got ${viewerLibrarySelect.status}`);

    const memberCreate = await member.request('/api/media', {
      method: 'POST',
      withCsrf: true,
      body: { title: memberTitle, media_type: 'movie', format: 'Digital' }
    });
    assert(memberCreate.status === 201, `member create expected 201, got ${memberCreate.status}`);

    const viewerCreate = await viewer.request('/api/media', {
      method: 'POST',
      withCsrf: true,
      body: { title: viewerTitle, media_type: 'movie', format: 'Digital' }
    });

    const viewerRows = await pool.query(`SELECT id FROM media WHERE library_id = $1 AND title = $2`, [libraryId, viewerTitle]);
    assert(viewerCreate.status === 403, `viewer create authorization regression: expected 403, got ${viewerCreate.status}`);
    assert(viewerRows.rowCount === 0, 'viewer create authorization regression: media row was persisted');

    const viewerPatch = await viewer.request(`/api/media/${memberCreate.data.id}`, {
      method: 'PATCH',
      withCsrf: true,
      body: { notes: 'viewer must not edit this row' }
    });
    assert(viewerPatch.status === 403, `viewer patch expected 403, got ${viewerPatch.status}`);

    const viewerDelete = await viewer.request(`/api/media/${memberCreate.data.id}`, {
      method: 'DELETE',
      withCsrf: true
    });
    assert(viewerDelete.status === 403, `viewer delete expected 403, got ${viewerDelete.status}`);
    const memberRow = await pool.query('SELECT notes FROM media WHERE id = $1', [memberCreate.data.id]);
    assert(memberRow.rowCount === 1 && !memberRow.rows[0].notes, 'viewer changed or deleted the member row');

    const stagedBefore = await pool.query('SELECT count(*)::int AS count FROM import_staging_batches WHERE library_id = $1', [libraryId]);
    const importForm = new FormData();
    importForm.append('preset', 'collectz');
    importForm.append('file', new Blob(['title,media_type\nViewer denied import,movie\n'], { type: 'text/csv' }), 'viewer-denied.csv');
    const viewerImport = await viewer.request('/api/media/import-staging', {
      method: 'POST',
      withCsrf: true,
      formData: importForm
    });
    assert(viewerImport.status === 403, `viewer staged import expected 403, got ${viewerImport.status}`);
    const stagedAfter = await pool.query('SELECT count(*)::int AS count FROM import_staging_batches WHERE library_id = $1', [libraryId]);
    assert(stagedAfter.rows[0].count === stagedBefore.rows[0].count, 'viewer staged import created a batch');

    const uploadsRoot = path.resolve(__dirname, '..', 'uploads');
    const uploadCountBefore = countFiles(uploadsRoot);
    const coverForm = new FormData();
    coverForm.append('cover', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'viewer-denied.png');
    const viewerUpload = await viewer.request('/api/media/upload-cover', {
      method: 'POST',
      withCsrf: true,
      formData: coverForm
    });
    assert(viewerUpload.status === 403, `viewer cover upload expected 403, got ${viewerUpload.status}`);
    assert(countFiles(uploadsRoot) === uploadCountBefore, 'viewer cover upload wrote a file');

    const collection = await pool.query(
      `INSERT INTO collections (name, media_type, library_id, space_id, created_by)
       VALUES ($1, 'movie', $2, $3, $4)
       RETURNING id`,
      [`Viewer denied collection ${suffix}`, libraryId, spaceId, memberId]
    );
    collectionId = Number(collection.rows[0].id);
    const viewerCollectionMutation = await viewer.request(`/api/media/collections/${collectionId}/items`, {
      method: 'POST',
      withCsrf: true,
      body: { media_id: memberCreate.data.id }
    });
    assert(viewerCollectionMutation.status === 403, `viewer collection mutation expected 403, got ${viewerCollectionMutation.status}`);
    const collectionItems = await pool.query('SELECT count(*)::int AS count FROM collection_items WHERE collection_id = $1', [
      collectionId
    ]);
    assert(collectionItems.rows[0].count === 0, 'viewer collection mutation persisted an item');

    const viewerCaptureMutation = await viewer.request('/api/capture-items', {
      method: 'POST',
      withCsrf: true,
      body: { capture_type: 'photo' }
    });
    assert(viewerCaptureMutation.status === 403, `viewer capture mutation expected 403, got ${viewerCaptureMutation.status}`);

    const viewerWishlistMutation = await viewer.request('/api/wishlist', {
      method: 'POST',
      withCsrf: true,
      body: { title: `Viewer denied wishlist ${suffix}`, media_type: 'movie' }
    });
    assert(viewerWishlistMutation.status === 403, `viewer wishlist mutation expected 403, got ${viewerWishlistMutation.status}`);

    const siblingSpace = await pool.query(
      `INSERT INTO spaces (name, slug, description, created_by, is_personal)
       VALUES ($1, $2, 'Sibling scope hint authorization smoke', $3, false)
       RETURNING id`,
      [`Viewer Write Sibling ${suffix}`, `viewer-write-sibling-${suffix}`, memberId]
    );
    siblingSpaceId = Number(siblingSpace.rows[0].id);
    const siblingLibrary = await pool.query(
      `INSERT INTO libraries (name, created_by, space_id)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [`Viewer Write Sibling Library ${suffix}`, memberId, siblingSpaceId]
    );
    siblingLibraryId = Number(siblingLibrary.rows[0].id);
    const viewerSiblingHint = await viewer.request('/api/media', {
      method: 'POST',
      withCsrf: true,
      body: {
        title: `Viewer sibling hint denied ${suffix}`,
        media_type: 'movie',
        library_id: siblingLibraryId,
        space_id: siblingSpaceId
      }
    });
    assert(viewerSiblingHint.status === 403, `viewer sibling scope hint expected 403, got ${viewerSiblingHint.status}`);
    const siblingRows = await pool.query('SELECT count(*)::int AS count FROM media WHERE library_id = $1', [siblingLibraryId]);
    assert(siblingRows.rows[0].count === 0, 'viewer sibling scope hint persisted media');

    const promotedStatuses = {};
    for (const role of ['member', 'admin', 'owner']) {
      await pool.query(`UPDATE space_memberships SET role = $1 WHERE space_id = $2 AND user_id = $3`, [role, spaceId, viewerId]);
      await pool.query(`UPDATE library_memberships SET role = $1 WHERE library_id = $2 AND user_id = $3`, [role, libraryId, viewerId]);
      const promotedCreate = await viewer.request('/api/media', {
        method: 'POST',
        withCsrf: true,
        body: { title: `Existing session ${role} create ${suffix}`, media_type: 'movie', format: 'Digital' }
      });
      promotedStatuses[role] = promotedCreate.status;
      assert(promotedCreate.status === 201, `existing-session ${role} create expected 201, got ${promotedCreate.status}`);
    }
    await pool.query(`UPDATE space_memberships SET role = 'viewer' WHERE space_id = $1 AND user_id = $2`, [spaceId, viewerId]);
    await pool.query(`UPDATE library_memberships SET role = 'viewer' WHERE library_id = $1 AND user_id = $2`, [libraryId, viewerId]);
    const demotedCreate = await viewer.request('/api/media', {
      method: 'POST',
      withCsrf: true,
      body: { title: `Existing session demoted viewer ${suffix}`, media_type: 'movie' }
    });
    assert(demotedCreate.status === 403, `existing-session viewer demotion expected 403, got ${demotedCreate.status}`);

    const viewerRead = await viewer.request('/api/media');
    assert(viewerRead.status === 200, `viewer read expected 200, got ${viewerRead.status}`);
    assert(
      Array.isArray(viewerRead.data?.items) && viewerRead.data.items.some((item) => Number(item.id) === Number(memberCreate.data?.id)),
      'viewer read did not retain access to member-created media'
    );

    console.log(
      JSON.stringify(
        {
          ok: true,
          memberCreateStatus: memberCreate.status,
          viewerCreateStatus: viewerCreate.status,
          viewerPersistedRows: viewerRows.rowCount,
          viewerLibrarySelectStatus: viewerLibrarySelect.status,
          viewerReadStatus: viewerRead.status,
          viewerPatchStatus: viewerPatch.status,
          viewerDeleteStatus: viewerDelete.status,
          viewerImportStatus: viewerImport.status,
          viewerUploadStatus: viewerUpload.status,
          viewerCollectionMutationStatus: viewerCollectionMutation.status,
          viewerCaptureMutationStatus: viewerCaptureMutation.status,
          viewerWishlistMutationStatus: viewerWishlistMutation.status,
          viewerSiblingHintStatus: viewerSiblingHint.status,
          existingSessionPromotedStatuses: promotedStatuses,
          existingSessionDemotedStatus: demotedCreate.status
        },
        null,
        2
      )
    );
  } finally {
    if (collectionId) await pool.query('DELETE FROM collection_items WHERE collection_id = $1', [collectionId]).catch(() => {});
    if (collectionId) await pool.query('DELETE FROM collections WHERE id = $1', [collectionId]).catch(() => {});
    if (siblingLibraryId) await pool.query('DELETE FROM media WHERE library_id = $1', [siblingLibraryId]).catch(() => {});
    if (siblingLibraryId) await pool.query('DELETE FROM library_memberships WHERE library_id = $1', [siblingLibraryId]).catch(() => {});
    if (siblingLibraryId) await pool.query('DELETE FROM libraries WHERE id = $1', [siblingLibraryId]).catch(() => {});
    if (siblingSpaceId) await pool.query('DELETE FROM space_memberships WHERE space_id = $1', [siblingSpaceId]).catch(() => {});
    if (siblingSpaceId) await pool.query('DELETE FROM spaces WHERE id = $1', [siblingSpaceId]).catch(() => {});
    if (libraryId) await pool.query('DELETE FROM media WHERE library_id = $1', [libraryId]).catch(() => {});
    if (libraryId) await pool.query('DELETE FROM library_memberships WHERE library_id = $1', [libraryId]).catch(() => {});
    if (libraryId) await pool.query('DELETE FROM libraries WHERE id = $1', [libraryId]).catch(() => {});
    if (spaceId) await pool.query('DELETE FROM space_memberships WHERE space_id = $1', [spaceId]).catch(() => {});
    if (spaceId) await pool.query('DELETE FROM spaces WHERE id = $1', [spaceId]).catch(() => {});
    if (memberId || viewerId) {
      await pool.query('DELETE FROM users WHERE id = ANY($1::int[])', [[memberId, viewerId].filter(Boolean)]).catch(() => {});
    }
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
