'use strict';

const { PERMISSIONS, hasPermission } = require('../services/authorizationPolicy');
const { logActivity } = require('../services/audit');

const WORKSPACE_PERMISSION_DENIED = 'Workspace permission denied';

function createRequireWorkspacePermission({ pool, permission }) {
  if (!pool || typeof pool.query !== 'function') throw new Error('Workspace permission middleware requires a database pool');
  if (!Object.values(PERMISSIONS).includes(permission)) throw new Error(`Unknown workspace permission: ${permission}`);

  return async function requireWorkspacePermission(req, res, next) {
    try {
      const userId = Number(req.user?.id || 0) || null;
      const spaceId = Number(req.scopeContext?.spaceId || 0) || null;
      let membershipRole = null;

      if (userId && spaceId) {
        const membership = await pool.query(
          `SELECT role
             FROM space_memberships
            WHERE space_id = $1
              AND user_id = $2
              AND suspended_at IS NULL
            LIMIT 1`,
          [spaceId, userId]
        );
        membershipRole = membership.rows[0]?.role || null;
      }

      if (hasPermission({
        userRole: req.user?.role || null,
        membershipRole,
        permission
      })) {
        req.workspaceAuthorization = {
          permission,
          membershipRole
        };
        return next();
      }

      await logActivity(req, 'workspace.permission.denied', 'space', spaceId, {
        permission,
        membershipRole,
        method: req.method,
        path: req.originalUrl?.split('?')[0] || req.path || null
      });
      return res.status(403).json({
        error: WORKSPACE_PERMISSION_DENIED,
        reason: 'workspace_permission_required',
        permission
      });
    } catch (error) {
      next(error);
    }
  };
}

function createRequireWorkspaceContentManageForMutation({ pool, readOnlyPostPatterns = [] }) {
  const requireContentManage = createRequireWorkspacePermission({
    pool,
    permission: PERMISSIONS.WORKSPACE_CONTENT_MANAGE
  });

  return function requireWorkspaceContentManageForMutation(req, res, next) {
    const method = String(req.method || '').toUpperCase();
    if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return next();
    if (
      method === 'POST'
      && readOnlyPostPatterns.some((pattern) => pattern instanceof RegExp && pattern.test(req.path))
    ) {
      return next();
    }
    return requireContentManage(req, res, next);
  };
}

module.exports = {
  WORKSPACE_PERMISSION_DENIED,
  createRequireWorkspaceContentManageForMutation,
  createRequireWorkspacePermission
};
