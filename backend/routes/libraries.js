const express = require('express');
const pool = require('../db/pool');
const { withSavedViewTransaction } = require('../db/scopeBroker');
const { asyncHandler } = require('../middleware/errors');
const { authenticateToken, requireSessionAuth } = require('../middleware/auth');
const {
  validate,
  libraryCreateSchema,
  libraryUpdateSchema,
  librarySelectSchema,
  libraryDeleteSchema,
  libraryTransferSchema,
  libraryArchiveSchema,
  savedLibraryViewCreateSchema,
  savedLibraryViewUpdateSchema
} = require('../middleware/validate');
const { enforceScopeAccess } = require('../middleware/scopeAccess');
const { createRequireWorkspaceContentManageForMutation } = require('../middleware/workspacePermission');
const { resolveScopeContext, appendScopeSql } = require('../db/scopeContext');
const { logActivity } = require('../services/audit');
const {
  listLibrariesForUser,
  getAccessibleLibrary,
  ensureUserDefaultScope,
  syncLibraryMembershipsForSpaceUser,
  repairUserStateAfterLibraryAccessLoss
} = require('../services/libraries');
const { getProductEdition, stripHomelabSpaceContext, resolvePersistedActiveSpaceId } = require('../config/productEdition');

const router = express.Router();
const requireWorkspaceContentManageForMutation = createRequireWorkspaceContentManageForMutation({
  pool,
  readOnlyPostPatterns: [
    /^\/libraries\/select$/,
    /^\/select$/
  ]
});

function normalizeSavedViewMediaType(value) {
  const normalized = String(value || '').trim();
  return ['movie', 'tv', 'tv_series', 'book', 'audio', 'game', 'comic_book', 'search'].includes(normalized)
    ? normalized
    : 'movie';
}

function normalizeSavedViewSnapshot(snapshot, mediaType) {
  const source = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const filters = source.filters && typeof source.filters === 'object' ? source.filters : {};
  if (mediaType === 'search') {
    const search = typeof filters.search === 'string' ? filters.search.trim() : '';
    return { filters: { media_type: mediaType, search } };
  }
  return {
    ...source,
    filters: {
      ...filters,
      media_type: normalizeSavedViewMediaType(filters.media_type || mediaType)
    }
  };
}

function hasInvalidSavedSearch(mediaType, snapshot) {
  return mediaType === 'search' && (snapshot.filters.search.length < 2 || snapshot.filters.search.length > 160);
}

function savedViewResponse(row) {
  const mediaType = normalizeSavedViewMediaType(row.media_type);
  return {
    id: row.id,
    name: row.name,
    scope: mediaType,
    media_type: mediaType,
    object_type: row.object_type || 'library',
    visibility: row.visibility || 'private',
    snapshot: normalizeSavedViewSnapshot(row.snapshot, mediaType),
    space_id: row.space_id,
    library_id: row.library_id,
    owner_user_id: row.owner_user_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
    updatedAt: row.updated_at,
    storage: 'server'
  };
}

function savedViewsWhere(params, req, options = {}) {
  const scopeContext = resolveScopeContext(req);
  params.push(req.user.id);
  let where = `WHERE owner_user_id = $${params.length}`;
  where += appendScopeSql(params, scopeContext);
  if (options.id !== undefined && options.id !== null) {
    params.push(options.id);
    where += ` AND id = $${params.length}`;
  }
  if (options.mediaType) {
    params.push(normalizeSavedViewMediaType(options.mediaType));
    where += ` AND media_type = $${params.length}`;
  }
  return { where, scopeContext };
}

router.use('/libraries', authenticateToken);
router.use('/libraries', enforceScopeAccess({ allowedHintRoles: ['admin'] }));
router.use('/libraries', requireWorkspaceContentManageForMutation);

router.get('/libraries', asyncHandler(async (req, res) => {
  if (req.authContext?.scopes?.includes('tv:read')) {
    const result = await pool.query(
      `SELECT l.id, l.name, l.description FROM libraries l
       JOIN spaces tv_space ON tv_space.id = l.space_id AND tv_space.archived_at IS NULL
       JOIN library_memberships lm ON lm.library_id = l.id AND lm.user_id = $1
       JOIN space_memberships sm ON sm.space_id = l.space_id AND sm.user_id = lm.user_id
       WHERE l.archived_at IS NULL AND sm.suspended_at IS NULL ORDER BY l.name, l.id`, [req.user.id]);
    return res.json({ libraries: result.rows });
  }
  const productEdition = getProductEdition();
  const ensuredScope = await ensureUserDefaultScope(req.user.id);
  req.user.scopeSpaceId = ensuredScope.spaceId;
  req.user.activeLibraryId = ensuredScope.libraryId;
  req.user.activeSpaceId = ensuredScope.spaceId;
  const libraries = await listLibrariesForUser({ userId: req.user.id, role: req.user.role });
  const activeSpaceId = Number(req.user.scopeSpaceId || req.user.activeSpaceId || 0) || null;
  const activeLibraryId = Number(req.user.activeLibraryId || 0) || null;
  const hasActive = activeLibraryId && libraries.some((lib) => Number(lib.id) === activeLibraryId);
  if (!hasActive && libraries.length > 0) {
    const fallbackLibrary = libraries[0];
    await pool.query(
      `UPDATE users
       SET active_space_id = $2,
           active_library_id = $3
       WHERE id = $1`,
      [req.user.id, resolvePersistedActiveSpaceId(fallbackLibrary.space_id || null, productEdition), fallbackLibrary.id]
    );
    req.user.scopeSpaceId = fallbackLibrary.space_id || null;
    req.user.activeSpaceId = fallbackLibrary.space_id || null;
    req.user.activeLibraryId = fallbackLibrary.id;
  }
  const resolvedActiveLibraryId = req.user.activeLibraryId || (libraries[0]?.id || null);
  res.json(stripHomelabSpaceContext({
    libraries,
    active_space_id: activeSpaceId ?? (libraries[0]?.space_id || null),
    active_library_id: resolvedActiveLibraryId
  }, productEdition));
}));

router.post('/libraries', validate(libraryCreateSchema), asyncHandler(async (req, res) => {
  const productEdition = getProductEdition();
  const { name, description } = req.body;
  const existingScopeSpaceId = req.user.scopeSpaceId ?? req.user.activeSpaceId ?? null;
  const ensuredScope = existingScopeSpaceId
    ? { spaceId: existingScopeSpaceId, libraryId: req.user.activeLibraryId || null }
    : await ensureUserDefaultScope(req.user.id);
  const created = await pool.query(
    `INSERT INTO libraries (name, description, created_by, space_id)
     VALUES ($1, $2, $3, $4)
     RETURNING id, name, description, space_id, created_by, created_at, updated_at`,
    [name.trim(), description || null, req.user.id, ensuredScope.spaceId]
  );
  const library = created.rows[0];

  await pool.query(
    `INSERT INTO library_memberships (user_id, library_id, role)
     VALUES ($1, $2, 'owner')
     ON CONFLICT (user_id, library_id) DO NOTHING`,
    [req.user.id, library.id]
  );
  const spaceMembers = await pool.query(
    `SELECT user_id
     FROM space_memberships
     WHERE space_id = $1
       AND user_id <> $2`,
    [library.space_id || ensuredScope.spaceId || null, req.user.id]
  );
  for (const row of spaceMembers.rows) {
    await syncLibraryMembershipsForSpaceUser(pool, {
      spaceId: library.space_id || ensuredScope.spaceId || null,
      userId: row.user_id
    });
  }

  await pool.query(
    `UPDATE users
     SET active_space_id = $2,
         active_library_id = $3
     WHERE id = $1`,
    [req.user.id, resolvePersistedActiveSpaceId(library.space_id || ensuredScope.spaceId || null, productEdition), library.id]
  );
  req.user.scopeSpaceId = library.space_id || ensuredScope.spaceId || null;
  req.user.activeSpaceId = library.space_id || ensuredScope.spaceId || null;
  req.user.activeLibraryId = library.id;

  await logActivity(req, 'library.create', 'library', library.id, {
    name: library.name
  });
  res.status(201).json(stripHomelabSpaceContext({
    ...library,
    active_space_id: library.space_id || ensuredScope.spaceId || null,
    active_library_id: library.id
  }, productEdition));
}));

router.get('/libraries/saved-views', asyncHandler(async (req, res) => {
  const result = await withSavedViewTransaction(pool, resolveScopeContext(req), req.user.id, async client => {
    const params = [];
    const { where } = savedViewsWhere(params, req, { mediaType: req.query.media_type || req.query.scope || null });
    return client.query(`SELECT * FROM saved_library_views ${where} ORDER BY updated_at DESC, id DESC LIMIT 100`, params);
  });
  res.json({ views: result.rows.map(savedViewResponse) });
}));

router.post('/libraries/saved-views', validate(savedLibraryViewCreateSchema), asyncHandler(async (req, res) => {
  const scope = resolveScopeContext(req);
  const mediaType = normalizeSavedViewMediaType(req.body.media_type);
  const snapshot = normalizeSavedViewSnapshot(req.body.snapshot, mediaType);
  if (hasInvalidSavedSearch(mediaType, snapshot)) {
    return res.status(400).json({ error: 'Saved searches must have between 2 and 160 characters' });
  }
  const result = await withSavedViewTransaction(pool, scope, req.user.id, client => client.query(
    `INSERT INTO saved_library_views
       (name, object_type, media_type, snapshot, visibility, owner_user_id, space_id, library_id)
     VALUES ($1, 'library', $2, $3::jsonb, 'private', $4, $5, $6) RETURNING *`,
    [req.body.name.trim(), mediaType, JSON.stringify(snapshot), req.user.id, scope.spaceId, scope.libraryId ?? null]
  ));
  const view = savedViewResponse(result.rows[0]);
  await logActivity(req, 'library.saved_view.create', 'saved_library_view', view.id, { name: view.name, media_type: view.media_type });
  res.status(201).json({ view });
}));

router.put('/libraries/saved-views/:id', validate(savedLibraryViewUpdateSchema), asyncHandler(async (req, res) => {
  const viewId = Number(req.params.id);
  if (!Number.isInteger(viewId) || viewId <= 0) return res.status(400).json({ error: 'Invalid saved view id' });
  const result = await withSavedViewTransaction(pool, resolveScopeContext(req), req.user.id, async client => {
    const params = [];
    const { where } = savedViewsWhere(params, req, { id: viewId });
    const existing = await client.query(`SELECT * FROM saved_library_views ${where} LIMIT 1 FOR UPDATE`, params);
    if (!existing.rows[0]) return null;
    const current = existing.rows[0];
    const mediaType = normalizeSavedViewMediaType(req.body.media_type || current.media_type);
    const snapshot = normalizeSavedViewSnapshot(req.body.snapshot || current.snapshot, mediaType);
    if (hasInvalidSavedSearch(mediaType, snapshot)) return { invalidSearch: true };
    return client.query(`UPDATE saved_library_views SET name=$1, media_type=$2, snapshot=$3::jsonb, updated_at=CURRENT_TIMESTAMP
      WHERE id=$4 RETURNING *`, [req.body.name ? req.body.name.trim() : current.name, mediaType, JSON.stringify(snapshot), viewId]);
  });
  if (!result) return res.status(404).json({ error: 'Saved view not found' });
  if (result.invalidSearch) return res.status(400).json({ error: 'Saved searches must have between 2 and 160 characters' });
  const view = savedViewResponse(result.rows[0]);
  await logActivity(req, 'library.saved_view.update', 'saved_library_view', view.id, { name: view.name, media_type: view.media_type });
  res.json({ view });
}));

router.delete('/libraries/saved-views/:id', asyncHandler(async (req, res) => {
  const viewId = Number(req.params.id);
  if (!Number.isInteger(viewId) || viewId <= 0) return res.status(400).json({ error: 'Invalid saved view id' });
  const result = await withSavedViewTransaction(pool, resolveScopeContext(req), req.user.id, async client => {
    const params = [];
    const { where } = savedViewsWhere(params, req, { id: viewId });
    return client.query(`DELETE FROM saved_library_views ${where} RETURNING id, name, media_type`, params);
  });
  if (!result.rows[0]) return res.status(404).json({ error: 'Saved view not found' });
  await logActivity(req, 'library.saved_view.delete', 'saved_library_view', viewId, {
    name: result.rows[0].name, media_type: result.rows[0].media_type
  });
  res.status(204).send();
}));

router.patch('/libraries/:id', validate(libraryUpdateSchema), asyncHandler(async (req, res) => {
  const libraryId = Number(req.params.id);
  if (!Number.isFinite(libraryId) || libraryId <= 0) {
    return res.status(400).json({ error: 'Invalid library id' });
  }

  const allowedLibrary = await getAccessibleLibrary({
    userId: req.user.id,
    role: req.user.role,
    libraryId
  });
  if (!allowedLibrary) {
    return res.status(403).json({ error: 'Library access denied' });
  }

  const updates = [];
  const params = [];
  if (req.body.name !== undefined) {
    params.push(req.body.name.trim());
    updates.push(`name = $${params.length}`);
  }
  if (req.body.description !== undefined) {
    params.push(req.body.description || null);
    updates.push(`description = $${params.length}`);
  }
  if (updates.length === 0) {
    return res.status(400).json({ error: 'No library fields provided' });
  }

  params.push(libraryId);
  const result = await pool.query(
    `UPDATE libraries
     SET ${updates.join(', ')}
     WHERE id = $${params.length}
       AND archived_at IS NULL
     RETURNING id, name, description, space_id, created_by, created_at, updated_at`,
    params
  );
  if (result.rows.length === 0) {
    return res.status(404).json({ error: 'Library not found' });
  }

  await logActivity(req, 'library.update', 'library', libraryId, {
    previousName: allowedLibrary.name,
    nextName: result.rows[0].name
  });
  res.json(result.rows[0]);
}));

router.post('/libraries/select', requireSessionAuth, validate(librarySelectSchema), asyncHandler(async (req, res) => {
  const productEdition = getProductEdition();
  const libraryId = Number(req.body.library_id);
  if (['admin', 'support_admin'].includes(String(req.user.role || ''))) {
    const supportSpaceId = Number(req.user.supportSpaceId || 0) || null;
    if (!supportSpaceId) {
      return res.status(403).json({ error: 'Global admins may switch libraries only during an explicit support session' });
    }

    const client = await pool.connect();
    let committed = false;
    try {
      await client.query('BEGIN');

      const sessionResult = await client.query(
        `SELECT id
         FROM user_sessions
         WHERE id = $1
           AND support_space_id = $2
         FOR UPDATE`,
        [req.sessionId, supportSpaceId]
      );
      if (sessionResult.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Support session not active for library switching' });
      }

      const selected = await client.query(
        `SELECT id, name, description, space_id, created_by, created_at, updated_at
         FROM libraries
         WHERE id = $1
           AND space_id = $2
           AND archived_at IS NULL
         LIMIT 1`,
        [libraryId, supportSpaceId]
      );
      if (selected.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Library access denied' });
      }

      const library = selected.rows[0];

      await client.query(
        `UPDATE user_sessions
         SET support_library_id = $2
         WHERE id = $1`,
        [req.sessionId, library.id]
      );

      await client.query('COMMIT');
      committed = true;

      req.user.activeLibraryId = library.id;
      req.user.scopeSpaceId = supportSpaceId;
      req.user.activeSpaceId = supportSpaceId;
      req.user.supportLibraryId = library.id;

      await logActivity(req, 'auth.support_session.library.select', 'library', library.id, {
        supportSpaceId
      });

      return res.json(stripHomelabSpaceContext({
        active_library_id: library.id,
        active_space_id: supportSpaceId,
        library
      }, getProductEdition()));
    } catch (error) {
      if (!committed) {
        await client.query('ROLLBACK');
      }
      throw error;
    } finally {
      client.release();
    }
  }

  const selected = await getAccessibleLibrary({
    userId: req.user.id,
    role: req.user.role,
    libraryId
  });
  if (!selected) {
    return res.status(403).json({ error: 'Library access denied' });
  }

  await pool.query(
    `UPDATE users
     SET active_library_id = $2,
         active_space_id = $3
     WHERE id = $1`,
    [req.user.id, selected.id, resolvePersistedActiveSpaceId(selected.space_id || null, productEdition)]
  );
  req.user.scopeSpaceId = selected.space_id || null;
  req.user.activeLibraryId = selected.id;
  req.user.activeSpaceId = selected.space_id || null;

  await logActivity(req, 'library.select', 'library', selected.id, {
    libraryName: selected.name
  });

  res.json(stripHomelabSpaceContext({
    active_library_id: selected.id,
    active_space_id: selected.space_id || null,
    library: selected
  }, productEdition));
}));

router.post('/libraries/:id/transfer', validate(libraryTransferSchema), asyncHandler(async (req, res) => {
  const productEdition = getProductEdition();
  const libraryId = Number(req.params.id);
  if (!Number.isFinite(libraryId) || libraryId <= 0) {
    return res.status(400).json({ error: 'Invalid library id' });
  }

  const target = await getAccessibleLibrary({
    userId: req.user.id,
    role: req.user.role,
    libraryId
  });
  if (!target) {
    return res.status(403).json({ error: 'Library access denied' });
  }

  if (req.user.role !== 'admin' && Number(target.created_by || 0) !== Number(req.user.id)) {
    return res.status(403).json({ error: 'Only admins or owners can transfer ownership' });
  }

  const newOwnerUserId = Number(req.body.new_owner_user_id);
  const newOwnerResult = await pool.query(
    `SELECT users.id, users.email, users.name,
            EXISTS (
              SELECT 1
              FROM space_memberships sm
              WHERE sm.user_id = users.id
                AND sm.space_id = $2
            ) AS has_space_membership
     FROM users
     WHERE users.id = $1
     LIMIT 1`,
    [newOwnerUserId, target.space_id || null]
  );
  if (newOwnerResult.rows.length === 0) {
    return res.status(404).json({ error: 'Target owner user not found' });
  }
  if (!newOwnerResult.rows[0].has_space_membership) {
    return res.status(409).json({ error: 'Target owner must already belong to the library space' });
  }

  await pool.query(
    `UPDATE libraries
     SET created_by = $2
     WHERE id = $1`,
    [libraryId, newOwnerUserId]
  );
  if (Number(target.created_by || 0) && Number(target.created_by || 0) !== newOwnerUserId) {
    const previousOwnerUserId = Number(target.created_by || 0);
    await pool.query(
      `DELETE FROM library_memberships
       WHERE user_id = $1
         AND library_id = $2`,
      [previousOwnerUserId, libraryId]
    );
    await repairUserStateAfterLibraryAccessLoss(pool, {
      userId: previousOwnerUserId,
      removedLibraryIds: [libraryId],
      productEdition,
      fallbackToDefaultScope: true
    });
  }
  await pool.query(
    `INSERT INTO library_memberships (user_id, library_id, role)
     VALUES ($1, $2, 'owner')
     ON CONFLICT (user_id, library_id)
     DO UPDATE SET role = 'owner'`,
    [newOwnerUserId, libraryId]
  );

  await logActivity(req, 'library.transfer', 'library', libraryId, {
    previousOwnerUserId: target.created_by || null,
    nextOwnerUserId: newOwnerUserId
  });

  res.json({
    id: libraryId,
    name: target.name,
    new_owner_user_id: newOwnerUserId,
    new_owner_email: newOwnerResult.rows[0].email,
    new_owner_name: newOwnerResult.rows[0].name || null
  });
}));

router.post('/libraries/:id/archive', validate(libraryArchiveSchema), asyncHandler(async (req, res) => {
  const productEdition = getProductEdition();
  const libraryId = Number(req.params.id);
  if (!Number.isFinite(libraryId) || libraryId <= 0) {
    return res.status(400).json({ error: 'Invalid library id' });
  }
  const target = await getAccessibleLibrary({
    userId: req.user.id,
    role: req.user.role,
    libraryId
  });
  if (!target) {
    return res.status(403).json({ error: 'Library access denied' });
  }

  if (String(req.body.confirm_name || '').trim() !== String(target.name || '').trim()) {
    return res.status(400).json({ error: 'Library name confirmation does not match' });
  }

  if (req.user.role !== 'admin' && Number(target.created_by || 0) !== Number(req.user.id)) {
    return res.status(403).json({ error: 'Only admins or owners can archive libraries' });
  }

  const itemCountResult = await pool.query(
    `SELECT COUNT(*)::int AS count
     FROM media
     WHERE library_id = $1`,
    [libraryId]
  );
  const itemCount = Number(itemCountResult.rows[0]?.count || 0);
  if (itemCount > 0) {
    return res.status(400).json({
      error: 'Cannot archive a non-empty library',
      detail: 'Move or delete media items first',
      item_count: itemCount
    });
  }

  await pool.query(
    `UPDATE libraries
     SET archived_at = NOW()
     WHERE id = $1`,
    [libraryId]
  );

  const usersWithActive = await pool.query(
    `SELECT id
     FROM users
     WHERE active_library_id = $1`,
    [libraryId]
  );
  for (const row of usersWithActive.rows) {
    await repairUserStateAfterLibraryAccessLoss(pool, {
      userId: row.id,
      removedLibraryIds: [libraryId],
      productEdition
    });
  }

  await logActivity(req, 'library.archive', 'library', libraryId, {
    name: target.name
  });
  res.json({ message: 'Library archived' });
}));

router.post('/libraries/:id/unarchive', asyncHandler(async (req, res) => {
  const libraryId = Number(req.params.id);
  if (!Number.isFinite(libraryId) || libraryId <= 0) {
    return res.status(400).json({ error: 'Invalid library id' });
  }
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can unarchive libraries' });
  }
  const existing = await pool.query(
    `SELECT id, name
     FROM libraries
     WHERE id = $1
     LIMIT 1`,
    [libraryId]
  );
  if (existing.rows.length === 0) {
    return res.status(404).json({ error: 'Library not found' });
  }
  await pool.query(
    `UPDATE libraries
     SET archived_at = NULL
     WHERE id = $1`,
    [libraryId]
  );
  await logActivity(req, 'library.unarchive', 'library', libraryId, {
    name: existing.rows[0].name
  });
  res.json({ message: 'Library unarchived' });
}));

router.delete('/libraries/:id', validate(libraryDeleteSchema), asyncHandler(async (req, res) => {
  const productEdition = getProductEdition();
  const libraryId = Number(req.params.id);
  if (!Number.isFinite(libraryId) || libraryId <= 0) {
    return res.status(400).json({ error: 'Invalid library id' });
  }

  const target = await getAccessibleLibrary({
    userId: req.user.id,
    role: req.user.role,
    libraryId
  });
  if (!target) {
    return res.status(403).json({ error: 'Library access denied' });
  }

  if (String(req.body.confirm_name || '').trim() !== String(target.name || '').trim()) {
    return res.status(400).json({ error: 'Library name confirmation does not match' });
  }

  if (req.user.role !== 'admin' && Number(target.created_by || 0) !== Number(req.user.id)) {
    return res.status(403).json({ error: 'Only the creator can delete this library' });
  }

  const itemCountResult = await pool.query(
    `SELECT COUNT(*)::int AS count
     FROM media
     WHERE library_id = $1`,
    [libraryId]
  );
  const itemCount = Number(itemCountResult.rows[0]?.count || 0);
  if (itemCount > 0) {
    return res.status(400).json({
      error: 'Cannot delete a non-empty library',
      detail: 'Move or delete media items first',
      item_count: itemCount
    });
  }

  const usersWithActive = await pool.query(
    `SELECT id
     FROM users
     WHERE active_library_id = $1`,
    [libraryId]
  );

  await pool.query('DELETE FROM library_memberships WHERE library_id = $1', [libraryId]);
  await pool.query(
    `UPDATE libraries
     SET archived_at = NOW()
     WHERE id = $1`,
    [libraryId]
  );

  for (const row of usersWithActive.rows) {
    await repairUserStateAfterLibraryAccessLoss(pool, {
      userId: row.id,
      removedLibraryIds: [libraryId],
      productEdition,
      fallbackToDefaultScope: true
    });
  }

  await logActivity(req, 'library.delete', 'library', libraryId, {
    name: target.name,
    ownerUserId: target.created_by || null
  });
  res.json({ message: 'Library deleted' });
}));

module.exports = router;
