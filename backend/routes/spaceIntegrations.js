const express = require('express');
const axios = require('axios');
const pool = require('../db/pool');
const { asyncHandler } = require('../middleware/errors');
const { authenticateToken, requireSessionAuth, requireRecentReauthentication } = require('../middleware/auth');
const {
  deriveCwaBaseUrl,
  loadIntegrationConfigRow,
  loadScopedIntegrationConfig,
  loadWorkspaceValuationIntegrationConfig,
  loadWorkspaceOcrIntegrationConfig,
  normalizeIntegrationRecord,
  normalizePlexReconciliationSyncSettings,
  normalizePlexReadbackRefreshSettings,
  normalizePlexWritebackSettings
} = require('../services/integrations');
const {
  generatePlexWebhookReceiverToken,
  hashPlexWebhookReceiverToken,
  buildPlexWebhookReceiverPath,
  buildPlexWebhookReceiverUrl,
  shapePlexWebhookReceiverStatus,
  validatePlexWebhookReceiverSetup
} = require('../services/plexWebhookReceiver');
const {
  normalizeNowPlayingDisplayPreferences,
  generateNowPlayingDisplayToken,
  hashNowPlayingDisplayToken,
  shapeNowPlayingDisplayTokenStatus
} = require('../services/plexNowPlayingDisplay');
const { hasCredentialInput, resolveStoredCredential } = require('../services/credentialInput');
const { encryptSecret, maskSecret, appIntegrationSecretContext } = require('../services/crypto');
const { buildIntegrationResponse } = require('../services/integrationResponse');
const { resolveBarcodePreset } = require('../services/barcode');
const { resolveTmdbPreset, searchTmdbMovie } = require('../services/tmdb');
const { resolvePlexPreset, fetchPlexSections, fetchPlexMediaProviders, fetchPlexNowPlayingSessions } = require('../services/plex');
const { resolveBooksPreset, searchBooksByTitle } = require('../services/books');
const { resolveAudioPreset, searchAudioByTitle } = require('../services/audio');
const { resolveGamesPreset, searchGamesByTitle } = require('../services/games');
const { resolveComicsPreset, searchComicsByTitle, fetchMetronCollectionIssues } = require('../services/comics');
const { normalizeKavitaBaseUrl, testKavitaConnection } = require('../services/kavita');
const {
  buildPortabilityCsvFileExport,
  buildPortabilityJsonExport,
  buildPortabilityStatus
} = require('../services/portability');
const {
  DEFAULT_PRICECHARTING_API_URL,
  DEFAULT_EBAY_BROWSE_API_URL,
  DEFAULT_EBAY_MARKETPLACE_ID,
  MIN_PRICECHARTING_INTERVAL_MS,
  deriveEbayTokenUrl,
  getEbayApplicationToken,
  normalizePositiveInteger
} = require('../services/valuations');
const { normalizeVisionPreset } = require('../services/captureImageOcr');
const { logActivity, logError } = require('../services/audit');
const { withAuthorizedScopeTransaction } = require('../db/scopeBroker');
const { createProviderIntegrationBindingService } = require('../services/providerIntegrationBindings');
const { createProviderConnectionService } = require('../services/providerConnections');
const { createBookOrbitAdapterRegistry } = require('../services/bookOrbitIdentity');
const { createProviderSyncTargetStore } = require('../services/providerSyncTargets');
const { createAuthorizedDurableRequestStore } = require('../services/durableJobs');
const {
  recordAppIntegrationCredentialTransitions,
  recordAppIntegrationDecryptWarnings
} = require('../services/integrationCredentialLifecycle');
const {
  buildBookOrbitEndpoint,
  fetchBookOrbitOpdsItems,
  enrichBookOrbitRowsWithNativeMetadata
} = require('../services/bookOrbit');
const {
  getAccessibleSpaceForUser,
  getSpaceMembershipForUser,
  isGlobalAdmin,
  canManageSpaceMemberships
} = require('../services/spaces');

const router = express.Router();
const providerIntegrationBindings = createProviderIntegrationBindingService({ pool });
const bookOrbitConnections = createProviderConnectionService({
  pool,
  adapterRegistry: createBookOrbitAdapterRegistry()
});
const providerSyncTargets = createProviderSyncTargetStore({ pool });
const durableRequestStore = createAuthorizedDurableRequestStore({ pool });

const SPACE_READ_ONLY_FIELDS = [
  'logExportBackend',
  'logExportHost',
  'logExportPort',
  'logExportHostLabel',
  'logExportService',
  'logExportDebug'
];

function parseSpaceId(value) {
  const numeric = Number(value || 0);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
}

async function requireManageableSpace(client, req, spaceId) {
  if (req.user?.role === 'admin' && Number(req.user?.supportSpaceId || 0) === Number(spaceId || 0)) {
    return { id: Number(spaceId), actor_membership_role: 'admin' };
  }

  const space = await getAccessibleSpaceForUser(client, {
    userId: req.user.id,
    role: req.user.role,
    spaceId
  });
  if (!space) return null;

  const membership = isGlobalAdmin(req.user.role)
    ? null
    : await getSpaceMembershipForUser(client, { userId: req.user.id, spaceId });
  const actorMembershipRole = membership?.role || space.membership_role || null;
  if (!canManageSpaceMemberships({ userRole: req.user.role, membershipRole: actorMembershipRole })) {
    return false;
  }

  return {
    ...space,
    actor_membership_role: actorMembershipRole
  };
}

async function requireIntegrationManager(req, res) {
  const spaceId = parseSpaceId(req.params.spaceId);
  if (!spaceId) {
    res.status(400).json({ error: 'Invalid space id' });
    return null;
  }
  const client = await pool.connect();
  try {
    const space = await requireManageableSpace(client, req, spaceId);
    if (!space) {
      res.status(404).json({ error: 'Space not found' });
      return null;
    }
    if (space === false) {
      res.status(403).json({ error: 'Space management denied' });
      return null;
    }
    return { spaceId, space };
  } finally {
    client.release();
  }
}

function normalizeBookOrbitRouteError(error) {
  if (error instanceof TypeError || String(error?.code || '').startsWith('INVALID_PROVIDER_') || error?.code === 'BOOKORBIT_ENDPOINT_INVALID') {
    error.status = error.status || 400;
  }
  return error;
}

function normalizeArray(value) {
  return Array.isArray(value) ? value.map((item) => String(item || '').trim()).filter(Boolean) : [];
}

function meaningfulText(value) {
  return String(value || '').trim();
}

function buildSectionSource({ configured = false, defaultAvailable = true, detail = '' } = {}) {
  const workspaceConfigured = Boolean(configured);
  return {
    effective_source: workspaceConfigured ? 'workspace' : (defaultAvailable ? 'default' : 'not_configured'),
    workspace_configured: workspaceConfigured,
    inherited_default: !workspaceConfigured && Boolean(defaultAvailable),
    workspace_can_override: true,
    detail: detail || (workspaceConfigured
      ? 'Saved in this workspace.'
      : defaultAvailable
        ? 'Using collectZ defaults until this workspace saves its own settings.'
        : 'No workspace settings or usable defaults are configured.')
  };
}

function buildSpaceIntegrationPayload(config, {
  workspaceRow = null,
  req = null,
  spaceId = null,
  valuationConfig = null,
  ocrConfig = null
} = {}) {
  const defaultConfig = normalizeIntegrationRecord(null);
  const row = workspaceRow || null;
  const hasRow = Boolean(row);
  const differs = (rowValue, defaultValue) => {
    const left = meaningfulText(rowValue);
    const right = meaningfulText(defaultValue);
    return left && left !== right;
  };
  const visionWorkspaceConfigured = hasRow && (
    Boolean(row.vision_enabled) ||
    Boolean(row.vision_api_key_encrypted)
  );
  const priceChartingWorkspaceConfigured = hasRow && (
    Boolean(row.pricecharting_enabled) ||
    Boolean(row.pricecharting_api_key_encrypted)
  );
  const ebayWorkspaceConfigured = hasRow && (
    Boolean(row.ebay_browse_enabled) ||
    Boolean(row.ebay_browse_client_secret_encrypted) ||
    Boolean(meaningfulText(row.ebay_browse_client_id))
  );

  const sources = {
    barcode: buildSectionSource({
      configured: hasRow && (
        Boolean(row.barcode_api_key_encrypted) ||
        differs(row.barcode_preset, defaultConfig.barcodePreset) ||
        differs(row.barcode_api_url, defaultConfig.barcodeApiUrl)
      )
    }),
    tmdb: buildSectionSource({
      configured: hasRow && (
        Boolean(row.tmdb_api_key_encrypted) ||
        differs(row.tmdb_preset, defaultConfig.tmdbPreset) ||
        differs(row.tmdb_api_url, defaultConfig.tmdbApiUrl)
      )
    }),
    plex: buildSectionSource({
      configured: hasRow && (
        Boolean(row.plex_api_key_encrypted) ||
        Boolean(meaningfulText(row.plex_api_url)) ||
        normalizeArray(row.plex_library_sections).length > 0
      )
    }),
    books: buildSectionSource({
      configured: hasRow && (
        Boolean(row.books_api_key_encrypted) ||
        differs(row.books_preset, defaultConfig.booksPreset) ||
        differs(row.books_api_url, defaultConfig.booksApiUrl)
      )
    }),
    audio: buildSectionSource({
      configured: hasRow && (
        Boolean(row.audio_api_key_encrypted) ||
        differs(row.audio_preset, defaultConfig.audioPreset) ||
        differs(row.audio_api_url, defaultConfig.audioApiUrl)
      )
    }),
    games: buildSectionSource({
      configured: hasRow && (
        Boolean(row.games_api_key_encrypted) ||
        Boolean(row.games_client_secret_encrypted) ||
        Boolean(meaningfulText(row.games_client_id)) ||
        differs(row.games_preset, defaultConfig.gamesPreset) ||
        differs(row.games_api_url, defaultConfig.gamesApiUrl)
      )
    }),
    comics: buildSectionSource({
      configured: hasRow && (
        Boolean(row.comics_api_key_encrypted) ||
        Boolean(meaningfulText(row.comics_username)) ||
        differs(row.comics_preset, defaultConfig.comicsPreset) ||
        differs(row.comics_api_url, defaultConfig.comicsApiUrl)
      )
    }),
    cwa: buildSectionSource({
      configured: hasRow && (
        Boolean(row.cwa_password_encrypted) ||
        Boolean(meaningfulText(row.cwa_opds_url)) ||
        Boolean(meaningfulText(row.cwa_username))
      ),
      defaultAvailable: false
    }),
    kavita: buildSectionSource({
      configured: hasRow && (
        Boolean(row.kavita_api_key_encrypted) ||
        Boolean(meaningfulText(row.kavita_base_url))
      ),
      defaultAvailable: false
    }),
    vision: buildSectionSource({
      configured: visionWorkspaceConfigured,
      defaultAvailable: true,
      detail: hasRow && Boolean(row.vision_enabled)
        ? 'OCR execution and credentials are owned by this workspace.'
        : visionWorkspaceConfigured
          ? 'Workspace OCR settings are saved, but OCR execution is disabled.'
        : 'OCR is disabled; only non-secret provider defaults are inherited.'
    }),
    pricecharting: buildSectionSource({
      configured: priceChartingWorkspaceConfigured,
      defaultAvailable: true,
      detail: hasRow && Boolean(row.pricecharting_enabled)
        ? 'Valuation execution and credentials are owned by this workspace.'
        : priceChartingWorkspaceConfigured
          ? 'Workspace PriceCharting settings are saved, but valuation execution is disabled.'
        : 'Valuation is disabled; only the non-secret provider endpoint and rate-limit floor are inherited.'
    }),
    ebay: buildSectionSource({
      configured: ebayWorkspaceConfigured,
      defaultAvailable: true,
      detail: hasRow && Boolean(row.ebay_browse_enabled)
        ? 'Valuation execution and credentials are owned by this workspace.'
        : ebayWorkspaceConfigured
          ? 'Workspace eBay settings are saved, but valuation execution is disabled.'
        : 'Valuation is disabled; only the non-secret provider endpoint and marketplace identifier are inherited.'
    })
  };

  return {
    ...buildIntegrationResponse(config),
    visionEnabled: Boolean(ocrConfig?.visionEnabled),
    visionPreset: ocrConfig?.visionPreset || 'ocrspace',
    visionProvider: ocrConfig?.visionProvider || 'ocrspace',
    visionApiUrl: ocrConfig?.visionApiUrl || '',
    visionApiKeyHeader: ocrConfig?.visionApiKeyHeader || 'apikey',
    visionApiKeySet: Boolean(ocrConfig?.visionApiKey),
    visionApiKeyMasked: maskSecret(ocrConfig?.visionApiKey || ''),
    valuationProviders: {
      pricecharting: {
        enabled: Boolean(valuationConfig?.priceChartingEnabled),
        apiUrl: valuationConfig?.priceChartingApiUrl || DEFAULT_PRICECHARTING_API_URL,
        apiKeySet: Boolean(valuationConfig?.priceChartingApiKey),
        apiKeyMasked: maskSecret(valuationConfig?.priceChartingApiKey || ''),
        rateLimitMs: valuationConfig?.priceChartingRateLimitMs || MIN_PRICECHARTING_INTERVAL_MS,
        credentialSource: valuationConfig?.priceChartingApiKey ? 'workspace' : 'not_configured'
      },
      ebayBrowse: {
        enabled: Boolean(valuationConfig?.eBayBrowseEnabled),
        apiUrl: valuationConfig?.eBayBrowseApiUrl || DEFAULT_EBAY_BROWSE_API_URL,
        clientIdSet: Boolean(valuationConfig?.eBayBrowseClientId),
        clientSecretSet: Boolean(valuationConfig?.eBayBrowseClientSecret),
        clientSecretMasked: maskSecret(valuationConfig?.eBayBrowseClientSecret || ''),
        marketplaceId: valuationConfig?.eBayBrowseMarketplaceId || DEFAULT_EBAY_MARKETPLACE_ID,
        credentialSource: valuationConfig?.eBayBrowseClientSecret ? 'workspace' : 'not_configured'
      }
    },
    plexNowPlayingDisplayToken: shapeNowPlayingDisplayTokenStatus(config),
    plexNowPlayingDisplayPreferences: normalizeNowPlayingDisplayPreferences(config?.plexNowPlayingDisplayPreferences),
    plexWebhookReceiver: shapePlexWebhookReceiverStatus({ ...config, spaceId: config?.spaceId || spaceId }, req),
    integrationScope: {
      scope: 'workspace',
      sections: sources
    }
  };
}

function resolveNextSpaceIntegrationState(body = {}, existing = null, spaceId = 0) {
  const {
    barcodePreset, barcodeProvider, barcodeApiUrl,
    barcodeApiKey, clearBarcodeApiKey,
    tmdbPreset, tmdbProvider, tmdbApiUrl,
    tmdbApiKey, clearTmdbApiKey,
    plexPreset, plexProvider, plexApiUrl, plexLibrarySections,
    plexApiKey, clearPlexApiKey, plexReconciliationSyncSettings,
    plexReadbackRefreshSettings, plexWritebackSettings,
    booksPreset, booksProvider, booksApiUrl,
    booksApiKey, clearBooksApiKey,
    audioPreset, audioProvider, audioApiUrl,
    audioApiKey, clearAudioApiKey,
    gamesPreset, gamesProvider, gamesApiUrl, gamesClientId, clearGamesClientId,
    gamesApiKey, clearGamesApiKey, gamesClientSecret, clearGamesClientSecret,
    comicsPreset, comicsProvider, comicsApiUrl, comicsUsername, clearComicsUsername,
    comicsApiKey, clearComicsApiKey,
    cwaOpdsUrl, cwaUsername, clearCwaUsername, cwaPassword, clearCwaPassword,
    kavitaBaseUrl, kavitaApiKey, clearKavitaApiKey, kavitaTimeoutMs,
    visionEnabled, visionPreset, visionProvider, visionApiUrl,
    visionApiKey, clearVisionApiKey, visionApiKeyHeader,
    priceChartingEnabled, priceChartingApiUrl, priceChartingApiKey,
    clearPriceChartingApiKey, priceChartingRateLimitMs,
    eBayBrowseEnabled, eBayBrowseApiUrl, eBayBrowseClientId, clearEBayBrowseClientId,
    eBayBrowseClientSecret, clearEBayBrowseClientSecret, eBayBrowseMarketplaceId
  } = body;

  const pick = (incoming, existingValue, fallback) =>
    incoming !== undefined ? incoming : (existingValue ?? fallback);

  const selectedBarcodePreset = resolveBarcodePreset(barcodePreset || existing?.barcode_preset || 'upcitemdb');
  const selectedTmdbPreset = resolveTmdbPreset(tmdbPreset || existing?.tmdb_preset || 'tmdb');
  const selectedPlexPreset = resolvePlexPreset(plexPreset || existing?.plex_preset || 'plex');
  const selectedBooksPreset = resolveBooksPreset(booksPreset || existing?.books_preset || 'googlebooks');
  const selectedAudioPreset = resolveAudioPreset(audioPreset || existing?.audio_preset || 'discogs');
  const selectedGamesPreset = resolveGamesPreset(gamesPreset || existing?.games_preset || 'igdb');
  const selectedComicsPreset = resolveComicsPreset(comicsPreset || existing?.comics_preset || 'metron');
  const selectedVisionPreset = normalizeVisionPreset(visionPreset || visionProvider || existing?.vision_preset || 'ocrspace');

  const encryptCredential = (value, provider, kind) => encryptSecret(value, appIntegrationSecretContext(spaceId, provider, kind));
  const finalBarcodeApiKey = resolveStoredCredential({
    value: barcodeApiKey, clear: clearBarcodeApiKey, stored: existing?.barcode_api_key_encrypted,
    encrypt: (value) => encryptCredential(value, 'barcode', 'api_key')
  });
  const finalTmdbApiKey = resolveStoredCredential({
    value: tmdbApiKey, clear: clearTmdbApiKey, stored: existing?.tmdb_api_key_encrypted,
    encrypt: (value) => encryptCredential(value, 'tmdb', 'api_key')
  });
  const finalPlexApiKey = resolveStoredCredential({
    value: plexApiKey, clear: clearPlexApiKey, stored: existing?.plex_api_key_encrypted,
    encrypt: (value) => encryptCredential(value, 'plex', 'api_key')
  });
  const finalBooksApiKey = resolveStoredCredential({
    value: booksApiKey, clear: clearBooksApiKey, stored: existing?.books_api_key_encrypted,
    encrypt: (value) => encryptCredential(value, 'books', 'api_key')
  });
  const finalAudioApiKey = resolveStoredCredential({
    value: audioApiKey, clear: clearAudioApiKey, stored: existing?.audio_api_key_encrypted,
    encrypt: (value) => encryptCredential(value, 'audio', 'api_key')
  });
  const finalGamesApiKey = resolveStoredCredential({
    value: gamesApiKey, clear: clearGamesApiKey, stored: existing?.games_api_key_encrypted,
    encrypt: (value) => encryptCredential(value, 'games', 'api_key')
  });
  const finalGamesClientSecret = resolveStoredCredential({
    value: gamesClientSecret, clear: clearGamesClientSecret, stored: existing?.games_client_secret_encrypted,
    encrypt: (value) => encryptCredential(value, 'games', 'client_secret')
  });
  const finalComicsApiKey = resolveStoredCredential({
    value: comicsApiKey, clear: clearComicsApiKey, stored: existing?.comics_api_key_encrypted,
    encrypt: (value) => encryptCredential(value, 'comics', 'api_key')
  });
  const finalCwaPassword = resolveStoredCredential({
    value: cwaPassword, clear: clearCwaPassword, stored: existing?.cwa_password_encrypted,
    encrypt: (value) => encryptCredential(value, 'cwa', 'password')
  });
  const finalKavitaApiKey = resolveStoredCredential({
    value: kavitaApiKey, clear: clearKavitaApiKey, stored: existing?.kavita_api_key_encrypted,
    encrypt: (value) => encryptCredential(value, 'kavita', 'api_key')
  });
  const finalVisionApiKey = resolveStoredCredential({
    value: visionApiKey, clear: clearVisionApiKey, stored: existing?.vision_api_key_encrypted,
    encrypt: (value) => encryptCredential(value, 'vision', 'api_key')
  });
  const finalPriceChartingApiKey = resolveStoredCredential({
    value: priceChartingApiKey, clear: clearPriceChartingApiKey, stored: existing?.pricecharting_api_key_encrypted,
    encrypt: (value) => encryptCredential(value, 'pricecharting', 'api_key')
  });
  const finalEbayBrowseClientSecret = resolveStoredCredential({
    value: eBayBrowseClientSecret, clear: clearEBayBrowseClientSecret, stored: existing?.ebay_browse_client_secret_encrypted,
    encrypt: (value) => encryptCredential(value, 'ebay_browse', 'client_secret')
  });

  const resolvedCwaOpdsUrl = pick(cwaOpdsUrl, existing?.cwa_opds_url, '');
  const resolvedCwaBaseUrl = deriveCwaBaseUrl(resolvedCwaOpdsUrl);
  const resolvedKavitaBaseUrl = kavitaBaseUrl !== undefined
    ? normalizeKavitaBaseUrl(kavitaBaseUrl)
    : (existing?.kavita_base_url || '');
  const resolvedKavitaTimeoutMs = Math.max(
    1000,
    normalizePositiveInteger(
      kavitaTimeoutMs !== undefined ? kavitaTimeoutMs : existing?.kavita_timeout_ms,
      20000
    )
  );
  const resolvedPlexReconciliationSyncSettings = normalizePlexReconciliationSyncSettings({
    enabled: existing?.plex_reconciliation_sync_enabled,
    intervalMinutes: existing?.plex_reconciliation_sync_interval_minutes,
    limit: existing?.plex_reconciliation_sync_limit,
    ...(plexReconciliationSyncSettings || {})
  });
  const resolvedPlexReadbackRefreshSettings = normalizePlexReadbackRefreshSettings({
    enabled: existing?.plex_readback_refresh_enabled,
    intervalMinutes: existing?.plex_readback_refresh_interval_minutes,
    maxItems: existing?.plex_readback_refresh_max_items,
    ...(plexReadbackRefreshSettings || {})
  });
  const resolvedPlexWritebackSettings = normalizePlexWritebackSettings({
    ratingEnabled: existing?.plex_rating_writeback_enabled,
    watchStateEnabled: existing?.plex_watch_state_writeback_enabled,
    ...(plexWritebackSettings || {})
  });

  return {
    barcode_preset: pick(barcodePreset, existing?.barcode_preset, 'upcitemdb'),
    barcode_provider: pick(barcodeProvider, existing?.barcode_provider, selectedBarcodePreset.provider),
    barcode_api_url: pick(barcodeApiUrl, existing?.barcode_api_url, selectedBarcodePreset.apiUrl),
    barcode_api_key_encrypted: finalBarcodeApiKey,
    barcode_api_key_header: selectedBarcodePreset.apiKeyHeader,
    barcode_query_param: selectedBarcodePreset.queryParam,
    tmdb_preset: pick(tmdbPreset, existing?.tmdb_preset, 'tmdb'),
    tmdb_provider: pick(tmdbProvider, existing?.tmdb_provider, selectedTmdbPreset.provider),
    tmdb_api_url: pick(tmdbApiUrl, existing?.tmdb_api_url, selectedTmdbPreset.apiUrl),
    tmdb_api_key_encrypted: finalTmdbApiKey,
    tmdb_api_key_header: selectedTmdbPreset.apiKeyHeader,
    tmdb_api_key_query_param: selectedTmdbPreset.apiKeyQueryParam,
    plex_preset: pick(plexPreset, existing?.plex_preset, 'plex'),
    plex_provider: pick(plexProvider, existing?.plex_provider, selectedPlexPreset.provider),
    plex_api_url: pick(plexApiUrl, existing?.plex_api_url, selectedPlexPreset.apiUrl),
    plex_server_name: existing?.plex_server_name || '',
    plex_api_key_encrypted: finalPlexApiKey,
    plex_api_key_query_param: selectedPlexPreset.apiKeyQueryParam,
    plex_library_sections: Array.isArray(plexLibrarySections) ? plexLibrarySections : (existing?.plex_library_sections || []),
    plex_reconciliation_sync_enabled: resolvedPlexReconciliationSyncSettings.enabled,
    plex_reconciliation_sync_interval_minutes: resolvedPlexReconciliationSyncSettings.intervalMinutes,
    plex_reconciliation_sync_limit: resolvedPlexReconciliationSyncSettings.limit,
    plex_readback_refresh_enabled: resolvedPlexReadbackRefreshSettings.enabled,
    plex_readback_refresh_interval_minutes: resolvedPlexReadbackRefreshSettings.intervalMinutes,
    plex_readback_refresh_max_items: resolvedPlexReadbackRefreshSettings.maxItems,
    plex_rating_writeback_enabled: resolvedPlexWritebackSettings.ratingEnabled,
    plex_watch_state_writeback_enabled: resolvedPlexWritebackSettings.watchStateEnabled,
    books_preset: pick(booksPreset, existing?.books_preset, 'googlebooks'),
    books_provider: pick(booksProvider, existing?.books_provider, selectedBooksPreset.provider),
    books_api_url: pick(booksApiUrl, existing?.books_api_url, selectedBooksPreset.apiUrl),
    books_api_key_encrypted: finalBooksApiKey,
    books_api_key_header: selectedBooksPreset.apiKeyHeader,
    books_api_key_query_param: selectedBooksPreset.apiKeyQueryParam,
    audio_preset: pick(audioPreset, existing?.audio_preset, 'discogs'),
    audio_provider: pick(audioProvider, existing?.audio_provider, selectedAudioPreset.provider),
    audio_api_url: pick(audioApiUrl, existing?.audio_api_url, selectedAudioPreset.apiUrl),
    audio_api_key_encrypted: finalAudioApiKey,
    audio_api_key_header: selectedAudioPreset.apiKeyHeader,
    audio_api_key_query_param: selectedAudioPreset.apiKeyQueryParam,
    games_preset: pick(gamesPreset, existing?.games_preset, 'igdb'),
    games_provider: pick(gamesProvider, existing?.games_provider, selectedGamesPreset.provider),
    games_api_url: pick(gamesApiUrl, existing?.games_api_url, selectedGamesPreset.apiUrl),
    games_api_key_encrypted: finalGamesApiKey,
    games_api_key_header: selectedGamesPreset.apiKeyHeader,
    games_api_key_query_param: selectedGamesPreset.apiKeyQueryParam,
    games_client_id: resolveStoredCredential({ value: gamesClientId, clear: clearGamesClientId, stored: existing?.games_client_id }) ?? '',
    games_client_secret_encrypted: finalGamesClientSecret,
    comics_preset: pick(comicsPreset, existing?.comics_preset, 'metron'),
    comics_provider: pick(comicsProvider, existing?.comics_provider, selectedComicsPreset.provider),
    comics_api_url: pick(comicsApiUrl, existing?.comics_api_url, selectedComicsPreset.apiUrl),
    comics_api_key_encrypted: finalComicsApiKey,
    comics_api_key_header: selectedComicsPreset.apiKeyHeader,
    comics_api_key_query_param: selectedComicsPreset.apiKeyQueryParam,
    comics_username: resolveStoredCredential({ value: comicsUsername, clear: clearComicsUsername, stored: existing?.comics_username }) ?? '',
    cwa_opds_url: resolvedCwaOpdsUrl,
    cwa_base_url: resolvedCwaBaseUrl,
    cwa_username: resolveStoredCredential({ value: cwaUsername, clear: clearCwaUsername, stored: existing?.cwa_username }) ?? '',
    cwa_password_encrypted: finalCwaPassword,
    cwa_timeout_ms: 20000,
    kavita_base_url: resolvedKavitaBaseUrl,
    kavita_api_key_encrypted: finalKavitaApiKey,
    kavita_timeout_ms: resolvedKavitaTimeoutMs,
    vision_enabled: Boolean(pick(visionEnabled, existing?.vision_enabled, false)),
    vision_preset: pick(visionPreset, existing?.vision_preset, selectedVisionPreset.preset),
    vision_provider: pick(visionProvider, existing?.vision_provider, selectedVisionPreset.provider),
    vision_api_url: pick(visionApiUrl, existing?.vision_api_url, selectedVisionPreset.apiUrl),
    vision_api_key_encrypted: finalVisionApiKey,
    vision_api_key_header: pick(visionApiKeyHeader, existing?.vision_api_key_header, selectedVisionPreset.apiKeyHeader),
    pricecharting_enabled: Boolean(pick(priceChartingEnabled, existing?.pricecharting_enabled, false)),
    pricecharting_api_url: pick(priceChartingApiUrl, existing?.pricecharting_api_url, DEFAULT_PRICECHARTING_API_URL),
    pricecharting_api_key_encrypted: finalPriceChartingApiKey,
    pricecharting_rate_limit_ms: Math.max(
      MIN_PRICECHARTING_INTERVAL_MS,
      normalizePositiveInteger(pick(priceChartingRateLimitMs, existing?.pricecharting_rate_limit_ms, MIN_PRICECHARTING_INTERVAL_MS), MIN_PRICECHARTING_INTERVAL_MS)
    ),
    ebay_browse_enabled: Boolean(pick(eBayBrowseEnabled, existing?.ebay_browse_enabled, false)),
    ebay_browse_api_url: pick(eBayBrowseApiUrl, existing?.ebay_browse_api_url, DEFAULT_EBAY_BROWSE_API_URL),
    ebay_browse_client_id: resolveStoredCredential({ value: eBayBrowseClientId, clear: clearEBayBrowseClientId, stored: existing?.ebay_browse_client_id }) ?? '',
    ebay_browse_client_secret_encrypted: finalEbayBrowseClientSecret,
    ebay_browse_marketplace_id: pick(eBayBrowseMarketplaceId, existing?.ebay_browse_marketplace_id, DEFAULT_EBAY_MARKETPLACE_ID),
    keyUpdates: {
      barcode: hasCredentialInput(barcodeApiKey),
      tmdb: hasCredentialInput(tmdbApiKey),
      plex: hasCredentialInput(plexApiKey),
      books: hasCredentialInput(booksApiKey),
      audio: hasCredentialInput(audioApiKey),
      games: hasCredentialInput(gamesApiKey),
      gamesClientSecret: hasCredentialInput(gamesClientSecret),
      comics: hasCredentialInput(comicsApiKey),
      cwaPassword: hasCredentialInput(cwaPassword),
      kavita: hasCredentialInput(kavitaApiKey),
      vision: hasCredentialInput(visionApiKey),
      pricecharting: hasCredentialInput(priceChartingApiKey),
      ebayBrowseClientSecret: hasCredentialInput(eBayBrowseClientSecret)
    },
    keyClears: {
      barcode: clearBarcodeApiKey === true,
      tmdb: clearTmdbApiKey === true,
      plex: clearPlexApiKey === true,
      books: clearBooksApiKey === true,
      audio: clearAudioApiKey === true,
      games: clearGamesApiKey === true,
      gamesClientSecret: clearGamesClientSecret === true,
      comics: clearComicsApiKey === true,
      cwaPassword: clearCwaPassword === true,
      kavita: clearKavitaApiKey === true,
      vision: clearVisionApiKey === true,
      pricecharting: clearPriceChartingApiKey === true,
      ebayBrowseClientSecret: clearEBayBrowseClientSecret === true
    }
  };
}

async function upsertSpaceIntegrationState(client, spaceId, nextState) {
  const result = await client.query(
    `INSERT INTO app_integrations (
       space_id,
       barcode_preset, barcode_provider, barcode_api_url, barcode_api_key_encrypted,
       barcode_api_key_header, barcode_query_param,
       tmdb_preset, tmdb_provider, tmdb_api_url, tmdb_api_key_encrypted, tmdb_api_key_header, tmdb_api_key_query_param,
       plex_preset, plex_provider, plex_api_url, plex_server_name, plex_api_key_encrypted, plex_api_key_query_param, plex_library_sections,
       books_preset, books_provider, books_api_url, books_api_key_encrypted, books_api_key_header, books_api_key_query_param,
       audio_preset, audio_provider, audio_api_url, audio_api_key_encrypted, audio_api_key_header, audio_api_key_query_param,
       games_preset, games_provider, games_api_url, games_api_key_encrypted, games_api_key_header, games_api_key_query_param, games_client_id, games_client_secret_encrypted,
       comics_preset, comics_provider, comics_api_url, comics_api_key_encrypted, comics_api_key_header, comics_api_key_query_param, comics_username,
       cwa_opds_url, cwa_base_url, cwa_username, cwa_password_encrypted, cwa_timeout_ms,
       kavita_base_url, kavita_api_key_encrypted, kavita_timeout_ms,
       plex_reconciliation_sync_enabled, plex_reconciliation_sync_interval_minutes, plex_reconciliation_sync_limit,
       plex_readback_refresh_enabled, plex_readback_refresh_interval_minutes, plex_readback_refresh_max_items,
       plex_rating_writeback_enabled, plex_watch_state_writeback_enabled
     ) VALUES (
       $1,
       $2,$3,$4,$5,$6,$7,
       $8,$9,$10,$11,$12,$13,
       $14,$15,$16,$17,$18,$19,$20::jsonb,
       $21,$22,$23,$24,$25,$26,
       $27,$28,$29,$30,$31,$32,
       $33,$34,$35,$36,$37,$38,$39,$40,
       $41,$42,$43,$44,$45,$46,$47,
       $48,$49,$50,$51,$52,
       $53,$54,$55,
       $56,$57,$58,
       $59,$60,$61,
       $62,$63
     )
     ON CONFLICT (space_id) DO UPDATE SET
       barcode_preset = EXCLUDED.barcode_preset,
       barcode_provider = EXCLUDED.barcode_provider,
       barcode_api_url = EXCLUDED.barcode_api_url,
       barcode_api_key_encrypted = EXCLUDED.barcode_api_key_encrypted,
       barcode_api_key_header = EXCLUDED.barcode_api_key_header,
       barcode_query_param = EXCLUDED.barcode_query_param,
       tmdb_preset = EXCLUDED.tmdb_preset,
       tmdb_provider = EXCLUDED.tmdb_provider,
       tmdb_api_url = EXCLUDED.tmdb_api_url,
       tmdb_api_key_encrypted = EXCLUDED.tmdb_api_key_encrypted,
       tmdb_api_key_header = EXCLUDED.tmdb_api_key_header,
       tmdb_api_key_query_param = EXCLUDED.tmdb_api_key_query_param,
       plex_preset = EXCLUDED.plex_preset,
       plex_provider = EXCLUDED.plex_provider,
       plex_api_url = EXCLUDED.plex_api_url,
       plex_server_name = EXCLUDED.plex_server_name,
       plex_api_key_encrypted = EXCLUDED.plex_api_key_encrypted,
       plex_api_key_query_param = EXCLUDED.plex_api_key_query_param,
       plex_library_sections = EXCLUDED.plex_library_sections,
       books_preset = EXCLUDED.books_preset,
       books_provider = EXCLUDED.books_provider,
       books_api_url = EXCLUDED.books_api_url,
       books_api_key_encrypted = EXCLUDED.books_api_key_encrypted,
       books_api_key_header = EXCLUDED.books_api_key_header,
       books_api_key_query_param = EXCLUDED.books_api_key_query_param,
       audio_preset = EXCLUDED.audio_preset,
       audio_provider = EXCLUDED.audio_provider,
       audio_api_url = EXCLUDED.audio_api_url,
       audio_api_key_encrypted = EXCLUDED.audio_api_key_encrypted,
       audio_api_key_header = EXCLUDED.audio_api_key_header,
       audio_api_key_query_param = EXCLUDED.audio_api_key_query_param,
       games_preset = EXCLUDED.games_preset,
       games_provider = EXCLUDED.games_provider,
       games_api_url = EXCLUDED.games_api_url,
       games_api_key_encrypted = EXCLUDED.games_api_key_encrypted,
       games_api_key_header = EXCLUDED.games_api_key_header,
       games_api_key_query_param = EXCLUDED.games_api_key_query_param,
       games_client_id = EXCLUDED.games_client_id,
       games_client_secret_encrypted = EXCLUDED.games_client_secret_encrypted,
       comics_preset = EXCLUDED.comics_preset,
       comics_provider = EXCLUDED.comics_provider,
       comics_api_url = EXCLUDED.comics_api_url,
       comics_api_key_encrypted = EXCLUDED.comics_api_key_encrypted,
       comics_api_key_header = EXCLUDED.comics_api_key_header,
       comics_api_key_query_param = EXCLUDED.comics_api_key_query_param,
       comics_username = EXCLUDED.comics_username,
       cwa_opds_url = EXCLUDED.cwa_opds_url,
       cwa_base_url = EXCLUDED.cwa_base_url,
       cwa_username = EXCLUDED.cwa_username,
       cwa_password_encrypted = EXCLUDED.cwa_password_encrypted,
       cwa_timeout_ms = EXCLUDED.cwa_timeout_ms,
       kavita_base_url = EXCLUDED.kavita_base_url,
       kavita_api_key_encrypted = EXCLUDED.kavita_api_key_encrypted,
       kavita_timeout_ms = EXCLUDED.kavita_timeout_ms,
       plex_reconciliation_sync_enabled = EXCLUDED.plex_reconciliation_sync_enabled,
       plex_reconciliation_sync_interval_minutes = EXCLUDED.plex_reconciliation_sync_interval_minutes,
       plex_reconciliation_sync_limit = EXCLUDED.plex_reconciliation_sync_limit,
       plex_readback_refresh_enabled = EXCLUDED.plex_readback_refresh_enabled,
       plex_readback_refresh_interval_minutes = EXCLUDED.plex_readback_refresh_interval_minutes,
       plex_readback_refresh_max_items = EXCLUDED.plex_readback_refresh_max_items,
       plex_rating_writeback_enabled = EXCLUDED.plex_rating_writeback_enabled,
       plex_watch_state_writeback_enabled = EXCLUDED.plex_watch_state_writeback_enabled
     RETURNING *`,
    [
      spaceId,
      nextState.barcode_preset,
      nextState.barcode_provider,
      nextState.barcode_api_url,
      nextState.barcode_api_key_encrypted,
      nextState.barcode_api_key_header,
      nextState.barcode_query_param,
      nextState.tmdb_preset,
      nextState.tmdb_provider,
      nextState.tmdb_api_url,
      nextState.tmdb_api_key_encrypted,
      nextState.tmdb_api_key_header,
      nextState.tmdb_api_key_query_param,
      nextState.plex_preset,
      nextState.plex_provider,
      nextState.plex_api_url,
      nextState.plex_server_name,
      nextState.plex_api_key_encrypted,
      nextState.plex_api_key_query_param,
      JSON.stringify(Array.isArray(nextState.plex_library_sections) ? nextState.plex_library_sections : []),
      nextState.books_preset,
      nextState.books_provider,
      nextState.books_api_url,
      nextState.books_api_key_encrypted,
      nextState.books_api_key_header,
      nextState.books_api_key_query_param,
      nextState.audio_preset,
      nextState.audio_provider,
      nextState.audio_api_url,
      nextState.audio_api_key_encrypted,
      nextState.audio_api_key_header,
      nextState.audio_api_key_query_param,
      nextState.games_preset,
      nextState.games_provider,
      nextState.games_api_url,
      nextState.games_api_key_encrypted,
      nextState.games_api_key_header,
      nextState.games_api_key_query_param,
      nextState.games_client_id,
      nextState.games_client_secret_encrypted,
      nextState.comics_preset,
      nextState.comics_provider,
      nextState.comics_api_url,
      nextState.comics_api_key_encrypted,
      nextState.comics_api_key_header,
      nextState.comics_api_key_query_param,
      nextState.comics_username,
      nextState.cwa_opds_url,
      nextState.cwa_base_url,
      nextState.cwa_username,
      nextState.cwa_password_encrypted,
      nextState.cwa_timeout_ms,
      nextState.kavita_base_url,
      nextState.kavita_api_key_encrypted,
      nextState.kavita_timeout_ms,
      nextState.plex_reconciliation_sync_enabled,
      nextState.plex_reconciliation_sync_interval_minutes,
      nextState.plex_reconciliation_sync_limit,
      nextState.plex_readback_refresh_enabled,
      nextState.plex_readback_refresh_interval_minutes,
      nextState.plex_readback_refresh_max_items,
      nextState.plex_rating_writeback_enabled,
      nextState.plex_watch_state_writeback_enabled
    ]
  );
  const providerOwnership = await client.query(
    `UPDATE app_integrations
        SET vision_enabled = $2,
            vision_preset = $3,
            vision_provider = $4,
            vision_api_url = $5,
            vision_api_key_encrypted = $6,
            vision_api_key_header = $7,
            pricecharting_enabled = $8,
            pricecharting_api_url = $9,
            pricecharting_api_key_encrypted = $10,
            pricecharting_rate_limit_ms = $11,
            ebay_browse_enabled = $12,
            ebay_browse_api_url = $13,
            ebay_browse_client_id = $14,
            ebay_browse_client_secret_encrypted = $15,
            ebay_browse_marketplace_id = $16
      WHERE space_id = $1
      RETURNING *`,
    [
      spaceId,
      nextState.vision_enabled,
      nextState.vision_preset,
      nextState.vision_provider,
      nextState.vision_api_url,
      nextState.vision_api_key_encrypted,
      nextState.vision_api_key_header,
      nextState.pricecharting_enabled,
      nextState.pricecharting_api_url,
      nextState.pricecharting_api_key_encrypted,
      nextState.pricecharting_rate_limit_ms,
      nextState.ebay_browse_enabled,
      nextState.ebay_browse_api_url,
      nextState.ebay_browse_client_id,
      nextState.ebay_browse_client_secret_encrypted,
      nextState.ebay_browse_marketplace_id
    ]
  );
  return providerOwnership.rows[0] || result.rows[0] || null;
}

router.get('/spaces/:spaceId/integrations', authenticateToken, requireSessionAuth, asyncHandler(async (req, res) => {
  const spaceId = parseSpaceId(req.params.spaceId);
  if (!spaceId) return res.status(400).json({ error: 'Invalid space id' });

  const client = await pool.connect();
  try {
    const space = await requireManageableSpace(client, req, spaceId);
    if (!space) return res.status(404).json({ error: 'Space not found' });
    if (space === false) return res.status(403).json({ error: 'Space management denied' });

    const workspaceRow = await loadIntegrationConfigRow(spaceId, { allowFallback: false });
    const config = await loadScopedIntegrationConfig(spaceId);
    const valuationConfig = await loadWorkspaceValuationIntegrationConfig(spaceId);
    const ocrConfig = await loadWorkspaceOcrIntegrationConfig(spaceId);
    if (workspaceRow?.id && config.decryptWarnings?.length) {
      await withAuthorizedScopeTransaction(pool, { spaceId }, Number(req.user.id), async (scopedClient) => {
        await recordAppIntegrationDecryptWarnings(scopedClient, {
          spaceId,
          actorUserId: Number(req.user.id),
          integrationId: workspaceRow.id,
          warnings: config.decryptWarnings
        });
      });
    }
    res.json(buildSpaceIntegrationPayload(config, { workspaceRow, req, spaceId, valuationConfig, ocrConfig }));
  } finally {
    client.release();
  }
}));

router.get('/spaces/:spaceId/integrations/jobs', authenticateToken, requireSessionAuth, asyncHandler(async (req, res) => {
  const managed = await requireIntegrationManager(req, res);
  if (!managed) return;
  try {
    const jobs = await durableRequestStore.listOperatorJobs({
      spaceId: managed.spaceId,
      actorId: req.user.id,
      jobType: req.query?.jobType || null,
      provider: req.query?.provider || null,
      providerConnectionId: req.query?.providerConnectionId || null,
      limit: req.query?.limit || 20
    });
    return res.json({ jobs });
  } catch (error) {
    if (error?.code === 'durable_job_invalid_input') error.status = 400;
    throw error;
  }
}));

router.get('/spaces/:spaceId/integrations/jobs/:publicId', authenticateToken, requireSessionAuth, asyncHandler(async (req, res) => {
  const managed = await requireIntegrationManager(req, res);
  if (!managed) return;
  try {
    const job = await durableRequestStore.getOperatorJob({
      publicId: req.params.publicId,
      spaceId: managed.spaceId,
      actorId: req.user.id
    });
    if (!job) return res.status(404).json({ error: 'Durable job not found' });
    return res.json({ job });
  } catch (error) {
    if (error?.code === 'durable_job_invalid_input') error.status = 400;
    throw error;
  }
}));

router.post('/spaces/:spaceId/integrations/jobs/:publicId/cancel', authenticateToken, requireSessionAuth, asyncHandler(async (req, res) => {
  const managed = await requireIntegrationManager(req, res);
  if (!managed) return;
  try {
    const existing = await durableRequestStore.getOperatorJob({
      publicId: req.params.publicId,
      spaceId: managed.spaceId,
      actorId: req.user.id
    });
    if (!existing) return res.status(404).json({ error: 'Durable job not found' });
    if (!existing.canCancel) {
      return res.status(409).json({ error: 'Durable job can no longer be cancelled', job: existing });
    }
    const job = await durableRequestStore.requestOperatorCancellation({
      publicId: req.params.publicId,
      spaceId: managed.spaceId,
      actorId: req.user.id
    });
    if (!job) {
      const current = await durableRequestStore.getOperatorJob({
        publicId: req.params.publicId,
        spaceId: managed.spaceId,
        actorId: req.user.id
      });
      return res.status(409).json({ error: 'Durable job can no longer be cancelled', job: current });
    }
    await logActivity(req, 'space.settings.integrations.durable_job.cancel', 'sync_jobs', null, {
      publicId: job.publicId,
      provider: job.provider,
      jobType: job.jobType,
      status: job.status,
      spaceId: managed.spaceId
    });
    return res.json({ job });
  } catch (error) {
    if (error?.code === 'durable_job_invalid_input') error.status = 400;
    throw error;
  }
}));

router.get('/spaces/:spaceId/integrations/bookorbit-connections', authenticateToken, requireSessionAuth, asyncHandler(async (req, res) => {
  const managed = await requireIntegrationManager(req, res);
  if (!managed) return;
  const connections = await bookOrbitConnections.list({
    spaceId: managed.spaceId,
    actorId: req.user.id,
    providerType: 'bookorbit',
    includeArchived: String(req.query?.includeArchived || '').toLowerCase() === 'true'
  });
  res.json({ connections });
}));

router.get('/spaces/:spaceId/integrations/bookorbit-connections/:connectionId/sync-targets', authenticateToken, requireSessionAuth, asyncHandler(async (req, res) => {
  const managed = await requireIntegrationManager(req, res);
  if (!managed) return;
  const connection = await bookOrbitConnections.get({
    spaceId: managed.spaceId,
    actorId: req.user.id,
    connectionId: req.params.connectionId
  });
  if (!connection || connection.providerType !== 'bookorbit') return res.status(404).json({ error: 'BookOrbit connection not found' });
  const targets = await providerSyncTargets.list({
    spaceId: managed.spaceId,
    actorId: req.user.id,
    connectionId: connection.id
  });
  return res.json({ targets });
}));

router.put('/spaces/:spaceId/integrations/bookorbit-connections/:connectionId/sync-target', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => {
  const managed = await requireIntegrationManager(req, res);
  if (!managed) return;
  const connection = await bookOrbitConnections.get({
    spaceId: managed.spaceId,
    actorId: req.user.id,
    connectionId: req.params.connectionId
  });
  if (!connection || connection.providerType !== 'bookorbit') return res.status(404).json({ error: 'BookOrbit connection not found' });
  const libraryId = Number(req.body?.libraryId || 0);
  const library = await pool.query(
    'SELECT id, name FROM libraries WHERE id = $1 AND space_id = $2 AND archived_at IS NULL',
    [libraryId, managed.spaceId]
  );
  if (!library.rows[0]) return res.status(400).json({ error: 'Choose an active library in this workspace' });
  const target = await providerSyncTargets.configureSingle({
    spaceId: managed.spaceId,
    actorId: req.user.id,
    connectionId: connection.id,
    libraryId,
    enabled: req.body?.enabled === true,
    syncIntervalMinutes: req.body?.intervalMinutes
  });
  await logActivity(req, 'space.settings.integrations.bookorbit.sync_target', 'provider_sync_target', null, {
    provider: 'bookorbit',
    connectionId: connection.id,
    libraryId,
    enabled: target.enabled,
    intervalMinutes: target.intervalMinutes,
    spaceId: managed.spaceId
  });
  return res.json({ target: { ...target, libraryName: library.rows[0].name } });
}));

router.post('/spaces/:spaceId/integrations/bookorbit-connections', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => {
  const managed = await requireIntegrationManager(req, res);
  if (!managed) return;
  try {
    const baseUrl = req.body?.baseUrl ?? req.body?.endpointUrl;
    buildBookOrbitEndpoint(baseUrl, req.body?.settings?.catalogPath);
    const connection = await bookOrbitConnections.create({
      spaceId: managed.spaceId,
      actorId: req.user.id,
      providerType: 'bookorbit',
      name: req.body?.name,
      endpoint: baseUrl,
      settings: req.body?.settings || {},
      credentials: req.body?.credentials || {}
    });
    await logActivity(req, 'space.settings.integrations.bookorbit.create', 'provider_connection', null, {
      provider: 'bookorbit',
      connectionId: connection.id,
      spaceId: managed.spaceId
    });
    res.status(201).json({ connection });
  } catch (error) {
    throw normalizeBookOrbitRouteError(error);
  }
}));

router.patch('/spaces/:spaceId/integrations/bookorbit-connections/:connectionId', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => {
  const managed = await requireIntegrationManager(req, res);
  if (!managed) return;
  try {
    const existing = await bookOrbitConnections.get({
      spaceId: managed.spaceId,
      actorId: req.user.id,
      connectionId: req.params.connectionId
    });
    if (!existing || existing.providerType !== 'bookorbit') {
      return res.status(404).json({ error: 'BookOrbit connection not found' });
    }
    const nextBaseUrl = req.body?.baseUrl ?? req.body?.endpointUrl ?? existing.endpointUrl;
    const nextCatalogPath = req.body?.settings?.catalogPath ?? existing.settings?.catalogPath;
    buildBookOrbitEndpoint(nextBaseUrl, nextCatalogPath);
    const connection = await bookOrbitConnections.update({
      spaceId: managed.spaceId,
      actorId: req.user.id,
      connectionId: req.params.connectionId,
      name: req.body?.name,
      endpoint: req.body?.baseUrl ?? req.body?.endpointUrl,
      settings: req.body?.settings
    });
    await logActivity(req, 'space.settings.integrations.bookorbit.update', 'provider_connection', null, {
      provider: 'bookorbit',
      connectionId: connection.id,
      spaceId: managed.spaceId
    });
    return res.json({ connection });
  } catch (error) {
    throw normalizeBookOrbitRouteError(error);
  }
}));

router.put('/spaces/:spaceId/integrations/bookorbit-connections/:connectionId/credentials', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => {
  const managed = await requireIntegrationManager(req, res);
  if (!managed) return;
  try {
    const existing = await bookOrbitConnections.get({
      spaceId: managed.spaceId,
      actorId: req.user.id,
      connectionId: req.params.connectionId
    });
    if (!existing || existing.providerType !== 'bookorbit') {
      return res.status(404).json({ error: 'BookOrbit connection not found' });
    }
    await bookOrbitConnections.setCredentials({
      spaceId: managed.spaceId,
      actorId: req.user.id,
      connectionId: req.params.connectionId,
      credentials: req.body?.credentials
    });
    await logActivity(req, 'space.settings.integrations.bookorbit.credentials.update', 'provider_connection', null, {
      provider: 'bookorbit',
      connectionId: existing.id,
      spaceId: managed.spaceId
    });
    return res.json({ ok: true, credentialsConfigured: true });
  } catch (error) {
    throw normalizeBookOrbitRouteError(error);
  }
}));

router.put('/spaces/:spaceId/integrations/bookorbit-connections/:connectionId/status', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => {
  const managed = await requireIntegrationManager(req, res);
  if (!managed) return;
  try {
    const existing = await bookOrbitConnections.get({
      spaceId: managed.spaceId,
      actorId: req.user.id,
      connectionId: req.params.connectionId
    });
    if (!existing || existing.providerType !== 'bookorbit') {
      return res.status(404).json({ error: 'BookOrbit connection not found' });
    }
    const connection = await bookOrbitConnections.setLifecycle({
      spaceId: managed.spaceId,
      actorId: req.user.id,
      connectionId: req.params.connectionId,
      status: req.body?.status
    });
    await logActivity(req, 'space.settings.integrations.bookorbit.lifecycle.update', 'provider_connection', null, {
      provider: 'bookorbit',
      connectionId: existing.id,
      status: connection.status,
      spaceId: managed.spaceId
    });
    return res.json({ connection });
  } catch (error) {
    throw normalizeBookOrbitRouteError(error);
  }
}));

router.post('/spaces/:spaceId/integrations/bookorbit-connections/:connectionId/test', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => {
  const managed = await requireIntegrationManager(req, res);
  if (!managed) return;
  try {
    const runtime = await bookOrbitConnections.loadRuntime({
      spaceId: managed.spaceId,
      actorId: req.user.id,
      connectionId: req.params.connectionId,
      providerType: 'bookorbit'
    });
    const endpointUrl = buildBookOrbitEndpoint(runtime.connection.endpointUrl, runtime.settings.catalogPath);
    const fetched = await fetchBookOrbitOpdsItems({
      endpointUrl,
      username: runtime.credentials.username,
      password: runtime.credentials.password,
      timeoutMs: runtime.settings.timeoutMs
    }, { maxPages: runtime.settings.maxPages });
    const native = await enrichBookOrbitRowsWithNativeMetadata(fetched.rows.slice(0, 1), {
      baseUrl: runtime.connection.endpointUrl,
      apiKey: runtime.credentials.apiKey,
      timeoutMs: runtime.settings.timeoutMs
    }, { concurrency: 1 });
    await logActivity(req, 'space.settings.integrations.bookorbit.test', 'provider_connection', null, {
      provider: 'bookorbit',
      connectionId: runtime.connection.id,
      pagesFetched: fetched.pagesFetched,
      publications: fetched.rows.length,
      nativeMetadataConfigured: native.configured,
      nativeMetadataAvailable: native.enriched > 0,
      spaceId: managed.spaceId
    });
    return res.json({
      ok: true,
      authenticated: true,
      provider: 'bookorbit',
      connectionId: runtime.connection.id,
      pagesFetched: fetched.pagesFetched,
      publications: fetched.rows.length,
      nativeMetadata: {
        configured: native.configured,
        available: native.enriched > 0,
        providerIdentifiers: native.providerIdentifierRows > 0,
        metadataSource: native.metadataSourceRows > 0,
        editionRelationships: native.editionRelationshipRows > 0
      }
    });
  } catch (error) {
    const normalized = normalizeBookOrbitRouteError(error);
    const status = Number(normalized.status || 0) || (normalized.code === 'OPDS_AUTHENTICATION_FAILED' ? 401 : 502);
    return res.status(status >= 400 && status < 500 ? status : 200).json({
      ok: false,
      authenticated: normalized.code !== 'OPDS_AUTHENTICATION_FAILED',
      provider: 'bookorbit',
      code: normalized.code || 'BOOKORBIT_CONNECTION_TEST_FAILED',
      detail: normalized.message || 'BookOrbit connection test failed'
    });
  }
}));

router.get('/spaces/:spaceId/portability', authenticateToken, requireSessionAuth, asyncHandler(async (req, res) => {
  const spaceId = parseSpaceId(req.params.spaceId);
  if (!spaceId) return res.status(400).json({ error: 'Valid space id is required' });

  const client = await pool.connect();
  try {
    const space = await requireManageableSpace(client, req, spaceId);
    if (space === false) return res.status(403).json({ error: 'Workspace admin access required' });
    if (!space) return res.status(404).json({ error: 'Workspace not found' });
    return res.json(await withAuthorizedScopeTransaction(
      pool,
      { spaceId },
      Number(req.user.id),
      (scopedClient) => buildPortabilityStatus({
        scope: 'workspace',
        spaceId,
        spaceName: space.name || space.slug || `Workspace ${spaceId}`,
        databaseClient: scopedClient
      })
    ));
  } finally {
    client.release();
  }
}));

router.post('/spaces/:spaceId/portability/export', authenticateToken, requireSessionAuth, asyncHandler(async (req, res) => {
  const spaceId = parseSpaceId(req.params.spaceId);
  if (!spaceId) return res.status(400).json({ error: 'Valid space id is required' });

  const client = await pool.connect();
  try {
    const space = await requireManageableSpace(client, req, spaceId);
    if (space === false) return res.status(403).json({ error: 'Workspace admin access required' });
    if (!space) return res.status(404).json({ error: 'Workspace not found' });

    const scope = {
      scope: 'workspace',
      spaceId,
      spaceName: space.name || space.slug || `Workspace ${spaceId}`
    };
    const format = String(req.body?.format || req.query?.format || 'json').trim().toLowerCase();
    if (format === 'csv') {
      const fileKey = String(req.body?.file || req.query?.file || '').trim();
      const archive = await buildPortabilityCsvFileExport(fileKey, scope);
      if (!fileKey) {
        return res.json({
          format: 'collectz.portability.csv.v1',
          scope: archive.payload?.manifest?.scope || null,
          files: archive.files
        });
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${archive.filename}"`);
      res.setHeader('X-CollectZ-Export-Format', 'collectz.portability.csv.v1');
      return res.send(archive.buffer);
    }

    const archive = await buildPortabilityJsonExport(scope);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${archive.filename}"`);
    res.setHeader('X-CollectZ-Export-Format', archive.payload?.manifest?.format || 'collectz.portability.export.v1');
    return res.send(archive.buffer);
  } finally {
    client.release();
  }
}));

router.put('/spaces/:spaceId/integrations', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => {
  const spaceId = parseSpaceId(req.params.spaceId);
  if (!spaceId) return res.status(400).json({ error: 'Invalid space id' });
  if (SPACE_READ_ONLY_FIELDS.some((field) => req.body?.[field] !== undefined)) {
    return res.status(400).json({ error: 'Logs and metrics remain global-only integrations' });
  }
  if (req.body?.priceChartingRateLimitMs !== undefined) {
    const interval = Number(req.body.priceChartingRateLimitMs);
    if (!Number.isInteger(interval) || interval < MIN_PRICECHARTING_INTERVAL_MS) {
      return res.status(400).json({ error: `PriceCharting interval must be an integer >= ${MIN_PRICECHARTING_INTERVAL_MS}ms` });
    }
  }

  const client = await pool.connect();
  try {
    const space = await requireManageableSpace(client, req, spaceId);
    if (!space) return res.status(404).json({ error: 'Space not found' });
    if (space === false) return res.status(403).json({ error: 'Space management denied' });
    const { persisted, nextState } = await withAuthorizedScopeTransaction(
      pool,
      { spaceId },
      Number(req.user.id),
      async (scopedClient) => {
        await scopedClient.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2))', [spaceId, 'app_integrations']);
        const inheritedResult = await scopedClient.query(
          'SELECT * FROM app_integrations WHERE space_id = $1 LIMIT 1 FOR UPDATE',
          [spaceId]
        );
        const inheritedRow = inheritedResult.rows[0] || null;
        const resolvedState = resolveNextSpaceIntegrationState(req.body || {}, inheritedRow || null, spaceId);
        const saved = await upsertSpaceIntegrationState(scopedClient, spaceId, resolvedState);
        await recordAppIntegrationCredentialTransitions(scopedClient, {
          spaceId,
          actorUserId: Number(req.user.id),
          beforeRow: inheritedRow,
          afterRow: saved,
          keyUpdates: resolvedState.keyUpdates,
          keyClears: resolvedState.keyClears
        });
        if (String(resolvedState.comics_provider || '').trim().toLowerCase() === 'metron') {
          await providerIntegrationBindings.ensureMetronBinding({
            spaceId,
            actorId: req.user.id,
            endpointUrl: resolvedState.comics_api_url
          }, scopedClient);
        }
        if (String(resolvedState.cwa_opds_url || '').trim()) {
          await providerIntegrationBindings.ensureCwaBinding({
            spaceId,
            actorId: req.user.id,
            endpointUrl: resolvedState.cwa_opds_url
          }, scopedClient);
        }
        if (String(resolvedState.plex_api_url || '').trim()) {
          await providerIntegrationBindings.ensurePlexBinding({
            spaceId,
            actorId: req.user.id,
            endpointUrl: resolvedState.plex_api_url
          }, scopedClient);
        }
        if (String(resolvedState.kavita_base_url || '').trim()) {
          await providerIntegrationBindings.ensureKavitaBinding({
            spaceId,
            actorId: req.user.id,
            endpointUrl: resolvedState.kavita_base_url
          }, scopedClient);
        }
        return { persisted: saved, nextState: resolvedState };
      }
    );
    const config = await loadScopedIntegrationConfig(spaceId);
    const valuationConfig = await loadWorkspaceValuationIntegrationConfig(spaceId);
    const ocrConfig = await loadWorkspaceOcrIntegrationConfig(spaceId);

    await logActivity(req, 'space.settings.integrations.update', 'app_integrations', persisted?.id || null, {
      spaceId,
      barcodePreset: config.barcodePreset,
      tmdbPreset: config.tmdbPreset,
      plexPreset: config.plexPreset,
      booksPreset: config.booksPreset,
      audioPreset: config.audioPreset,
      gamesPreset: config.gamesPreset,
      comicsPreset: config.comicsPreset,
      cwaEnabled: Boolean(config.cwaOpdsUrl),
      kavitaEnabled: Boolean(config.kavitaBaseUrl),
      visionEnabled: Boolean(ocrConfig.visionEnabled),
      priceChartingEnabled: Boolean(valuationConfig.priceChartingEnabled),
      eBayBrowseEnabled: Boolean(valuationConfig.eBayBrowseEnabled),
      kavitaTimeoutMs: config.kavitaTimeoutMs,
      plexReconciliationSyncSettings: config.plexReconciliationSyncSettings,
      plexReadbackRefreshSettings: config.plexReadbackRefreshSettings,
      plexWritebackSettings: config.plexWritebackSettings,
      keyUpdates: nextState.keyUpdates,
      keyClears: nextState.keyClears
    });

    res.json(buildSpaceIntegrationPayload(config, {
      workspaceRow: persisted,
      req,
      spaceId,
      valuationConfig,
      ocrConfig
    }));
  } catch (error) {
    throw error;
  } finally {
    client.release();
  }
}));

router.post('/spaces/:spaceId/integrations/plex-now-playing-display-token', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => {
  const spaceId = parseSpaceId(req.params.spaceId);
  if (!spaceId) return res.status(400).json({ error: 'Invalid space id' });

  const client = await pool.connect();
  try {
    const space = await requireManageableSpace(client, req, spaceId);
    if (!space) return res.status(404).json({ error: 'Space not found' });
    if (space === false) return res.status(403).json({ error: 'Space management denied' });

    const token = generateNowPlayingDisplayToken();
    const tokenHash = hashNowPlayingDisplayToken(token);
    const result = await client.query(
      `INSERT INTO app_integrations (
         space_id,
         plex_now_playing_display_token_hash,
         plex_now_playing_display_token_created_at,
         plex_now_playing_display_token_last_used_at
       ) VALUES ($1, $2, NOW(), NULL)
       ON CONFLICT (space_id) DO UPDATE SET
         plex_now_playing_display_token_hash = EXCLUDED.plex_now_playing_display_token_hash,
         plex_now_playing_display_token_created_at = EXCLUDED.plex_now_playing_display_token_created_at,
         plex_now_playing_display_token_last_used_at = NULL
       RETURNING *`,
      [spaceId, tokenHash]
    );
    const config = normalizeIntegrationRecord(result.rows[0]);
    await logActivity(req, 'space.settings.integrations.plex_now_playing_display_token.generate', 'app_integrations', config.integrationId, {
      spaceId,
      tokenCreated: true
    });
    return res.json({
      ok: true,
      token,
      displayPath: `/now-playing?token=${encodeURIComponent(token)}`,
      displayApiPath: '/api/plex/now-playing-display',
      plexNowPlayingDisplayToken: shapeNowPlayingDisplayTokenStatus(config)
    });
  } finally {
    client.release();
  }
}));

router.delete('/spaces/:spaceId/integrations/plex-now-playing-display-token', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => {
  const spaceId = parseSpaceId(req.params.spaceId);
  if (!spaceId) return res.status(400).json({ error: 'Invalid space id' });

  const client = await pool.connect();
  try {
    const space = await requireManageableSpace(client, req, spaceId);
    if (!space) return res.status(404).json({ error: 'Space not found' });
    if (space === false) return res.status(403).json({ error: 'Space management denied' });

    const result = await client.query(
      `UPDATE app_integrations
          SET plex_now_playing_display_token_hash = NULL,
              plex_now_playing_display_token_created_at = NULL,
              plex_now_playing_display_token_last_used_at = NULL
        WHERE space_id = $1
        RETURNING *`,
      [spaceId]
    );
    const config = normalizeIntegrationRecord(result.rows[0] || { space_id: spaceId });
    await logActivity(req, 'space.settings.integrations.plex_now_playing_display_token.revoke', 'app_integrations', config.integrationId, {
      spaceId,
      tokenRevoked: true
    });
    return res.json({ ok: true, plexNowPlayingDisplayToken: shapeNowPlayingDisplayTokenStatus(config) });
  } finally {
    client.release();
  }
}));

router.put('/spaces/:spaceId/integrations/plex-now-playing-display-preferences', authenticateToken, requireSessionAuth, asyncHandler(async (req, res) => {
  const spaceId = parseSpaceId(req.params.spaceId);
  if (!spaceId) return res.status(400).json({ error: 'Invalid space id' });

  const client = await pool.connect();
  try {
    const space = await requireManageableSpace(client, req, spaceId);
    if (!space) return res.status(404).json({ error: 'Space not found' });
    if (space === false) return res.status(403).json({ error: 'Space management denied' });

    const preferences = normalizeNowPlayingDisplayPreferences(req.body?.preferences || req.body || {});
    const result = await client.query(
      `INSERT INTO app_integrations (space_id, plex_now_playing_display_preferences)
       VALUES ($1, $2::jsonb)
       ON CONFLICT (space_id) DO UPDATE SET
         plex_now_playing_display_preferences = EXCLUDED.plex_now_playing_display_preferences
       RETURNING id`,
      [spaceId, JSON.stringify(preferences)]
    );
    await logActivity(req, 'space.settings.integrations.plex_now_playing_display_preferences.update', 'app_integrations', result.rows[0]?.id || null, {
      spaceId,
      preferences
    });
    return res.json({ ok: true, plexNowPlayingDisplayPreferences: preferences });
  } finally {
    client.release();
  }
}));

router.post('/spaces/:spaceId/integrations/plex-webhook-receiver-token', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => {
  const spaceId = parseSpaceId(req.params.spaceId);
  if (!spaceId) return res.status(400).json({ error: 'Invalid space id' });

  const client = await pool.connect();
  try {
    const space = await requireManageableSpace(client, req, spaceId);
    if (!space) return res.status(404).json({ error: 'Space not found' });
    if (space === false) return res.status(403).json({ error: 'Space management denied' });

    const token = generatePlexWebhookReceiverToken();
    const tokenHash = hashPlexWebhookReceiverToken(token);
    const result = await client.query(
      `INSERT INTO app_integrations (
         space_id,
         plex_webhook_receiver_token_hash,
         plex_webhook_receiver_token_created_at,
         plex_webhook_receiver_token_last_rotated_at
       ) VALUES ($1, $2, NOW(), NOW())
       ON CONFLICT (space_id) DO UPDATE SET
         plex_webhook_receiver_token_hash = EXCLUDED.plex_webhook_receiver_token_hash,
         plex_webhook_receiver_token_created_at = COALESCE(app_integrations.plex_webhook_receiver_token_created_at, EXCLUDED.plex_webhook_receiver_token_created_at),
         plex_webhook_receiver_token_last_rotated_at = EXCLUDED.plex_webhook_receiver_token_last_rotated_at,
         plex_webhook_receiver_last_received_at = NULL,
         plex_webhook_receiver_last_event = NULL,
         plex_webhook_receiver_last_attempt_at = NULL,
         plex_webhook_receiver_last_attempt_status = NULL,
         plex_webhook_receiver_last_attempt_error = NULL,
         plex_webhook_receiver_last_content_type = NULL,
         plex_webhook_receiver_last_validation_status = NULL,
         plex_webhook_receiver_last_validation_message = NULL,
         plex_webhook_receiver_last_validated_at = NULL
       RETURNING *`,
      [spaceId, tokenHash]
    );
    const config = normalizeIntegrationRecord(result.rows[0]);
    await logActivity(req, 'space.settings.integrations.plex_webhook_receiver_token.generate', 'app_integrations', config.integrationId, {
      spaceId,
      tokenCreated: true
    });
    return res.json({
      ok: true,
      token,
      webhookPath: buildPlexWebhookReceiverPath(token),
      webhookUrl: buildPlexWebhookReceiverUrl(req, token),
      plexWebhookReceiver: shapePlexWebhookReceiverStatus(config, req)
    });
  } finally {
    client.release();
  }
}));

router.delete('/spaces/:spaceId/integrations/plex-webhook-receiver-token', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => {
  const spaceId = parseSpaceId(req.params.spaceId);
  if (!spaceId) return res.status(400).json({ error: 'Invalid space id' });

  const client = await pool.connect();
  try {
    const space = await requireManageableSpace(client, req, spaceId);
    if (!space) return res.status(404).json({ error: 'Space not found' });
    if (space === false) return res.status(403).json({ error: 'Space management denied' });

    const result = await client.query(
      `UPDATE app_integrations
          SET plex_webhook_receiver_token_hash = NULL,
              plex_webhook_receiver_token_created_at = NULL,
              plex_webhook_receiver_token_last_rotated_at = NULL,
              plex_webhook_receiver_last_received_at = NULL,
              plex_webhook_receiver_last_event = NULL,
              plex_webhook_receiver_last_attempt_at = NULL,
              plex_webhook_receiver_last_attempt_status = NULL,
              plex_webhook_receiver_last_attempt_error = NULL,
              plex_webhook_receiver_last_content_type = NULL,
              plex_webhook_receiver_last_validation_status = NULL,
              plex_webhook_receiver_last_validation_message = NULL,
              plex_webhook_receiver_last_validated_at = NULL
        WHERE space_id = $1
        RETURNING *`,
      [spaceId]
    );
    const config = normalizeIntegrationRecord(result.rows[0] || { space_id: spaceId });
    await logActivity(req, 'space.settings.integrations.plex_webhook_receiver_token.revoke', 'app_integrations', config.integrationId, {
      spaceId,
      tokenRevoked: true
    });
    return res.json({ ok: true, plexWebhookReceiver: shapePlexWebhookReceiverStatus(config, req) });
  } finally {
    client.release();
  }
}));

router.post('/spaces/:spaceId/integrations/plex-webhook-receiver-validate', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => {
  const spaceId = parseSpaceId(req.params.spaceId);
  if (!spaceId) return res.status(400).json({ error: 'Invalid space id' });

  const client = await pool.connect();
  try {
    const space = await requireManageableSpace(client, req, spaceId);
    if (!space) return res.status(404).json({ error: 'Space not found' });
    if (space === false) return res.status(403).json({ error: 'Space management denied' });

    const existing = await client.query('SELECT * FROM app_integrations WHERE space_id = $1 LIMIT 1', [spaceId]);
    const config = normalizeIntegrationRecord(existing.rows[0] || { space_id: spaceId });
    const validation = validatePlexWebhookReceiverSetup(config, req);
    const now = new Date();
    const result = await client.query(
      `INSERT INTO app_integrations (
         space_id,
         plex_webhook_receiver_last_validation_status,
         plex_webhook_receiver_last_validation_message,
         plex_webhook_receiver_last_validated_at
       ) VALUES ($1, $2, $3, $4)
       ON CONFLICT (space_id) DO UPDATE SET
         plex_webhook_receiver_last_validation_status = EXCLUDED.plex_webhook_receiver_last_validation_status,
         plex_webhook_receiver_last_validation_message = EXCLUDED.plex_webhook_receiver_last_validation_message,
         plex_webhook_receiver_last_validated_at = EXCLUDED.plex_webhook_receiver_last_validated_at
       RETURNING *`,
      [spaceId, validation.status, validation.detail, now]
    );
    const updatedConfig = normalizeIntegrationRecord(result.rows[0]);
    await logActivity(req, 'space.settings.integrations.plex_webhook_receiver.validate', 'app_integrations', updatedConfig.integrationId, {
      spaceId,
      status: validation.status,
      detail: validation.detail
    });
    return res.json({
      ok: validation.status !== 'failed',
      validation: { ...validation, validatedAt: now.toISOString() },
      plexWebhookReceiver: shapePlexWebhookReceiverStatus(updatedConfig, req)
    });
  } finally {
    client.release();
  }
}));

async function runManagedIntegrationTest(req, res, { section, handler }) {
  const spaceId = parseSpaceId(req.params.spaceId);
  if (!spaceId) return res.status(400).json({ error: 'Invalid space id' });

  const client = await pool.connect();
  try {
    const space = await requireManageableSpace(client, req, spaceId);
    if (!space) return res.status(404).json({ error: 'Space not found' });
    if (space === false) return res.status(403).json({ error: 'Space management denied' });
    const config = await loadScopedIntegrationConfig(spaceId);
    return handler(config);
  } finally {
    client.release();
  }
}

router.post('/spaces/:spaceId/integrations/test-barcode', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => runManagedIntegrationTest(req, res, {
  section: 'barcode',
  handler: async (config) => {
    const testUpc = String(req.body?.upc || '012569828708').trim();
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
    return res.json({ ok: authenticated, authenticated, status, provider: config.barcodeProvider, detail: response.data?.message || response.data?.error || `Provider returned status ${status}` });
  }
})));

router.post('/spaces/:spaceId/integrations/test-tmdb', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => runManagedIntegrationTest(req, res, {
  section: 'tmdb',
  handler: async (config) => {
    try {
      const results = await searchTmdbMovie(String(req.body?.title || 'The Matrix').trim(), req.body?.year || '1999', config);
      return res.json({ ok: true, authenticated: true, status: 200, provider: config.tmdbProvider || 'tmdb', detail: `Received ${results.length} result(s)`, resultCount: results.length });
    } catch (error) {
      logError('Test TMDB integration (space)', error);
      const status = error.response?.status || 502;
      return res.json({ ok: false, authenticated: status !== 401 && status !== 403, status, provider: config.tmdbProvider || 'tmdb', detail: error.response?.data?.status_message || error.response?.data?.message || error.message });
    }
  }
})));

router.post('/spaces/:spaceId/integrations/test-plex', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => runManagedIntegrationTest(req, res, {
  section: 'plex',
  handler: async (config) => {
    if (!config.plexApiUrl) return res.status(400).json({ ok: false, authenticated: false, detail: 'Plex API URL is not configured' });
    if (!config.plexApiKey) return res.status(400).json({ ok: false, authenticated: false, detail: 'Plex API key is not configured' });
    try {
      const sections = await fetchPlexSections(config);
      const movieSections = sections.filter((s) => s.type === 'movie');
      const byType = sections.reduce((acc, s) => {
        const key = s.type || 'unknown';
        acc[key] = (acc[key] || 0) + 1;
        return acc;
      }, {});
      return res.json({ ok: true, authenticated: true, status: 200, provider: config.plexProvider || 'plex', detail: `Connected. Found ${movieSections.length} movie section(s) (${sections.length} total). Types: ${JSON.stringify(byType)}`, sections, movieSections });
    } catch (error) {
      logError('Test Plex integration (space)', error);
      const status = error.response?.status || 502;
      return res.json({ ok: false, authenticated: status !== 401 && status !== 403, status, provider: config.plexProvider || 'plex', detail: error.message });
    }
  }
})));

router.post('/spaces/:spaceId/integrations/test-plex-providers', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => runManagedIntegrationTest(req, res, {
  section: 'plex',
  handler: async (config) => {
    if (!config.plexApiUrl) return res.status(400).json({ ok: false, authenticated: false, detail: 'Plex API URL is not configured' });
    if (!config.plexApiKey) return res.status(400).json({ ok: false, authenticated: false, detail: 'Plex API key is not configured' });
    try {
      const providers = await fetchPlexMediaProviders(config);
      return res.json({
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
      logError('Test Plex provider discovery (space)', error);
      const status = error.response?.status || 502;
      return res.json({
        ok: false,
        authenticated: status !== 401 && status !== 403,
        status,
        provider: config.plexProvider || 'plex',
        path: '/media/providers',
        detail: error.message
      });
    }
  }
})));

router.post('/spaces/:spaceId/integrations/test-plex-now-playing', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => runManagedIntegrationTest(req, res, {
  section: 'plex',
  handler: async (config) => {
    if (!config.plexApiUrl) return res.status(400).json({ ok: false, authenticated: false, detail: 'Plex API URL is not configured' });
    if (!config.plexApiKey) return res.status(400).json({ ok: false, authenticated: false, detail: 'Plex API key is not configured' });
    try {
      const sessions = await fetchPlexNowPlayingSessions(config);
      return res.json({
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
      logError('Test Plex now playing readback (space)', error);
      const status = error.response?.status || 502;
      return res.json({
        ok: false,
        authenticated: status !== 401 && status !== 403,
        status,
        provider: config.plexProvider || 'plex',
        path: '/status/sessions',
        detail: error.message
      });
    }
  }
})));

router.post('/spaces/:spaceId/integrations/test-books', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => runManagedIntegrationTest(req, res, {
  section: 'books',
  handler: async (config) => {
    if (!config.booksApiUrl) return res.status(400).json({ ok: false, authenticated: false, detail: 'Books API URL is not configured' });
    try {
      const results = await searchBooksByTitle(String(req.body?.title || 'Dust').trim(), config, 5, String(req.body?.author || 'Hugh Howey').trim());
      return res.json({ ok: true, authenticated: true, status: 200, provider: config.booksProvider || 'googlebooks', detail: `Received ${results.length} result(s)`, resultCount: results.length });
    } catch (error) {
      logError('Test books integration (space)', error);
      const status = error.status || error.response?.status || 502;
      return res.json({ ok: false, authenticated: status !== 401 && status !== 403, status, provider: config.booksProvider || 'googlebooks', detail: error.message });
    }
  }
})));

router.post('/spaces/:spaceId/integrations/test-audio', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => runManagedIntegrationTest(req, res, {
  section: 'audio',
  handler: async (config) => {
    if (!config.audioApiUrl) return res.status(400).json({ ok: false, authenticated: false, detail: 'Audio API URL is not configured' });
    try {
      const results = await searchAudioByTitle(String(req.body?.title || 'Kind of Blue').trim(), config, 5, String(req.body?.artist || 'Miles Davis').trim());
      return res.json({ ok: true, authenticated: true, status: 200, provider: config.audioProvider || 'discogs', detail: `Received ${results.length} result(s)`, resultCount: results.length });
    } catch (error) {
      logError('Test audio integration (space)', error);
      const status = error.status || error.response?.status || 502;
      return res.json({ ok: false, authenticated: status !== 401 && status !== 403, status, provider: config.audioProvider || 'discogs', detail: error.message });
    }
  }
})));

router.post('/spaces/:spaceId/integrations/test-games', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => runManagedIntegrationTest(req, res, {
  section: 'games',
  handler: async (config) => {
    if (!config.gamesApiUrl) return res.status(400).json({ ok: false, authenticated: false, detail: 'Games API URL is not configured' });
    try {
      const results = await searchGamesByTitle(String(req.body?.title || 'Halo').trim(), config, 5);
      return res.json({ ok: true, authenticated: true, status: 200, provider: config.gamesProvider || 'igdb', detail: `Received ${results.length} result(s)`, resultCount: results.length });
    } catch (error) {
      logError('Test games integration (space)', error);
      const status = error.status || error.response?.status || 502;
      return res.json({ ok: false, authenticated: status !== 401 && status !== 403, status, provider: config.gamesProvider || 'igdb', detail: error.message });
    }
  }
})));

router.post('/spaces/:spaceId/integrations/test-comics', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => runManagedIntegrationTest(req, res, {
  section: 'comics',
  handler: async (config) => {
    if (!config.comicsApiUrl) return res.status(400).json({ ok: false, authenticated: false, detail: 'Comics API URL is not configured' });
    try {
      const results = await searchComicsByTitle(String(req.body?.title || 'Batman').trim(), config, 5);
      let collectionCount = null;
      if (String(config.comicsProvider || '').toLowerCase() === 'metron') {
        try {
          const collection = await fetchMetronCollectionIssues(config, { limit: 250 });
          collectionCount = collection.issues.length;
        } catch (_collectionError) {
          collectionCount = null;
        }
      }
      return res.json({ ok: true, authenticated: true, status: 200, provider: config.comicsProvider || 'metron', detail: collectionCount === null ? `Received ${results.length} result(s)` : `Received ${results.length} result(s), collection access ok (${collectionCount} issue(s) sampled)`, resultCount: results.length, collectionCount });
    } catch (error) {
      logError('Test comics integration (space)', error);
      const status = error.status || error.response?.status || 502;
      return res.json({ ok: false, authenticated: status !== 401 && status !== 403, status, provider: config.comicsProvider || 'metron', detail: error.message });
    }
  }
})));

router.post('/spaces/:spaceId/integrations/test-cwa', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => runManagedIntegrationTest(req, res, {
  section: 'cwa',
  handler: async () => res.status(410).json({ ok: false, authenticated: false, status: 410, provider: 'cwa_opds', detail: 'CWA OPDS integration testing is deferred and currently disabled.' })
})));

router.post('/spaces/:spaceId/integrations/test-ebay', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => runManagedIntegrationTest(req, res, {
  section: 'ebay',
  handler: async (config) => {
    if (!config.eBayBrowseEnabled) {
      return res.status(400).json({
        ok: false,
        authenticated: false,
        provider: 'ebay_browse',
        detail: 'Enable and save eBay Browse before testing the connection.'
      });
    }
    if (!config.eBayBrowseClientId || !config.eBayBrowseClientSecret) {
      return res.status(400).json({
        ok: false,
        authenticated: false,
        provider: 'ebay_browse',
        detail: 'eBay Browse Client ID and Client Secret are required.'
      });
    }

    try {
      await getEbayApplicationToken(config, { bypassCache: true });
      const environment = deriveEbayTokenUrl(config.eBayBrowseApiUrl) === 'https://api.sandbox.ebay.com/identity/v1/oauth2/token'
        ? 'sandbox'
        : 'production';
      return res.json({
        ok: true,
        authenticated: true,
        status: 200,
        provider: 'ebay_browse',
        environment,
        marketplaceId: config.eBayBrowseMarketplaceId || DEFAULT_EBAY_MARKETPLACE_ID,
        detail: `eBay ${environment} credentials authenticated successfully.`
      });
    } catch (error) {
      logError('Test eBay Browse integration (space)', error);
      const rejected = /rejected with 4\d\d/.test(String(error.message || ''));
      return res.status(rejected ? 200 : 502).json({
        ok: false,
        authenticated: false,
        status: rejected ? 401 : 502,
        provider: 'ebay_browse',
        detail: rejected
          ? 'eBay rejected the saved Client ID and Client Secret for this environment.'
          : 'eBay could not complete the credential check. Try again shortly.'
      });
    }
  }
})));

router.post('/spaces/:spaceId/integrations/test-kavita', authenticateToken, requireSessionAuth, requireRecentReauthentication, asyncHandler(async (req, res) => runManagedIntegrationTest(req, res, {
  section: 'kavita',
  handler: async (storedConfig) => {
    const config = {
      ...storedConfig,
      kavitaBaseUrl: req.body?.kavitaBaseUrl !== undefined
        ? normalizeKavitaBaseUrl(req.body.kavitaBaseUrl)
        : storedConfig.kavitaBaseUrl,
      kavitaApiKey: req.body?.kavitaApiKey || storedConfig.kavitaApiKey,
      kavitaTimeoutMs: Math.max(
        1000,
        normalizePositiveInteger(req.body?.kavitaTimeoutMs || storedConfig.kavitaTimeoutMs, 20000)
      )
    };
    try {
      const result = await testKavitaConnection(config);
      return res.json(result);
    } catch (error) {
      logError('Test Kavita integration (space)', error);
      const status = error.status || error.response?.status || 502;
      return res.status(status >= 400 && status < 500 ? status : 200).json({
        ok: false,
        authenticated: status !== 401 && status !== 403,
        status,
        provider: 'kavita',
        detail: error.response?.data?.message || error.response?.data?.error || error.message
      });
    }
  }
})));

module.exports = router;
