const express = require('express');
const axios = require('axios');
const multer = require('multer');
const pool = require('../db/pool');
const { asyncHandler } = require('../middleware/errors');
const { authenticateToken, requireRole, requireSessionAuth, requireRecentReauthentication } = require('../middleware/auth');
const { isHomelabEdition } = require('../config/productEdition');
const {
  loadAdminIntegrationConfig,
  normalizeIntegrationRecord,
  loadGeneralSettings,
  normalizePlexReconciliationSyncSettings,
  normalizePlexReadbackRefreshSettings,
  normalizePlexWritebackSettings
} = require('../services/integrations');
const { credentialWriteIntent, resolveStoredCredential } = require('../services/credentialInput');
const { encryptSecret, maskSecret, appIntegrationSecretContext } = require('../services/crypto');
const { buildObservabilityRuntimeDiagnostics } = require('../services/observabilityRuntime');
const {
  resolveExportConfig,
  invalidateStoredExportConfigCache,
  LOG_EXPORT_BACKENDS,
  LOG_EXPORT_SETTINGS_READ_ONLY
} = require('../services/logExport');
const {
  DEFAULT_PRICECHARTING_API_URL,
  DEFAULT_EBAY_BROWSE_API_URL,
  DEFAULT_EBAY_MARKETPLACE_ID,
  MIN_PRICECHARTING_INTERVAL_MS,
  normalizePositiveInteger
} = require('../services/valuations');
const { resolveBarcodePreset } = require('../services/barcode');
const { resolveTmdbPreset, searchTmdbMovie } = require('../services/tmdb');
const { resolvePlexPreset, fetchPlexSections, fetchPlexMediaProviders, fetchPlexNowPlayingSessions, fetchPlexImageAsset, normalizePlexWebhookEvent } = require('../services/plex');
const { resolveBooksPreset, searchBooksByTitle } = require('../services/books');
const { resolveAudioPreset, searchAudioByTitle } = require('../services/audio');
const { resolveGamesPreset, searchGamesByTitle } = require('../services/games');
const { resolveComicsPreset, searchComicsByTitle, fetchMetronCollectionIssues } = require('../services/comics');
const { normalizeKavitaBaseUrl, testKavitaConnection } = require('../services/kavita');
const { logActivity, logError } = require('../services/audit');
const { DECRYPT_REMEDIATION } = require('../services/integrationResponse');
const { resolveScopeContext } = require('../db/scopeContext');
const { createAuthorizedPlexWebhookRequestStore } = require('../services/durableJobs');
const {
  generatePlexWebhookReceiverToken,
  hashPlexWebhookReceiverToken,
  buildPlexWebhookReceiverPath,
  buildPlexWebhookReceiverUrl,
  shapePlexWebhookReceiverStatus,
  validatePlexWebhookReceiverSetup,
  loadConfigForPlexWebhookReceiverToken,
  recordPlexWebhookDelivery
} = require('../services/plexWebhookReceiver');
const {
  normalizeNowPlayingDisplayPreferences,
  generateNowPlayingDisplayToken,
  hashNowPlayingDisplayToken,
  shapeNowPlayingDisplayTokenStatus,
  loadConfigForNowPlayingDisplayToken
} = require('../services/plexNowPlayingDisplay');

const sharedRouter = express.Router();
const HOMELAB_EDITION = isHomelabEdition();
const plexWebhookRequestStore = createAuthorizedPlexWebhookRequestStore({ pool });
const plexWebhookMultipartUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fieldSize: 512 * 1024,
    fileSize: 5 * 1024 * 1024,
    fields: 8,
    files: 1,
    parts: 10
  }
}).fields([
  { name: 'payload', maxCount: 1 },
  { name: 'thumb', maxCount: 1 }
]);

function filterNowPlayingSessionsForPreferences(sessions, preferences) {
  const values = Array.isArray(sessions) ? sessions : [];
  if (preferences.showPausedSessions) return values;
  return values.filter((session) => String(session?.player?.state || '').toLowerCase() !== 'paused');
}

function buildNowPlayingImagePath(key, { display = false } = {}) {
  const value = String(key || '').trim();
  if (!value) return null;
  const basePath = display ? '/api/plex/now-playing-display-image' : '/api/plex/now-playing-image';
  return `${basePath}?key=${encodeURIComponent(value)}`;
}

function shapeNowPlayingViewerSession(session, options = {}) {
  const posterKey = session?.thumbKey || session?.artKey || null;
  const backdropKey = session?.artKey || session?.thumbKey || null;
  return {
    sessionKey: session?.sessionKey || null,
    ratingKey: session?.ratingKey || null,
    title: session?.title || 'Unknown title',
    type: session?.type || null,
    grandparentTitle: session?.grandparentTitle || null,
    parentTitle: session?.parentTitle || null,
    year: session?.year || null,
    durationMs: session?.durationMs || null,
    viewOffsetMs: session?.viewOffsetMs || null,
    progressPercent: session?.progressPercent ?? null,
    player: session?.player || null,
    user: session?.user || null,
    hasQueueItem: Boolean(session?.hasQueueItem),
    posterImagePath: buildNowPlayingImagePath(posterKey, options),
    backdropImagePath: buildNowPlayingImagePath(backdropKey, options)
  };
}

function shapePlexWebhookImportJob(job = null, { existing = false } = {}) {
  if (!job) return null;
  return {
    id: job.id,
    status: job.status,
    existing: Boolean(existing),
    jobType: job.job_type,
    provider: job.provider,
    ratingKey: job.scope?.ratingKey || null,
    metadataReadbackPath: job.scope?.metadataReadbackPath || null,
    processingMode: job.scope?.processingMode || null,
    createdAt: job.created_at || null
  };
}

function parsePlexWebhookMultipart(req, res, next) {
  plexWebhookMultipartUpload(req, res, async (error) => {
    if (!error) return next();
    await recordPlexWebhookDelivery(req.plexWebhookConfig, {
      status: 'rejected',
      detail: error.message || 'Plex webhook multipart payload could not be parsed',
      contentType: req.get('content-type') || null
    }).catch(() => {});
    return res.status(400).json({ ok: false, error: 'Plex webhook multipart payload could not be parsed' });
  });
}

async function enqueuePlexWebhookEvent(normalizedEvent, config = null) {
  if (!normalizedEvent || !normalizedEvent.supported || !normalizedEvent.ratingKey) {
    return { queued: false, reason: 'not_actionable', job: null };
  }

  const isImport = normalizedEvent.action === 'sync_new_title_hint';
  const jobType = isImport ? 'plex_webhook_import_hint' : 'plex_webhook_state_hint';
  const processingMode = isImport ? 'queued_import_hint' : 'queued_state_refresh_hint';
  const spaceId = Number(config?.spaceId || 0) || null;
  let libraryId = null;
  if (spaceId) {
    const library = await pool.query(
      `SELECT id
         FROM libraries
        WHERE space_id = $1
          AND archived_at IS NULL
        ORDER BY id ASC
        LIMIT 1`,
      [spaceId]
    );
    libraryId = Number(library.rows[0]?.id || 0) || null;
  }
  if (!spaceId || !libraryId) {
    return { queued: false, reason: 'workspace_scope_required', job: null };
  }

  const scope = {
    trigger: 'plex_webhook',
    event: normalizedEvent.event,
    action: normalizedEvent.action,
    ratingKey: normalizedEvent.ratingKey,
    metadataReadbackPath: normalizedEvent.metadataReadbackPath,
    metadataTitle: normalizedEvent.metadata?.title || null,
    metadataType: normalizedEvent.metadata?.type || null,
    librarySectionId: normalizedEvent.metadata?.librarySectionId || null,
    spaceId,
    libraryId,
    processingMode,
    importMode: isImport ? 'single_rating_key' : 'single_rating_key_state_refresh'
  };
  const progress = {
    total: 1,
    processed: 0,
    created: 0,
    updated: 0,
    skipped: 0,
    errorCount: 0
  };
  const summary = {
    queuedFromWebhook: true,
    event: normalizedEvent.event,
    action: normalizedEvent.action,
    ratingKey: normalizedEvent.ratingKey,
    metadataReadbackPath: normalizedEvent.metadataReadbackPath,
    targetScope: { spaceId, libraryId },
    processingMode,
    processor: 'active_webhook_event_processor'
  };
  const result = await plexWebhookRequestStore.enqueue({
    jobType,
    spaceId,
    libraryId,
    scope,
    progress,
    summary
  });
  return { queued: true, existing: result.existing, job: result.job };
}

async function buildSharedIntegrationPayload(config, req = null) {
  return {
    barcodePreset: config?.barcodePreset || 'upcitemdb',
    barcodeProvider: config?.barcodeProvider || resolveBarcodePreset(config).provider,
    barcodeApiUrl: config?.barcodeApiUrl || '',
    barcodeApiKeySet: Boolean(config?.barcodeApiKey),
    barcodeApiKeyMasked: maskSecret(config?.barcodeApiKey || ''),
    tmdbPreset: config?.tmdbPreset || 'tmdb',
    tmdbProvider: config?.tmdbProvider || resolveTmdbPreset(config).provider,
    tmdbApiUrl: config?.tmdbApiUrl || '',
    tmdbApiKeySet: Boolean(config?.tmdbApiKey),
    tmdbApiKeyMasked: maskSecret(config?.tmdbApiKey || ''),
    plexPreset: config?.plexPreset || 'plex',
    plexProvider: config?.plexProvider || resolvePlexPreset(config).provider,
    plexApiUrl: config?.plexApiUrl || '',
    plexLibrarySections: Array.isArray(config?.plexLibrarySections) ? config.plexLibrarySections : [],
    plexApiKeySet: Boolean(config?.plexApiKey),
    plexApiKeyMasked: maskSecret(config?.plexApiKey || ''),
    plexReconciliationSyncSettings: normalizePlexReconciliationSyncSettings(config?.plexReconciliationSyncSettings),
    plexReadbackRefreshSettings: normalizePlexReadbackRefreshSettings(config?.plexReadbackRefreshSettings),
    plexWritebackSettings: normalizePlexWritebackSettings(config?.plexWritebackSettings),
    plexNowPlayingDisplayToken: shapeNowPlayingDisplayTokenStatus(config),
    plexNowPlayingDisplayPreferences: normalizeNowPlayingDisplayPreferences(config?.plexNowPlayingDisplayPreferences),
    plexWebhookReceiver: shapePlexWebhookReceiverStatus(config, req),
    booksPreset: config?.booksPreset || 'googlebooks',
    booksProvider: config?.booksProvider || resolveBooksPreset(config).provider,
    booksApiUrl: config?.booksApiUrl || '',
    booksApiKeySet: Boolean(config?.booksApiKey),
    booksApiKeyMasked: maskSecret(config?.booksApiKey || ''),
    audioPreset: config?.audioPreset || 'discogs',
    audioProvider: config?.audioProvider || resolveAudioPreset(config).provider,
    audioApiUrl: config?.audioApiUrl || '',
    audioApiKeySet: Boolean(config?.audioApiKey),
    audioApiKeyMasked: maskSecret(config?.audioApiKey || ''),
    gamesPreset: config?.gamesPreset || 'igdb',
    gamesProvider: config?.gamesProvider || resolveGamesPreset(config).provider,
    gamesApiUrl: config?.gamesApiUrl || '',
    gamesClientIdSet: Boolean(config?.gamesClientId),
    gamesApiKeySet: Boolean(config?.gamesApiKey),
    gamesApiKeyMasked: maskSecret(config?.gamesApiKey || ''),
    gamesClientSecretSet: Boolean(config?.gamesClientSecret),
    gamesClientSecretMasked: maskSecret(config?.gamesClientSecret || ''),
    comicsPreset: config?.comicsPreset || 'metron',
    comicsProvider: config?.comicsProvider || resolveComicsPreset(config).provider,
    comicsApiUrl: config?.comicsApiUrl || '',
    comicsUsernameSet: Boolean(config?.comicsUsername),
    comicsApiKeySet: Boolean(config?.comicsApiKey),
    comicsApiKeyMasked: maskSecret(config?.comicsApiKey || ''),
    cwaOpdsUrl: config?.cwaOpdsUrl || '',
    cwaUsernameSet: Boolean(config?.cwaUsername),
    cwaPasswordSet: Boolean(config?.cwaPassword),
    cwaPasswordMasked: maskSecret(config?.cwaPassword || ''),
    kavitaBaseUrl: config?.kavitaBaseUrl || '',
    kavitaApiKeySet: Boolean(config?.kavitaApiKey),
    kavitaApiKeyMasked: maskSecret(config?.kavitaApiKey || ''),
    kavitaTimeoutMs: config?.kavitaTimeoutMs || 20000,
    decryptHealth: {
      hasWarnings: Array.isArray(config?.decryptWarnings) && config.decryptWarnings.length > 0,
      warnings: Array.isArray(config?.decryptWarnings) ? config.decryptWarnings : [],
      remediation: DECRYPT_REMEDIATION
    }
  };
}

async function buildPlatformIntegrationPayload(config, req = null) {
  const resolvedExportConfig = await resolveExportConfig({ forceRefresh: true });
  return {
    ...(await buildSharedIntegrationPayload(config, req)),
    valuationProviders: {
      pricecharting: {
        enabled: Boolean(config?.priceChartingEnabled),
        apiUrl: config?.priceChartingApiUrl || DEFAULT_PRICECHARTING_API_URL,
        apiKeySet: Boolean(config?.priceChartingApiKey),
        apiKeyMasked: maskSecret(config?.priceChartingApiKey || ''),
        rateLimitMs: Math.max(
          MIN_PRICECHARTING_INTERVAL_MS,
          normalizePositiveInteger(config?.priceChartingRateLimitMs, MIN_PRICECHARTING_INTERVAL_MS)
        ),
        queueMode: 'serialized',
        concurrency: 1,
        automatedTesting: 'fixture_only'
      },
      ebayBrowse: {
        enabled: Boolean(config?.eBayBrowseEnabled),
        apiUrl: config?.eBayBrowseApiUrl || DEFAULT_EBAY_BROWSE_API_URL,
        clientIdSet: Boolean(config?.eBayBrowseClientId),
        clientSecretSet: Boolean(config?.eBayBrowseClientSecret),
        clientSecretMasked: maskSecret(config?.eBayBrowseClientSecret || ''),
        marketplaceId: config?.eBayBrowseMarketplaceId || DEFAULT_EBAY_MARKETPLACE_ID,
        automatedTesting: 'fixture_only'
      }
    },
    logExportControl: {
      readOnly: Boolean(resolvedExportConfig.controlPlane?.readOnly),
      source: resolvedExportConfig.controlPlane?.source || 'env_fallback',
      supportedBackends: resolvedExportConfig.controlPlane?.supportedBackends || [...LOG_EXPORT_BACKENDS],
      effective: resolvedExportConfig.controlPlane?.effective || {
        backend: resolvedExportConfig.backend,
        host: resolvedExportConfig.host,
        port: resolvedExportConfig.port,
        hostLabel: resolvedExportConfig.hostLabel,
        service: resolvedExportConfig.service,
        debugEnabled: resolvedExportConfig.debugEnabled
      },
      stored: resolvedExportConfig.controlPlane?.stored || null,
      lastValidation: config?.logExportLastValidation || null
    },
    observabilityRuntime: await buildObservabilityRuntimeDiagnostics()
  };
}

function buildHomelabIntegrationPayload(config, req = null) {
  return buildSharedIntegrationPayload(config, req);
}

function resolveNextAdminValuationState(body = {}, existing = null) {
  const pick = (incoming, existingValue, fallback) =>
    incoming !== undefined ? incoming : (existingValue ?? fallback);

  const nextPriceChartingApiKey = resolveStoredCredential({
    value: body.priceChartingApiKey, clear: body.clearPriceChartingApiKey, stored: existing?.pricecharting_api_key_encrypted,
    encrypt: (value) => encryptSecret(value, appIntegrationSecretContext(existing?.space_id || 0, 'pricecharting', 'api_key'))
  });

  const nextEbayClientSecret = resolveStoredCredential({
    value: body.eBayBrowseClientSecret, clear: body.clearEBayBrowseClientSecret, stored: existing?.ebay_browse_client_secret_encrypted,
    encrypt: (value) => encryptSecret(value, appIntegrationSecretContext(existing?.space_id || 0, 'ebay_browse', 'client_secret'))
  });

  return {
    pricecharting_enabled: pick(body.priceChartingEnabled, existing?.pricecharting_enabled, false),
    pricecharting_api_url: pick(body.priceChartingApiUrl, existing?.pricecharting_api_url, DEFAULT_PRICECHARTING_API_URL),
    pricecharting_api_key_encrypted: nextPriceChartingApiKey,
    pricecharting_rate_limit_ms: Math.max(
      MIN_PRICECHARTING_INTERVAL_MS,
      normalizePositiveInteger(
        pick(body.priceChartingRateLimitMs, existing?.pricecharting_rate_limit_ms, MIN_PRICECHARTING_INTERVAL_MS),
        MIN_PRICECHARTING_INTERVAL_MS
      )
    ),
    ebay_browse_enabled: pick(body.eBayBrowseEnabled, existing?.ebay_browse_enabled, false),
    ebay_browse_api_url: pick(body.eBayBrowseApiUrl, existing?.ebay_browse_api_url, DEFAULT_EBAY_BROWSE_API_URL),
    ebay_browse_client_id: resolveStoredCredential({ value: body.eBayBrowseClientId, clear: body.clearEBayBrowseClientId, stored: existing?.ebay_browse_client_id }) ?? '',
    ebay_browse_client_secret_encrypted: nextEbayClientSecret,
    ebay_browse_marketplace_id: pick(body.eBayBrowseMarketplaceId, existing?.ebay_browse_marketplace_id, DEFAULT_EBAY_MARKETPLACE_ID)
  };
}

function hasPlatformOnlyIntegrationUpdate(body = {}) {
  return (
    body.priceChartingEnabled !== undefined
    || body.priceChartingApiUrl !== undefined
    || body.priceChartingApiKey !== undefined
    || body.clearPriceChartingApiKey !== undefined
    || body.priceChartingRateLimitMs !== undefined
    || body.eBayBrowseEnabled !== undefined
    || body.eBayBrowseApiUrl !== undefined
    || body.eBayBrowseClientId !== undefined
    || body.clearEBayBrowseClientId !== undefined
    || body.eBayBrowseClientSecret !== undefined
    || body.clearEBayBrowseClientSecret !== undefined
    || body.eBayBrowseMarketplaceId !== undefined
    || body.logExportBackend !== undefined
    || body.logExportHost !== undefined
    || body.logExportPort !== undefined
    || body.logExportHostLabel !== undefined
    || body.logExportService !== undefined
    || body.logExportDebug !== undefined
  );
}

// ── General settings (read — available to all authenticated users) ────────────

sharedRouter.get('/settings/general', authenticateToken, asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const settings = await loadGeneralSettings(scopeContext?.spaceId || null);
  res.json(settings);
}));

sharedRouter.get('/plex/now-playing-viewer', authenticateToken, requireRole('admin'), asyncHandler(async (_req, res) => {
  const config = await loadAdminIntegrationConfig();
  if (!config.plexApiUrl) {
    return res.status(400).json({ ok: false, authenticated: false, detail: 'Plex API URL is not configured' });
  }
  if (!config.plexApiKey) {
    return res.status(400).json({ ok: false, authenticated: false, detail: 'Plex API key is not configured' });
  }

  const sessions = await fetchPlexNowPlayingSessions(config);
  const displayPreferences = normalizeNowPlayingDisplayPreferences(config.plexNowPlayingDisplayPreferences);
  const visibleSessions = filterNowPlayingSessionsForPreferences(sessions, displayPreferences);
  return res.json({
    ok: true,
    path: '/status/sessions',
    sessionCount: visibleSessions.length,
    generatedAt: new Date().toISOString(),
    displayPreferences,
    sessions: visibleSessions.map(shapeNowPlayingViewerSession)
  });
}));

sharedRouter.get('/plex/now-playing-display', asyncHandler(async (req, res) => {
  const config = await loadConfigForNowPlayingDisplayToken(req.query.token, { touch: true });
  if (!config) {
    return res.status(401).json({ ok: false, error: 'Invalid or revoked Now Playing display token' });
  }
  if (!config.plexApiUrl) {
    return res.status(400).json({ ok: false, authenticated: false, detail: 'Plex API URL is not configured' });
  }
  if (!config.plexApiKey) {
    return res.status(400).json({ ok: false, authenticated: false, detail: 'Plex API key is not configured' });
  }

  const sessions = await fetchPlexNowPlayingSessions(config);
  const displayPreferences = normalizeNowPlayingDisplayPreferences(config.plexNowPlayingDisplayPreferences);
  const visibleSessions = filterNowPlayingSessionsForPreferences(sessions, displayPreferences);
  return res.json({
    ok: true,
    path: '/status/sessions',
    access: 'display_token',
    sessionCount: visibleSessions.length,
    generatedAt: new Date().toISOString(),
    displayPreferences,
    sessions: visibleSessions.map((session) => shapeNowPlayingViewerSession(session, { display: true }))
  });
}));

sharedRouter.get('/plex/now-playing-image', authenticateToken, requireRole('admin'), asyncHandler(async (req, res) => {
  const key = String(req.query.key || '').trim();
  const config = await loadAdminIntegrationConfig();
  if (!config.plexApiUrl || !config.plexApiKey) {
    return res.status(404).json({ error: 'Plex image settings were not found' });
  }
  const image = await fetchPlexImageAsset(config, key);
  res.setHeader('Content-Type', image.contentType);
  res.setHeader('Cache-Control', 'private, max-age=60');
  return res.send(image.body);
}));

sharedRouter.get('/plex/now-playing-display-image', asyncHandler(async (req, res) => {
  const key = String(req.query.key || '').trim();
  const config = await loadConfigForNowPlayingDisplayToken(req.query.token, { touch: true });
  if (!config || !config.plexApiUrl || !config.plexApiKey) {
    return res.status(404).json({ error: 'Plex image settings were not found' });
  }
  const image = await fetchPlexImageAsset(config, key);
  res.setHeader('Content-Type', image.contentType);
  res.setHeader('Cache-Control', 'private, max-age=60');
  return res.send(image.body);
}));

sharedRouter.post('/plex/webhooks/:token', asyncHandler(async (req, res, next) => {
  const config = await loadConfigForPlexWebhookReceiverToken(req.params.token);
  if (!config) {
    return res.status(401).json({ ok: false, error: 'Invalid or revoked Plex webhook receiver token' });
  }

  req.plexWebhookConfig = config;
  return next();
}), parsePlexWebhookMultipart, asyncHandler(async (req, res) => {
  const config = req.plexWebhookConfig;

  const normalizedEvent = normalizePlexWebhookEvent(req.body || {});
  if (!normalizedEvent) {
    await recordPlexWebhookDelivery(config, {
      status: 'rejected',
      detail: 'Plex webhook payload was not recognized',
      contentType: req.get('content-type') || null
    });
    return res.status(400).json({ ok: false, error: 'Plex webhook payload was not recognized' });
  }

  await recordPlexWebhookDelivery(config, {
    status: 'accepted',
    contentType: req.get('content-type') || null,
    acceptedEvent: normalizedEvent.event
  });
  const importEnqueue = await enqueuePlexWebhookEvent(normalizedEvent, config);
  if (importEnqueue.queued && importEnqueue.job && !importEnqueue.existing) {
    await logActivity({
      user: null,
      headers: req.headers,
      ip: req.ip,
      socket: req.socket
    }, normalizedEvent.action === 'sync_new_title_hint'
      ? 'plex.webhook.import_hint.queued'
      : 'plex.webhook.state_hint.queued', 'sync_jobs', importEnqueue.job.id, {
      event: normalizedEvent.event,
      action: normalizedEvent.action,
      ratingKey: normalizedEvent.ratingKey,
      metadataReadbackPath: normalizedEvent.metadataReadbackPath,
      spaceId: config.spaceId || null,
      libraryId: importEnqueue.job.scope?.libraryId || null,
      jobId: importEnqueue.job.id
    });
  }

  return res.json({
    ok: true,
    accepted: true,
    processingMode: importEnqueue.queued ? 'webhook_event_enqueue' : 'observed_only',
    event: normalizedEvent.event,
    supported: normalizedEvent.supported,
    action: normalizedEvent.action,
    ratingKey: normalizedEvent.ratingKey,
    metadataReadbackPath: normalizedEvent.metadataReadbackPath,
    importEnqueue: {
      queued: Boolean(importEnqueue.queued),
      reason: importEnqueue.reason || null,
      job: shapePlexWebhookImportJob(importEnqueue.job, { existing: importEnqueue.existing })
    },
    normalizedEvent
  });
}));

// ── Integration settings (admin only) ─────────────────────────────────────────

sharedRouter.get('/admin/settings/integrations', authenticateToken, requireRole('admin'), asyncHandler(async (req, res) => {
  const config = await loadAdminIntegrationConfig();
  res.json(await (HOMELAB_EDITION ? buildHomelabIntegrationPayload(config, req) : buildPlatformIntegrationPayload(config, req)));
}));

sharedRouter.post('/admin/settings/integrations/plex-now-playing-display-token', authenticateToken, requireSessionAuth, requireRecentReauthentication, requireRole('admin'), asyncHandler(async (req, res) => {
  const token = generateNowPlayingDisplayToken();
  const tokenHash = hashNowPlayingDisplayToken(token);
  const result = await pool.query(
    `INSERT INTO app_integrations (
       id,
       plex_now_playing_display_token_hash,
       plex_now_playing_display_token_created_at,
       plex_now_playing_display_token_last_used_at
     ) VALUES (1, $1, NOW(), NULL)
     ON CONFLICT (id) DO UPDATE SET
       plex_now_playing_display_token_hash = EXCLUDED.plex_now_playing_display_token_hash,
       plex_now_playing_display_token_created_at = EXCLUDED.plex_now_playing_display_token_created_at,
       plex_now_playing_display_token_last_used_at = NULL
     RETURNING plex_now_playing_display_token_created_at`,
    [tokenHash]
  );
  await logActivity(req, 'admin.settings.integrations.plex_now_playing_display_token.generate', 'app_integrations', 1, {
    tokenCreated: true
  });
  return res.json({
    ok: true,
    token,
    displayPath: `/now-playing?token=${encodeURIComponent(token)}`,
    displayApiPath: '/api/plex/now-playing-display',
    plexNowPlayingDisplayToken: {
      enabled: true,
      createdAt: result.rows[0]?.plex_now_playing_display_token_created_at || null,
      lastUsedAt: null
    }
  });
}));

sharedRouter.delete('/admin/settings/integrations/plex-now-playing-display-token', authenticateToken, requireSessionAuth, requireRecentReauthentication, requireRole('admin'), asyncHandler(async (req, res) => {
  await pool.query(
    `UPDATE app_integrations
        SET plex_now_playing_display_token_hash = NULL,
            plex_now_playing_display_token_created_at = NULL,
            plex_now_playing_display_token_last_used_at = NULL
      WHERE id = 1`
  );
  await logActivity(req, 'admin.settings.integrations.plex_now_playing_display_token.revoke', 'app_integrations', 1, {
    tokenRevoked: true
  });
  return res.json({
    ok: true,
    plexNowPlayingDisplayToken: {
      enabled: false,
      createdAt: null,
      lastUsedAt: null
    }
  });
}));

sharedRouter.post('/admin/settings/integrations/plex-webhook-receiver-token', authenticateToken, requireSessionAuth, requireRecentReauthentication, requireRole('admin'), asyncHandler(async (req, res) => {
  const token = generatePlexWebhookReceiverToken();
  const tokenHash = hashPlexWebhookReceiverToken(token);
  const result = await pool.query(
    `INSERT INTO app_integrations (
       id,
       plex_webhook_receiver_token_hash,
       plex_webhook_receiver_token_created_at,
       plex_webhook_receiver_token_last_rotated_at,
       plex_webhook_receiver_last_received_at,
       plex_webhook_receiver_last_event
     ) VALUES (1, $1, NOW(), NOW(), NULL, NULL)
     ON CONFLICT (id) DO UPDATE SET
       plex_webhook_receiver_token_hash = EXCLUDED.plex_webhook_receiver_token_hash,
       plex_webhook_receiver_token_created_at = COALESCE(app_integrations.plex_webhook_receiver_token_created_at, EXCLUDED.plex_webhook_receiver_token_created_at),
       plex_webhook_receiver_token_last_rotated_at = EXCLUDED.plex_webhook_receiver_token_last_rotated_at,
       plex_webhook_receiver_last_received_at = NULL,
       plex_webhook_receiver_last_event = NULL
     RETURNING *`,
    [tokenHash]
  );
  const config = normalizeIntegrationRecord(result.rows[0]);
  await logActivity(req, 'admin.settings.integrations.plex_webhook_receiver_token.generate', 'app_integrations', 1, {
    tokenCreated: true
  });
  return res.json({
    ok: true,
    token,
    webhookPath: buildPlexWebhookReceiverPath(token),
    webhookUrl: buildPlexWebhookReceiverUrl(req, token),
    plexWebhookReceiver: shapePlexWebhookReceiverStatus(config, req)
  });
}));

sharedRouter.delete('/admin/settings/integrations/plex-webhook-receiver-token', authenticateToken, requireSessionAuth, requireRecentReauthentication, requireRole('admin'), asyncHandler(async (req, res) => {
  await pool.query(
    `UPDATE app_integrations
        SET plex_webhook_receiver_token_hash = NULL,
            plex_webhook_receiver_token_created_at = NULL,
            plex_webhook_receiver_token_last_rotated_at = NULL,
            plex_webhook_receiver_last_received_at = NULL,
            plex_webhook_receiver_last_event = NULL
      WHERE id = 1`
  );
  await logActivity(req, 'admin.settings.integrations.plex_webhook_receiver_token.revoke', 'app_integrations', 1, {
    tokenRevoked: true
  });
  return res.json({
    ok: true,
    plexWebhookReceiver: shapePlexWebhookReceiverStatus(null, req)
  });
}));

sharedRouter.post('/admin/settings/integrations/plex-webhook-receiver-validate', authenticateToken, requireSessionAuth, requireRecentReauthentication, requireRole('admin'), asyncHandler(async (req, res) => {
  const row = await pool.query('SELECT * FROM app_integrations WHERE id = 1');
  const config = normalizeIntegrationRecord(row.rows[0] || null);
  const validation = validatePlexWebhookReceiverSetup(config, req);
  const now = new Date();
  const result = await pool.query(
    `INSERT INTO app_integrations (
       id,
       plex_webhook_receiver_last_validation_status,
       plex_webhook_receiver_last_validation_message,
       plex_webhook_receiver_last_validated_at
     ) VALUES (1, $1, $2, $3)
     ON CONFLICT (id) DO UPDATE SET
       plex_webhook_receiver_last_validation_status = EXCLUDED.plex_webhook_receiver_last_validation_status,
       plex_webhook_receiver_last_validation_message = EXCLUDED.plex_webhook_receiver_last_validation_message,
       plex_webhook_receiver_last_validated_at = EXCLUDED.plex_webhook_receiver_last_validated_at
     RETURNING *`,
    [validation.status, validation.detail, now]
  );
  const updatedConfig = normalizeIntegrationRecord(result.rows[0]);
  await logActivity(req, 'admin.settings.integrations.plex_webhook_receiver.validate', 'app_integrations', 1, {
    status: validation.status,
    detail: validation.detail
  });
  return res.json({
    ok: validation.status !== 'failed',
    validation: {
      ...validation,
      validatedAt: now.toISOString()
    },
    plexWebhookReceiver: shapePlexWebhookReceiverStatus(updatedConfig, req)
  });
}));

sharedRouter.put('/admin/settings/integrations/plex-now-playing-display-preferences', authenticateToken, requireRole('admin'), asyncHandler(async (req, res) => {
  const preferences = normalizeNowPlayingDisplayPreferences(req.body?.preferences || req.body || {});
  await pool.query(
    `INSERT INTO app_integrations (
       id,
       plex_now_playing_display_preferences
     ) VALUES (1, $1::jsonb)
     ON CONFLICT (id) DO UPDATE SET
       plex_now_playing_display_preferences = EXCLUDED.plex_now_playing_display_preferences`,
    [JSON.stringify(preferences)]
  );
  await logActivity(req, 'admin.settings.integrations.plex_now_playing_display_preferences.update', 'app_integrations', 1, {
    preferences
  });
  return res.json({
    ok: true,
    plexNowPlayingDisplayPreferences: preferences
  });
}));

sharedRouter.put('/admin/settings/integrations', authenticateToken, requireSessionAuth, requireRecentReauthentication, requireRole('admin'), asyncHandler(async (req, res) => {
  const {
    logExportBackend, logExportHost, logExportPort, logExportHostLabel, logExportService, logExportDebug
  } = req.body;

  if (HOMELAB_EDITION && hasPlatformOnlyIntegrationUpdate(req.body)) {
    return res.status(404).json({ error: 'Platform-only integration settings are not available in homelab edition' });
  }

  const existingRow = await pool.query('SELECT * FROM app_integrations WHERE id = 1');
  const existing = existingRow.rows[0] || null;
  const pick = (incoming, existingValue, fallback) =>
    incoming !== undefined ? incoming : (existingValue ?? fallback);
  const requestsLogExportUpdate =
    logExportBackend !== undefined
    || logExportHost !== undefined
    || logExportPort !== undefined
    || logExportHostLabel !== undefined
    || logExportService !== undefined
    || logExportDebug !== undefined;
  const requestsValuationUpdate =
    req.body.priceChartingEnabled !== undefined
    || req.body.priceChartingApiUrl !== undefined
    || req.body.priceChartingApiKey !== undefined
    || req.body.clearPriceChartingApiKey !== undefined
    || req.body.priceChartingRateLimitMs !== undefined
    || req.body.eBayBrowseEnabled !== undefined
    || req.body.eBayBrowseApiUrl !== undefined
    || req.body.eBayBrowseClientId !== undefined
    || req.body.clearEBayBrowseClientId !== undefined
    || req.body.eBayBrowseClientSecret !== undefined
    || req.body.clearEBayBrowseClientSecret !== undefined
    || req.body.eBayBrowseMarketplaceId !== undefined;
  const requestsPlexUpdate =
    req.body.plexPreset !== undefined
    || req.body.plexProvider !== undefined
    || req.body.plexApiUrl !== undefined
    || req.body.plexApiKey !== undefined
    || req.body.clearPlexApiKey !== undefined
    || req.body.plexLibrarySections !== undefined
    || req.body.plexReconciliationSyncSettings !== undefined
    || req.body.plexReadbackRefreshSettings !== undefined
    || req.body.plexWritebackSettings !== undefined;
  const requestsBooksUpdate =
    req.body.booksPreset !== undefined
    || req.body.booksProvider !== undefined
    || req.body.booksApiUrl !== undefined
    || req.body.booksApiKey !== undefined
    || req.body.clearBooksApiKey !== undefined;
  if (requestsLogExportUpdate && LOG_EXPORT_SETTINGS_READ_ONLY) {
    return res.status(409).json({ error: 'External log endpoint settings are read-only in this environment' });
  }

  const normalizedLogExportBackend = logExportBackend === undefined
    ? undefined
    : String(logExportBackend || '').trim().toLowerCase();
  if (normalizedLogExportBackend !== undefined && normalizedLogExportBackend !== '' && !LOG_EXPORT_BACKENDS.has(normalizedLogExportBackend)) {
    return res.status(400).json({ error: 'Unsupported external log backend' });
  }
  if (logExportPort !== undefined && logExportPort !== null && logExportPort !== '') {
    const parsedLogExportPort = Number(logExportPort);
    if (!Number.isInteger(parsedLogExportPort) || parsedLogExportPort < 1 || parsedLogExportPort > 65535) {
      return res.status(400).json({ error: 'External log port must be an integer between 1 and 65535' });
    }
  }
  if (req.body.priceChartingRateLimitMs !== undefined) {
    const parsedRateLimitMs = Number(req.body.priceChartingRateLimitMs);
    if (!Number.isInteger(parsedRateLimitMs) || parsedRateLimitMs < MIN_PRICECHARTING_INTERVAL_MS) {
      return res.status(400).json({ error: `PriceCharting interval must be an integer >= ${MIN_PRICECHARTING_INTERVAL_MS}ms` });
    }
  }
  const clearLogExportControl = normalizedLogExportBackend !== undefined && normalizedLogExportBackend === '';
  const nextLogExportBackend = clearLogExportControl
    ? null
    : pick(normalizedLogExportBackend, existing?.log_export_backend, null);
  const nextLogExportHost = clearLogExportControl
    ? null
    : pick(logExportHost !== undefined ? String(logExportHost || '').trim() : undefined, existing?.log_export_host, null);
  const nextLogExportPort = clearLogExportControl
    ? null
    : pick(
      logExportPort !== undefined && logExportPort !== null && logExportPort !== ''
        ? Number(logExportPort)
        : undefined,
      existing?.log_export_port,
      null
    );
  const nextLogExportHostLabel = clearLogExportControl
    ? null
    : pick(
      logExportHostLabel !== undefined ? (String(logExportHostLabel || '').trim() || null) : undefined,
      existing?.log_export_host_label,
      null
    );
  const nextLogExportService = clearLogExportControl
    ? null
    : pick(
      logExportService !== undefined ? (String(logExportService || '').trim() || null) : undefined,
      existing?.log_export_service,
      null
    );
  const nextLogExportDebug = clearLogExportControl
    ? null
    : pick(
      logExportDebug !== undefined ? Boolean(logExportDebug) : undefined,
      existing?.log_export_debug,
      null
    );
  const valuationState = resolveNextAdminValuationState(req.body, existing);
  const plexSyncSettings = normalizePlexReconciliationSyncSettings({
    ...(existing
      ? {
        enabled: existing.plex_reconciliation_sync_enabled,
        intervalMinutes: existing.plex_reconciliation_sync_interval_minutes,
        limit: existing.plex_reconciliation_sync_limit
      }
      : {}),
    ...(req.body.plexReconciliationSyncSettings || {})
  });
  const plexWritebackSettings = normalizePlexWritebackSettings({
    ...(existing
      ? {
        ratingEnabled: existing.plex_rating_writeback_enabled,
        watchStateEnabled: existing.plex_watch_state_writeback_enabled
      }
      : {}),
    ...(req.body.plexWritebackSettings || {})
  });
  const plexReadbackRefreshSettings = normalizePlexReadbackRefreshSettings({
    ...(existing
      ? {
        enabled: existing.plex_readback_refresh_enabled,
        intervalMinutes: existing.plex_readback_refresh_interval_minutes,
        maxItems: existing.plex_readback_refresh_max_items
      }
      : {}),
    ...(req.body.plexReadbackRefreshSettings || {})
  });
  const nextPlexPreset = pick(req.body.plexPreset, existing?.plex_preset, 'plex');
  const nextPlexProvider = pick(req.body.plexProvider, existing?.plex_provider, 'plex');
  const nextPlexApiUrl = pick(
    req.body.plexApiUrl !== undefined ? String(req.body.plexApiUrl || '').trim() : undefined,
    existing?.plex_api_url,
    ''
  );
  const nextPlexApiKey = resolveStoredCredential({
    value: req.body.plexApiKey, clear: req.body.clearPlexApiKey, stored: existing?.plex_api_key_encrypted,
    encrypt: (value) => encryptSecret(value, appIntegrationSecretContext(existing?.space_id || 0, 'plex', 'api_key'))
  });
  const nextPlexLibrarySections = req.body.plexLibrarySections !== undefined
    ? (Array.isArray(req.body.plexLibrarySections)
      ? req.body.plexLibrarySections.map((value) => String(value || '').trim()).filter(Boolean)
      : [])
    : (Array.isArray(existing?.plex_library_sections) ? existing.plex_library_sections : []);
  const existingPlexConnectionWasActive = Boolean(
    existing?.plex_api_url
    && existing?.plex_api_key_encrypted
    && Array.isArray(existing?.plex_library_sections)
    && existing.plex_library_sections.length > 0
  );
  const nextPlexConnectionIsActive = Boolean(
    nextPlexApiUrl
    && nextPlexApiKey
    && nextPlexLibrarySections.length > 0
  );
  if (!existingPlexConnectionWasActive && nextPlexConnectionIsActive) {
    if (req.body.plexReconciliationSyncSettings === undefined) plexSyncSettings.enabled = true;
    if (req.body.plexReadbackRefreshSettings === undefined) plexReadbackRefreshSettings.enabled = true;
  }
  const selectedBooksPreset = resolveBooksPreset(req.body.booksPreset || existing?.books_preset || 'googlebooks');
  const nextBooksPreset = pick(req.body.booksPreset, existing?.books_preset, 'googlebooks');
  const nextBooksProvider = pick(req.body.booksProvider, existing?.books_provider, selectedBooksPreset.provider);
  const nextBooksApiUrl = pick(
    req.body.booksApiUrl !== undefined ? String(req.body.booksApiUrl || '').trim() : undefined,
    existing?.books_api_url,
    selectedBooksPreset.apiUrl || ''
  );
  const nextBooksApiKey = resolveStoredCredential({
    value: req.body.booksApiKey, clear: req.body.clearBooksApiKey, stored: existing?.books_api_key_encrypted,
    encrypt: (value) => encryptSecret(value, appIntegrationSecretContext(existing?.space_id || 0, 'books', 'api_key'))
  });
  const requestsKavitaUpdate =
    req.body.kavitaBaseUrl !== undefined
    || req.body.kavitaApiKey !== undefined
    || req.body.clearKavitaApiKey !== undefined
    || req.body.kavitaTimeoutMs !== undefined;
  const nextKavitaBaseUrl = req.body.kavitaBaseUrl !== undefined
    ? normalizeKavitaBaseUrl(req.body.kavitaBaseUrl)
    : (existing?.kavita_base_url || '');
  const nextKavitaApiKey = resolveStoredCredential({
    value: req.body.kavitaApiKey, clear: req.body.clearKavitaApiKey, stored: existing?.kavita_api_key_encrypted,
    encrypt: (value) => encryptSecret(value, appIntegrationSecretContext(existing?.space_id || 0, 'kavita', 'api_key'))
  });
  const nextKavitaTimeoutMs = Math.max(
    1000,
    normalizePositiveInteger(
      req.body.kavitaTimeoutMs !== undefined ? req.body.kavitaTimeoutMs : existing?.kavita_timeout_ms,
      20000
    )
  );

  const result = await pool.query(
    `INSERT INTO app_integrations (
       id,
       pricecharting_enabled,
       pricecharting_api_url,
       pricecharting_api_key_encrypted,
       pricecharting_rate_limit_ms,
       ebay_browse_enabled,
       ebay_browse_api_url,
       ebay_browse_client_id,
       ebay_browse_client_secret_encrypted,
       ebay_browse_marketplace_id,
       plex_preset,
       plex_provider,
       plex_api_url,
       plex_api_key_encrypted,
       plex_library_sections,
       books_preset,
       books_provider,
       books_api_url,
       books_api_key_encrypted,
       books_api_key_header,
       books_api_key_query_param,
       plex_reconciliation_sync_enabled,
       plex_reconciliation_sync_interval_minutes,
       plex_reconciliation_sync_limit,
       plex_rating_writeback_enabled,
       plex_watch_state_writeback_enabled,
       plex_readback_refresh_enabled,
       plex_readback_refresh_interval_minutes,
       plex_readback_refresh_max_items,
       log_export_backend,
       log_export_host,
       log_export_port,
       log_export_host_label,
       log_export_service,
       log_export_debug,
       kavita_base_url,
       kavita_api_key_encrypted,
       kavita_timeout_ms
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38
     )
     ON CONFLICT (id) DO UPDATE SET
       pricecharting_enabled = EXCLUDED.pricecharting_enabled,
       pricecharting_api_url = EXCLUDED.pricecharting_api_url,
       pricecharting_api_key_encrypted = CASE WHEN $39::jsonb ? 'pricecharting_api_key_encrypted' THEN EXCLUDED.pricecharting_api_key_encrypted ELSE app_integrations.pricecharting_api_key_encrypted END,
       pricecharting_rate_limit_ms = EXCLUDED.pricecharting_rate_limit_ms,
       ebay_browse_enabled = EXCLUDED.ebay_browse_enabled,
       ebay_browse_api_url = EXCLUDED.ebay_browse_api_url,
       ebay_browse_client_id = CASE WHEN $39::jsonb ? 'ebay_browse_client_id' THEN EXCLUDED.ebay_browse_client_id ELSE app_integrations.ebay_browse_client_id END,
       ebay_browse_client_secret_encrypted = CASE WHEN $39::jsonb ? 'ebay_browse_client_secret_encrypted' THEN EXCLUDED.ebay_browse_client_secret_encrypted ELSE app_integrations.ebay_browse_client_secret_encrypted END,
       ebay_browse_marketplace_id = EXCLUDED.ebay_browse_marketplace_id,
       plex_preset = EXCLUDED.plex_preset,
       plex_provider = EXCLUDED.plex_provider,
       plex_api_url = EXCLUDED.plex_api_url,
       plex_api_key_encrypted = CASE WHEN $39::jsonb ? 'plex_api_key_encrypted' THEN EXCLUDED.plex_api_key_encrypted ELSE app_integrations.plex_api_key_encrypted END,
       plex_library_sections = EXCLUDED.plex_library_sections,
       books_preset = EXCLUDED.books_preset,
       books_provider = EXCLUDED.books_provider,
       books_api_url = EXCLUDED.books_api_url,
       books_api_key_encrypted = CASE WHEN $39::jsonb ? 'books_api_key_encrypted' THEN EXCLUDED.books_api_key_encrypted ELSE app_integrations.books_api_key_encrypted END,
       books_api_key_header = EXCLUDED.books_api_key_header,
       books_api_key_query_param = EXCLUDED.books_api_key_query_param,
       plex_reconciliation_sync_enabled = EXCLUDED.plex_reconciliation_sync_enabled,
       plex_reconciliation_sync_interval_minutes = EXCLUDED.plex_reconciliation_sync_interval_minutes,
       plex_reconciliation_sync_limit = EXCLUDED.plex_reconciliation_sync_limit,
       plex_rating_writeback_enabled = EXCLUDED.plex_rating_writeback_enabled,
       plex_watch_state_writeback_enabled = EXCLUDED.plex_watch_state_writeback_enabled,
       plex_readback_refresh_enabled = EXCLUDED.plex_readback_refresh_enabled,
       plex_readback_refresh_interval_minutes = EXCLUDED.plex_readback_refresh_interval_minutes,
       plex_readback_refresh_max_items = EXCLUDED.plex_readback_refresh_max_items,
       log_export_backend = EXCLUDED.log_export_backend,
       log_export_host = EXCLUDED.log_export_host,
       log_export_port = EXCLUDED.log_export_port,
       log_export_host_label = EXCLUDED.log_export_host_label,
       log_export_service = EXCLUDED.log_export_service,
       log_export_debug = EXCLUDED.log_export_debug,
       kavita_base_url = EXCLUDED.kavita_base_url,
       kavita_api_key_encrypted = CASE WHEN $39::jsonb ? 'kavita_api_key_encrypted' THEN EXCLUDED.kavita_api_key_encrypted ELSE app_integrations.kavita_api_key_encrypted END,
       kavita_timeout_ms = EXCLUDED.kavita_timeout_ms
     RETURNING *`,
    [
      1,
      valuationState.pricecharting_enabled,
      valuationState.pricecharting_api_url,
      valuationState.pricecharting_api_key_encrypted,
      valuationState.pricecharting_rate_limit_ms,
      valuationState.ebay_browse_enabled,
      valuationState.ebay_browse_api_url,
      valuationState.ebay_browse_client_id,
      valuationState.ebay_browse_client_secret_encrypted,
      valuationState.ebay_browse_marketplace_id,
      nextPlexPreset,
      nextPlexProvider,
      nextPlexApiUrl,
      nextPlexApiKey,
      JSON.stringify(nextPlexLibrarySections),
      nextBooksPreset,
      nextBooksProvider,
      nextBooksApiUrl,
      nextBooksApiKey,
      selectedBooksPreset.apiKeyHeader || '',
      selectedBooksPreset.apiKeyQueryParam || 'key',
      plexSyncSettings.enabled,
      plexSyncSettings.intervalMinutes,
      plexSyncSettings.limit,
      plexWritebackSettings.ratingEnabled,
      plexWritebackSettings.watchStateEnabled,
      plexReadbackRefreshSettings.enabled,
      plexReadbackRefreshSettings.intervalMinutes,
      plexReadbackRefreshSettings.maxItems,
      nextLogExportBackend,
      nextLogExportHost,
      nextLogExportPort,
      nextLogExportHostLabel,
      nextLogExportService,
      nextLogExportDebug,
      nextKavitaBaseUrl,
      nextKavitaApiKey,
      nextKavitaTimeoutMs,
      JSON.stringify({
        ...(credentialWriteIntent(req.body.eBayBrowseClientId, req.body.clearEBayBrowseClientId) !== 'keep' ? { ebay_browse_client_id: true } : {}),
        ...(credentialWriteIntent(req.body.priceChartingApiKey, req.body.clearPriceChartingApiKey) !== 'keep' ? { pricecharting_api_key_encrypted: true } : {}),
        ...(credentialWriteIntent(req.body.eBayBrowseClientSecret, req.body.clearEBayBrowseClientSecret) !== 'keep' ? { ebay_browse_client_secret_encrypted: true } : {}),
        ...(credentialWriteIntent(req.body.plexApiKey, req.body.clearPlexApiKey) !== 'keep' ? { plex_api_key_encrypted: true } : {}),
        ...(credentialWriteIntent(req.body.booksApiKey, req.body.clearBooksApiKey) !== 'keep' ? { books_api_key_encrypted: true } : {}),
        ...(credentialWriteIntent(req.body.kavitaApiKey, req.body.clearKavitaApiKey) !== 'keep' ? { kavita_api_key_encrypted: true } : {})
      })
    ]
  );

  invalidateStoredExportConfigCache();
  const config = normalizeIntegrationRecord(result.rows[0]);
  await logActivity(req, 'admin.settings.integrations.update', 'app_integrations', 1, {
    valuationProviders: requestsValuationUpdate
      ? {
        pricecharting: {
          enabled: valuationState.pricecharting_enabled,
          apiUrl: valuationState.pricecharting_api_url,
          rateLimitMs: valuationState.pricecharting_rate_limit_ms,
          apiKeyUpdated: credentialWriteIntent(req.body.priceChartingApiKey, req.body.clearPriceChartingApiKey) === 'replace',
          apiKeyCleared: req.body.clearPriceChartingApiKey === true
        },
        ebayBrowse: {
          enabled: valuationState.ebay_browse_enabled,
          apiUrl: valuationState.ebay_browse_api_url,
          clientId: valuationState.ebay_browse_client_id,
          marketplaceId: valuationState.ebay_browse_marketplace_id,
          clientSecretUpdated: credentialWriteIntent(req.body.eBayBrowseClientSecret, req.body.clearEBayBrowseClientSecret) === 'replace',
          clientSecretCleared: req.body.clearEBayBrowseClientSecret === true
        }
      }
      : null,
    logExportControl: requestsLogExportUpdate
      ? {
        backend: nextLogExportBackend,
        host: nextLogExportHost,
        port: nextLogExportPort,
        hostLabel: nextLogExportHostLabel,
        service: nextLogExportService,
        debugEnabled: nextLogExportDebug,
        source: clearLogExportControl ? 'env_fallback' : 'stored'
      }
      : null,
    plex: requestsPlexUpdate
      ? {
        apiUrl: nextPlexApiUrl,
        librarySections: nextPlexLibrarySections,
        apiKeyUpdated: credentialWriteIntent(req.body.plexApiKey, req.body.clearPlexApiKey) === 'replace',
        apiKeyCleared: req.body.clearPlexApiKey === true,
        reconciliationSync: plexSyncSettings,
        writeback: plexWritebackSettings,
        readbackRefresh: plexReadbackRefreshSettings
      }
      : null,
    books: requestsBooksUpdate
      ? {
        provider: nextBooksProvider,
        apiUrl: nextBooksApiUrl,
        apiKeyUpdated: credentialWriteIntent(req.body.booksApiKey, req.body.clearBooksApiKey) === 'replace',
        apiKeyCleared: req.body.clearBooksApiKey === true
      }
      : null,
    kavita: requestsKavitaUpdate
      ? {
        configured: Boolean(nextKavitaBaseUrl),
        timeoutMs: nextKavitaTimeoutMs,
        apiKeyUpdated: credentialWriteIntent(req.body.kavitaApiKey, req.body.clearKavitaApiKey) === 'replace',
        apiKeyCleared: req.body.clearKavitaApiKey === true
      }
      : null
  });

  res.json(await (HOMELAB_EDITION ? buildHomelabIntegrationPayload(config, req) : buildPlatformIntegrationPayload(config, req)));
}));

// ── Integration test endpoints ────────────────────────────────────────────────

sharedRouter.post('/admin/settings/integrations/test-barcode', authenticateToken, requireSessionAuth, requireRecentReauthentication, requireRole('admin'), asyncHandler(async (req, res) => {
  const { upc } = req.body || {};
  const config = await loadAdminIntegrationConfig();
  const testUpc = String(upc || '012569828708').trim();

  if (!config.barcodeApiUrl) {
    return res.status(400).json({ ok: false, authenticated: false, detail: 'Barcode API URL is not configured' });
  }

  const headers = {};
  if (config.barcodeApiKey) headers[config.barcodeApiKeyHeader || 'x-api-key'] = config.barcodeApiKey;

  const response = await axios.get(config.barcodeApiUrl, {
    params: { [config.barcodeQueryParam || 'upc']: testUpc },
    headers,
    timeout: 15000,
    validateStatus: () => true
  });

  const status = response.status;
  const authenticated = status !== 401 && status !== 403;
  res.json({
    ok: authenticated, authenticated, status, provider: config.barcodeProvider,
    detail: response.data?.message || response.data?.error || `Provider returned status ${status}`
  });
}));

sharedRouter.post('/admin/settings/integrations/test-tmdb', authenticateToken, requireSessionAuth, requireRecentReauthentication, requireRole('admin'), asyncHandler(async (req, res) => {
  const { title, year } = req.body || {};
  const config = await loadAdminIntegrationConfig();

  try {
    const results = await searchTmdbMovie(String(title || 'The Matrix').trim(), year || '1999', config);
    res.json({
      ok: true, authenticated: true, status: 200, provider: config.tmdbProvider || 'tmdb',
      detail: `Received ${results.length} result(s)`, resultCount: results.length
    });
  } catch (error) {
    logError('Test TMDB integration', error);
    const status = error.response?.status || 502;
    res.json({
      ok: false, authenticated: status !== 401 && status !== 403, status,
      provider: config.tmdbProvider || 'tmdb',
      detail: error.response?.data?.status_message || error.response?.data?.message || error.message
    });
  }
}));

sharedRouter.post('/admin/settings/integrations/test-plex', authenticateToken, requireSessionAuth, requireRecentReauthentication, requireRole('admin'), asyncHandler(async (req, res) => {
  const config = await loadAdminIntegrationConfig();
  if (!config.plexApiUrl) {
    return res.status(400).json({ ok: false, authenticated: false, detail: 'Plex API URL is not configured' });
  }
  if (!config.plexApiKey) {
    return res.status(400).json({ ok: false, authenticated: false, detail: 'Plex API key is not configured' });
  }

  try {
    const sections = await fetchPlexSections(config);
    const movieSections = sections.filter((s) => s.type === 'movie');
    const byType = sections.reduce((acc, s) => {
      const key = s.type || 'unknown';
      acc[key] = (acc[key] || 0) + 1;
      return acc;
    }, {});
    res.json({
      ok: true,
      authenticated: true,
      status: 200,
      provider: config.plexProvider || 'plex',
      detail: `Connected. Found ${movieSections.length} movie section(s) (${sections.length} total). Types: ${JSON.stringify(byType)}`,
      sections,
      movieSections
    });
  } catch (error) {
    logError('Test Plex integration', error);
    const status = error.response?.status || 502;
    res.json({
      ok: false,
      authenticated: status !== 401 && status !== 403,
      status,
      provider: config.plexProvider || 'plex',
      detail: error.message
    });
  }
}));

sharedRouter.post('/admin/settings/integrations/test-plex-providers', authenticateToken, requireSessionAuth, requireRecentReauthentication, requireRole('admin'), asyncHandler(async (req, res) => {
  const config = await loadAdminIntegrationConfig();
  if (!config.plexApiUrl) {
    return res.status(400).json({ ok: false, authenticated: false, detail: 'Plex API URL is not configured' });
  }
  if (!config.plexApiKey) {
    return res.status(400).json({ ok: false, authenticated: false, detail: 'Plex API key is not configured' });
  }

  try {
    const providers = await fetchPlexMediaProviders(config);
    res.json({
      ok: true,
      authenticated: true,
      status: 200,
      provider: config.plexProvider || 'plex',
      path: '/media/providers',
      providerCount: providers.length,
      detail: `Connected. Found ${providers.length} Plex media provider(s).`,
      providers
    });
  } catch (error) {
    logError('Test Plex provider discovery', error);
    const status = error.response?.status || 502;
    res.json({
      ok: false,
      authenticated: status !== 401 && status !== 403,
      status,
      provider: config.plexProvider || 'plex',
      path: '/media/providers',
      detail: error.message
    });
  }
}));

sharedRouter.post('/admin/settings/integrations/test-plex-now-playing', authenticateToken, requireSessionAuth, requireRecentReauthentication, requireRole('admin'), asyncHandler(async (req, res) => {
  const config = await loadAdminIntegrationConfig();
  if (!config.plexApiUrl) {
    return res.status(400).json({ ok: false, authenticated: false, detail: 'Plex API URL is not configured' });
  }
  if (!config.plexApiKey) {
    return res.status(400).json({ ok: false, authenticated: false, detail: 'Plex API key is not configured' });
  }

  try {
    const sessions = await fetchPlexNowPlayingSessions(config);
    res.json({
      ok: true,
      authenticated: true,
      status: 200,
      provider: config.plexProvider || 'plex',
      path: '/status/sessions',
      sessionCount: sessions.length,
      detail: `Connected. Found ${sessions.length} active Plex session(s).`,
      sessions
    });
  } catch (error) {
    logError('Test Plex now playing readback', error);
    const status = error.response?.status || 502;
    res.json({
      ok: false,
      authenticated: status !== 401 && status !== 403,
      status,
      provider: config.plexProvider || 'plex',
      path: '/status/sessions',
      detail: error.message
    });
  }
}));

sharedRouter.post('/admin/settings/integrations/test-books', authenticateToken, requireSessionAuth, requireRecentReauthentication, requireRole('admin'), asyncHandler(async (req, res) => {
  const { title, author } = req.body || {};
  const config = await loadAdminIntegrationConfig();
  if (!config.booksApiUrl) {
    return res.status(400).json({ ok: false, authenticated: false, detail: 'Books API URL is not configured' });
  }
  try {
    const results = await searchBooksByTitle(String(title || 'Dust').trim(), config, 5, String(author || 'Hugh Howey').trim());
    res.json({
      ok: true,
      authenticated: true,
      status: 200,
      provider: config.booksProvider || 'googlebooks',
      detail: `Received ${results.length} result(s)`,
      resultCount: results.length
    });
  } catch (error) {
    logError('Test books integration', error);
    const status = error.status || error.response?.status || 502;
    res.json({
      ok: false,
      authenticated: status !== 401 && status !== 403,
      status,
      provider: config.booksProvider || 'googlebooks',
      detail: error.message
    });
  }
}));

sharedRouter.post('/admin/settings/integrations/test-audio', authenticateToken, requireSessionAuth, requireRecentReauthentication, requireRole('admin'), asyncHandler(async (req, res) => {
  const { title, artist } = req.body || {};
  const config = await loadAdminIntegrationConfig();
  if (!config.audioApiUrl) {
    return res.status(400).json({ ok: false, authenticated: false, detail: 'Audio API URL is not configured' });
  }
  try {
    const results = await searchAudioByTitle(String(title || 'Kind of Blue').trim(), config, 5, String(artist || 'Miles Davis').trim());
    res.json({
      ok: true,
      authenticated: true,
      status: 200,
      provider: config.audioProvider || 'discogs',
      detail: `Received ${results.length} result(s)`,
      resultCount: results.length
    });
  } catch (error) {
    logError('Test audio integration', error);
    const status = error.status || error.response?.status || 502;
    res.json({
      ok: false,
      authenticated: status !== 401 && status !== 403,
      status,
      provider: config.audioProvider || 'discogs',
      detail: error.message
    });
  }
}));

sharedRouter.post('/admin/settings/integrations/test-games', authenticateToken, requireSessionAuth, requireRecentReauthentication, requireRole('admin'), asyncHandler(async (req, res) => {
  const { title } = req.body || {};
  const config = await loadAdminIntegrationConfig();
  if (!config.gamesApiUrl) {
    return res.status(400).json({ ok: false, authenticated: false, detail: 'Games API URL is not configured' });
  }
  try {
    const results = await searchGamesByTitle(String(title || 'Halo').trim(), config, 5);
    res.json({
      ok: true,
      authenticated: true,
      status: 200,
      provider: config.gamesProvider || 'igdb',
      detail: `Received ${results.length} result(s)`,
      resultCount: results.length
    });
  } catch (error) {
    logError('Test games integration', error);
    const status = error.status || error.response?.status || 502;
    res.json({
      ok: false,
      authenticated: status !== 401 && status !== 403,
      status,
      provider: config.gamesProvider || 'igdb',
      detail: error.message
    });
  }
}));

sharedRouter.post('/admin/settings/integrations/test-comics', authenticateToken, requireSessionAuth, requireRecentReauthentication, requireRole('admin'), asyncHandler(async (req, res) => {
  const { title } = req.body || {};
  const config = await loadAdminIntegrationConfig();
  if (!config.comicsApiUrl) {
    return res.status(400).json({ ok: false, authenticated: false, detail: 'Comics API URL is not configured' });
  }
  try {
    const results = await searchComicsByTitle(String(title || 'Batman').trim(), config, 5);
    let collectionCount = null;
    if (String(config.comicsProvider || '').toLowerCase() === 'metron') {
      try {
        const collection = await fetchMetronCollectionIssues(config, { limit: 250 });
        collectionCount = collection.issues.length;
      } catch (_collectionError) {
        collectionCount = null;
      }
    }
    res.json({
      ok: true,
      authenticated: true,
      status: 200,
      provider: config.comicsProvider || 'metron',
      detail: collectionCount === null
        ? `Received ${results.length} result(s)`
        : `Received ${results.length} result(s), collection access ok (${collectionCount} issue(s) sampled)`,
      resultCount: results.length,
      collectionCount
    });
  } catch (error) {
    logError('Test comics integration', error);
    const status = error.status || error.response?.status || 502;
    res.json({
      ok: false,
      authenticated: status !== 401 && status !== 403,
      status,
      provider: config.comicsProvider || 'metron',
      detail: error.message
    });
  }
}));

sharedRouter.post('/admin/settings/integrations/test-cwa', authenticateToken, requireSessionAuth, requireRecentReauthentication, requireRole('admin'), asyncHandler(async (_req, res) => {
  return res.status(410).json({
    ok: false,
    authenticated: false,
    status: 410,
    provider: 'cwa_opds',
    detail: 'CWA OPDS integration testing is deferred and currently disabled.'
  });
}));

sharedRouter.post('/admin/settings/integrations/test-kavita', authenticateToken, requireSessionAuth, requireRecentReauthentication, requireRole('admin'), asyncHandler(async (req, res) => {
  const storedConfig = await loadAdminIntegrationConfig();
  const config = {
    ...storedConfig,
    kavitaBaseUrl: req.body?.kavitaBaseUrl !== undefined
      ? normalizeKavitaBaseUrl(req.body.kavitaBaseUrl)
      : storedConfig.kavitaBaseUrl,
    kavitaApiKey: req.body?.kavitaApiKey || storedConfig.kavitaApiKey,
    kavitaTimeoutMs: req.body?.kavitaTimeoutMs || storedConfig.kavitaTimeoutMs || 20000
  };

  try {
    const result = await testKavitaConnection(config);
    res.json(result);
  } catch (error) {
    logError('Test Kavita integration', error);
    const status = error.status || error.response?.status || 502;
    res.status(status >= 400 && status < 500 ? status : 200).json({
      ok: false,
      authenticated: status !== 401 && status !== 403,
      status,
      provider: 'kavita',
      detail: error.response?.data?.message || error.response?.data?.error || error.message
    });
  }
}));

module.exports = {
  sharedIntegrationsRouter: sharedRouter
};
