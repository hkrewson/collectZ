'use strict';

const { McpServer } = require('@modelcontextprotocol/server');
const z = require('zod/v4');
const appMeta = require('../app-meta.json');
const { logActivity } = require('./audit');
const { recordMcpToolCall } = require('./metrics');
const mcpReadTools = require('./mcpReadTools');
const { PROPOSABLE_FIELDS, submitMetadataProposal } = require('./mcpMetadataProposals');

const MCP_CONTRACT_VERSION = 'collectz.mcp.read.v1';
const READ_ONLY_ANNOTATIONS = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
});
const TOOL_OUTPUT_SCHEMA = z.looseObject({
  contract_version: z.literal(MCP_CONTRACT_VERSION),
  ok: z.boolean()
});

function principalFromAuthInfo(authInfo = {}) {
  const principal = authInfo?.extra?.principal;
  if (!principal || typeof principal !== 'object') {
    const error = new Error('Authenticated MCP principal is unavailable.');
    error.code = 'MCP_AUTH_CONTEXT_MISSING';
    throw error;
  }
  return principal;
}

function safeToolError(error) {
  const knownCodes = new Set([
    'MCP_AUTH_CONTEXT_MISSING',
    'MCP_SCOPE_UNAVAILABLE',
    'MCP_ITEM_NOT_FOUND',
    'INVALID_MCP_ARGUMENT',
    'MCP_PROPOSAL_KEY_CONFLICT',
    'MCP_PROPOSAL_STALE',
    'MCP_PROPOSAL_FIELD_UNAVAILABLE'
  ]);
  const code = knownCodes.has(error?.code) ? error.code : 'MCP_TOOL_FAILED';
  return {
    code,
    message: code === 'MCP_TOOL_FAILED'
      ? 'The CollectZ request could not be completed.'
      : String(error?.message || 'The CollectZ request could not be completed.')
  };
}

function toolResult(payload, text) {
  const structuredContent = {
    contract_version: MCP_CONTRACT_VERSION,
    ok: true,
    ...payload
  };
  return {
    content: [{ type: 'text', text: text || JSON.stringify(structuredContent) }],
    structuredContent
  };
}

function errorResult(error) {
  const safe = safeToolError(error);
  const structuredContent = {
    contract_version: MCP_CONTRACT_VERSION,
    ok: false,
    error: safe
  };
  return {
    isError: true,
    content: [{ type: 'text', text: `${safe.code}: ${safe.message}` }],
    structuredContent
  };
}

function auditRequestFromAuthInfo(authInfo, principal) {
  return {
    user: { id: Number(principal.actorId) || null },
    requestId: String(authInfo?.extra?.requestId || '').slice(0, 120) || null,
    ip: authInfo?.extra?.ip || null,
    headers: {}
  };
}

function registerTool(server, authInfo, name, config, handler, { proposal = false } = {}) {
  const auditAction = proposal ? 'mcp.tool.propose' : 'mcp.tool.read';
  server.registerTool(name, {
    ...config,
    outputSchema: config.outputSchema || TOOL_OUTPUT_SCHEMA,
    annotations: proposal ? { ...READ_ONLY_ANNOTATIONS, readOnlyHint: false } : READ_ONLY_ANNOTATIONS
  }, async (args) => {
    const startedAt = Date.now();
    let principal;
    try {
      principal = principalFromAuthInfo(authInfo);
      const payload = await handler(principal, args || {});
      const durationMs = Date.now() - startedAt;
      recordMcpToolCall(name, 'success', durationMs);
      await logActivity(auditRequestFromAuthInfo(authInfo, principal), auditAction, 'mcp_tool', null, {
        tool: name,
        outcome: 'success',
        durationMs,
        ...(proposal ? { proposalId: payload.proposal_id, replayed: payload.replayed } : {}),
        requestId: authInfo?.extra?.requestId || null
      });
      return toolResult(payload);
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      recordMcpToolCall(name, 'failure', durationMs);
      if (principal) {
        await logActivity(auditRequestFromAuthInfo(authInfo, principal), auditAction, 'mcp_tool', null, {
          tool: name,
          outcome: 'failure',
          errorCode: safeToolError(error).code,
          durationMs,
          requestId: authInfo?.extra?.requestId || null
        });
      }
      return errorResult(error);
    }
  });
}

function createCollectzMcpServer(authInfo) {
  const canPropose = authInfo?.scopes?.includes('mcp:propose') === true;
  const server = new McpServer({
    name: 'collectz',
    version: appMeta.backend || appMeta.version || 'unknown'
  }, {
    capabilities: { tools: {} }
  });

  registerTool(server, authInfo, 'collectz_get_context', {
    title: 'Get CollectZ context',
    description: 'Describe the authenticated CollectZ MCP capabilities and exact active workspace and library.',
    inputSchema: z.object({})
  }, async (principal) => ({
    server: {
      name: 'collectz',
      version: appMeta.backend || appMeta.version || 'unknown',
      contract_version: MCP_CONTRACT_VERSION,
      access: canPropose ? 'read_and_propose' : 'read_only'
    },
    credential: {
      type: principal.authType,
      scopes: canPropose ? ['mcp:read', 'mcp:propose'] : ['mcp:read']
    },
    scope: {
      workspace_id: Number(principal.spaceId || 0) || null,
      library_id: Number(principal.libraryId || 0) || null
    }
  }));

  registerTool(server, authInfo, 'collectz_list_libraries', {
    title: 'List authorized CollectZ libraries',
    description: 'List libraries the credential owner can access and identify the exact active library used by collection tools. Returns counts only; it never changes the active library.',
    inputSchema: z.object({})
  }, (principal) => mcpReadTools.listLibraries(principal));

  registerTool(server, authInfo, 'collectz_search_items', {
    title: 'Search the active CollectZ library',
    description: 'Search only the credential owner\'s active CollectZ library by title, canonical id, numeric media id, UPC/ISBN, or reviewed provider identifier. Results are capped at 50.',
    inputSchema: z.object({
      query: z.string().trim().min(1).max(200).describe('Title, canonical UUID, numeric media id, UPC/ISBN, or provider identifier such as bookorbit:1264.'),
      media_type: z.enum(['movie', 'tv_series', 'tv_episode', 'book', 'comic_book', 'audio', 'game']).optional()
        .describe('Optional exact CollectZ media type filter.'),
      limit: z.number().int().min(1).max(50).default(20).describe('Maximum results, from 1 through 50.')
    })
  }, (principal, args) => mcpReadTools.searchItems(principal, args));

  registerTool(server, authInfo, 'collectz_get_item', {
    title: 'Read one CollectZ item',
    description: 'Read one exact item from the credential owner\'s active library, including canonical/work identifiers, reviewed editions, owned copies, provider identities, and bounded provenance summaries. Raw provider payloads and credentials are excluded.',
    inputSchema: z.object({
      id: z.string().trim().min(1).max(64).describe('Canonical UUID returned as canonical_id, or the numeric media_id returned by search.')
    })
  }, async (principal, args) => {
    const result = await mcpReadTools.getItem(principal, args);
    if (!result) {
      const error = new Error('No item with that id exists in the active library.');
      error.code = 'MCP_ITEM_NOT_FOUND';
      throw error;
    }
    return result;
  });

  registerTool(server, authInfo, 'collectz_list_metadata_observations', {
    title: 'List normalized metadata observations',
    description: 'List bounded normalized provider observations and current canonical differences for one exact item in the active library. Raw provider payloads, credentials, endpoints, and provider-connection ids are excluded.',
    inputSchema: z.object({
      id: z.string().trim().min(1).max(64).describe('Canonical UUID or numeric media id returned by search.'),
      page: z.number().int().min(1).default(1).describe('One-based observation page.'),
      limit: z.number().int().min(1).max(25).default(20).describe('Maximum observations, from 1 through 25.')
    })
  }, async (principal, args) => {
    const result = await mcpReadTools.listMetadataObservations(principal, args);
    if (!result) {
      const error = new Error('No item with that id exists in the active library.');
      error.code = 'MCP_ITEM_NOT_FOUND';
      throw error;
    }
    return result;
  });

  registerTool(server, authInfo, 'collectz_plan_metadata_update', {
    title: 'Plan a reviewed metadata update',
    description: 'Recompute CollectZ\'s current reviewed-observation plan for one exact item and observation. This is read-only: it cannot submit a review decision or apply metadata.',
    inputSchema: z.object({
      id: z.string().trim().min(1).max(64).describe('Canonical UUID or numeric media id returned by search.'),
      observation_id: z.string().uuid().describe('Observation UUID returned by collectz_list_metadata_observations.')
    })
  }, async (principal, args) => {
    const result = await mcpReadTools.planMetadataUpdate(principal, args);
    if (!result) {
      const error = new Error('The item or observation does not exist in the active library.');
      error.code = 'MCP_ITEM_NOT_FOUND';
      throw error;
    }
    return result;
  });

  if (canPropose) {
    registerTool(server, authInfo, 'collectz_submit_metadata_proposal', {
      title: 'Submit a BookOrbit book or comic metadata proposal',
      description: 'Send one observed field change on a BookOrbit-linked book or comic to CollectZ for human review. Start with collectz_plan_metadata_update. The tool creates a proposal receipt and cannot approve or apply metadata.',
      inputSchema: z.strictObject({
        id: z.string().trim().min(1).max(64).describe('Canonical UUID or numeric media id returned by search.'),
        observation_id: z.string().uuid(),
        proposal_fingerprint: z.string().regex(/^[a-f0-9]{64}$/).describe('Copy proposal_fingerprint from the current metadata plan.'),
        field_path: z.enum(PROPOSABLE_FIELDS),
        rationale: z.string().trim().min(1).max(500).describe('Explain why the observed value should be reviewed. Omit credentials and private links.'),
        idempotency_key: z.string().uuid().describe('Reuse the same UUID when retrying this submission.')
      })
    }, submitMetadataProposal, { proposal: true });
  }
  return server;
}

module.exports = {
  MCP_CONTRACT_VERSION,
  READ_ONLY_ANNOTATIONS,
  createCollectzMcpServer,
  safeToolError
};
