#!/usr/bin/env node

'use strict';

const bcrypt = require('bcrypt');
const crypto = require('crypto');
const pool = require('../db/pool');
const { cleanupExpiredSessions } = require('../services/sessions');

const BASE_URL = process.env.BASE_URL || 'http://frontend:3000';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

class HttpClient {
  constructor() {
    this.cookies = new Map();
    this.csrfToken = '';
  }

  applySetCookies(headers) {
    const values = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
    for (const line of values) {
      const [pair] = String(line).split(';');
      const separator = pair.indexOf('=');
      if (separator > 0) this.cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
  }

  async request(path, { method = 'GET', body, withCsrf = false } = {}) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (withCsrf) {
      if (!this.csrfToken) await this.fetchCsrf();
      headers['x-csrf-token'] = this.csrfToken;
    }
    if (this.cookies.size) {
      headers.Cookie = Array.from(this.cookies.entries()).map(([key, value]) => `${key}=${value}`).join('; ');
    }
    const response = await fetch(`${BASE_URL}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    this.applySetCookies(response.headers);
    return response;
  }

  async fetchCsrf() {
    const response = await this.request('/api/auth/csrf-token');
    const data = await response.json();
    assert(response.status === 200 && data?.csrfToken, 'Could not get CSRF proof');
    this.csrfToken = data.csrfToken;
  }
}

async function main() {
  const suffix = `${Date.now()}-${crypto.randomBytes(5).toString('hex')}`;
  const email = `session-expiry-${suffix}@example.invalid`;
  const password = `R!${crypto.randomBytes(24).toString('base64url')}`;
  let userId = null;
  let spaceId = null;

  try {
    const user = await pool.query(
      `INSERT INTO users (email, password, name, role, email_verified, email_verified_at)
       VALUES ($1, $2, 'Session Expiry Fixture', 'user', true, NOW())
       RETURNING id`,
      [email, await bcrypt.hash(password, 12)]
    );
    userId = Number(user.rows[0].id);
    const space = await pool.query(
      `INSERT INTO spaces (name, slug, created_by, is_personal)
       VALUES ($1, $2, $3, true) RETURNING id`,
      [`Session Expiry ${suffix}`, `session-expiry-${suffix}`, userId]
    );
    spaceId = Number(space.rows[0].id);
    const library = await pool.query(
      `INSERT INTO libraries (name, created_by, space_id)
       VALUES ('Session Expiry Library', $1, $2) RETURNING id`,
      [userId, spaceId]
    );
    const libraryId = Number(library.rows[0].id);
    await pool.query(
      `INSERT INTO space_memberships (space_id, user_id, role, created_by)
       VALUES ($1, $2, 'owner', $2)`,
      [spaceId, userId]
    );
    await pool.query(
      `INSERT INTO library_memberships (user_id, library_id, role)
       VALUES ($1, $2, 'owner')`,
      [userId, libraryId]
    );
    await pool.query(
      'UPDATE users SET active_space_id = $1, active_library_id = $2 WHERE id = $3',
      [spaceId, libraryId, userId]
    );

    const client = new HttpClient();
    await client.fetchCsrf();
    const login = await client.request('/api/auth/login', {
      method: 'POST',
      body: { email, password },
      withCsrf: true
    });
    assert(login.status === 200, `Login failed with ${login.status}`);

    const session = await pool.query(
      'SELECT id FROM user_sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1',
      [userId]
    );
    assert(session.rowCount === 1, 'Login did not create a session');
    await pool.query(
      `UPDATE user_sessions SET expires_at = NOW() - INTERVAL '1 second' WHERE id = $1`,
      [session.rows[0].id]
    );

    const expiredRead = await client.request('/api/auth/me');
    assert(expiredRead.status === 401, `Expired session returned ${expiredRead.status}`);
    const removed = await cleanupExpiredSessions();
    assert(removed >= 1, 'Expired session cleanup removed no rows');
    const remaining = await pool.query('SELECT COUNT(*)::int AS count FROM user_sessions WHERE user_id = $1', [userId]);
    assert(remaining.rows[0].count === 0, 'Expired fixture session remained after cleanup');

    console.log(JSON.stringify({
      status: 'passed',
      clockDrivenExpiryVerified: true,
      protectedReadDenied: true,
      expiredSessionCleanupVerified: true,
      credentialMaterialRetained: false
    }));
  } finally {
    if (userId) {
      await pool.query('DELETE FROM activity_log WHERE user_id = $1', [userId]).catch(() => {});
      if (spaceId) await pool.query('DELETE FROM spaces WHERE id = $1', [spaceId]).catch(() => {});
      await pool.query('DELETE FROM users WHERE id = $1', [userId]).catch(() => {});
    }
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error.message || error);
  process.exitCode = 1;
});
