'use strict';

const express = require('express');
const { createMcpHandler } = require('@modelcontextprotocol/server');
const { toNodeHandler } = require('@modelcontextprotocol/node');
const { authenticateToken } = require('../middleware/auth');
const { enforceScopeAccess } = require('../middleware/scopeAccess');
const { asyncHandler } = require('../middleware/errors');
const { getRequestOrigin } = require('../services/requestOrigin');
const { createCollectzMcpServer } = require('../services/mcpServer');

const router = express.Router();

function protectedResourceMetadataUrl(req) {
  return `${getRequestOrigin(req)}/.well-known/oauth-protected-resource/api/mcp`;
}

function allowedHostnames() {
  const values = [
    process.env.APP_PUBLIC_URL,
    process.env.PUBLIC_APP_ORIGIN,
    process.env.PUBLIC_BASE_URL,
    ...(String(process.env.ALLOWED_ORIGINS || '').split(','))
  ];
  const hosts = new Set(['localhost', '127.0.0.1', '[::1]']);
  if (process.env.NODE_ENV !== 'production') {
    hosts.add('backend');
    hosts.add('frontend');
  }
  for (const value of values) {
    try {
      if (String(value || '').trim()) hosts.add(new URL(String(value).trim()).hostname);
    } catch (_) {
      // Invalid optional deployment origins are ignored here and remain visible to startup/config checks.
    }
  }
  return hosts;
}

function validateMcpHostAndOrigin(req, res, next) {
  const hosts = allowedHostnames();
  const forwardedHost = String(req.get('host') || '').split(',')[0].trim();
  let hostname = '';
  try {
    hostname = new URL(`http://${forwardedHost}`).hostname;
  } catch (_) {
    return res.status(403).json({ error: 'MCP request host is not allowed' });
  }
  if (!hosts.has(hostname)) {
    return res.status(403).json({ error: 'MCP request host is not allowed' });
  }

  const origin = String(req.get('origin') || '').trim();
  if (origin) {
    let originHostname = '';
    try {
      originHostname = new URL(origin).hostname;
    } catch (_) {
      return res.status(403).json({ error: 'MCP request origin is not allowed' });
    }
    if (!hosts.has(originHostname)) {
      return res.status(403).json({ error: 'MCP request origin is not allowed' });
    }
  }
  return next();
}

function attachMcpBearerChallenge(req, res, next) {
  const originalWriteHead = res.writeHead;
  res.writeHead = function writeHeadWithMcpChallenge(statusCode, ...args) {
    if ((Number(statusCode) === 401 || Number(statusCode) === 403) && !res.getHeader('WWW-Authenticate')) {
      const error = Number(statusCode) === 403 ? 'insufficient_scope' : 'invalid_token';
      res.setHeader(
        'WWW-Authenticate',
        `Bearer error="${error}", resource_metadata="${protectedResourceMetadataUrl(req)}"`
      );
    }
    return originalWriteHead.call(this, statusCode, ...args);
  };
  next();
}

function requireMcpCredential(req, res, next) {
  if (!['pat', 'service_account'].includes(req.authContext?.type)) {
    return res.status(403).json({ error: 'MCP requires a personal access token or service account key' });
  }
  const spaceId = Number(req.scopeContext?.spaceId);
  const libraryId = Number(req.scopeContext?.libraryId);
  if (!Number.isInteger(spaceId) || spaceId <= 0 || !Number.isInteger(libraryId) || libraryId <= 0) {
    return res.status(403).json({ error: 'MCP requires an exact active workspace and library' });
  }
  return next();
}

const mcpHandler = createMcpHandler(({ authInfo }) => createCollectzMcpServer(authInfo), {
  responseMode: 'json',
  onerror(error) {
    console.error(`CollectZ MCP protocol error: ${String(error?.message || error).replace(/[\r\n\t]+/g, ' ').slice(0, 300)}`);
  }
});
const nodeMcpHandler = toNodeHandler(mcpHandler, {
  maxRequestBodySize: 64 * 1024,
  onerror(error) {
    console.error(`CollectZ MCP transport error: ${String(error?.message || error).replace(/[\r\n\t]+/g, ' ').slice(0, 300)}`);
  }
});

router.get('/.well-known/oauth-protected-resource/api/mcp', validateMcpHostAndOrigin, (req, res) => {
  const resource = `${getRequestOrigin(req)}/api/mcp`;
  res.json({
    resource,
    scopes_supported: ['mcp:read', 'mcp:propose'],
    bearer_methods_supported: ['header'],
    resource_name: 'CollectZ MCP server'
  });
});

router.post(
  '/api/mcp',
  attachMcpBearerChallenge,
  validateMcpHostAndOrigin,
  authenticateToken,
  enforceScopeAccess(),
  requireMcpCredential,
  asyncHandler(async (req, res) => {
    const authId = req.authContext.type === 'pat'
      ? req.authContext.tokenId
      : req.authContext.keyId;
    req.auth = {
      token: '[redacted]',
      clientId: `collectz:${req.authContext.type}:${authId}`,
      scopes: ['mcp:read', ...(req.authContext.scopes?.includes('mcp:propose') ? ['mcp:propose'] : [])],
      extra: {
        principal: {
          actorId: Number(req.user.id),
          role: req.user.role,
          spaceId: Number(req.scopeContext.spaceId),
          libraryId: Number(req.scopeContext.libraryId),
          authType: req.authContext.type
        },
        requestId: req.requestId || null,
        ip: req.ip || null
      }
    };
    await nodeMcpHandler(req, res, req.body);
  })
);

module.exports = router;
