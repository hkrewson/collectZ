const express = require('express');
const multer = require('multer');
const path = require('path');
const crypto = require('crypto');
const axios = require('axios');
const pool = require('../db/pool');
const { createComicVineIdentityReview } = require('../services/comicVineIdentityReview');
const { withAuthorizedScopeTransaction } = require('../db/scopeBroker');
const { asyncHandler } = require('../middleware/errors');
const { authenticateToken, requireRole, requireSessionAuth, requireRecentReauthentication } = require('../middleware/auth');
const {
  validate,
  mediaCreateSchema,
  mediaUpdateSchema,
  mediaBulkDeleteSchema,
  mediaLoanCreateSchema,
  mediaLoanUpdateSchema,
  mediaLoanReturnSchema,
  mediaLoanReminderSendSchema,
  mediaValuationRefreshSchema,
  kavitaMetadataWritebackPreviewSchema,
  kavitaMetadataWritebackApplySchema,
  kavitaProgressWriteSchema,
  kavitaProgressResetSchema,
  kavitaChapterReadStateSchema,
  mediaMergePreviewSchema,
  mediaMergeApplySchema,
  mediaMergeRevertSchema,
  collectionMergeApplySchema,
  collectionMergeRevertSchema,
  MANUAL_MERGE_REJECTION_REASON_CODES,
  mediaMergeRecommendationRejectSchema,
  mediaMergeRecommendationDeferSchema,
  mediaMergeRecommendationRestoreSchema,
  simpleSearchSchema,
  titleAuthorSearchSchema,
  titleArtistSearchSchema,
  providerObservationFieldReviewSchema,
  comicLookupSchema,
  comicVineIdentityConfirmSchema,
  bookOrbitComicLinkListSchema,
  bookOrbitComicLinkCompareSchema,
  bookOrbitComicLinkConfirmSchema,
  upcLookupSchema,
  barcodeLookupSchema,
  barcodeImportSchema,
  signatureRecordCreateSchema,
  signatureRecordUpdateSchema
} = require('../middleware/validate');
const {
  loadScopedIntegrationConfig,
  loadWorkspaceValuationIntegrationConfig,
  loadWorkspaceComicsIntegrationConfig,
  loadWorkspaceKavitaIntegrationConfig,
  normalizePlexReconciliationSyncSettings,
  normalizePlexReadbackRefreshSettings
} = require('../services/integrations');
const {
  searchTmdbMovie,
  searchTmdbMulti,
  fetchTmdbMovieDetails,
  fetchTmdbTvShowSeasonSummary,
  fetchTmdbTvSeasonDetails
} = require('../services/tmdb');
const { normalizeBarcodeMatches } = require('../services/barcode');
const {
  fetchPlexLibraryItems,
  fetchPlexMetadataItem,
  fetchPlexWatchStateSnapshot,
  fetchPlexRatingSnapshot,
  sendPlexRatingWriteback,
  sendPlexWatchedStateWriteback,
  fetchPlexShowSeasons,
  fetchPlexShowSeasonVariants,
  fetchPlexSeasonEpisodeStates
} = require('../services/plex');
const { searchBooksByTitle, searchBooksByIsbn } = require('../services/books');
const { searchAudioByTitle } = require('../services/audio');
const { searchGamesByTitle } = require('../services/games');
const { searchComicsByTitle, fetchMetronCollectionIssues, fetchMetronIssueDetails, pushMetronCollectionIssue } = require('../services/comics');
const { parseCsvText } = require('../services/csv');
const { prepareStaging, safeFilename, normalizeRow, validateNormalized, STAGED_IMPORT_FIELDS } = require('../services/importStaging');
const { buildImportCsvTemplate } = require('../services/importCsvTemplates');
const { buildStagedMatchSnapshot, candidateKeys } = require('../services/importStagingReview');
const { buildStagedImportItem, ensureStagedNativeTargets, findSelectedCandidate, plannedActionFromKey, safeApplyFailure } = require('../services/importStagingApply');
const { buildStagedEnrichmentPreview } = require('../services/importStagingEnrichment');
const { fetchCwaOpdsItems } = require('../services/cwa');
const {
  buildBookOrbitEndpoint,
  fetchBookOrbitOpdsItems,
  prepareBookOrbitImportRows,
  enrichBookOrbitRowsWithNativeMetadata,
  fetchBookOrbitNativeCover
} = require('../services/bookOrbit');
const { createBookOrbitComicLinkService } = require('../services/bookOrbitComicLinks');
const BOOKORBIT_NATIVE_IMPORT_FIELDS = Object.freeze([
  'bookorbit_book_id', 'bookorbit_native_metadata', 'bookorbit_google_id',
  'bookorbit_metadata_source_provider', 'bookorbit_metadata_source_item_id',
  'bookorbit_goodreads_id', 'bookorbit_amazon_id', 'bookorbit_hardcover_id',
  'bookorbit_open_library_id', 'bookorbit_itunes_id', 'bookorbit_audible_id',
  'bookorbit_librofm_id', 'bookorbit_kobo_id', 'bookorbit_comicvine_id',
  'bookorbit_ranobedb_id', 'bookorbit_lubimyczytac_id', 'bookorbit_aladin_id',
  'bookorbit_letterer', 'bookorbit_cover_artist', 'bookorbit_characters',
  'bookorbit_teams', 'bookorbit_locations', 'bookorbit_story_arcs',
  'bookorbit_cover_version', 'bookorbit_cover_source', 'bookorbit_cover_updated_at',
  'bookorbit_cover_width', 'bookorbit_cover_height'
]);
const {
  authenticateKavita,
  fetchKavitaCoverImage,
  fetchKavitaImportItems,
  fetchKavitaReaderProgress,
  updateKavitaReaderProgress,
  markKavitaReaderChapterRead,
  fetchKavitaReaderChapterInfo,
  fetchKavitaReaderImage,
  fetchKavitaSeriesMetadata,
  fetchKavitaSeriesVolumes,
  updateKavitaSeriesMetadata,
  updateKavitaChapterMetadata
} = require('../services/kavita');
const {
  SERIES_WRITEBACK_FIELDS,
  CHAPTER_WRITEBACK_FIELDS,
  buildKavitaMetadataWritebackPreview,
  buildKavitaSeriesMetadataWritebackPayload,
  buildKavitaChapterMetadataWritebackPayload
} = require('../services/kavitaWritebackContract');
const {
  buildKavitaProgressWritePayload,
  buildKavitaResetProgressPayload,
  buildKavitaChapterReadStatePayload,
  normalizeKavitaProgressReadback
} = require('../services/kavitaProgressContract');
const { mapDeliciousItemTypeToMediaType } = require('../services/importMapping');
const { normalizeDeliciousRow } = require('../services/deliciousNormalize');
const { normalizeIdentifierSet, normalizeIsbn } = require('../services/importIdentifiers');
const { syncNormalizedMetadataForMedia } = require('../services/mediaTaxonomy');
const { normalizeTypeDetails } = require('../services/typeDetails');
const {
  applyMediaReviewClues,
  buildMissingIdentifierReviewSql,
  buildSparseMetadataReviewSql
} = require('../services/reviewClues');
const {
  buildBookNormalizationIdentity,
  buildComicNormalizationIdentity,
  CANONICAL_SELECTION_REASON,
  chooseCanonicalRow,
  normalizeText,
  normalizeIssueToken
} = require('../services/bookComicNormalization');
const {
  assessMovieDiscoveryConflictReasons,
  buildGenericManualMergeIdentity,
  isStructuredTitlePairUnsafeForSharedCoverDiscovery,
  normalizeMovieDiscoveryTitle
} = require('../services/manualMergeRecommendations');
const {
  buildMediaIdentityAliasKey
} = require('../services/mediaIdentityAliases');
const {
  ALL_DISPLAY_FORMAT_LABELS,
  getOwnedFormatOptions,
  getOwnedFormatLabel,
  normalizeOwnedFormatValue,
  normalizeOwnedFormats,
  sortOwnedFormats,
  derivePrimaryFormat,
  buildOwnedFormatsPayload,
  buildMergedOwnedFormatsPayload
} = require('../services/mediaFormats');
const { formatSyncJob } = require('../services/syncJobs');
const { WORK_CONSOLIDATION_TYPES, WORK_METADATA_FIELDS, loadWorkPair, reviewWorkConsolidation, applyWorkConsolidation, undoWorkConsolidation, listWorkConsolidations } =
  require('../services/workConsolidation');
const { EDITION_CONSOLIDATION_TYPES, getEditionConsolidation, applyEditionConsolidation, undoEditionConsolidation } = require('../services/editionConsolidation');
const { listReviewedEditions } = require('../services/editionReadback');
const {
  summarizeRecord: summarizeConsolidationRecord,
  findLibraryDuplicateCandidates,
  listLibrarySuggestionDecisions,
  readConsolidationSide,
  buildDistinctEditionsPlan
} = require('../services/libraryConsolidation');
const { logError, logActivity } = require('../services/audit');
const {
  recordImportJobEvent,
  recordImportEnrichmentEvent,
  recordProviderIdentityCompatibilityEvent
} = require('../services/metrics');
const { uploadBuffer } = require('../services/storage');
const {
  loadSignatureRecordsForOwner,
  createSignatureRecord,
  updateSignatureRecord,
  updateSignatureProofPath,
  addSignatureProof,
  updateSignatureProofMetadata,
  archiveSignatureProof,
  archiveSignatureRecord,
  setPrimarySignatureRecord,
  syncPrimarySignatureRecord,
  buildLegacyMediaSignature
} = require('../services/signatures');
const { buildCollectibleTraits } = require('../services/collectibleTraits');
const { loadTraitRecords, loadTraitRecordsForOwner } = require('../services/collectibleTraitRecords');
const {
  applyProviderObservationPreview,
  appendProviderObservationFieldReview,
  listProviderSourceObservations,
  listProviderObservationProposals,
  loadBookOrbitIdentityRematchPreview,
  loadProviderObservationApplyPreview
} = require('../services/providerSourceObservations');
const { resolveScopeContext, appendScopeSql, extractScopeHints } = require('../db/scopeContext');
const { isFeatureEnabledForSpace } = require('../services/featureFlags');
const { createMetronImportIdentityModule } = require('../services/metronImportIdentity');
const { createCwaImportIdentityModule } = require('../services/cwaImportIdentity');
const { createPlexImportIdentityModule } = require('../services/plexImportIdentity');
const { createBookOrbitImportIdentityModule } = require('../services/bookOrbitImportIdentity');
const { createKavitaImportIdentityModule } = require('../services/kavitaImportIdentity');
const { createBookOrbitAdapterRegistry } = require('../services/bookOrbitIdentity');
const { createProviderConnectionService } = require('../services/providerConnections');
const { enforceScopeAccess } = require('../middleware/scopeAccess');
const { createRequireWorkspaceContentManageForMutation } = require('../middleware/workspacePermission');
const { ensureUserDefaultScope } = require('../services/libraries');
const { refreshMediaValuation } = require('../services/valuations');
const {
  buildLoanReminderPhase,
  wasLoanReminderSentToday,
  formatMediaLoanRow,
  sendReminderForLoanRow,
  runAutomaticLoanReminderSweep
} = require('../services/loanReminders');
const { runManualMediaMergeApply, runManualMediaMergeRevert } = require('../scripts/repair-book-comic-duplicates');
const {
  createAuthorizedDurableRequestStore,
  createAuthorizedDurableWorkerStore,
  createAuthorizedInlineImportJobStore,
  createAuthorizedSyncJobReadStore,
  createAuthorizedPlexWebhookWorkerStore
} = require('../services/durableJobs');
const { createDurableJobWorker } = require('../services/durableJobWorker');
const { createProviderSyncTargetStore } = require('../services/providerSyncTargets');

const router = express.Router();
const READ_ONLY_MEDIA_POST_PATTERNS = Object.freeze([
  /^\/[^/]+\/kavita-writeback-preview$/,
  /^\/merge-preview$/,
  /^\/search-tmdb$/,
  /^\/tmdb\/trace-match$/,
  /^\/enrich\/(book|audio|game|comic)\/search$/,
  /^\/lookup-upc$/,
  /^\/import-staging\/[^/]+\/rows\/[^/]+\/enrichment-preview$/
]);
const requireWorkspaceContentManageForMutation = createRequireWorkspaceContentManageForMutation({
  pool,
  readOnlyPostPatterns: READ_ONLY_MEDIA_POST_PATTERNS
});
const metronImportIdentity = createMetronImportIdentityModule({ pool });
const cwaImportIdentity = createCwaImportIdentityModule({ pool });
const plexImportIdentity = createPlexImportIdentityModule({ pool });
const bookOrbitImportIdentity = createBookOrbitImportIdentityModule({ pool });
const kavitaImportIdentity = createKavitaImportIdentityModule({ pool });
const bookOrbitConnections = createProviderConnectionService({
  pool,
  adapterRegistry: createBookOrbitAdapterRegistry()
});
const comicVineIdentityReview = createComicVineIdentityReview({ pool });
const bookOrbitComicLinks = createBookOrbitComicLinkService({ pool, connections: bookOrbitConnections });
const durableRequestStore = createAuthorizedDurableRequestStore({ pool });
const durableWorkerStore = createAuthorizedDurableWorkerStore({ pool });
const inlineImportJobStore = createAuthorizedInlineImportJobStore({
  pool,
  allowedJobsByProvider: {
    csv_generic: 'media_import',
    csv_calibre: 'media_import',
    cwa_opds: 'media_import',
    kavita: 'media_import',
    csv_delicious: 'media_import',
    plex: 'media_import',
    metron: 'import'
  }
});
const syncJobReadStore = createAuthorizedSyncJobReadStore({ pool });

function bindSyncJobReader(req) {
  const scopeContext = resolveScopeContext(req);
  return syncJobReadStore.bind({
    actorId: req.user.id,
    spaceId: scopeContext.spaceId,
    creatorOnly: req.user.role !== 'admin'
  });
}

const plexReconciliationPreviewRequestStore = createAuthorizedDurableRequestStore({
  pool,
  allowedJobTypes: ['plex_reconciliation_preview']
});
const plexReconciliationPreviewWorkerStore = createAuthorizedDurableWorkerStore({
  pool,
  allowedJobTypes: ['plex_reconciliation_preview']
});
const valuationRefreshRequestStore = createAuthorizedDurableRequestStore({
  pool,
  allowedJobTypes: ['valuation_refresh']
});
const valuationRefreshWorkerStore = createAuthorizedDurableWorkerStore({
  pool,
  allowedJobTypes: ['valuation_refresh']
});
const plexWebhookWorkerStore = createAuthorizedPlexWebhookWorkerStore({ pool });
const plexWebhookWorkerId = `plex-webhook:${process.pid}:${crypto.randomUUID()}`;
const providerSyncTargets = createProviderSyncTargetStore({ pool });
let plexReconciliationDurableWorker = null;
let plexReconciliationPreviewDurableWorker = null;
let bookOrbitDurableWorker = null;
let valuationRefreshDurableWorker = null;

const ALLOWED_COVER_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

function appendSqlParam(params, value) {
  params.push(value);
  return `$${params.length}`;
}

function appendMetadataKeyMatchSql(params, aliasKey) {
  if (!aliasKey) return '';
  return ` OR mm."key" = ${appendSqlParam(params, aliasKey)}`;
}

function appendMetadataKeyAnySql(params, aliasKeys = []) {
  const keys = [...new Set(aliasKeys.filter(Boolean))];
  if (keys.length === 0) return '';
  return ` OR mm."key" = ANY(${appendSqlParam(params, keys)}::text[])`;
}

function sanitizeUploadFilename(originalName = '') {
  const base = path.basename(String(originalName || '').trim());
  if (!base) return 'upload.bin';
  const sanitized = base.replace(/[^A-Za-z0-9._-]/g, '_');
  return sanitized.slice(-120) || 'upload.bin';
}

const imageFileFilter = (_req, file, cb) => {
  const mimeType = String(file?.mimetype || '').toLowerCase();
  if (!ALLOWED_COVER_MIME_TYPES.has(mimeType)) {
    const error = new multer.MulterError('LIMIT_UNEXPECTED_FILE', file?.fieldname || 'file');
    error.message = 'Unsupported file type. Allowed: JPEG, PNG, WEBP, GIF.';
    return cb(error);
  }
  return cb(null, true);
};

const SINGLE_FILE_UPLOAD_LIMITS = {
  fileSize: 10 * 1024 * 1024,
  files: 1,
  fields: 20,
  fieldNameSize: 100,
  fieldSize: 64 * 1024,
  parts: 25,
  headerPairs: 100
};
const tempUpload = multer({ storage: multer.memoryStorage(), limits: SINGLE_FILE_UPLOAD_LIMITS });
const memoryImageUpload = multer({ storage: multer.memoryStorage(), limits: SINGLE_FILE_UPLOAD_LIMITS, fileFilter: imageFileFilter });

const MEDIA_TYPES = ['movie', 'tv_series', 'tv_episode', 'book', 'audio', 'game', 'comic_book'];
const MERGE_REVIEW_MEDIA_TYPES = new Set(['movie', 'tv_series', 'book', 'audio', 'game', 'comic_book']);
const TV_WATCH_STATES = new Set(['unwatched', 'in_progress', 'completed']);
const SORT_COLUMNS = {
  title: 'title',
  year: 'year',
  format: 'format',
  created_at: 'created_at',
  user_rating: 'user_rating',
  rating: 'rating',
  comic_issue: 'comic_issue'
};
const IMPORT_MATCH_MODES = [
  'matched_by_provider_identity',
  'matched_by_identifier',
  'matched_by_normalization_high',
  'normalization_review_medium',
  'identifier_no_match_fallback_title',
  'fallback_title_only',
  'identifier_conflict',
  'strong_identifier_conflict_guarded'
];
const IMPORT_ENRICHMENT_STATUSES = [
  'enriched',
  'no_match',
  'not_attempted',
  'not_applicable'
];
const IMPORT_AUDIT_OUTCOMES = [
  'new_created',
  'review_candidate_created',
  'duplicate_exact',
  'near_match_update',
  'created_debug_flagged',
  'skipped_invalid',
  'type_transition_review',
  'error',
  'collection_only'
];
const GAME_UPC_FIRST_ENABLED = String(process.env.GAME_UPC_FIRST || 'false').trim().toLowerCase() === 'true';
const PLAYWRIGHT_E2E_BYPASS_TOKEN = String(process.env.PLAYWRIGHT_E2E_BYPASS_TOKEN || '').trim();

function requestHasPlaywrightBypass(req) {
  if (!PLAYWRIGHT_E2E_BYPASS_TOKEN) return false;
  return (
    String(req.headers['x-playwright-e2e-bypass'] || '').trim() === PLAYWRIGHT_E2E_BYPASS_TOKEN
    || String(req.cookies?.playwright_e2e_bypass || '').trim() === PLAYWRIGHT_E2E_BYPASS_TOKEN
  );
}

const parsePlexRatingKeyFromItemKey = (itemKey) => {
  const raw = String(itemKey || '').trim();
  if (!raw) return null;
  const parts = raw.split(':').map((p) => p.trim()).filter(Boolean);
  const last = parts[parts.length - 1] || '';
  if (/^\d+$/.test(last)) return last;
  const match = raw.match(/\/library\/metadata\/(\d+)/i);
  return match?.[1] || null;
};
const DEBUG_LEVEL = Math.max(0, Math.min(2, Number(process.env.DEBUG || 0) || 0));
const isDebugAt = (level) => DEBUG_LEVEL >= level;

function buildImportMatchCounters() {
  return IMPORT_MATCH_MODES.reduce((acc, key) => {
    acc[key] = 0;
    return acc;
  }, {});
}

function incrementImportMatchCounter(counters, mode) {
  if (!counters || !mode || !Object.prototype.hasOwnProperty.call(counters, mode)) return;
  counters[mode] += 1;
}

function buildImportEnrichmentCounters() {
  return IMPORT_ENRICHMENT_STATUSES.reduce((acc, key) => {
    acc[key] = 0;
    return acc;
  }, {});
}

function incrementImportEnrichmentCounter(counters, status) {
  if (!counters || !status || !Object.prototype.hasOwnProperty.call(counters, status)) return;
  counters[status] += 1;
}

function recordImportEnrichmentSummaryMetrics(provider, summary = null) {
  if (!summary || typeof summary !== 'object') return;
  for (const [outcome, count] of Object.entries(summary)) {
    const amount = Number(count || 0);
    if (amount > 0) recordImportEnrichmentEvent(provider, 'pipeline', outcome, amount);
  }
}

function recordPlexEnrichmentMetrics(result = null) {
  if (!result || typeof result !== 'object') return;
  const summary = result.summary || {};
  const posterEnriched = Number(result.tmdbPosterEnriched || 0);
  const posterNoMatch = Number(result.tmdbPosterLookupNoMatch || 0);
  const posterNoImage = Number(result.tmdbPosterLookupNoImage || 0);
  const seasonMisses = Number((summary.enrichmentMisses || []).length || 0);
  const seasonErrors = Number((summary.enrichmentErrors || []).length || 0);
  if (posterEnriched > 0) recordImportEnrichmentEvent('plex', 'tmdb_poster', 'enriched', posterEnriched);
  if (posterNoMatch > 0) recordImportEnrichmentEvent('plex', 'tmdb_poster', 'no_match', posterNoMatch);
  if (posterNoImage > 0) recordImportEnrichmentEvent('plex', 'tmdb_poster', 'no_image', posterNoImage);
  if (seasonMisses > 0) recordImportEnrichmentEvent('plex', 'tmdb_season_summary', 'miss', seasonMisses);
  if (seasonErrors > 0) recordImportEnrichmentEvent('plex', 'tmdb_season_summary', 'error', seasonErrors);
}

function normalizeMergeReviewMediaTypeFilter(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized || normalized === 'all') return null;
  return MERGE_REVIEW_MEDIA_TYPES.has(normalized) ? normalized : null;
}

function normalizeRecommendationFeedbackOutcomeFilter(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized || normalized === 'all') return null;
  return ['rejected', 'deferred'].includes(normalized) ? normalized : null;
}

function buildImportAuditOutcomeCounters() {
  return IMPORT_AUDIT_OUTCOMES.reduce((acc, key) => {
    acc[key] = 0;
    return acc;
  }, {});
}

function incrementImportAuditOutcomeCounter(counters, outcome) {
  if (!counters || !outcome || !Object.prototype.hasOwnProperty.call(counters, outcome)) return;
  counters[outcome] += 1;
}

function resolveImportDecisionProfile({ mediaType, importSource }) {
  const normalizedMediaType = normalizeMediaType(mediaType || 'movie', 'movie');
  const normalizedSource = String(importSource || '').trim().toLowerCase();
  const isDelicious = normalizedSource === 'csv_delicious';
  return {
    mediaType: normalizedMediaType,
    importSource: normalizedSource,
    scoreBase: isDelicious ? 68 : 70,
    fallbackTitleWindow: normalizedMediaType === 'game' ? { min: 50, max: 68 } : { min: 45, max: 70 },
    identifierFallbackWindow: normalizedMediaType === 'game' ? { min: 55, max: 73 } : { min: 50, max: 75 },
    defaultWindow: normalizedMediaType === 'game' ? { min: 42, max: 63 } : { min: 40, max: 65 }
  };
}

function deriveImportConfidenceScore({
  matchMode,
  matchedBy,
  enrichmentStatus,
  mediaType,
  importSource,
  lookupStatus = ''
}) {
  const profile = resolveImportDecisionProfile({ mediaType, importSource });
  let score = profile.scoreBase;
  if (matchMode === 'matched_by_identifier') score += 25;
  if (matchMode === 'matched_by_normalization_high') score += 18;
  if (matchMode === 'normalization_review_medium') score += 6;
  if (matchMode === 'identifier_conflict') score -= 35;
  if (matchMode === 'strong_identifier_conflict_guarded') score -= 32;
  if (matchMode === 'identifier_no_match_fallback_title') score -= 15;
  if (matchMode === 'fallback_title_only') score -= 20;

  if (matchedBy === 'title_year_media_type') score -= 10;
  if (String(matchedBy || '').startsWith('provider_')) score += 8;

  if (enrichmentStatus === 'enriched') score += 8;
  if (enrichmentStatus === 'no_match') score -= 12;
  if (enrichmentStatus === 'not_attempted') score -= 6;

  if (profile.mediaType === 'game' && matchMode === 'identifier_no_match_fallback_title') {
    score -= 4;
  }
  if (profile.mediaType === 'movie' && enrichmentStatus === 'enriched') {
    score += 2;
  }
  if (String(lookupStatus || '').includes('tmdb:no_hit') || String(lookupStatus || '').includes('igdb:no_hit')) {
    score -= 3;
  }

  return Math.max(0, Math.min(100, score));
}

function shouldFlagImportDiagnostic({
  matchMode,
  enrichmentStatus,
  confidenceScore,
  upsertStatus,
  mediaType,
  importSource
}) {
  const profile = resolveImportDecisionProfile({ mediaType, importSource });
  const score = Number.isFinite(Number(confidenceScore)) ? Number(confidenceScore) : 0;
  const noMatch = enrichmentStatus === 'no_match';
  if (matchMode === 'identifier_conflict') return true;
  if (matchMode === 'strong_identifier_conflict_guarded') return true;
  // If a row already created/updated a media record successfully,
  // review queue provides no operator value; keep this in CSV audit only.
  if (upsertStatus === 'created' || upsertStatus === 'updated') return false;
  // Queue only genuinely actionable/ambiguous rows.
  // Low-confidence no-match rows should stay in audit export, not the review queue.
  if (matchMode === 'fallback_title_only') {
    if (noMatch) return false;
    return score >= profile.fallbackTitleWindow.min && score < profile.fallbackTitleWindow.max;
  }
  if (matchMode === 'identifier_no_match_fallback_title') {
    if (noMatch) return false;
    return score >= profile.identifierFallbackWindow.min && score < profile.identifierFallbackWindow.max;
  }
  if (noMatch) return false;
  return score >= profile.defaultWindow.min && score < profile.defaultWindow.max;
}

function deriveImportAuditOutcome({
  upsertStatus,
  matchedBy,
  matchMode,
  diagnosticFlagged
}) {
  if (upsertStatus === 'created') {
    if (matchMode === 'normalization_review_medium') {
      return 'review_candidate_created';
    }
    return diagnosticFlagged ? 'created_debug_flagged' : 'new_created';
  }
  if (upsertStatus === 'updated') {
    const matched = String(matchedBy || '');
    if (
      matchMode === 'matched_by_identifier'
      || matchMode === 'matched_by_normalization_high'
      || matchMode === 'identifier_conflict'
      || matched.startsWith('identifier_')
      || matched.startsWith('provider_')
      || matched === 'external_identity'
    ) {
      return 'duplicate_exact';
    }
    return 'near_match_update';
  }
  if (upsertStatus === 'skipped_collection') return 'collection_only';
  if (upsertStatus === 'error') return 'error';
  return 'skipped_invalid';
}

function deriveImportAuditClassificationDetail({
  upsertStatus,
  matchMode,
  matchedBy,
  enrichmentStatus,
  lookupPath,
  mediaType,
  importSource
}) {
  const type = normalizeMediaType(mediaType || 'movie', 'movie');
  const source = String(importSource || '').trim().toLowerCase() || 'unknown';
  const matched = String(matchedBy || '').trim().toLowerCase();
  const mode = String(matchMode || '').trim().toLowerCase();
  const lookup = String(lookupPath || 'none').trim() || 'none';
  const enrichment = String(enrichmentStatus || 'not_attempted').trim().toLowerCase();
  return [
    `source=${source}`,
    `type=${type}`,
    `upsert=${upsertStatus || 'unknown'}`,
    `mode=${mode || 'none'}`,
    `match=${matched || 'none'}`,
    `enrichment=${enrichment}`,
    `lookup=${lookup}`
  ].join('|');
}

function normalizeMediaType(input, fallback = 'movie') {
  const raw = String(input || '').trim().toLowerCase();
  if (!raw) return fallback;
  if (
    raw === 'tv'
    || raw === 'show'
    || raw === 'series'
    || raw === 'tv_show'
    || raw === 'tvseries'
    || raw === 'tv_series'
    || raw === 'tv-series'
  ) return 'tv_series';
  if (raw === 'tv_episode' || raw === 'episode') return 'tv_episode';
  if (raw === 'movie' || raw === 'film') return 'movie';
  if (raw === 'book' || raw === 'books') return 'book';
  if (raw === 'comic' || raw === 'comics' || raw === 'comic_book' || raw === 'comic-book') return 'comic_book';
  if (raw === 'audio' || raw === 'music' || raw === 'album' || raw === 'cd' || raw === 'vinyl' || raw === 'lp') return 'audio';
  if (raw === 'game' || raw === 'games' || raw === 'video_game' || raw === 'videogame') return 'game';
  if (raw === 'other') return 'comic_book';
  return fallback;
}

function normalizeStrongIdentifierValue(value) {
  return String(value || '').trim();
}

function normalizeStrongIsbnValue(value) {
  return String(value || '').replace(/\D+/g, '').trim();
}

function getCandidateStrongIdentifiers(candidateRow = {}) {
  const typeDetails = candidateRow?.type_details && typeof candidateRow.type_details === 'object'
    ? candidateRow.type_details
    : {};
  return {
    isbn: normalizeStrongIsbnValue(typeDetails.isbn || ''),
    eanUpc: normalizeStrongIdentifierValue(candidateRow.upc || ''),
    tmdbId: normalizeStrongIdentifierValue(candidateRow.tmdb_id || ''),
    providerItemId: normalizeStrongIdentifierValue(typeDetails.provider_item_id || typeDetails.calibre_entry_id || ''),
    providerIssueId: normalizeStrongIdentifierValue(typeDetails.provider_issue_id || '')
  };
}

function getIncomingStrongIdentifiers({ item = {}, normalizedTypeDetails = {}, resolvedIdentifiers = {} } = {}) {
  const typeDetails = normalizedTypeDetails && typeof normalizedTypeDetails === 'object'
    ? normalizedTypeDetails
    : {};
  return {
    isbn: normalizeStrongIsbnValue(resolvedIdentifiers.isbn || typeDetails.isbn || ''),
    eanUpc: normalizeStrongIdentifierValue(resolvedIdentifiers.eanUpc || item.upc || ''),
    tmdbId: normalizeStrongIdentifierValue(item.tmdb_id || ''),
    providerItemId: normalizeStrongIdentifierValue(typeDetails.provider_item_id || typeDetails.calibre_entry_id || item.provider_item_id || ''),
    providerIssueId: normalizeStrongIdentifierValue(typeDetails.provider_issue_id || item.provider_issue_id || '')
  };
}

function assessTitleFallbackStrongIdentifierConflicts({ item = {}, normalizedTypeDetails = {}, resolvedIdentifiers = {}, candidateRow = {} } = {}) {
  const incoming = getIncomingStrongIdentifiers({ item, normalizedTypeDetails, resolvedIdentifiers });
  const candidate = getCandidateStrongIdentifiers(candidateRow);
  const conflicts = [];

  if (incoming.isbn && candidate.isbn && incoming.isbn !== candidate.isbn) conflicts.push('isbn_conflict');
  if (incoming.eanUpc && candidate.eanUpc && incoming.eanUpc !== candidate.eanUpc) conflicts.push('ean_upc_conflict');
  if (incoming.tmdbId && candidate.tmdbId && incoming.tmdbId !== candidate.tmdbId) conflicts.push('tmdb_id_conflict');
  if (incoming.providerItemId && candidate.providerItemId && incoming.providerItemId !== candidate.providerItemId) conflicts.push('provider_item_id_conflict');
  if (incoming.providerIssueId && candidate.providerIssueId && incoming.providerIssueId !== candidate.providerIssueId) conflicts.push('provider_issue_id_conflict');

  return conflicts;
}

function validateTypeSpecificFields(mediaType, payload = {}) {
  const effectiveType = normalizeMediaType(mediaType, 'movie');
  const hasSeason = payload.season_number !== undefined && payload.season_number !== null;
  const hasEpisodeNumber = payload.episode_number !== undefined && payload.episode_number !== null;
  const hasEpisodeTitle = payload.episode_title !== undefined && payload.episode_title !== null && String(payload.episode_title).trim() !== '';
  const hasNetwork = payload.network !== undefined && payload.network !== null && String(payload.network).trim() !== '';
  const hasTvFields = hasSeason || hasEpisodeNumber || hasEpisodeTitle || hasNetwork;

  if (!['tv_series', 'tv_episode'].includes(effectiveType) && hasTvFields) {
    return 'TV-specific fields are only valid for TV media types';
  }
  if (effectiveType === 'tv_series' && (hasEpisodeNumber || hasEpisodeTitle)) {
    return 'TV series entries cannot include episode-specific fields';
  }
  return null;
}

function stripIncompatibleTypeSpecificFields(mediaType, payload = {}) {
  const effectiveType = normalizeMediaType(mediaType, 'movie');
  const cleaned = { ...payload };
  if (!['tv_series', 'tv_episode'].includes(effectiveType)) {
    delete cleaned.season_number;
    delete cleaned.episode_number;
    delete cleaned.episode_title;
    delete cleaned.network;
    return cleaned;
  }
  if (effectiveType === 'tv_series') {
    delete cleaned.episode_number;
    delete cleaned.episode_title;
  }
  return cleaned;
}

function normalizeResolution(value) {
  if (!value || value === 'all') return null;
  const normalized = String(value).trim().toLowerCase();
  if (normalized === '4k') return '4k';
  if (normalized === '1080p') return '1080';
  if (normalized === '720p') return '720';
  if (normalized === 'sd') return 'sd';
  return normalized;
}

function normalizeMediaFormat(formatValue) {
  const normalized = normalizeOwnedFormatValue('movie', formatValue)
    || normalizeOwnedFormatValue('book', formatValue)
    || normalizeOwnedFormatValue('comic_book', formatValue)
    || normalizeOwnedFormatValue('game', formatValue)
    || normalizeOwnedFormatValue('audio', formatValue)
    || normalizeOwnedFormatValue('tv_series', formatValue);
  if (!normalized) {
    return ALL_DISPLAY_FORMAT_LABELS.includes(formatValue) ? formatValue : 'Digital';
  }
  const formatLabel = derivePrimaryFormat('movie', [normalized], null)
    || derivePrimaryFormat('book', [normalized], null)
    || derivePrimaryFormat('comic_book', [normalized], null)
    || derivePrimaryFormat('game', [normalized], null)
    || derivePrimaryFormat('audio', [normalized], null)
    || derivePrimaryFormat('tv_series', [normalized], null);
  return formatLabel || 'Digital';
}

function normalizeOwnedFormatFilterValue(formatValue) {
  return normalizeOwnedFormatValue('movie', formatValue)
    || normalizeOwnedFormatValue('book', formatValue)
    || normalizeOwnedFormatValue('comic_book', formatValue)
    || normalizeOwnedFormatValue('game', formatValue)
    || normalizeOwnedFormatValue('audio', formatValue)
    || normalizeOwnedFormatValue('tv_series', formatValue)
    || null;
}

function parseOwnedFormatsInput(mediaType, rawValue, fallbackFormat = null) {
  if (Array.isArray(rawValue)) {
    return sortOwnedFormats(mediaType, normalizeOwnedFormats(mediaType, rawValue, fallbackFormat));
  }
  const source = String(rawValue || '').trim();
  if (!source) {
    return sortOwnedFormats(mediaType, normalizeOwnedFormats(mediaType, null, fallbackFormat));
  }
  const tokens = source
    .split(/[|,;]+/)
    .map((entry) => String(entry || '').trim())
    .filter(Boolean);
  return sortOwnedFormats(mediaType, normalizeOwnedFormats(mediaType, tokens, fallbackFormat));
}

function normalizeMediaRecord(row = {}) {
  const payload = buildOwnedFormatsPayload(row.media_type || 'movie', row.owned_formats, row.format);
  const persistedTraits = Array.isArray(row.persisted_collectible_traits) ? row.persisted_collectible_traits : [];
  const normalized = {
    ...row,
    owned_formats: payload.ownedFormats,
    format: payload.format,
    cast: row.cast || row.cast_members || null,
    plex_linked: Boolean(row.plex_linked)
  };
  return {
    ...normalized,
    collectible_traits: buildCollectibleTraits({ row: { ...normalized, persisted_collectible_traits: persistedTraits } })
  };
}

async function attachSignaturesToMediaRecord(row = {}) {
  if (!row?.id) return row;
  const signatures = await loadSignatureRecordsForOwner(pool, { ownerType: 'media', ownerId: row.id });
  const persistedTraits = await loadTraitRecordsForOwner(pool, { ownerType: 'media', ownerId: row.id });
  return {
    ...row,
    signatures,
    persisted_collectible_traits: persistedTraits,
    collectible_traits: buildCollectibleTraits({ row: { ...row, persisted_collectible_traits: persistedTraits }, signatures })
  };
}

async function attachPersistedTraitsToMediaRows(rows = []) {
  const mediaRows = Array.isArray(rows) ? rows : [];
  const ids = mediaRows.map((row) => Number(row.id || 0)).filter(Boolean);
  const traitsByOwner = await loadTraitRecords(pool, { ownerType: 'media', ownerIds: ids });
  return mediaRows.map((row) => {
    const persistedTraits = traitsByOwner.get(Number(row.id || 0)) || [];
    return normalizeMediaRecord({ ...row, persisted_collectible_traits: persistedTraits });
  });
}

async function syncMediaPrimarySignature(row = {}, userId = null) {
  if (!row?.id) return null;
  const signature = buildLegacyMediaSignature(row);
  return syncPrimarySignatureRecord(pool, {
    ownerType: 'media',
    ownerId: row.id,
    libraryId: row.library_id || null,
    spaceId: row.space_id || null,
    createdBy: userId,
    signature,
    signed: signature.hasDetails
  });
}

async function syncMediaLegacyFieldsFromSignatures(mediaId) {
  const signatures = await loadSignatureRecordsForOwner(pool, { ownerType: 'media', ownerId: mediaId });
  const primarySignature = signatures.find((signature) => signature.is_primary) || signatures[0] || null;
  const updated = await pool.query(
    `UPDATE media
     SET signed_by = $2,
         signed_role = $3,
         signed_on = $4,
         signed_at = $5,
         signed_proof_path = $6
     WHERE id = $1
     RETURNING *, cast_members AS cast`,
    [
      mediaId,
      primarySignature?.signer_name || null,
      primarySignature?.signer_role || null,
      primarySignature?.signed_on || null,
      primarySignature?.signed_at || null,
      primarySignature?.proof_path || null
    ]
  );
  const row = updated.rows[0] ? normalizeMediaRecord(updated.rows[0]) : null;
  return row ? attachSignaturesToMediaRecord(row) : null;
}

function humanizeMergeSourceToken(value = '') {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized) return null;
  if (normalized.includes('metron')) return 'Metron';
  if (normalized.includes('bookorbit')) return 'BookOrbit';
  if (normalized.includes('cwa_opds') || normalized.includes('opds')) return 'OPDS / Calibre';
  if (normalized.includes('calibre')) return 'Calibre';
  if (normalized === 'csv_delicious') return 'Delicious Library';
  if (normalized === 'csv_generic') return 'CSV Import';
  if (normalized === 'csv_calibre') return 'Calibre CSV';
  if (normalized.includes('delicious')) return 'Delicious Library';
  if (normalized.includes('plex')) return 'Plex';
  if (normalized.startsWith('manual') || normalized.includes('manual')) return 'Manual';
  return normalized
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((token) => token.charAt(0).toUpperCase() + token.slice(1))
    .join(' ');
}

function summarizeMergeSourceRow(row = {}) {
  const typeDetails = row?.type_details && typeof row.type_details === 'object' ? row.type_details : {};
  const importSource = String(row.import_source || '').trim() || null;
  const providerName = String(typeDetails.provider_name || '').trim() || null;
  const sourceProviderLabel = humanizeMergeSourceToken(providerName);
  const sourceImportLabel = humanizeMergeSourceToken(importSource);
  const sourceLabelParts = Array.from(new Set([sourceProviderLabel, sourceImportLabel].filter(Boolean)));
  return {
    id: Number(row.id || 0) || null,
    title: String(row.title || '').trim() || null,
    media_type: String(row.media_type || '').trim() || null,
    year: Number(row.year || 0) || null,
    poster_path: String(row.poster_path || '').trim() || null,
    import_source: importSource,
    type_details: typeDetails,
    provider_name: providerName,
    provider_item_id: String(typeDetails.provider_item_id || '').trim() || null,
    provider_issue_id: String(typeDetails.provider_issue_id || '').trim() || null,
    source_provider_label: sourceProviderLabel,
    source_import_label: sourceImportLabel,
    source_label: sourceLabelParts.join(' · ') || null
  };
}

function formatMergeMatchKind(kind = '', mediaType = '') {
  const normalized = String(kind || '').trim();
  const normalizedMediaType = String(mediaType || '').trim();
  if (normalized === 'shared_cover_path') return 'Matched on shared cover art path';
  if (normalized === 'exact_title') return 'Matched on exact title';
  if (normalized === 'normalized_movie_title') return 'Matched on normalized movie title';
  if (normalized === 'tmdb_id') return 'Matched on TMDB id';
  if (normalized === 'upc') return 'Matched on UPC';
  if (normalized === 'provider_item') return 'Matched on provider item';
  if (normalized === 'title_year') return 'Matched on title and year';
  if (normalized === 'title_only') return 'Matched on title';
  if (normalizedMediaType === 'book') {
    if (normalized === 'isbn') return 'Matched on ISBN';
    if (normalized === 'title_author') return 'Matched on title and author';
    if (normalized === 'title_only') return 'Matched on title';
  }
  if (normalizedMediaType === 'comic_book') {
    if (normalized === 'provider_item') return 'Matched on provider item';
    if (normalized === 'series_issue_volume') return 'Matched on series, issue, and volume';
    if (normalized === 'series_issue') return 'Matched on series and issue';
    if (normalized === 'title_only') return 'Matched on title';
  }
  return 'Matched on normalized record identity';
}

function buildManualMergeRecommendationIdentity(row = {}) {
  const mediaType = String(row.media_type || '').trim();
  if (mediaType === 'book') return buildBookNormalizationIdentity(row);
  if (mediaType === 'comic_book') return buildComicNormalizationIdentity(row);
  return buildGenericManualMergeIdentity(row);
}

function buildRecommendationPairKey(canonicalId, duplicateId) {
  const left = Number(canonicalId || 0);
  const right = Number(duplicateId || 0);
  if (!left || !right) return null;
  const pairLowId = Math.min(left, right);
  const pairHighId = Math.max(left, right);
  return {
    pairLowId,
    pairHighId,
    key: `${pairLowId}:${pairHighId}`
  };
}

function extractComicTitleIssueToken(title = '') {
  const raw = String(title || '').trim();
  if (!raw) return '';
  const directMatch = raw.match(/#\s*([0-9]+[a-z]?)/i);
  if (directMatch?.[1]) return normalizeIssueToken(directMatch[1]);
  const volumeMatch = raw.match(/\bv\d+\s+([0-9]+[a-z]?)\b/i);
  if (volumeMatch?.[1]) return normalizeIssueToken(volumeMatch[1]);
  const trailingMatch = raw.match(/\b([0-9]+[a-z]?)\b\s*$/i);
  if (trailingMatch?.[1]) return normalizeIssueToken(trailingMatch[1]);
  return '';
}

function assessComicRecommendationSuppression(row = {}) {
  if (String(row.media_type || '').trim() !== 'comic_book') return [];
  const typeDetails = row?.type_details && typeof row.type_details === 'object' ? row.type_details : {};
  const issueNumber = normalizeIssueToken(typeDetails.issue_number || '');
  const editionIssue = normalizeIssueToken(String(typeDetails.edition || '').replace(/^issue\s*/i, ''));
  const titleIssue = extractComicTitleIssueToken(row.title || '');
  const reasons = [];
  if (issueNumber && titleIssue && titleIssue !== issueNumber) {
    reasons.push('title_issue_mismatch');
  }
  if (issueNumber && editionIssue && editionIssue !== issueNumber) {
    reasons.push('edition_issue_mismatch');
  }
  return reasons;
}

function buildComicDuplicateGroupSummary(bucket = {}) {
  const rows = Array.isArray(bucket.rows) ? bucket.rows : [];
  if (rows.length < 2) return null;
  const canonical = chooseCanonicalRow(rows);
  if (!canonical) return null;
  const suppressionReasons = Array.from(new Set(rows.flatMap((row) => assessComicRecommendationSuppression(row))));
  return {
    duplicate_group_id: String(bucket.key || ''),
    media_type: 'comic_book',
    confidence: bucket.confidence || null,
    kind: bucket.kind || null,
    summary: formatMergeMatchKind(bucket.kind, 'comic_book'),
    rationale: Array.isArray(bucket.rationale) ? bucket.rationale : [],
    rationale_labels: (Array.isArray(bucket.rationale) ? bucket.rationale : []).map(formatMergeRationaleLabel),
    suppressed: suppressionReasons.length > 0,
    suppression_reasons: suppressionReasons,
    canonical: summarizeMergeSourceRow(canonical),
    duplicates: rows
      .filter((row) => Number(row.id || 0) !== Number(canonical.id || 0))
      .sort((left, right) => Number(left.id || 0) - Number(right.id || 0))
      .map((row) => summarizeMergeSourceRow(row)),
    duplicate_count: rows.length,
    supporting_sources: rows.length,
    series: String(canonical?.type_details?.series || '').trim() || null,
    issue_number: String(canonical?.type_details?.issue_number || '').trim() || null,
    volume: String(canonical?.type_details?.volume || '').trim() || null
  };
}

async function loadScopedSuppressedMergeRecommendationPairs({ scopeContext = null, outcomes = ['rejected'], db = pool } = {}) {
  const normalizedOutcomes = Array.from(new Set((outcomes || [])
    .map((value) => String(value || '').trim().toLowerCase())
    .filter(Boolean)));
  if (normalizedOutcomes.length === 0) return new Set();
  const params = [normalizedOutcomes];
  const suppressedScopeClause = appendScopeSql(params, scopeContext);
  const suppressedResult = await db.query(
    `SELECT pair_low_media_id, pair_high_media_id
       FROM media_merge_recommendation_feedback
      WHERE outcome = ANY($1::text[])${suppressedScopeClause}`,
    params
  );
  return new Set(
    (suppressedResult.rows || []).map((row) => `${Number(row.pair_low_media_id || 0)}:${Number(row.pair_high_media_id || 0)}`)
  );
}

async function loadScopedManualMergeRecommendations({ scopeContext = null, limit = 12, mediaType = null, db = pool } = {}) {
  const cappedLimit = Math.max(1, Math.min(50, Number(limit || 12) || 12));
  const params = [];
  let where = 'WHERE 1=1';
  const normalizedMediaType = normalizeMergeReviewMediaTypeFilter(mediaType);
  if (normalizedMediaType) {
    params.push(normalizedMediaType);
    where += ` AND media_type = $${params.length}`;
  }
  where += appendScopeSql(params, scopeContext);
  const result = await db.query(
    `SELECT id, title, media_type, import_source, type_details, year, upc, tmdb_id, tmdb_media_type
       FROM media
       ${where}
      ORDER BY updated_at DESC, id DESC`,
    params
  );

  const suppressedPairs = await loadScopedSuppressedMergeRecommendationPairs({
    scopeContext,
    outcomes: ['rejected', 'deferred'],
    db
  });

  const buckets = new Map();
  for (const row of result.rows || []) {
    const identity = buildManualMergeRecommendationIdentity(row);
    if (!identity?.key || identity.confidence === 'low') continue;
    const bucket = buckets.get(identity.key) || {
      ...identity,
      media_type: String(row.media_type || '').trim() || null,
      rows: []
    };
    bucket.rows.push(normalizeMediaRecord(row));
    buckets.set(identity.key, bucket);
  }

  const confidenceOrder = { high: 0, medium: 1, low: 2, review: 3 };
  const allItems = Array.from(buckets.values())
    .filter((bucket) => Array.isArray(bucket.rows) && bucket.rows.length > 1)
    .flatMap((bucket) => {
      const canonical = chooseCanonicalRow(bucket.rows);
      if (!canonical) return [];
      if (bucket.media_type === 'comic_book') {
        const suppressionReasons = Array.from(new Set(bucket.rows.flatMap((row) => assessComicRecommendationSuppression(row))));
        if (suppressionReasons.length > 0) return [];
      }
      return bucket.rows
        .filter((row) => Number(row.id) !== Number(canonical.id))
        .sort((left, right) => Number(left.id || 0) - Number(right.id || 0))
        .map((duplicate) => {
          const pairKey = buildRecommendationPairKey(canonical.id, duplicate.id);
          if (!pairKey || suppressedPairs.has(pairKey.key)) return null;
          return {
          recommendation_id: `${bucket.key}:${canonical.id}:${duplicate.id}`,
          pair_key: pairKey.key,
          media_type: bucket.media_type,
          confidence: bucket.confidence,
          kind: bucket.kind,
          key: bucket.key,
          summary: formatMergeMatchKind(bucket.kind, bucket.media_type),
          rationale: Array.isArray(bucket.rationale) ? bucket.rationale : [],
          rationale_labels: (Array.isArray(bucket.rationale) ? bucket.rationale : []).map(formatMergeRationaleLabel),
          canonical: summarizeMergeSourceRow(canonical),
          duplicate: summarizeMergeSourceRow(duplicate),
          canonical_selection: {
            recommended_canonical_id: Number(canonical.id || 0) || null,
            requested_matches_recommended: true,
            selection_reason: CANONICAL_SELECTION_REASON
          }
          };
        })
        .filter(Boolean);
    })
    .sort((left, right) => {
      const confidenceDelta = (confidenceOrder[left.confidence] ?? 99) - (confidenceOrder[right.confidence] ?? 99);
      if (confidenceDelta !== 0) return confidenceDelta;
      const mediaTypeDelta = String(left.media_type || '').localeCompare(String(right.media_type || ''));
      if (mediaTypeDelta !== 0) return mediaTypeDelta;
      return Number(left.canonical?.id || 0) - Number(right.canonical?.id || 0)
        || Number(left.duplicate?.id || 0) - Number(right.duplicate?.id || 0);
    });

  const limitedItems = allItems.slice(0, cappedLimit);
  return {
    summary: {
      total_candidates: allItems.length,
      returned_candidates: limitedItems.length,
      high_confidence: allItems.filter((item) => item.confidence === 'high').length,
      medium_confidence: allItems.filter((item) => item.confidence === 'medium').length
    },
    items: limitedItems
  };
}

async function loadScopedComicDuplicateCandidates({ scopeContext = null, limit = 12, search = '', mediaType = null, db = pool } = {}) {
  const cappedLimit = Math.max(1, Math.min(50, Number(limit || 12) || 12));
  const normalizedMediaType = normalizeMergeReviewMediaTypeFilter(mediaType);
  if (normalizedMediaType && normalizedMediaType !== 'comic_book') {
    return {
      summary: {
        total_groups: 0,
        candidate_groups: 0,
        suppressed_groups: 0,
        returned_groups: 0
      },
      items: [],
      suppressed_items: []
    };
  }
  const normalizedSearch = normalizeText(search || '');
  const params = [];
  const where = `WHERE m.media_type = 'comic_book'
    AND COALESCE(m.type_details->>'series','') <> ''
    AND COALESCE(m.type_details->>'issue_number','') <> ''
    ${appendScopeSql(params, scopeContext, { spaceColumn: 'm.space_id', libraryColumn: 'm.library_id' })}`;
  const result = await db.query(
    `SELECT id, title, media_type, import_source, type_details, year, upc, tmdb_id, tmdb_media_type
       FROM media m
       ${where}
      ORDER BY updated_at DESC, id DESC`,
    params
  );
  const suppressedPairs = await loadScopedSuppressedMergeRecommendationPairs({
    scopeContext,
    outcomes: ['rejected', 'deferred'],
    db
  });

  const buckets = new Map();
  for (const row of result.rows || []) {
    const identity = buildComicNormalizationIdentity(row);
    if (!identity?.key || identity.confidence === 'low') continue;
    const normalizedRow = normalizeMediaRecord(row);
    if (normalizedSearch) {
      const haystack = normalizeText([
        normalizedRow.title || '',
        normalizedRow?.type_details?.series || '',
        normalizedRow?.type_details?.issue_number || '',
        normalizedRow?.type_details?.volume || ''
      ].join(' '));
      if (!haystack.includes(normalizedSearch)) continue;
    }
    const bucket = buckets.get(identity.key) || {
      ...identity,
      rows: []
    };
    bucket.rows.push(normalizedRow);
    buckets.set(identity.key, bucket);
  }

  const summarizedGroups = Array.from(buckets.values())
    .filter((bucket) => Array.isArray(bucket.rows) && bucket.rows.length > 1)
    .map((bucket) => buildComicDuplicateGroupSummary(bucket))
    .map((group) => {
      if (!group?.canonical?.id || !Array.isArray(group.duplicates)) return group;
      const remainingDuplicates = group.duplicates.filter((duplicate) => {
        const pairKey = buildRecommendationPairKey(group.canonical.id, duplicate.id);
        return pairKey ? !suppressedPairs.has(pairKey.key) : false;
      });
      if (remainingDuplicates.length === 0) return null;
      return {
        ...group,
        duplicates: remainingDuplicates,
        duplicate_count: remainingDuplicates.length + 1,
        supporting_sources: remainingDuplicates.length + 1
      };
    })
    .filter(Boolean)
    .sort((left, right) => Number(right.duplicate_count || 0) - Number(left.duplicate_count || 0)
      || String(left.series || '').localeCompare(String(right.series || ''))
      || String(left.issue_number || '').localeCompare(String(right.issue_number || '')));

  const candidateItems = summarizedGroups.filter((item) => !item.suppressed);
  const suppressedItems = summarizedGroups.filter((item) => item.suppressed);
  return {
    summary: {
      total_groups: summarizedGroups.length,
      candidate_groups: candidateItems.length,
      suppressed_groups: suppressedItems.length,
      returned_groups: Math.min(candidateItems.length, cappedLimit)
    },
    items: candidateItems.slice(0, cappedLimit),
    suppressed_items: suppressedItems.slice(0, Math.min(6, suppressedItems.length))
  };
}

async function loadScopedDuplicateDiscoveryCandidates({ scopeContext = null, limit = 12, search = '', mediaId = null, mediaType = null, db = pool } = {}) {
  const cappedLimit = Math.max(1, Math.min(50, Number(limit || 12) || 12));
  const focusedMediaId = Number(mediaId || 0) || null;
  const normalizedSearch = normalizeText(search || '');
  const params = [];
  let where = 'WHERE 1=1';
  const normalizedMediaType = normalizeMergeReviewMediaTypeFilter(mediaType);
  if (normalizedMediaType) {
    params.push(normalizedMediaType);
    where += ` AND media_type = $${params.length}`;
  }
  where += appendScopeSql(params, scopeContext);
  const result = await db.query(
    `SELECT id, title, media_type, import_source, type_details, year, upc, tmdb_id, tmdb_media_type, poster_path,
            original_title, director, cast_members AS cast, runtime
       FROM media
       ${where}
      ORDER BY updated_at DESC, id DESC`,
    params
  );

  const suppressedPairs = await loadScopedSuppressedMergeRecommendationPairs({
    scopeContext,
    outcomes: ['rejected', 'deferred'],
    db
  });
  const strictRecommendationPairs = new Set(
    (await loadScopedManualMergeRecommendations({ scopeContext, limit: 500, mediaType: normalizedMediaType, db })).items.map((item) => item.pair_key).filter(Boolean)
  );
  const comicCandidatePairs = new Set();
  const comicDuplicateGroups = await loadScopedComicDuplicateCandidates({
    scopeContext,
    limit: 500,
    search: '',
    mediaType: normalizedMediaType,
    db
  });
  for (const group of comicDuplicateGroups.items || []) {
    for (const duplicate of group.duplicates || []) {
      const pairKey = buildRecommendationPairKey(group?.canonical?.id, duplicate?.id);
      if (pairKey?.key) comicCandidatePairs.add(pairKey.key);
    }
  }

  const knownPairs = new Set([
    ...suppressedPairs,
    ...strictRecommendationPairs,
    ...comicCandidatePairs
  ]);

  const normalizedRows = (result.rows || []).map((row) => normalizeMediaRecord(row));
  const focusRow = focusedMediaId
    ? normalizedRows.find((row) => Number(row.id || 0) === focusedMediaId) || null
    : null;
  if (focusedMediaId && !focusRow) {
    return {
      summary: {
        total_candidates: 0,
        returned_candidates: 0,
        shared_cover_candidates: 0,
        exact_title_candidates: 0,
        normalized_movie_title_candidates: 0,
        focused_media_id: focusedMediaId,
        focused_title: null
      },
      focus: null,
      items: []
    };
  }

  const candidateMap = new Map();
  const considerPair = (leftRow, rightRow, signal) => {
    const pairKey = buildRecommendationPairKey(leftRow?.id, rightRow?.id);
    if (!pairKey?.key || knownPairs.has(pairKey.key)) return;
    if (String(leftRow?.media_type || '') !== String(rightRow?.media_type || '')) return;
    if (focusedMediaId && ![Number(leftRow?.id || 0), Number(rightRow?.id || 0)].includes(focusedMediaId)) return;
    if (
      signal === 'shared_cover_path'
      && isStructuredTitlePairUnsafeForSharedCoverDiscovery(leftRow?.title || '', rightRow?.title || '')
    ) {
      return;
    }
    if (assessMovieDiscoveryConflictReasons(leftRow, rightRow).length > 0) {
      return;
    }

    const canonical = chooseCanonicalRow([leftRow, rightRow]);
    const duplicate = Number(canonical?.id || 0) === Number(leftRow?.id || 0) ? rightRow : leftRow;
    if (!canonical?.id || !duplicate?.id) return;

    const haystack = normalizeText([
      canonical.title || '',
      duplicate.title || '',
      canonical?.type_details?.series || '',
      duplicate?.type_details?.series || ''
    ].join(' '));
    if (normalizedSearch && !haystack.includes(normalizedSearch)) return;

    const existing = candidateMap.get(pairKey.key);
    if (existing) {
      const existingRank = existing.signal === 'shared_cover_path' ? 0 : 1;
      const nextRank = signal === 'shared_cover_path' ? 0 : 1;
      if (nextRank < existingRank) {
        candidateMap.set(pairKey.key, {
          ...existing,
          signal,
          summary: formatMergeMatchKind(signal, canonical.media_type),
          rationale: signal === 'shared_cover_path'
            ? ['poster_path']
            : signal === 'normalized_movie_title'
              ? ['normalized_movie_title']
              : ['exact_title'],
          rationale_labels: signal === 'shared_cover_path'
            ? ['Poster path']
            : signal === 'normalized_movie_title'
              ? ['Normalized movie title']
              : ['Exact title']
        });
      }
      return;
    }

    candidateMap.set(pairKey.key, {
      discovery_id: `discovery:${signal}:${pairKey.key}`,
      pair_key: pairKey.key,
      media_type: canonical.media_type,
      confidence: signal === 'shared_cover_path' ? 'review' : 'review',
      signal,
      summary: formatMergeMatchKind(signal, canonical.media_type),
      rationale: signal === 'shared_cover_path'
        ? ['poster_path']
        : signal === 'normalized_movie_title'
          ? ['normalized_movie_title']
          : ['exact_title'],
      rationale_labels: signal === 'shared_cover_path'
        ? ['Poster path']
        : signal === 'normalized_movie_title'
          ? ['Normalized movie title']
          : ['Exact title'],
      canonical: summarizeMergeSourceRow(canonical),
      duplicate: summarizeMergeSourceRow(duplicate),
      canonical_selection: {
        recommended_canonical_id: Number(canonical.id || 0) || null,
        requested_matches_recommended: true,
        selection_reason: CANONICAL_SELECTION_REASON
      }
    });
  };

  const posterBuckets = new Map();
  const titleBuckets = new Map();
  const normalizedMovieTitleBuckets = new Map();
  for (const row of normalizedRows) {
    const mediaType = String(row.media_type || '').trim();
    const posterPath = String(row.poster_path || '').trim();
    const normalizedTitle = normalizeText(row.title || '');
    const normalizedMovieTitle = mediaType === 'movie' ? normalizeMovieDiscoveryTitle(row.title || '') : '';
    if (posterPath) {
      const key = `${mediaType}:poster:${posterPath}`;
      const bucket = posterBuckets.get(key) || [];
      bucket.push(row);
      posterBuckets.set(key, bucket);
    }
    if (normalizedTitle) {
      const key = `${mediaType}:title:${normalizedTitle}`;
      const bucket = titleBuckets.get(key) || [];
      bucket.push(row);
      titleBuckets.set(key, bucket);
    }
    if (normalizedMovieTitle) {
      const key = `${mediaType}:normalized_title:${normalizedMovieTitle}`;
      const bucket = normalizedMovieTitleBuckets.get(key) || [];
      bucket.push(row);
      normalizedMovieTitleBuckets.set(key, bucket);
    }
  }

  for (const bucket of posterBuckets.values()) {
    if (bucket.length < 2) continue;
    const sortedRows = [...bucket].sort((left, right) => Number(left.id || 0) - Number(right.id || 0));
    for (let index = 0; index < sortedRows.length - 1; index += 1) {
      for (let offset = index + 1; offset < sortedRows.length; offset += 1) {
        considerPair(sortedRows[index], sortedRows[offset], 'shared_cover_path');
      }
    }
  }

  for (const bucket of titleBuckets.values()) {
    if (bucket.length < 2) continue;
    const sortedRows = [...bucket].sort((left, right) => Number(left.id || 0) - Number(right.id || 0));
    for (let index = 0; index < sortedRows.length - 1; index += 1) {
      for (let offset = index + 1; offset < sortedRows.length; offset += 1) {
        considerPair(sortedRows[index], sortedRows[offset], 'exact_title');
      }
    }
  }

  for (const bucket of normalizedMovieTitleBuckets.values()) {
    if (bucket.length < 2) continue;
    const sortedRows = [...bucket].sort((left, right) => Number(left.id || 0) - Number(right.id || 0));
    for (let index = 0; index < sortedRows.length - 1; index += 1) {
      for (let offset = index + 1; offset < sortedRows.length; offset += 1) {
        considerPair(sortedRows[index], sortedRows[offset], 'normalized_movie_title');
      }
    }
  }

  const confidenceOrder = { review: 0 };
  const signalOrder = { shared_cover_path: 0, exact_title: 1, normalized_movie_title: 2 };
  const allItems = Array.from(candidateMap.values()).sort((left, right) => {
    const signalDelta = (signalOrder[left.signal] ?? 99) - (signalOrder[right.signal] ?? 99);
    if (signalDelta !== 0) return signalDelta;
    const confidenceDelta = (confidenceOrder[left.confidence] ?? 99) - (confidenceOrder[right.confidence] ?? 99);
    if (confidenceDelta !== 0) return confidenceDelta;
    return Number(left.canonical?.id || 0) - Number(right.canonical?.id || 0)
      || Number(left.duplicate?.id || 0) - Number(right.duplicate?.id || 0);
  });
  const limitedItems = allItems.slice(0, cappedLimit);
  return {
    summary: {
      total_candidates: allItems.length,
      returned_candidates: limitedItems.length,
      shared_cover_candidates: allItems.filter((item) => item.signal === 'shared_cover_path').length,
      exact_title_candidates: allItems.filter((item) => item.signal === 'exact_title').length,
      normalized_movie_title_candidates: allItems.filter((item) => item.signal === 'normalized_movie_title').length,
      focused_media_id: focusedMediaId,
      focused_title: focusRow?.title || null
    },
    focus: focusRow ? summarizeMergeSourceRow(focusRow) : null,
    items: limitedItems
  };
}

async function loadScopedCollectionDuplicateGroups({ scopeContext = null, limit = 12, search = '', mediaType = null } = {}) {
  const cappedLimit = Math.max(1, Math.min(50, Number(limit || 12) || 12));
  const normalizedSearch = String(search || '').trim();
  const normalizedMediaType = normalizeMergeReviewMediaTypeFilter(mediaType);
  const params = [];
  let where = 'WHERE 1=1';
  if (normalizedMediaType) {
    params.push(normalizedMediaType);
    where += ` AND c.media_type = $${params.length}`;
  }
  if (normalizedSearch) {
    params.push(`%${normalizedSearch}%`);
    where += ` AND (
      c.name ILIKE $${params.length}
      OR COALESCE(c.source_title, '') ILIKE $${params.length}
    )`;
  }
  where += appendScopeSql(params, scopeContext, {
    spaceColumn: 'c.space_id',
    libraryColumn: 'c.library_id'
  });

  const result = await pool.query(
    `SELECT
       c.id,
       c.name,
       c.media_type,
       c.source_title,
       c.import_source,
       c.expected_item_count,
       c.library_id,
       c.space_id,
       c.created_at,
       c.updated_at,
       l.name AS library_name,
       COUNT(ci.id)::int AS item_count,
       COUNT(ci.id) FILTER (WHERE ci.media_id IS NOT NULL)::int AS linked_item_count
     FROM collections c
     LEFT JOIN collection_items ci ON ci.collection_id = c.id
     LEFT JOIN libraries l ON l.id = c.library_id
     ${where}
     GROUP BY c.id, l.name
     ORDER BY c.created_at DESC, c.id DESC`,
    params
  );

  const groups = new Map();
  for (const row of result.rows || []) {
    const expectedItemCount = Number(row.expected_item_count || 0) || 0;
    const key = `${normalizeText(row.name || '')}::${String(row.media_type || '').trim()}::${expectedItemCount}`;
    const group = groups.get(key) || {
      duplicate_group_id: key,
      name: row.name || row.source_title || `Collection #${row.id}`,
      media_type: String(row.media_type || '').trim() || null,
      expected_item_count: expectedItemCount,
      collections: []
    };
    group.collections.push({
      id: Number(row.id || 0) || null,
      name: row.name || row.source_title || `Collection #${row.id}`,
      source_title: row.source_title || null,
      import_source: row.import_source || null,
      library_id: Number(row.library_id || 0) || null,
      library_name: row.library_name || null,
      space_id: Number(row.space_id || 0) || null,
      created_at: row.created_at || null,
      item_count: Number(row.item_count || 0) || 0,
      linked_item_count: Number(row.linked_item_count || 0) || 0
    });
    groups.set(key, group);
  }

  const allItems = Array.from(groups.values())
    .filter((group) => Array.isArray(group.collections) && group.collections.length > 1)
    .sort((left, right) => {
      const countDelta = Number(right.collections.length || 0) - Number(left.collections.length || 0);
      if (countDelta !== 0) return countDelta;
      return String(left.name || '').localeCompare(String(right.name || ''));
    });
  const limitedItems = allItems.slice(0, cappedLimit);

  return {
    summary: {
      total_groups: allItems.length,
      returned_groups: limitedItems.length,
      duplicate_collections: allItems.reduce((sum, item) => sum + Number(item.collections?.length || 0), 0)
    },
    items: limitedItems
  };
}

function summarizeCollectionRow(row = {}, items = null) {
  const normalizedItems = Array.isArray(items) ? items : (Array.isArray(row.items) ? row.items : []);
  return {
    id: Number(row.id || 0) || null,
    name: row.name || row.source_title || `Collection #${row.id}`,
    media_type: String(row.media_type || '').trim() || null,
    source_title: row.source_title || null,
    import_source: row.import_source || null,
    source_label: humanizeMergeSourceToken(row.import_source) || 'Unknown source',
    expected_item_count: Number(row.expected_item_count || 0) || 0,
    metadata: row.metadata && typeof row.metadata === 'object' ? row.metadata : {},
    library_id: Number(row.library_id || 0) || null,
    library_name: row.library_name || null,
    space_id: Number(row.space_id || 0) || null,
    created_by: Number(row.created_by || 0) || null,
    created_at: row.created_at || null,
    updated_at: row.updated_at || null,
    item_count: normalizedItems.length
  };
}

function buildCollectionItemIdentityKey(item = {}) {
  const mediaId = Number(item.media_id || 0) || null;
  if (mediaId) return `media:${mediaId}`;
  const containedTitle = normalizeText(item.contained_title || item.media_title || '');
  if (containedTitle) return `title:${containedTitle}`;
  return `item:${Number(item.id || 0) || 'unknown'}`;
}

function mergeCollectionMetadataObjects(leftValue, rightValue) {
  const left = leftValue && typeof leftValue === 'object' && !Array.isArray(leftValue) ? leftValue : {};
  const right = rightValue && typeof rightValue === 'object' && !Array.isArray(rightValue) ? rightValue : {};
  return {
    ...right,
    ...left
  };
}

function normalizeCollectionImportAlias({
  sourceTitle = '',
  importSource = null,
  mediaType = null,
  source_title = '',
  import_source = null,
  media_type = null
} = {}) {
  const normalizedSourceTitle = String(sourceTitle || source_title || '').trim();
  if (!normalizedSourceTitle) return null;
  return {
    source_title: normalizedSourceTitle,
    import_source: importSource || import_source || null,
    media_type: normalizeMediaType(mediaType || media_type || 'movie', 'movie')
  };
}

function dedupeCollectionImportAliases(aliases = []) {
  const deduped = [];
  const seen = new Set();
  for (const alias of aliases || []) {
    const normalized = normalizeCollectionImportAlias(alias || {});
    if (!normalized) continue;
    const key = [
      normalizeText(normalized.source_title || ''),
      String(normalized.import_source || ''),
      String(normalized.media_type || '')
    ].join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(normalized);
  }
  return deduped;
}

function extractCollectionImportAliases(metadata = null) {
  const source = metadata && typeof metadata === 'object' && !Array.isArray(metadata)
    ? metadata.import_collection_aliases
    : [];
  return dedupeCollectionImportAliases(Array.isArray(source) ? source : []);
}

function collectionMatchesImportAlias(collection = {}, alias = null) {
  const normalizedAlias = normalizeCollectionImportAlias(alias || {});
  if (!normalizedAlias) return false;
  const directAlias = normalizeCollectionImportAlias({
    sourceTitle: collection.source_title || '',
    importSource: collection.import_source || null,
    mediaType: collection.media_type || null
  });
  if (directAlias) {
    const directMatch = normalizeText(directAlias.source_title || '') === normalizeText(normalizedAlias.source_title || '')
      && String(directAlias.import_source || '') === String(normalizedAlias.import_source || '')
      && String(directAlias.media_type || '') === String(normalizedAlias.media_type || '');
    if (directMatch) return true;
  }
  return extractCollectionImportAliases(collection.metadata).some((candidate) => (
    normalizeText(candidate.source_title || '') === normalizeText(normalizedAlias.source_title || '')
    && String(candidate.import_source || '') === String(normalizedAlias.import_source || '')
    && String(candidate.media_type || '') === String(normalizedAlias.media_type || '')
  ));
}

function buildMergedCollectionImportAliases({
  canonical = {},
  duplicate = {},
  mergedMetadata = {}
} = {}) {
  const aliases = [
    ...extractCollectionImportAliases(mergedMetadata),
    ...extractCollectionImportAliases(canonical.metadata),
    ...extractCollectionImportAliases(duplicate.metadata),
    normalizeCollectionImportAlias({
      sourceTitle: duplicate.source_title || '',
      importSource: duplicate.import_source || null,
      mediaType: duplicate.media_type || null
    })
  ];
  return dedupeCollectionImportAliases(aliases);
}

function buildCollectionMergeResult({
  canonical = {},
  duplicate = {},
  canonicalItems = [],
  duplicateItems = []
} = {}) {
  const existingKeys = new Set((canonicalItems || []).map((item) => buildCollectionItemIdentityKey(item)));
  let appendedItems = 0;
  for (const item of duplicateItems || []) {
    const key = buildCollectionItemIdentityKey(item);
    if (existingKeys.has(key)) continue;
    existingKeys.add(key);
    appendedItems += 1;
  }
  const mergedItemCount = Number(canonicalItems.length || 0) + appendedItems;
  const mergedMetadata = mergeCollectionMetadataObjects(canonical.metadata, duplicate.metadata);
  const importAliases = buildMergedCollectionImportAliases({
    canonical,
    duplicate,
    mergedMetadata
  });
  if (importAliases.length > 0) {
    mergedMetadata.import_collection_aliases = importAliases;
  }
  return {
    name: canonical.name || duplicate.name || null,
    source_title: canonical.source_title || duplicate.source_title || null,
    expected_item_count: Math.max(
      Number(canonical.expected_item_count || 0) || 0,
      Number(duplicate.expected_item_count || 0) || 0,
      mergedItemCount
    ) || 0,
    import_source: canonical.import_source || duplicate.import_source || null,
    metadata: mergedMetadata,
    merged_item_count: mergedItemCount,
    moved_item_count: appendedItems
  };
}

async function loadScopedCollectionsByIds(collectionIds = [], scopeContext = null) {
  const normalizedIds = Array.from(new Set((collectionIds || []).map((value) => Number(value || 0)).filter((value) => value > 0)));
  if (normalizedIds.length === 0) return [];
  const params = [normalizedIds];
  const scopeClause = appendScopeSql(params, scopeContext, {
    spaceColumn: 'c.space_id',
    libraryColumn: 'c.library_id'
  });
  const result = await pool.query(
    `SELECT
       c.id, c.name, c.media_type, c.source_title, c.import_source, c.expected_item_count, c.metadata,
       c.library_id, c.space_id, c.created_by, c.created_at, c.updated_at,
       l.name AS library_name
     FROM collections c
     LEFT JOIN libraries l ON l.id = c.library_id
     WHERE c.id = ANY($1::int[])
     ${scopeClause}
     ORDER BY c.created_at DESC, c.id DESC`,
    params
  );
  return (result.rows || []).map((row) => summarizeCollectionRow(row));
}

async function loadCollectionItemsByCollectionIds(collectionIds = []) {
  const normalizedIds = Array.from(new Set((collectionIds || []).map((value) => Number(value || 0)).filter((value) => value > 0)));
  if (normalizedIds.length === 0) return new Map();
  const result = await pool.query(
    `SELECT
       ci.id, ci.collection_id, ci.media_id, ci.contained_title, ci.position, ci.confidence_score,
       ci.resolution_status, ci.source_payload, ci.created_at, ci.updated_at,
       m.title AS media_title, m.media_type AS media_type, m.poster_path AS media_poster_path, m.year AS media_year
     FROM collection_items ci
     LEFT JOIN media m ON m.id = ci.media_id
     WHERE ci.collection_id = ANY($1::int[])
     ORDER BY ci.collection_id ASC, COALESCE(ci.position, 999999), ci.id ASC`,
    [normalizedIds]
  );
  const itemsByCollectionId = new Map(normalizedIds.map((id) => [id, []]));
  for (const row of result.rows || []) {
    const collectionId = Number(row.collection_id || 0);
    const bucket = itemsByCollectionId.get(collectionId);
    if (!bucket) continue;
    bucket.push({
      id: Number(row.id || 0) || null,
      collection_id: collectionId,
      media_id: Number(row.media_id || 0) || null,
      contained_title: row.contained_title || null,
      position: Number.isFinite(Number(row.position)) ? Number(row.position) : null,
      confidence_score: row.confidence_score === null || row.confidence_score === undefined ? null : Number(row.confidence_score),
      resolution_status: row.resolution_status || null,
      source_payload: row.source_payload && typeof row.source_payload === 'object' ? row.source_payload : {},
      created_at: row.created_at || null,
      updated_at: row.updated_at || null,
      media_title: row.media_title || null,
      media_type: row.media_type || null,
      media_year: row.media_year === null || row.media_year === undefined ? null : Number(row.media_year),
      label: row.media_title || row.contained_title || `Collection item #${row.id}`
    });
  }
  return itemsByCollectionId;
}

async function loadScopedCollectionMergeDetails(collectionId, scopeContext = null) {
  const canonicalCollectionId = Number(collectionId || 0);
  if (!canonicalCollectionId) return null;
  const collections = await loadScopedCollectionsByIds([canonicalCollectionId], scopeContext);
  const canonical = collections[0] || null;
  if (!canonical) return null;

  const params = [canonicalCollectionId];
  const scopeClause = appendScopeSql(params, scopeContext, {
    spaceColumn: 'c.space_id',
    libraryColumn: 'c.library_id'
  });
  const result = await pool.query(
    `SELECT h.id, h.duplicate_collection_id, h.repair_type, h.snapshot, h.context, h.applied_at, h.reverted_at
       FROM collection_merge_history h
       JOIN collections c ON c.id = h.canonical_collection_id
      WHERE h.canonical_collection_id = $1
        AND h.reverted_at IS NULL
        ${scopeClause}
      ORDER BY h.applied_at DESC, h.id DESC`,
    params
  );
  const entries = (result.rows || []).map((row) => {
    const snapshot = row.snapshot && typeof row.snapshot === 'object' ? row.snapshot : {};
    const context = row.context && typeof row.context === 'object' ? row.context : {};
    const duplicate = summarizeCollectionRow(snapshot.duplicate_before || {
      id: row.duplicate_collection_id,
      name: `Collection #${row.duplicate_collection_id}`
    }, Array.isArray(snapshot.duplicate_items_before) ? snapshot.duplicate_items_before : []);
    return {
      history_id: Number(row.id || 0) || null,
      duplicate_id: Number(row.duplicate_collection_id || 0) || null,
      repair_type: row.repair_type || 'duplicate_attach',
      applied_at: row.applied_at || null,
      summary: String(context.summary || 'Collection merge').trim() || 'Collection merge',
      canonical,
      duplicate,
      moved_item_count: Number(context.moved_item_count || 0) || 0,
      skipped_item_count: Number(context.skipped_item_count || 0) || 0
    };
  });

  return {
    collection: canonical,
    summary: {
      active_merge_count: entries.length,
      supporting_collections: 1 + entries.length,
      latest_merge_at: entries[0]?.applied_at || null
    },
    entries
  };
}

async function loadScopedCollectionDuplicatePreview({
  leftCollectionId,
  rightCollectionId,
  scopeContext = null
} = {}) {
  const leftId = Number(leftCollectionId || 0);
  const rightId = Number(rightCollectionId || 0);
  if (!leftId || !rightId || leftId === rightId) return null;

  const collections = await loadScopedCollectionsByIds([leftId, rightId], scopeContext);
  if (collections.length !== 2) return null;

  const collectionById = new Map(collections.map((collection) => [Number(collection.id || 0), collection]));
  const left = collectionById.get(leftId) || null;
  const right = collectionById.get(rightId) || null;
  if (!left || !right) return null;

  if (String(left.media_type || '') !== String(right.media_type || '')) {
    return {
      allowed: false,
      details: {
        left_media_type: left.media_type || null,
        right_media_type: right.media_type || null
      },
      left,
      right
    };
  }

  const itemsByCollectionId = await loadCollectionItemsByCollectionIds([leftId, rightId]);
  const leftItems = itemsByCollectionId.get(leftId) || [];
  const rightItems = itemsByCollectionId.get(rightId) || [];
  const resultingCollection = buildCollectionMergeResult({
    canonical: left,
    duplicate: right,
    canonicalItems: leftItems,
    duplicateItems: rightItems
  });
  const comparedFields = [
    {
      key: 'name',
      label: 'Collection name',
      left_value: left.name || null,
      right_value: right.name || null
    },
    {
      key: 'source_title',
      label: 'Source title',
      left_value: left.source_title || null,
      right_value: right.source_title || null
    },
    {
      key: 'expected_item_count',
      label: 'Expected items',
      left_value: left.expected_item_count || 0,
      right_value: right.expected_item_count || 0
    },
    {
      key: 'linked_items',
      label: 'Linked items',
      left_value: leftItems.filter((item) => item.media_id).length,
      right_value: rightItems.filter((item) => item.media_id).length
    },
    {
      key: 'source',
      label: 'Source',
      left_value: left.source_label || null,
      right_value: right.source_label || null
    }
  ];

  return {
    allowed: true,
    left: {
      ...left,
      items: leftItems
    },
    right: {
      ...right,
      items: rightItems
    },
    preview: {
      media_type: left.media_type || right.media_type || null,
      summary: 'Matched on collection name and expected item count',
      compared_fields: comparedFields,
      resulting_collection: resultingCollection,
      item_summary: {
        left_item_count: leftItems.length,
        right_item_count: rightItems.length,
        merged_item_count: resultingCollection.merged_item_count,
        moved_item_count: resultingCollection.moved_item_count,
        left_linked_item_count: leftItems.filter((item) => item.media_id).length,
        right_linked_item_count: rightItems.filter((item) => item.media_id).length
      }
    }
  };
}

async function runManualCollectionMergeApply({
  canonicalCollectionId,
  duplicateCollectionId,
  userId = null,
  preview = null
} = {}) {
  const canonicalId = Number(canonicalCollectionId || 0);
  const duplicateId = Number(duplicateCollectionId || 0);
  if (!canonicalId || !duplicateId || canonicalId === duplicateId) {
    throw new Error('Invalid collection merge pair');
  }

  const mergePreview = preview || await loadScopedCollectionDuplicatePreview({
    leftCollectionId: canonicalId,
    rightCollectionId: duplicateId,
    scopeContext: null
  });
  if (!mergePreview || !mergePreview.allowed) {
    throw new Error('Collection merge preview is not available');
  }

  const canonical = mergePreview.left;
  const duplicate = mergePreview.right;
  const canonicalItems = Array.isArray(canonical?.items) ? canonical.items : [];
  const duplicateItems = Array.isArray(duplicate?.items) ? duplicate.items : [];
  const mergeResult = buildCollectionMergeResult({
    canonical,
    duplicate,
    canonicalItems,
    duplicateItems
  });
  const mergedCollectionMetadata = mergeCollectionMetadataObjects(canonical.metadata, duplicate.metadata);
  const mergedCollectionAliases = buildMergedCollectionImportAliases({
    canonical,
    duplicate,
    mergedMetadata: mergeResult.metadata && typeof mergeResult.metadata === 'object'
      ? mergeResult.metadata
      : mergedCollectionMetadata
  });
  if (mergedCollectionAliases.length > 0) {
    mergedCollectionMetadata.import_collection_aliases = mergedCollectionAliases;
  }

  const snapshot = {
    canonical_before: canonical,
    duplicate_before: duplicate,
    duplicate_items_before: duplicateItems
  };
  const baseContext = {
    summary: String(mergePreview.preview?.summary || 'Collection merge').trim() || 'Collection merge',
    moved_item_count: 0,
    skipped_item_count: 0,
    resulting_collection: mergeResult
  };

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const historyInsert = await client.query(
      `INSERT INTO collection_merge_history (
         canonical_collection_id, duplicate_collection_id, repair_type, snapshot, context, created_by
       ) VALUES (
         $1, $2, 'duplicate_attach', $3::jsonb, $4::jsonb, $5
       )
       RETURNING id`,
      [
        canonicalId,
        duplicateId,
        JSON.stringify(snapshot),
        JSON.stringify(baseContext),
        userId || null
      ]
    );
    const historyId = Number(historyInsert.rows[0]?.id || 0) || null;

    const existingKeys = new Set(canonicalItems.map((item) => buildCollectionItemIdentityKey(item)));
    let nextPosition = canonicalItems.reduce((maxValue, item) => Math.max(maxValue, Number(item.position || 0) || 0), 0);
    const movedItems = [];
    let skippedItemCount = 0;
    for (const item of duplicateItems) {
      const identityKey = buildCollectionItemIdentityKey(item);
      if (existingKeys.has(identityKey)) {
        skippedItemCount += 1;
        continue;
      }
      existingKeys.add(identityKey);
      nextPosition += 1;
      const inserted = await client.query(
        `INSERT INTO collection_items (
           collection_id, media_id, contained_title, position, confidence_score, resolution_status, source_payload
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7::jsonb
         )
         RETURNING id`,
        [
          canonicalId,
          item.media_id || null,
          item.contained_title || item.media_title || null,
          nextPosition,
          item.confidence_score === null || item.confidence_score === undefined ? null : Number(item.confidence_score),
          item.resolution_status || 'pending',
          item.source_payload && typeof item.source_payload === 'object' ? JSON.stringify(item.source_payload) : null
        ]
      );
      movedItems.push({
        original_duplicate_item_id: item.id,
        inserted_canonical_item_id: Number(inserted.rows[0]?.id || 0) || null,
        identity_key: identityKey
      });
    }

    await client.query(`DELETE FROM collection_items WHERE collection_id = $1`, [duplicateId]);
    await client.query(`DELETE FROM collections WHERE id = $1`, [duplicateId]);
    await client.query(
      `UPDATE collections
          SET name = $2,
              source_title = $3,
              expected_item_count = $4,
              metadata = $5::jsonb,
              updated_at = NOW()
        WHERE id = $1`,
      [
        canonicalId,
        mergeResult.name || canonical.name || `Collection #${canonicalId}`,
        mergeResult.source_title || null,
        mergeResult.expected_item_count || null,
        JSON.stringify(mergedCollectionMetadata || {})
      ]
    );
    await client.query(
      `UPDATE collection_merge_history
          SET context = $2::jsonb,
              updated_at = NOW()
        WHERE id = $1`,
      [
        historyId,
        JSON.stringify({
          ...baseContext,
          moved_item_count: movedItems.length,
          skipped_item_count: skippedItemCount,
          moved_items: movedItems
        })
      ]
    );
    await client.query('COMMIT');
    return {
      history_id: historyId,
      moved_item_count: movedItems.length,
      skipped_item_count: skippedItemCount
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function runManualCollectionMergeRevert({
  canonicalCollectionId,
  duplicateCollectionId
} = {}) {
  const canonicalId = Number(canonicalCollectionId || 0);
  const duplicateId = Number(duplicateCollectionId || 0);
  if (!canonicalId || !duplicateId || canonicalId === duplicateId) {
    throw new Error('Invalid collection merge revert pair');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const historyResult = await client.query(
      `SELECT id, snapshot, context, applied_at
         FROM collection_merge_history
        WHERE canonical_collection_id = $1
          AND duplicate_collection_id = $2
          AND repair_type = 'duplicate_attach'
          AND reverted_at IS NULL
        LIMIT 1`,
      [canonicalId, duplicateId]
    );
    const historyRow = historyResult.rows[0];
    if (!historyRow) {
      throw new Error('Active collection merge event was not found');
    }
    const newerActive = await client.query(
      `SELECT 1
         FROM collection_merge_history
        WHERE canonical_collection_id = $1
          AND id <> $2
          AND reverted_at IS NULL
          AND applied_at > $3
        LIMIT 1`,
      [canonicalId, historyRow.id, historyRow.applied_at]
    );
    if (newerActive.rows[0]) {
      const err = new Error('Only the latest collection merge event can be reverted right now');
      err.statusCode = 409;
      throw err;
    }

    const snapshot = historyRow.snapshot && typeof historyRow.snapshot === 'object' ? historyRow.snapshot : {};
    const context = historyRow.context && typeof historyRow.context === 'object' ? historyRow.context : {};
    const canonicalBefore = snapshot.canonical_before && typeof snapshot.canonical_before === 'object' ? snapshot.canonical_before : null;
    const duplicateBefore = snapshot.duplicate_before && typeof snapshot.duplicate_before === 'object' ? snapshot.duplicate_before : null;
    const duplicateItemsBefore = Array.isArray(snapshot.duplicate_items_before) ? snapshot.duplicate_items_before : [];
    const movedItems = Array.isArray(context.moved_items) ? context.moved_items : [];

    if (!canonicalBefore || !duplicateBefore) {
      throw new Error('Collection merge snapshot is incomplete');
    }

    await client.query(
      `DELETE FROM collection_items
        WHERE collection_id = $1
          AND id = ANY($2::int[])`,
      [
        canonicalId,
        movedItems.map((item) => Number(item.inserted_canonical_item_id || 0)).filter((value) => value > 0)
      ]
    );

    await client.query(
      `UPDATE collections
          SET name = $2,
              source_title = $3,
              import_source = $4,
              expected_item_count = $5,
              metadata = $6::jsonb,
              updated_at = NOW()
        WHERE id = $1`,
      [
        canonicalId,
        canonicalBefore.name || `Collection #${canonicalId}`,
        canonicalBefore.source_title || null,
        canonicalBefore.import_source || null,
        canonicalBefore.expected_item_count || null,
        JSON.stringify(canonicalBefore.metadata || {})
      ]
    );

    await client.query(
      `INSERT INTO collections (
         id, name, media_type, source_title, import_source, expected_item_count, metadata,
         library_id, space_id, created_by, created_at, updated_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12
       )`,
      [
        duplicateBefore.id,
        duplicateBefore.name || `Collection #${duplicateId}`,
        duplicateBefore.media_type || null,
        duplicateBefore.source_title || null,
        duplicateBefore.import_source || null,
        duplicateBefore.expected_item_count || null,
        JSON.stringify(duplicateBefore.metadata || {}),
        duplicateBefore.library_id || null,
        duplicateBefore.space_id || null,
        duplicateBefore.created_by || null,
        duplicateBefore.created_at || new Date().toISOString(),
        duplicateBefore.updated_at || new Date().toISOString()
      ]
    );

    for (const item of duplicateItemsBefore) {
      await client.query(
        `INSERT INTO collection_items (
           id, collection_id, media_id, contained_title, position, confidence_score,
           resolution_status, source_payload, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10
         )`,
        [
          item.id,
          duplicateBefore.id,
          item.media_id || null,
          item.contained_title || null,
          item.position === null || item.position === undefined ? null : Number(item.position),
          item.confidence_score === null || item.confidence_score === undefined ? null : Number(item.confidence_score),
          item.resolution_status || 'pending',
          item.source_payload && typeof item.source_payload === 'object' ? JSON.stringify(item.source_payload) : null,
          item.created_at || new Date().toISOString(),
          item.updated_at || new Date().toISOString()
        ]
      );
    }

    await client.query(
      `SELECT setval(pg_get_serial_sequence('collections', 'id'), GREATEST((SELECT COALESCE(MAX(id), 0) FROM collections), 1), true)`
    );
    await client.query(
      `SELECT setval(pg_get_serial_sequence('collection_items', 'id'), GREATEST((SELECT COALESCE(MAX(id), 0) FROM collection_items), 1), true)`
    );
    await client.query(
      `UPDATE collection_merge_history
          SET reverted_at = NOW(),
              updated_at = NOW()
        WHERE id = $1`,
      [historyRow.id]
    );
    await client.query('COMMIT');
    return {
      reverted: true,
      restored_item_count: duplicateItemsBefore.length
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function recordManualMergeRecommendationFeedback({
  canonicalMediaId,
  duplicateMediaId,
  outcome = 'rejected',
  scopeContext = null,
  userId = null,
  reasonCode = null,
  reason = null,
  preview = null,
  db = pool
} = {}) {
  const pairKey = buildRecommendationPairKey(canonicalMediaId, duplicateMediaId);
  if (!pairKey) {
    throw new Error('Invalid recommendation pair');
  }
  const normalizedOutcome = String(outcome || 'rejected').trim().toLowerCase();
  if (!['rejected', 'deferred'].includes(normalizedOutcome)) {
    throw new Error('Invalid recommendation feedback outcome');
  }
  const previewEvidence = preview?.preview?.evidence || {};
  const payload = {
    action: normalizedOutcome === 'deferred'
      ? 'manual_merge_recommendation_deferred'
      : 'manual_merge_recommendation_rejected',
    summary: String(
      previewEvidence.summary
      || (normalizedOutcome === 'deferred' ? 'Deferred suggested merge' : 'Rejected suggested merge')
    ).trim() || (normalizedOutcome === 'deferred' ? 'Deferred suggested merge' : 'Rejected suggested merge'),
    confidence: String(previewEvidence.confidence || '').trim() || null,
    kind: String(previewEvidence.kind || '').trim() || null,
    key: String(previewEvidence.key || '').trim() || null,
    rationale: Array.isArray(previewEvidence.rationale) ? previewEvidence.rationale : [],
    reason_code: String(reasonCode || '').trim() || null,
    canonical: summarizeMergeSourceRow(preview?.canonical || {}),
    duplicate: summarizeMergeSourceRow(preview?.duplicate || {})
  };
  const values = [
    pairKey.pairLowId,
    pairKey.pairHighId,
    Number(canonicalMediaId || 0),
    Number(duplicateMediaId || 0),
    String(preview?.preview?.media_type || preview?.canonical?.media_type || '').trim() || null,
    reason,
    JSON.stringify(payload),
    scopeContext?.spaceId || null,
    scopeContext?.libraryId || null,
    userId || null
  ];
  const result = await db.query(
    `INSERT INTO media_merge_recommendation_feedback (
       pair_low_media_id, pair_high_media_id, canonical_media_id, duplicate_media_id,
       media_type, outcome, reason, context, space_id, library_id, created_by
     )
     VALUES ($1, $2, $3, $4, $5, $11, $6, $7::jsonb, $8, $9, $10)
     ON CONFLICT (COALESCE(space_id, 0), COALESCE(library_id, 0), pair_low_media_id, pair_high_media_id, outcome)
     DO UPDATE SET canonical_media_id = EXCLUDED.canonical_media_id,
       duplicate_media_id = EXCLUDED.duplicate_media_id, media_type = EXCLUDED.media_type,
       reason = EXCLUDED.reason, context = EXCLUDED.context, created_by = EXCLUDED.created_by,
       created_at = CURRENT_TIMESTAMP
     RETURNING id, created_at`,
    [...values, normalizedOutcome]
  );
  return {
    id: Number(result.rows?.[0]?.id || 0) || null,
    pair_key: pairKey.key,
    created_at: result.rows?.[0]?.created_at || null,
    outcome: normalizedOutcome,
    reason_code: payload.reason_code,
    reason: reason || null
  };
}

async function loadScopedMergeRecommendationFeedbackHistory({
  scopeContext = null,
  limit = 12,
  search = '',
  mediaType = null,
  outcome = null,
  db = pool
} = {}) {
  const cappedLimit = Math.max(1, Math.min(50, Number(limit || 12) || 12));
  const normalizedSearch = String(search || '').trim();
  const normalizedMediaType = normalizeMergeReviewMediaTypeFilter(mediaType);
  const normalizedOutcome = normalizeRecommendationFeedbackOutcomeFilter(outcome);
  const params = [];
  let where = 'WHERE 1=1';
  if (normalizedOutcome) {
    params.push(normalizedOutcome);
    where += ` AND f.outcome = $${params.length}`;
  }
  if (normalizedMediaType) {
    params.push(normalizedMediaType);
    where += ` AND f.media_type = $${params.length}`;
  }
  if (normalizedSearch) {
    params.push(`%${normalizedSearch}%`);
    where += ` AND (
      COALESCE(canonical.title, '') ILIKE $${params.length}
      OR COALESCE(duplicate.title, '') ILIKE $${params.length}
      OR COALESCE(f.reason, '') ILIKE $${params.length}
    )`;
  }
  where += appendScopeSql(params, scopeContext, {
    spaceColumn: 'f.space_id',
    libraryColumn: 'f.library_id'
  });

  const result = await db.query(
    `SELECT
       f.id,
       f.outcome,
       f.reason,
       f.context,
       f.media_type,
       f.created_at,
       f.created_by,
       f.canonical_media_id,
       f.duplicate_media_id,
       canonical.title AS canonical_title,
       canonical.import_source AS canonical_import_source,
       duplicate.title AS duplicate_title,
       duplicate.import_source AS duplicate_import_source,
       u.name AS created_by_name
     FROM media_merge_recommendation_feedback f
     LEFT JOIN media canonical ON canonical.id = f.canonical_media_id
     LEFT JOIN media duplicate ON duplicate.id = f.duplicate_media_id
     LEFT JOIN users u ON u.id = f.created_by
     ${where}
     ORDER BY f.created_at DESC, f.id DESC
     LIMIT ${cappedLimit}`,
    params
  );

  const items = (result.rows || []).map((row) => ({
    feedback_id: Number(row.id || 0) || null,
    outcome: String(row.outcome || '').trim() || null,
    media_type: String(row.media_type || '').trim() || null,
    reason: row.reason || null,
    reason_code: String(row?.context?.reason_code || '').trim() || null,
    created_at: row.created_at || null,
    created_by: Number(row.created_by || 0) || null,
    created_by_name: row.created_by_name || null,
    pair_key: buildRecommendationPairKey(row.canonical_media_id, row.duplicate_media_id)?.key || null,
    summary: String(row?.context?.summary || '').trim() || 'Suppressed pair',
    canonical: summarizeMergeSourceRow({
      id: row.canonical_media_id,
      title: row.canonical_title,
      media_type: row.media_type,
      import_source: row.canonical_import_source
    }),
    duplicate: summarizeMergeSourceRow({
      id: row.duplicate_media_id,
      title: row.duplicate_title,
      media_type: row.media_type,
      import_source: row.duplicate_import_source
    })
  }));

  return {
    summary: {
      total_items: items.length,
      rejected_items: items.filter((item) => item.outcome === 'rejected').length,
      deferred_items: items.filter((item) => item.outcome === 'deferred').length,
      returned_items: items.length
    },
    items
  };
}

async function restoreScopedMergeRecommendationFeedback({ feedbackId, scopeContext = null, suggestionPair = null, db = pool } = {}) {
  const id = Number(feedbackId || 0);
  if (!id) return null;
  const params = [id];
  const scopedClause = appendScopeSql(params, scopeContext, {
    spaceColumn: 'space_id',
    libraryColumn: 'library_id'
  });
  let pairClause = '';
  if (suggestionPair) {
    const { pairLowId, pairHighId } = buildRecommendationPairKey(...suggestionPair);
    params.push(pairLowId, pairHighId);
    pairClause = ` AND outcome IN ('deferred', 'rejected') AND pair_low_media_id = $${params.length - 1} AND pair_high_media_id = $${params.length}`;
  }
  const { rows: [row] } = await db.query(
    `DELETE FROM media_merge_recommendation_feedback
      WHERE id = $1${scopedClause}${pairClause}
      RETURNING id, outcome, reason, context, media_type, canonical_media_id, duplicate_media_id`,
    params
  );
  if (!row) return null;
  return {
    feedback_id: Number(row.id || 0) || null,
    outcome: String(row.outcome || '').trim() || null,
    reason: row.reason || null,
    reason_code: String(row?.context?.reason_code || '').trim() || null,
    media_type: String(row.media_type || '').trim() || null,
    canonical_media_id: Number(row.canonical_media_id || 0) || null,
    duplicate_media_id: Number(row.duplicate_media_id || 0) || null,
    pair_key: buildRecommendationPairKey(row.canonical_media_id, row.duplicate_media_id)?.key || null
  };
}

function buildMergeTechnicalDetails({
  row = {},
  mergeEvidence = null
} = {}) {
  return {
    repair_type: String(row?.repair_type || 'duplicate_attach').trim() || 'duplicate_attach',
    merge_key: String(mergeEvidence?.key || '').trim() || null,
    canonical_id: Number(mergeEvidence?.canonical_selection?.canonical_id || row?.canonical_media_id || 0) || null,
    duplicate_id: Number(mergeEvidence?.canonical_selection?.duplicate_id || row?.duplicate_media_id || 0) || null,
    selection_reason: String(mergeEvidence?.canonical_selection?.selection_reason || '').trim() || null,
    applied_at: row?.applied_at || null,
    reverted_at: row?.reverted_at || null
  };
}

function formatMergeRationaleLabel(token = '') {
  const normalized = String(token || '').trim();
  const labels = {
    normalized_isbn: 'ISBN',
    normalized_title: 'Title',
    normalized_author: 'Author',
    normalized_title_only: 'Title',
    provider_name: 'Provider name',
    provider_item_id: 'Provider item id',
    normalized_series: 'Series',
    normalized_issue_number: 'Issue number',
    normalized_volume: 'Volume'
  };
  return labels[normalized] || normalized.replace(/_/g, ' ');
}

function formatMergeFieldLabel(key = '') {
  const normalized = String(key || '').trim();
  const labels = {
    isbn: 'ISBN',
    author: 'Author',
    publisher: 'Publisher',
    edition: 'Edition',
    series: 'Series',
    issue_number: 'Issue number',
    volume: 'Volume',
    provider_issue_id: 'Provider issue id',
    provider_item_id: 'Provider item id',
    provider_name: 'Provider name',
    cover_date: 'Cover date',
    writer: 'Writer',
    artist: 'Artist',
    inker: 'Inker',
    colorist: 'Colorist'
  };
  return labels[normalized] || normalized.replace(/_/g, ' ');
}

function valuesEqualForMerge(left, right) {
  if (left === right) return true;
  if ((left === null || left === undefined || left === '') && (right === null || right === undefined || right === '')) return true;
  return String(left ?? '').trim() === String(right ?? '').trim();
}

function buildMergeFieldProvenance({
  currentTypeDetails = {},
  previousCanonicalTypeDetails = {},
  duplicateTypeDetails = {},
  mediaType = ''
} = {}) {
  const prioritizedKeys = mediaType === 'book'
    ? ['isbn', 'author', 'publisher', 'edition', 'provider_name', 'provider_item_id']
    : mediaType === 'comic_book'
      ? ['series', 'issue_number', 'volume', 'cover_date', 'publisher', 'provider_issue_id', 'provider_name', 'provider_item_id']
      : [];
  const keySet = new Set(prioritizedKeys);
  Object.keys(currentTypeDetails || {}).forEach((key) => keySet.add(key));
  Object.keys(previousCanonicalTypeDetails || {}).forEach((key) => keySet.add(key));
  Object.keys(duplicateTypeDetails || {}).forEach((key) => keySet.add(key));

  return Array.from(keySet)
    .filter(Boolean)
    .map((key) => {
      const currentValue = currentTypeDetails?.[key] ?? null;
      const canonicalValue = previousCanonicalTypeDetails?.[key] ?? null;
      const duplicateValue = duplicateTypeDetails?.[key] ?? null;
      if (
        currentValue === null && canonicalValue === null && duplicateValue === null
      ) return null;

      let usedFrom = 'resolved';
      if (valuesEqualForMerge(currentValue, canonicalValue) && valuesEqualForMerge(currentValue, duplicateValue)) {
        usedFrom = 'both';
      } else if (valuesEqualForMerge(currentValue, canonicalValue)) {
        usedFrom = 'canonical';
      } else if (valuesEqualForMerge(currentValue, duplicateValue)) {
        usedFrom = 'merged';
      }

      return {
        key,
        label: formatMergeFieldLabel(key),
        used_from: usedFrom,
        current_value: currentValue,
        canonical_value: canonicalValue,
        merged_value: duplicateValue
      };
    })
    .filter((entry) => entry && (entry.current_value !== null || entry.canonical_value !== null || entry.merged_value !== null));
}

function buildAggregateMergeFieldProvenance({
  currentTypeDetails = {},
  previousCanonicalTypeDetails = {},
  mergedTypeDetailsList = [],
  mediaType = ''
} = {}) {
  const prioritizedKeys = mediaType === 'book'
    ? ['isbn', 'author', 'publisher', 'edition', 'provider_name', 'provider_item_id']
    : mediaType === 'comic_book'
      ? ['series', 'issue_number', 'volume', 'cover_date', 'publisher', 'provider_issue_id', 'provider_name', 'provider_item_id']
      : [];
  const keySet = new Set(prioritizedKeys);
  Object.keys(currentTypeDetails || {}).forEach((key) => keySet.add(key));
  Object.keys(previousCanonicalTypeDetails || {}).forEach((key) => keySet.add(key));
  (Array.isArray(mergedTypeDetailsList) ? mergedTypeDetailsList : []).forEach((details) => {
    Object.keys(details && typeof details === 'object' ? details : {}).forEach((key) => keySet.add(key));
  });

  return Array.from(keySet)
    .filter(Boolean)
    .map((key) => {
      const currentValue = currentTypeDetails?.[key] ?? null;
      const canonicalValue = currentTypeDetails?.[key] ?? null;
      const mergedValues = (Array.isArray(mergedTypeDetailsList) ? mergedTypeDetailsList : [])
        .map((details) => (details && typeof details === 'object' ? (details[key] ?? null) : null));
      if (
        currentValue === null &&
        mergedValues.every((value) => value === null)
      ) return null;

      const canonicalMatched = true;
      const mergedSupportCount = mergedValues.filter((value) => valuesEqualForMerge(currentValue, value)).length;
      const totalSourceCount = 1 + mergedValues.length;
      const supportCount = (canonicalMatched ? 1 : 0) + mergedSupportCount;

      let usedFrom = 'resolved';
      if (supportCount === totalSourceCount && totalSourceCount > 1) {
        usedFrom = 'all_sources';
      } else if (canonicalMatched && mergedSupportCount > 0) {
        usedFrom = 'canonical_and_merged';
      } else if (canonicalMatched) {
        usedFrom = 'canonical';
      } else if (mergedSupportCount > 1) {
        usedFrom = 'merged_sources';
      } else if (mergedSupportCount === 1) {
        usedFrom = 'merged';
      }

      const distinctMergedValues = Array.from(new Set(
        mergedValues
          .filter((value) => value !== null && value !== undefined && String(value).trim() !== '')
          .map((value) => String(value))
      ));

      return {
        key,
        label: formatMergeFieldLabel(key),
        used_from: usedFrom,
        current_value: currentValue,
        canonical_value: canonicalValue,
        merged_values: distinctMergedValues,
        support_count: supportCount,
        total_source_count: totalSourceCount,
        merged_support_count: mergedSupportCount
      };
    })
    .filter((entry) => entry && (
      entry.current_value !== null ||
      entry.canonical_value !== null ||
      (Array.isArray(entry.merged_values) && entry.merged_values.length > 0)
    ));
}

function getManualMergeTypeDetailKeys(mediaType = '') {
  const normalized = String(mediaType || '').trim();
  if (normalized === 'book') {
    return ['isbn', 'author', 'publisher', 'edition', 'provider_name', 'provider_item_id'];
  }
  if (normalized === 'comic_book') {
    return ['series', 'issue_number', 'volume', 'cover_date', 'publisher', 'provider_issue_id', 'provider_name', 'provider_item_id'];
  }
  if (normalized === 'movie') {
    return ['edition'];
  }
  if (normalized === 'tv_series') {
    return ['network'];
  }
  if (normalized === 'audio') {
    return ['artist', 'album', 'track_count'];
  }
  if (normalized === 'game') {
    return ['platform', 'developer', 'region'];
  }
  return [];
}

function formatManualMergeFieldLabel(key = '') {
  const normalized = String(key || '').trim();
  const topLevelLabels = {
    title: 'Title',
    original_title: 'Original title',
    release_date: 'Release date',
    year: 'Year',
    format: 'Format',
    owned_formats: 'Owned formats',
    genre: 'Genre',
    director: 'Director',
    cast: 'Cast',
    runtime: 'Runtime',
    upc: 'UPC',
    location: 'Location',
    notes: 'Notes',
    season_number: 'Season number',
    episode_number: 'Episode number',
    episode_title: 'Episode title',
    network: 'Network',
    tmdb_id: 'TMDB id'
  };
  return topLevelLabels[normalized] || formatMergeFieldLabel(normalized);
}

function formatManualMergeValue(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    const entries = value
      .map((entry) => String(entry || '').trim())
      .filter(Boolean);
    return entries.length > 0 ? entries.join(', ') : null;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value);
    return keys.length > 0 ? JSON.stringify(value) : null;
  }
  const trimmed = String(value).trim();
  return trimmed || null;
}

function formatManualMergeFieldValue(mediaType, key, value) {
  if (key === 'owned_formats') {
    const normalized = normalizeOwnedFormats(mediaType, value, null);
    if (normalized.length === 0) return null;
    return normalized
      .map((entry) => getOwnedFormatLabel(mediaType, entry) || entry)
      .join(', ');
  }
  if (key === 'format') {
    const normalized = normalizeOwnedFormatValue(mediaType, value);
    if (normalized) return getOwnedFormatLabel(mediaType, normalized) || normalized;
  }
  return formatManualMergeValue(value);
}

function chooseManualMergeResultValue(canonicalValue, duplicateValue) {
  const canonicalText = formatManualMergeValue(canonicalValue);
  const duplicateText = formatManualMergeValue(duplicateValue);
  if (canonicalText && duplicateText && canonicalText === duplicateText) {
    return {
      result_value: canonicalText,
      resolution: 'both'
    };
  }
  if (canonicalText) {
    return {
      result_value: canonicalText,
      resolution: 'canonical'
    };
  }
  if (duplicateText) {
    return {
      result_value: duplicateText,
      resolution: 'matched'
    };
  }
  return {
    result_value: null,
    resolution: 'empty'
  };
}

function chooseManualMergeFormatResult(mediaType, canonical = {}, duplicate = {}, key = 'format') {
  const merged = buildMergedOwnedFormatsPayload(
    mediaType,
    canonical.owned_formats,
    canonical.format,
    duplicate.owned_formats,
    duplicate.format
  );
  const resultValue = key === 'owned_formats'
    ? formatManualMergeFieldValue(mediaType, key, merged.ownedFormats)
    : formatManualMergeFieldValue(mediaType, key, merged.format);
  const canonicalValue = key === 'owned_formats'
    ? formatManualMergeFieldValue(mediaType, key, canonical.owned_formats)
    : formatManualMergeFieldValue(mediaType, key, canonical.format);
  const duplicateValue = key === 'owned_formats'
    ? formatManualMergeFieldValue(mediaType, key, duplicate.owned_formats)
    : formatManualMergeFieldValue(mediaType, key, duplicate.format);

  let resolution = 'empty';
  if (resultValue && canonicalValue && duplicateValue && resultValue === canonicalValue && resultValue === duplicateValue) {
    resolution = 'both';
  } else if (resultValue && canonicalValue && resultValue === canonicalValue) {
    resolution = 'canonical';
  } else if (resultValue && duplicateValue && resultValue === duplicateValue) {
    resolution = 'matched';
  } else if (resultValue) {
    resolution = 'merged';
  }

  return {
    result_value: resultValue,
    resolution
  };
}

function buildManualMergeEvidence(canonical = {}, duplicate = {}) {
  const mediaType = String(canonical.media_type || duplicate.media_type || '').trim();
  const builder = mediaType === 'comic_book'
    ? buildComicNormalizationIdentity
    : mediaType === 'book'
      ? buildBookNormalizationIdentity
      : null;
  const canonicalIdentity = builder ? builder(canonical) : null;
  const duplicateIdentity = builder ? builder(duplicate) : null;
  if (
    canonicalIdentity?.key
    && duplicateIdentity?.key
    && canonicalIdentity.key === duplicateIdentity.key
  ) {
    return {
      confidence: canonicalIdentity.confidence || duplicateIdentity.confidence || 'high',
      kind: canonicalIdentity.kind || duplicateIdentity.kind || null,
      key: canonicalIdentity.key,
      rationale: Array.isArray(canonicalIdentity.rationale) ? canonicalIdentity.rationale : [],
      summary: formatMergeMatchKind(canonicalIdentity.kind, mediaType),
      operator_review_required: true
    };
  }

  const canonicalTitle = normalizeText(canonical.title || '');
  const duplicateTitle = normalizeText(duplicate.title || '');
  const canonicalYear = String(canonical.year || '').trim() || null;
  const duplicateYear = String(duplicate.year || '').trim() || null;

  if (canonicalTitle && duplicateTitle && canonicalTitle === duplicateTitle && canonicalYear && duplicateYear && canonicalYear === duplicateYear) {
    return {
      confidence: 'medium',
      kind: 'title_year',
      key: `${mediaType}:title_year:${canonicalTitle}::${canonicalYear}`,
      rationale: ['normalized_title', 'year'],
      summary: 'Matched on title and year',
      operator_review_required: true
    };
  }

  if (canonicalTitle && duplicateTitle && canonicalTitle === duplicateTitle) {
    return {
      confidence: 'low',
      kind: 'title_only',
      key: `${mediaType}:title:${canonicalTitle}`,
      rationale: ['normalized_title_only'],
      summary: 'Matched on title',
      operator_review_required: true
    };
  }

  return {
    confidence: 'review',
    kind: 'same_type_manual_review',
    key: null,
    rationale: [],
    summary: 'Manual same-type review required',
    operator_review_required: true
  };
}

function buildManualMergeFieldComparisons(canonical = {}, duplicate = {}) {
  const mediaType = String(canonical.media_type || duplicate.media_type || '').trim();
  const fieldSpecs = [
    { key: 'title', source: 'top_level' },
    { key: 'original_title', source: 'top_level' },
    { key: 'release_date', source: 'top_level' },
    { key: 'year', source: 'top_level' },
    { key: 'format', source: 'top_level' },
    { key: 'owned_formats', source: 'top_level' },
    { key: 'genre', source: 'top_level' },
    { key: 'director', source: 'top_level' },
    { key: 'cast', source: 'top_level' },
    { key: 'runtime', source: 'top_level' },
    { key: 'season_number', source: 'top_level' },
    { key: 'episode_number', source: 'top_level' },
    { key: 'episode_title', source: 'top_level' },
    { key: 'network', source: 'top_level' },
    { key: 'upc', source: 'top_level' },
    { key: 'tmdb_id', source: 'top_level' },
    { key: 'location', source: 'top_level' },
    { key: 'notes', source: 'top_level' },
    ...getManualMergeTypeDetailKeys(mediaType).map((key) => ({ key, source: 'type_details' }))
  ];

  return fieldSpecs
    .map(({ key, source }) => {
      const canonicalRaw = source === 'type_details'
        ? (canonical.type_details && typeof canonical.type_details === 'object' ? canonical.type_details[key] : null)
        : canonical[key];
      const duplicateRaw = source === 'type_details'
        ? (duplicate.type_details && typeof duplicate.type_details === 'object' ? duplicate.type_details[key] : null)
        : duplicate[key];
      const canonicalValue = source === 'top_level'
        ? formatManualMergeFieldValue(mediaType, key, canonicalRaw)
        : formatManualMergeValue(canonicalRaw);
      const duplicateValue = source === 'top_level'
        ? formatManualMergeFieldValue(mediaType, key, duplicateRaw)
        : formatManualMergeValue(duplicateRaw);
      if (!canonicalValue && !duplicateValue) return null;
      const result = (source === 'top_level' && (key === 'format' || key === 'owned_formats'))
        ? chooseManualMergeFormatResult(mediaType, canonical, duplicate, key)
        : chooseManualMergeResultValue(canonicalRaw, duplicateRaw);
      return {
        key,
        label: formatManualMergeFieldLabel(key),
        source,
        canonical_value: canonicalValue,
        duplicate_value: duplicateValue,
        result_value: result.result_value,
        resolution: result.resolution
      };
    })
    .filter(Boolean);
}

async function loadManualMergeDependentSummary(duplicateMediaId, db = pool) {
  const result = await db.query(
    `SELECT
       (SELECT COUNT(*)::int FROM collection_items WHERE media_id = $1) AS collection_item_count,
       (SELECT COUNT(*)::int FROM media_variants WHERE media_id = $1) AS variant_count,
       (SELECT COUNT(*)::int FROM media_seasons WHERE media_id = $1) AS season_count,
       (SELECT COUNT(*)::int FROM media WHERE series_id = $1) AS child_series_reference_count,
       (SELECT COUNT(*)::int FROM media_metadata WHERE media_id = $1) AS metadata_count,
       (SELECT COUNT(*)::int FROM media_genres WHERE media_id = $1) AS genre_link_count,
       (SELECT COUNT(*)::int FROM media_directors WHERE media_id = $1) AS director_link_count,
       (SELECT COUNT(*)::int FROM media_actors WHERE media_id = $1) AS actor_link_count`,
    [duplicateMediaId]
  );
  const row = result.rows[0] || {};
  const summary = {
    collection_items: Number(row.collection_item_count || 0),
    variants: Number(row.variant_count || 0),
    seasons: Number(row.season_count || 0),
    child_series_references: Number(row.child_series_reference_count || 0),
    metadata_entries: Number(row.metadata_count || 0),
    genre_links: Number(row.genre_link_count || 0),
    director_links: Number(row.director_link_count || 0),
    actor_links: Number(row.actor_link_count || 0)
  };
  return {
    ...summary,
    total: Object.values(summary).reduce((acc, value) => acc + Number(value || 0), 0)
  };
}

async function loadManualMergeHistoryContext(canonicalMediaId, duplicateMediaId) {
  const result = await pool.query(
    `SELECT
       (SELECT COUNT(*)::int
          FROM media_repair_history
         WHERE canonical_media_id = $1
           AND repair_type = 'duplicate_attach'
           AND reverted_at IS NULL) AS canonical_active_merge_count,
       (SELECT COUNT(*)::int
          FROM media_repair_history
         WHERE canonical_media_id = $2
           AND repair_type = 'duplicate_attach'
           AND reverted_at IS NULL) AS duplicate_active_merge_count,
       EXISTS(
         SELECT 1
           FROM media_repair_history
          WHERE duplicate_media_id = $2
            AND repair_type = 'duplicate_attach'
            AND reverted_at IS NULL
       ) AS duplicate_is_absorbed`,
    [canonicalMediaId, duplicateMediaId]
  );
  const row = result.rows[0] || {};
  return {
    canonical_active_merge_count: Number(row.canonical_active_merge_count || 0),
    duplicate_active_merge_count: Number(row.duplicate_active_merge_count || 0),
    duplicate_is_absorbed: Boolean(row.duplicate_is_absorbed)
  };
}

async function loadScopedManualMergePreview({ canonicalMediaId, duplicateMediaId, scopeContext = null }) {
  const [canonical, duplicate] = await Promise.all([
    loadScopedMediaItem(canonicalMediaId, scopeContext),
    loadScopedMediaItem(duplicateMediaId, scopeContext)
  ]);
  if (!canonical || !duplicate) return null;

  const canonicalMediaType = String(canonical.media_type || '').trim();
  const duplicateMediaType = String(duplicate.media_type || '').trim();
  if (canonicalMediaType !== duplicateMediaType) {
    return {
      allowed: false,
      reason: 'cross_type_merge_blocked',
      canonical: summarizeMergeSourceRow(canonical),
      duplicate: summarizeMergeSourceRow(duplicate),
      details: {
        canonical_media_type: canonicalMediaType || null,
        duplicate_media_type: duplicateMediaType || null
      }
    };
  }

  const recommendedCanonical = chooseCanonicalRow([canonical, duplicate]);
  const [dependentRewiring, historyContext] = await Promise.all([
    loadManualMergeDependentSummary(duplicateMediaId),
    loadManualMergeHistoryContext(canonicalMediaId, duplicateMediaId)
  ]);
  const evidence = buildManualMergeEvidence(canonical, duplicate);

  return {
    allowed: true,
    canonical: summarizeMergeSourceRow(canonical),
    duplicate: summarizeMergeSourceRow(duplicate),
    preview: {
      media_type: canonicalMediaType,
      operator_review_required: true,
      canonical_selection: {
        requested_canonical_id: canonicalMediaId,
        recommended_canonical_id: Number(recommendedCanonical?.id || 0) || canonicalMediaId,
        requested_matches_recommended: Number(recommendedCanonical?.id || 0) === Number(canonicalMediaId),
        selection_reason: CANONICAL_SELECTION_REASON
      },
      evidence,
      field_comparison: buildManualMergeFieldComparisons(canonical, duplicate),
      dependent_rewiring: dependentRewiring,
      history_context: historyContext
    }
  };
}

async function loadScopedMergeDetails(mediaId, scopeContext = null) {
  const canonical = await loadScopedMediaItem(mediaId, scopeContext);
  if (!canonical) return null;

  const historyResult = await pool.query(
    `SELECT canonical_media_id, duplicate_media_id, repair_type, snapshot, context, applied_at, reverted_at
       FROM media_repair_history
      WHERE canonical_media_id = $1
        AND repair_type = 'duplicate_attach'
      ORDER BY applied_at DESC NULLS LAST, duplicate_media_id DESC`,
    [mediaId]
  );

  const historyRows = (historyResult.rows || []).filter((row) => !row.reverted_at);
  if (historyRows.length === 0) {
    return {
      canonical: summarizeMergeSourceRow(canonical),
      summary: {
        merge_count: 0,
        active_merge_count: 0,
        source_count: 1,
        merged_source_count: 0,
        last_merge_at: null,
        merged_sources: [],
        field_provenance: [],
        match_summaries: [],
        rationale: []
      },
      entries: []
    };
  }

  const entries = historyRows.map((row) => {
    const snapshot = row.snapshot && typeof row.snapshot === 'object' ? row.snapshot : {};
    const context = row.context && typeof row.context === 'object' ? row.context : {};
    const mergeEvidence = context.mergeEvidence && typeof context.mergeEvidence === 'object'
      ? context.mergeEvidence
      : null;
    const duplicateMedia = snapshot.media && typeof snapshot.media === 'object' ? snapshot.media : {};
    const previousCanonicalTypeDetails = context.previousCanonicalTypeDetails && typeof context.previousCanonicalTypeDetails === 'object'
      ? context.previousCanonicalTypeDetails
      : {};
    const duplicateTypeDetails = duplicateMedia.type_details && typeof duplicateMedia.type_details === 'object'
      ? duplicateMedia.type_details
      : {};
    const canonicalRowForIdentity = {
      ...canonical,
      type_details: previousCanonicalTypeDetails
    };
    const duplicateRowForIdentity = {
      ...duplicateMedia,
      media_type: duplicateMedia.media_type || canonical.media_type,
      type_details: duplicateTypeDetails
    };
    const identity = canonical.media_type === 'comic_book'
      ? buildComicNormalizationIdentity(canonicalRowForIdentity)
      : buildBookNormalizationIdentity(canonicalRowForIdentity);
    const duplicateIdentity = canonical.media_type === 'comic_book'
      ? buildComicNormalizationIdentity(duplicateRowForIdentity)
      : buildBookNormalizationIdentity(duplicateRowForIdentity);
    const resolvedIdentity = identity?.key && duplicateIdentity?.key === identity.key ? identity : (duplicateIdentity || identity || null);
    const persistedKind = String(mergeEvidence?.kind || '').trim() || null;
    const persistedConfidence = String(mergeEvidence?.confidence || '').trim() || null;
    const persistedRationale = Array.isArray(mergeEvidence?.rationale) ? mergeEvidence.rationale : null;
    const matchKind = persistedKind || resolvedIdentity?.kind || null;
    const confidence = persistedConfidence || resolvedIdentity?.confidence || 'high';
    const rationale = persistedRationale || (Array.isArray(resolvedIdentity?.rationale) ? resolvedIdentity.rationale : []);

    return {
      duplicate_id: Number(row.duplicate_media_id || 0) || null,
      repair_type: String(row.repair_type || 'duplicate_attach').trim() || 'duplicate_attach',
      applied_at: row.applied_at || null,
      reverted_at: row.reverted_at || null,
      confidence,
      match_kind: matchKind,
      match_summary: formatMergeMatchKind(matchKind, canonical.media_type),
      rationale: rationale.map(formatMergeRationaleLabel),
      canonical: summarizeMergeSourceRow({
        ...canonical,
        type_details: previousCanonicalTypeDetails
      }),
      merged: summarizeMergeSourceRow(duplicateMedia),
      technical_details: buildMergeTechnicalDetails({
        row,
        mergeEvidence
      }),
      field_provenance: buildMergeFieldProvenance({
        currentTypeDetails: canonical.type_details || {},
        previousCanonicalTypeDetails,
        duplicateTypeDetails,
        mediaType: canonical.media_type
      })
    };
  });

  const uniqueMergedSourceMap = new Map();
  entries.forEach((entry) => {
    if (!entry?.merged?.id) return;
    if (!uniqueMergedSourceMap.has(entry.merged.id)) {
      uniqueMergedSourceMap.set(entry.merged.id, entry.merged);
    }
  });
  const mergedSources = Array.from(uniqueMergedSourceMap.values());
  const previousCanonicalTypeDetails = entries[0]?.canonical?.type_details && typeof entries[0].canonical.type_details === 'object'
    ? entries[0].canonical.type_details
    : {};
  const mergedTypeDetailsList = mergedSources
    .map((entry) => (entry?.type_details && typeof entry.type_details === 'object' ? entry.type_details : {}));
  const matchSummaries = Array.from(new Set(entries.map((entry) => entry?.match_summary).filter(Boolean)));
  const rationale = Array.from(new Set(entries.flatMap((entry) => Array.isArray(entry?.rationale) ? entry.rationale : []).filter(Boolean)));

  return {
    canonical: summarizeMergeSourceRow(canonical),
    summary: {
      merge_count: entries.length,
      active_merge_count: entries.length,
      source_count: 1 + mergedSources.length,
      merged_source_count: mergedSources.length,
      last_merge_at: entries[0]?.applied_at || null,
      merged_sources: mergedSources,
      field_provenance: buildAggregateMergeFieldProvenance({
        currentTypeDetails: canonical.type_details || {},
        previousCanonicalTypeDetails,
        mergedTypeDetailsList,
        mediaType: canonical.media_type
      }),
      match_summaries: matchSummaries,
      rationale
    },
    entries
  };
}

async function loadScopedMediaItem(mediaId, scopeContext = null, queryClient = pool) {
  const params = [mediaId];
  const scopeClause = appendScopeSql(params, scopeContext);
  const result = await queryClient.query(
    `SELECT media.*,
            EXISTS (
              SELECT 1
              FROM media_metadata pm
              WHERE pm.media_id = media.id
                AND pm."key" = 'plex_item_key'
                AND COALESCE(pm."value", '') <> ''
            ) AS plex_linked,
            COALESCE(season_stats.season_count, 0) AS tv_season_count,
            COALESCE(season_stats.completed_count, 0) AS tv_completed_season_count,
            CASE
              WHEN media.media_type = 'tv_series'
               AND COALESCE(season_stats.season_count, 0) > 0
               AND COALESCE(season_stats.season_count, 0) = COALESCE(season_stats.completed_count, 0)
                THEN TRUE
              ELSE FALSE
            END AS tv_all_seasons_completed,
            COALESCE(series_stats.series_memberships, '[]'::jsonb) AS series_memberships
     FROM media
     LEFT JOIN LATERAL (
       SELECT COUNT(*)::int AS season_count,
              COUNT(*) FILTER (WHERE ms.is_complete = TRUE OR ms.watch_state = 'completed')::int AS completed_count
       FROM media_seasons ms
       WHERE ms.media_id = media.id
     ) season_stats ON TRUE
     LEFT JOIN LATERAL (
       SELECT jsonb_agg(
                jsonb_build_object(
                  'provider_series_id', psr.provider_series_id,
                  'name', psr.name,
                  'series_index', msm.series_index,
                  'volume', msm.volume,
                  'issue_number', msm.issue_number,
                  'display_order', msm.display_order,
                  'expected_item_count', msm.expected_item_count,
                  'source_kind', msm.source_kind,
                  'source_updated_at', msm.source_updated_at,
                  'first_seen_at', msm.first_seen_at,
                  'last_seen_at', msm.last_seen_at
                )
                ORDER BY msm.display_order ASC, psr.name ASC
              ) AS series_memberships
       FROM media_series_memberships msm
       JOIN provider_series_records psr
         ON psr.id = msm.provider_series_record_id
        AND psr.space_id = msm.space_id
        AND psr.active = TRUE
       WHERE msm.media_id = media.id
         AND msm.space_id = media.space_id
         AND msm.active = TRUE
     ) series_stats ON TRUE
     WHERE media.id = $1${scopeClause}
     LIMIT 1`,
    params
  );
  return result.rows[0] ? attachSignaturesToMediaRecord(normalizeMediaRecord(result.rows[0])) : null;
}

async function loadScopedMediaLoan(loanId, scopeContext = null) {
  const params = [loanId];
  const scopeClause = appendScopeSql(params, scopeContext, {
    spaceColumn: 'ml.space_id',
    libraryColumn: 'ml.library_id'
  });
  const result = await pool.query(
    `SELECT ml.*,
            m.title AS media_title,
            m.media_type,
            m.poster_path,
            m.year
       FROM media_loans ml
       JOIN media m ON m.id = ml.media_id
      WHERE ml.id = $1${scopeClause}
      LIMIT 1`,
    params
  );
  return result.rows[0] ? formatMediaLoanRow(result.rows[0]) : null;
}

function formatLoanReminderEventRow(row = {}) {
  return {
    id: Number(row.id || 0) || null,
    loan_id: Number(row.loan_id || 0) || null,
    media_id: Number(row.media_id || 0) || null,
    library_id: Number(row.library_id || 0) || null,
    space_id: Number(row.space_id || 0) || null,
    phase: String(row.phase || '').trim() || null,
    trigger_source: String(row.trigger_source || '').trim() || null,
    status: String(row.status || '').trim() || null,
    sent_at: row.sent_at || null,
    triggered_by_user_id: Number(row.triggered_by_user_id || 0) || null,
    failure_summary: row.failure_summary || null,
    delivery_window_key: String(row.delivery_window_key || '').trim() || null
  };
}

async function loadLoanReminderEventsByLoanIds(loanIds = [], scopeContext = null) {
  const ids = Array.isArray(loanIds) ? loanIds.map((value) => Number(value || 0)).filter(Boolean) : [];
  if (ids.length === 0) return new Map();
  const params = [ids];
  const scopeClause = appendScopeSql(params, scopeContext, {
    spaceColumn: 'mlr.space_id',
    libraryColumn: 'mlr.library_id'
  });
  const result = await pool.query(
    `SELECT mlr.*
       FROM media_loan_reminders mlr
      WHERE mlr.loan_id = ANY($1::int[])${scopeClause}
      ORDER BY mlr.sent_at DESC, mlr.id DESC`,
    params
  );
  const grouped = new Map();
  for (const row of result.rows || []) {
    const loanId = Number(row.loan_id || 0) || null;
    if (!loanId) continue;
    if (!grouped.has(loanId)) grouped.set(loanId, []);
    grouped.get(loanId).push(formatLoanReminderEventRow(row));
  }
  return grouped;
}

async function persistMediaValuation(mediaId, valuation) {
  const result = await pool.query(
    `UPDATE media
     SET estimated_value_low = $2,
         estimated_value_mid = $3,
         estimated_value_high = $4,
         valuation_currency = $5,
         valuation_source = $6,
         valuation_last_updated = $7
     WHERE id = $1
     RETURNING *`,
    [
      mediaId,
      valuation.low,
      valuation.mid,
      valuation.high,
      valuation.currency,
      valuation.source,
      valuation.lastUpdatedAt
    ]
  );
  return normalizeMediaRecord(result.rows[0]);
}

function validateOwnedFormatsForType(mediaType, ownedFormats = []) {
  const allowed = new Set(getOwnedFormatOptions(mediaType).map((entry) => entry.value));
  const values = Array.isArray(ownedFormats)
    ? ownedFormats
    : (ownedFormats === null || ownedFormats === undefined || ownedFormats === '' ? [] : [ownedFormats]);
  const invalid = values
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .filter((value) => !allowed.has(value));
  return invalid.length > 0 ? `Invalid owned_formats for ${mediaType}: ${invalid.join(', ')}` : null;
}

function getRowValue(row, name) {
  if (!row || !name) return '';
  const normalized = String(name).trim().toLowerCase();
  const key = Object.keys(row).find((k) => String(k).trim().toLowerCase() === normalized);
  return key ? row[key] : '';
}

function parseYear(value) {
  if (!value) return null;
  const yearMatch = String(value).match(/\b(18|19|20)\d{2}\b/);
  if (!yearMatch) return null;
  const year = Number(yearMatch[0]);
  return Number.isFinite(year) ? year : null;
}

function parseDateOnly(value) {
  if (!value) return null;
  const d = new Date(String(value));
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function parseCalibreDate(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
    return raw.slice(0, 10);
  }
  return parseDateOnly(raw);
}

function normalizeCalibreRows(rows = []) {
  return rows.map((row) => {
    const value = (name) => getRowValue(row, name);
    const tags = String(value('tags') || '').toLowerCase();
    const formats = String(value('formats') || '').toLowerCase();
    const isComic = tags.includes('comic') || tags.includes('manga') || formats.includes('cbz') || formats.includes('cbr');
    const year = parseYear(value('pubdate') || value('date') || value('year'));
    const format = isComic ? 'Digital' : (normalizeMediaFormat(value('format')) || 'Digital');
    const ownedFormats = normalizeOwnedFormats(isComic ? 'comic_book' : 'book', null, format);
    const series = value('series');
    const seriesIndex = value('series_index') || value('series index') || value('index');

    return {
      title: value('title'),
      media_type: isComic ? 'comic_book' : 'book',
      original_title: value('original_title') || '',
      release_date: parseCalibreDate(value('pubdate') || value('date')),
      year: year ? String(year) : '',
      format,
      owned_formats: ownedFormats,
      genre: value('tags') || value('genre') || '',
      director: '',
      rating: value('rating') || '',
      user_rating: '',
      runtime: '',
      upc: value('ean') || value('upc') || '',
      signed_by: '',
      signed_role: '',
      signed_on: '',
      signed_at: '',
      location: '',
      notes: value('comments') || '',
      author: value('authors') || value('author') || '',
      isbn: value('isbn') || value('isbn13') || '',
      publisher: value('publisher') || '',
      edition: value('edition') || '',
      series,
      issue_number: seriesIndex
    };
  });
}

function normalizeSignedRole(value) {
  if (!value) return null;
  const normalized = String(value).trim().toLowerCase();
  if (['author', 'producer', 'cast'].includes(normalized)) return normalized;
  return null;
}

function normalizeTitleForMatch(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function unwrapShortLookupTitleDescriptors(value = '') {
  const source = String(value || '');
  let output = '';
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    const closeChar = char === '[' ? ']' : char === '(' ? ')' : '';
    if (!closeChar) {
      output += char;
      index += 1;
      continue;
    }
    const closeIndex = source.indexOf(closeChar, index + 1);
    const descriptorLength = closeIndex - index - 1;
    if (closeIndex === -1 || descriptorLength < 1 || descriptorLength > 80) {
      output += char;
      index += 1;
      continue;
    }
    output += ` ${source.slice(index + 1, closeIndex)} `;
    index = closeIndex + 1;
  }
  return output;
}

const LOOKUP_TITLE_SEQUENCE_WORDS = new Set([
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten'
]);

function isLookupTitleSequenceValue(value = '') {
  const normalized = String(value || '').toLowerCase();
  return LOOKUP_TITLE_SEQUENCE_WORDS.has(normalized) || /^\d+$/.test(normalized);
}

function removeLookupTitleSequenceDescriptors(value = '') {
  const tokens = String(value || '').split(/(\s+)/);
  const output = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const lowerToken = token.toLowerCase();
    if ((lowerToken === 'part' || lowerToken === 'chapter')
      && /^\s+$/.test(tokens[index + 1] || '')
      && isLookupTitleSequenceValue(tokens[index + 2])) {
      index += 2;
      continue;
    }
    output.push(token);
  }
  return output.join('');
}

function normalizeLookupTitle(value = '', mediaType = 'movie') {
  let text = String(value || '').trim();
  if (!text) return '';
  const typoMap = {
    edtion: 'edition',
    comming: 'coming',
    girfriend: 'girlfriend',
    butthead: 'butt-head',
    bluray: 'blu ray'
  };
  Object.entries(typoMap).forEach(([wrong, right]) => {
    text = text.replace(new RegExp(`\\b${wrong}\\b`, 'ig'), right);
  });
  // Remove explicit edition/noise tokens that commonly appear in export titles.
  text = text
    .replace(/\b(limited|collector'?s?|special|ultimate|deluxe|extended|anniversary)\s+edition\b/ig, '')
    .replace(/\b\d+\s*page\s+(limited\s+)?(edition\s+)?(gallery\s+)?book\b/ig, '')
    .replace(/\b(with|w\/)?\s*(digital\s+copy|digital\s+code|bonus\s+features?|bonus\s+content)\b/ig, '')
    .replace(/\b(steelbook|blu[\s-]?ray|dvd|uhd|4k|digital(\s+hd)?)\b/ig, '')
    .replace(/\s+\+\s+digital(\s+hd)?\b/ig, '')
    .replace(/\b(standard\s+edition)\b/ig, '')
    .replace(/\s*-\s*(xbox|playstation|ps[1-5]|nintendo|switch|wii|wii u|gamecube|dreamcast|sega|pc|steam)\b.*$/ig, '');
  if (mediaType === 'game') {
    text = text.replace(/\bfor\s+(xbox|playstation|nintendo|switch|wii|pc)\b.*$/ig, '');
  }
  text = removeLookupTitleSequenceDescriptors(unwrapShortLookupTitleDescriptors(text))
    .replace(/\buncut\b/ig, '')
    .replace(/\btheatrical\s+version\b/ig, '')
    .replace(/\bseason\s+\d+\b/ig, '')
    .replace(/\bvol(?:ume)?\.?\s*[ivxlcdm\d]+\b/ig, '')
    .replace(/\bdisc\s*[ivxlcdm\d]+\b/ig, '');
  // Remove trailing parenthetical/bracket descriptors.
  text = text
    .replace(/\(([^)]*(edition|steelbook|dvd|blu[\s-]?ray|digital|uhd|4k)[^)]*)\)/ig, '')
    .replace(/\[([^\]]*(edition|steelbook|dvd|blu[\s-]?ray|digital|uhd|4k)[^\]]*)\]/ig, '')
    .replace(/\s*\+\s*[^+]{0,80}$/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s*-\s*$/g, '')
    .trim();
  return text;
}

function buildLookupTitleCandidates(value = '', mediaType = 'movie') {
  const raw = String(value || '').trim();
  const normalized = normalizeLookupTitle(raw, mediaType);
  const candidates = [raw, normalized].filter(Boolean);
  const trailingArticleSwap = normalized.replace(/\b(.+),\s*(the|a|an)\b/i, '$2 $1').trim();
  if (trailingArticleSwap && trailingArticleSwap !== normalized) candidates.push(trailingArticleSwap);
  const bracketStripped = raw.replace(/\[[^\]]+\]/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (bracketStripped && bracketStripped !== raw) candidates.push(normalizeLookupTitle(bracketStripped, mediaType));
  const dashBase = normalized.replace(/\s*-\s*[^-]{3,}$/g, '').trim();
  if (dashBase && dashBase !== normalized) candidates.push(dashBase);
  const colonBase = normalized.replace(/\s*:\s*[^:]{3,}$/g, '').trim();
  if (colonBase && colonBase !== normalized) candidates.push(colonBase);
  const volTrimmed = normalized
    .replace(/\b(v(ol)?\.?\s*\d+|volume\s*\d+|disc\s*\d+|part\s*\d+)\b/ig, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (volTrimmed && volTrimmed !== normalized) candidates.push(volTrimmed);
  if (normalized.includes('&')) candidates.push(normalized.replace(/\s*&\s*/g, ' and ').replace(/\s{2,}/g, ' ').trim());
  if (/\band\b/i.test(normalized)) candidates.push(normalized.replace(/\band\b/ig, '&').replace(/\s{2,}/g, ' ').trim());
  return [...new Set(candidates.filter(Boolean))].slice(0, 6);
}

function normalizeComicIssueToken(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .trim()
    .replace(/^#\s*/, '')
    .replace(/^(issue|no\.?)\s*/i, '')
    .trim()
    .toLowerCase();
}

function detectBoxedSetCandidate(title = '', notes = '') {
  const sourceTitle = String(title || '').trim();
  if (!sourceTitle) {
    return { isCandidate: false, expectedItemCount: null, containedTitles: [] };
  }
  const haystack = `${sourceTitle} ${String(notes || '')}`.toLowerCase();
  const countMatch = haystack.match(/\b(\d{1,3})\s*[- ]?(movie|movies|film|films|disc|discs|dvd|blu[-\s]?ray)\b/i);
  const expectedItemCount = countMatch ? Number(countMatch[1]) : null;
  const unit = String(countMatch?.[2] || '').toLowerCase();
  const hasCollectionKeyword = /\b(collection|set|pack|bundle|marathon|favorites?|anthology|trilogy)\b/i.test(haystack);
  const isMovieUnit = ['movie', 'movies', 'film', 'films'].includes(unit);
  const isDiscUnit = ['disc', 'discs', 'dvd', 'blu-ray', 'blu ray'].includes(unit);

  const containedTitles = [];
  const includesMatch = String(notes || '').match(/includes?\s*:\s*(.+)$/i);
  if (includesMatch?.[1]) {
    includesMatch[1]
      .split(/[|/;,]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((value) => containedTitles.push(value));
  }

  const isLikelyCollection = Number.isFinite(expectedItemCount)
    && expectedItemCount > 1
    && (
      isMovieUnit
      || (isDiscUnit && hasCollectionKeyword)
      || hasCollectionKeyword
    );

  return {
    isCandidate: isLikelyCollection,
    expectedItemCount: Number.isFinite(expectedItemCount) ? expectedItemCount : null,
    containedTitles
  };
}

function extractComicIssueTokenFromTitle(title) {
  const value = String(title || '').trim();
  if (!value) return '';
  const hashMatch = value.match(/#\s*([A-Za-z0-9.-]+)/);
  if (hashMatch?.[1]) return normalizeComicIssueToken(hashMatch[1]);
  const issueMatch = value.match(/\b(?:issue|no\.?)\s*([A-Za-z0-9.-]+)/i);
  if (issueMatch?.[1]) return normalizeComicIssueToken(issueMatch[1]);
  return '';
}

function getComicIssueTokenFromCandidate(row = {}) {
  const issueFromDetails = normalizeComicIssueToken(row?.type_details?.issue_number || '');
  if (issueFromDetails) return issueFromDetails;
  return extractComicIssueTokenFromTitle(row?.title || row?.name || '');
}

function getComicIssueTokenFromItem(item = {}) {
  const issueFromDetails = normalizeComicIssueToken(item?.type_details?.issue_number || '');
  if (issueFromDetails) return issueFromDetails;
  return extractComicIssueTokenFromTitle(item?.title || '');
}

function pickBestTmdbMatch(results = [], title, year) {
  if (!Array.isArray(results) || results.length === 0) return null;
  const targetTitle = normalizeTitleForMatch(title);
  const targetYear = Number.isFinite(Number(year)) ? Number(year) : null;
  let best = null;
  let bestScore = -Infinity;

  for (const row of results) {
    const candidateTitle = normalizeTitleForMatch(
      row.title || row.name || row.original_title || row.original_name || ''
    );
    const candidateYear = parseYear(row.release_date || row.first_air_date || '');
    let score = 0;
    if (targetTitle && candidateTitle) {
      if (candidateTitle === targetTitle) score += 100;
      else if (candidateTitle.startsWith(targetTitle) || targetTitle.startsWith(candidateTitle)) score += 60;
      else if (candidateTitle.includes(targetTitle) || targetTitle.includes(candidateTitle)) score += 35;
    }
    if (targetYear && candidateYear) {
      const delta = Math.abs(candidateYear - targetYear);
      if (delta === 0) score += 30;
      else if (delta <= 1) score += 20;
      else if (delta <= 2) score += 10;
    }
    if (row.vote_count) score += Math.min(10, Number(row.vote_count) / 500);
    if (!best || score > bestScore) {
      best = row;
      bestScore = score;
    }
  }
  return best || results[0];
}

function scoreTmdbMatchCandidate(row, title, year) {
  const targetTitle = normalizeTitleForMatch(title);
  const targetYear = Number.isFinite(Number(year)) ? Number(year) : null;
  const candidateTitle = normalizeTitleForMatch(
    row?.title || row?.name || row?.original_title || row?.original_name || ''
  );
  const candidateYear = parseYear(row?.release_date || row?.first_air_date || '');
  let score = 0;
  let exactTitle = false;
  if (targetTitle && candidateTitle) {
    if (candidateTitle === targetTitle) {
      score += 100;
      exactTitle = true;
    }
    else if (candidateTitle.startsWith(targetTitle) || targetTitle.startsWith(candidateTitle)) score += 60;
    else if (candidateTitle.includes(targetTitle) || targetTitle.includes(candidateTitle)) score += 35;
  }
  const yearDelta = targetYear && candidateYear ? Math.abs(candidateYear - targetYear) : null;
  if (targetYear && candidateYear) {
    if (yearDelta === 0) score += 30;
    else if (yearDelta <= 1) score += 20;
    else if (yearDelta <= 2) score += 10;
  }
  if (row?.vote_count) score += Math.min(10, Number(row.vote_count) / 500);
  return {
    score,
    exactTitle,
    yearDelta,
    candidateTitle,
    candidateYear: Number.isFinite(candidateYear) ? candidateYear : null
  };
}

async function findBestTmdbCandidate({
  title,
  year,
  config,
  tmdbType = 'movie',
  mediaType = 'movie',
  allowMultiFallback = false
}) {
  const titleCandidates = buildLookupTitleCandidates(title, mediaType).slice(0, 6);
  let bestCandidate = null;
  let bestLookupTitle = '';
  let bestScore = -Infinity;

  for (const lookupTitle of titleCandidates) {
    const results = await searchTmdbMovie(lookupTitle, year || undefined, config, tmdbType);
    const candidate = pickBestTmdbMatch(results, lookupTitle, year);
    if (!candidate) continue;
    const scored = scoreTmdbMatchCandidate(candidate, lookupTitle, year);
    if (!bestCandidate || scored.score > bestScore) {
      bestCandidate = candidate;
      bestLookupTitle = lookupTitle;
      bestScore = scored.score;
    }
    if (scored.exactTitle && scored.yearDelta === 0) break;
  }

  if (!bestCandidate && allowMultiFallback && tmdbType === 'movie') {
    for (const lookupTitle of titleCandidates) {
      const results = await searchTmdbMulti(lookupTitle, year || undefined, config);
      const candidate = pickBestTmdbMatch(results, lookupTitle, year);
      if (!candidate) continue;
      const scored = scoreTmdbMatchCandidate(candidate, lookupTitle, year);
      if (!bestCandidate || scored.score > bestScore) {
        bestCandidate = candidate;
        bestLookupTitle = lookupTitle;
        bestScore = scored.score;
      }
      if (scored.exactTitle && scored.yearDelta === 0) break;
    }
  }

  return {
    candidate: bestCandidate,
    lookupTitle: bestLookupTitle || String(title || '').trim()
  };
}

function pickBestProviderMatch(results = [], title, year, options = {}) {
  if (!Array.isArray(results) || results.length === 0) return null;
  const targetTitle = normalizeTitleForMatch(title);
  const targetYear = Number.isFinite(Number(year)) ? Number(year) : null;
  const mediaType = normalizeMediaType(options.mediaType || '', 'movie');
  const targetComicIssue = mediaType === 'comic_book'
    ? normalizeComicIssueToken(options.comicIssueNumber || '')
    : '';
  let best = null;
  let bestScore = -Infinity;

  for (const row of results) {
    const candidateTitle = normalizeTitleForMatch(row.title || row.name || '');
    const candidateYear = parseYear(row.release_date || row.year || '');
    let score = 0;
    if (targetTitle && candidateTitle) {
      if (candidateTitle === targetTitle) score += 100;
      else if (candidateTitle.startsWith(targetTitle) || targetTitle.startsWith(candidateTitle)) score += 60;
      else if (candidateTitle.includes(targetTitle) || targetTitle.includes(candidateTitle)) score += 35;
    }
    if (targetYear && candidateYear) {
      const delta = Math.abs(candidateYear - targetYear);
      if (delta === 0) score += 20;
      else if (delta <= 1) score += 10;
      else if (delta <= 2) score += 5;
    }
    if (mediaType === 'comic_book' && targetComicIssue) {
      const candidateIssue = getComicIssueTokenFromCandidate(row);
      if (candidateIssue && candidateIssue === targetComicIssue) score += 120;
      else if (candidateIssue && candidateIssue !== targetComicIssue) score -= 240;
    }
    if (!best || score > bestScore) {
      best = row;
      bestScore = score;
    }
  }
  return best || results[0];
}

async function enrichImportItemByMediaType(item, config, cache, tracker = null) {
  const normalizedMediaType = normalizeMediaType(item.media_type || 'movie', 'movie');
  if (!item?.title) return item;
  if (!['book', 'audio', 'game', 'comic_book'].includes(normalizedMediaType)) return item;
  if (normalizedMediaType === 'comic_book') {
    const inferredIssue = getComicIssueTokenFromItem(item);
    if (inferredIssue) {
      item = {
        ...item,
        type_details: {
          ...(item.type_details || {}),
          issue_number: item?.type_details?.issue_number || inferredIssue
        }
      };
    }
  }

  const identifiers = resolveImportIdentifiers(item, item.identifiers || {});
  const cacheKey = `${normalizedMediaType}:q:${String(item.title).toLowerCase()}|${item.year || ''}|${identifiers.isbn || ''}|${identifiers.eanUpc || ''}`;
  const cached = cache.get(cacheKey);
  if (cached) {
    return {
      ...item,
      ...cached,
      type_details: { ...(item.type_details || {}), ...(cached.type_details || {}) }
    };
  }

  try {
    let results = [];
    if (normalizedMediaType === 'book') {
      if (identifiers.isbn) {
        if (tracker) tracker.lookupPath.add('identifier_first:isbn');
        results = await searchBooksByIsbn(identifiers.isbn, config, 8);
      }
      if (!results.length) {
        if (tracker) tracker.lookupPath.add('title_fallback');
        const candidates = buildLookupTitleCandidates(item.title, normalizedMediaType);
        for (const candidateTitle of candidates) {
          // eslint-disable-next-line no-await-in-loop
          results = await searchBooksByTitle(
            candidateTitle,
            config,
            8,
            item.type_details?.author || item.director || ''
          );
          if (results.length) break;
        }
      }
    } else if (normalizedMediaType === 'comic_book') {
      if (tracker) tracker.lookupPath.add('title_fallback');
      const candidates = buildLookupTitleCandidates(item.title, normalizedMediaType);
      for (const candidateTitle of candidates) {
        // eslint-disable-next-line no-await-in-loop
        results = await searchComicsByTitle(candidateTitle, config, 8);
        if (results.length) break;
      }
    } else if (normalizedMediaType === 'audio') {
      if (identifiers.eanUpc && config.barcodeApiUrl && config.barcodeApiKey) {
        if (tracker) tracker.lookupPath.add('identifier_first:ean_upc');
        const lookup = await axios.get(config.barcodeApiUrl, {
          params: { [config.barcodeQueryParam || 'upc']: identifiers.eanUpc },
          headers: config.barcodeApiKeyHeader ? { [config.barcodeApiKeyHeader]: config.barcodeApiKey } : {},
          timeout: 20000
        });
        const matches = normalizeBarcodeMatches(lookup.data);
        if (matches.length) {
          results = matches
            .filter((m) => m?.title)
            .map((m) => ({
              title: m.title,
              year: parseYear(m.release_date || ''),
              release_date: m.release_date || null,
              overview: m.description || null,
              genre: null,
              external_url: null,
              poster_path: m.image || null,
              type_details: {
                artist: item.type_details?.artist || null,
                album: m.title,
                track_count: null
              }
            }));
        }
      }
      if (!results.length) {
        if (tracker) tracker.lookupPath.add('title_fallback');
        const candidates = buildLookupTitleCandidates(item.title, normalizedMediaType);
        for (const candidateTitle of candidates) {
          // eslint-disable-next-line no-await-in-loop
          results = await searchAudioByTitle(
            candidateTitle,
            config,
            8,
            item.type_details?.artist || item.director || ''
          );
          if (results.length) break;
        }
      }
    } else {
      if (GAME_UPC_FIRST_ENABLED && identifiers.eanUpc && config.barcodeApiUrl && config.barcodeApiKey) {
        if (tracker) tracker.lookupPath.add('identifier_first:ean_upc');
        try {
          const lookup = await axios.get(config.barcodeApiUrl, {
            params: { [config.barcodeQueryParam || 'upc']: identifiers.eanUpc },
            headers: config.barcodeApiKeyHeader ? { [config.barcodeApiKeyHeader]: config.barcodeApiKey } : {},
            timeout: 20000,
            validateStatus: () => true
          });
          if (lookup.status >= 400) {
            if (tracker) tracker.lookupStatus.add(`barcode:error:${lookup.status}`);
          } else {
            const matches = normalizeBarcodeMatches(lookup.data);
            if (matches.length) {
              if (tracker) tracker.lookupStatus.add('barcode:hit');
              const titleCandidate = matches[0]?.title || '';
              if (titleCandidate) {
                try {
                  results = await searchGamesByTitle(titleCandidate, config, 8);
                  if (results.length && tracker) tracker.lookupStatus.add('igdb:upc_title:hit');
                } catch (error) {
                  const status = Number(error?.status || error?.response?.status || 0) || 'unknown';
                  if (tracker) tracker.lookupStatus.add(`igdb:upc_title:error:${status}`);
                }
              }
            } else if (tracker) {
              tracker.lookupStatus.add('barcode:no_hit');
            }
          }
        } catch (error) {
          const status = Number(error?.status || error?.response?.status || 0) || 'unknown';
          if (tracker) tracker.lookupStatus.add(`barcode:error:${status}`);
        }
      }
      if (!results.length) {
        if (tracker) tracker.lookupPath.add('title_fallback');
        const candidates = buildLookupTitleCandidates(item.title, normalizedMediaType);
        for (const candidateTitle of candidates) {
          try {
            // eslint-disable-next-line no-await-in-loop
            results = await searchGamesByTitle(candidateTitle, config, 8);
            if (results.length) {
              if (tracker) tracker.lookupStatus.add('igdb:title:hit');
              break;
            }
          } catch (error) {
            const status = Number(error?.status || error?.response?.status || 0) || 'unknown';
            if (tracker) tracker.lookupStatus.add(`igdb:title:error:${status}`);
          }
        }
      }
      if (!results.length && tracker && !Array.from(tracker.lookupStatus).some((s) => s.includes(':error:'))) {
        tracker.lookupStatus.add('igdb:title:no_hit');
      }
    }
    const best = pickBestProviderMatch(results, item.title, item.year, {
      mediaType: normalizedMediaType,
      comicIssueNumber: normalizedMediaType === 'comic_book' ? item?.type_details?.issue_number : ''
    }) || null;
    if (!best) {
      if (tracker) tracker.lookupStatus.add(`provider:${normalizedMediaType}:no_hit`);
      cache.set(cacheKey, {});
      return item;
    }
    if (tracker) tracker.providerMatched = true;
    if (tracker) tracker.lookupStatus.add(`provider:${normalizedMediaType}:hit`);

    const bestTypeDetails = best.type_details || {};
    const incomingTypeDetails = item.type_details || {};
    const enriched = {
      year: item.year || best.year || parseYear(best.release_date) || null,
      release_date: item.release_date || best.release_date || null,
      overview: item.overview || best.overview || null,
      genre: item.genre || best.genre || null,
      poster_path: item.poster_path || best.poster_path || null,
      tmdb_url: item.tmdb_url || best.external_url || null,
      type_details: {
        ...incomingTypeDetails,
        author: incomingTypeDetails.author || bestTypeDetails.author || null,
        isbn: incomingTypeDetails.isbn || bestTypeDetails.isbn || null,
        publisher: incomingTypeDetails.publisher || bestTypeDetails.publisher || null,
        edition: incomingTypeDetails.edition || bestTypeDetails.edition || null,
        series: incomingTypeDetails.series || bestTypeDetails.series || null,
        issue_number: incomingTypeDetails.issue_number || bestTypeDetails.issue_number || null,
        provider_issue_id: incomingTypeDetails.provider_issue_id || bestTypeDetails.provider_issue_id || best.id || null,
        volume: incomingTypeDetails.volume || bestTypeDetails.volume || null,
        writer: incomingTypeDetails.writer || bestTypeDetails.writer || null,
        artist: incomingTypeDetails.artist || bestTypeDetails.artist || null,
        album: incomingTypeDetails.album || bestTypeDetails.album || null,
        track_count: incomingTypeDetails.track_count || bestTypeDetails.track_count || null,
        platform: incomingTypeDetails.platform || bestTypeDetails.platform || null,
        developer: incomingTypeDetails.developer || bestTypeDetails.developer || null,
        region: incomingTypeDetails.region || bestTypeDetails.region || null,
        inker: incomingTypeDetails.inker || bestTypeDetails.inker || null,
        colorist: incomingTypeDetails.colorist || bestTypeDetails.colorist || null,
        cover_date: incomingTypeDetails.cover_date || bestTypeDetails.cover_date || null
      }
    };

    cache.set(cacheKey, enriched);
    return {
      ...item,
      ...enriched,
      type_details: { ...(item.type_details || {}), ...(enriched.type_details || {}) }
    };
  } catch (_error) {
    if (tracker) {
      const status = Number(_error?.status || _error?.response?.status || 0) || 'unknown';
      tracker.lookupStatus.add(`provider:${normalizedMediaType}:error:${status}`);
    }
    cache.set(cacheKey, {});
    return item;
  }
}

async function enrichImportItemWithTmdb(item, config, cache, options = {}, tracker = null) {
  const lookupTitle = String(options.lookupTitle || item?.title || '').trim();
  if (!config?.tmdbApiKey || !lookupTitle) return item;
  const normalizedMediaType = normalizeMediaType(item.media_type || 'movie', 'movie');
  if (!['movie', 'tv_series', 'tv_episode'].includes(normalizedMediaType)) {
    return item;
  }
  const tmdbType = normalizedMediaType === 'tv_series' || normalizedMediaType === 'tv_episode' ? 'tv' : 'movie';

  const cacheKey = item.tmdb_id
    ? `${tmdbType}:id:${item.tmdb_id}`
    : `${tmdbType}:q:${String(lookupTitle).toLowerCase()}|${item.year || ''}`;
  const cached = cache.get(cacheKey);
  if (cached) {
    return {
      ...item,
      ...cached,
      ...buildOwnedFormatsPayload(item.media_type || 'movie', item.owned_formats, item.format)
    };
  }

  try {
    let candidate = null;
    if (item.tmdb_id) {
      candidate = { id: item.tmdb_id };
      if (tracker) tracker.lookupStatus.add('tmdb:id_hint');
    } else {
      const resolved = await findBestTmdbCandidate({
        title: lookupTitle,
        year: item.year,
        config,
        tmdbType,
        mediaType: normalizedMediaType,
        allowMultiFallback: normalizedMediaType === 'movie'
      });
      candidate = resolved.candidate || null;
      if (candidate && normalizedMediaType === 'movie' && normalizeTitleForMatch(resolved.lookupTitle) !== normalizeTitleForMatch(lookupTitle) && tracker) {
        tracker.lookupStatus.add('tmdb:title_variant_hit');
      }
    }
    if (!candidate?.id) {
      if (tracker) tracker.lookupStatus.add('tmdb:no_hit');
      cache.set(cacheKey, {});
      return item;
    }
    if (tracker) tracker.lookupStatus.add('tmdb:hit');

    const details = await fetchTmdbMovieDetails(candidate.id, config, tmdbType);
    const enriched = {
      tmdb_id: candidate.id,
      tmdb_media_type: tmdbType,
      tmdb_url: details?.tmdb_url || `https://www.themoviedb.org/${tmdbType}/${candidate.id}`,
      poster_path: details?.poster_path || candidate?.poster_path || null,
      backdrop_path: details?.backdrop_path || candidate?.backdrop_path || null,
      overview: details?.overview || candidate?.overview || null,
      rating: details?.rating ?? candidate?.rating ?? candidate?.vote_average ?? null,
      runtime: details?.runtime || item.runtime || null,
      director: details?.director || item.director || null,
      cast: details?.cast || item.cast || null,
      trailer_url: details?.trailer_url || item.trailer_url || null,
      release_date: details?.release_date || item.release_date || null,
      year: item.year || parseYear(details?.release_date),
      original_title: item.original_title || candidate?.original_title || candidate?.original_name || null
    };
    cache.set(cacheKey, enriched);
    return {
      ...item,
      ...enriched,
      ...buildOwnedFormatsPayload(item.media_type || 'movie', item.owned_formats, item.format)
    };
  } catch (_error) {
    if (tracker) {
      const status = Number(_error?.status || _error?.response?.status || 0) || 'unknown';
      tracker.lookupStatus.add(`tmdb:error:${status}`);
    }
    cache.set(cacheKey, {});
    return item;
  }
}

function hasEnrichmentDelta(before, after) {
  const fields = [
    'tmdb_id', 'tmdb_url', 'poster_path', 'backdrop_path', 'overview',
    'director', 'cast', 'genre', 'rating', 'runtime', 'trailer_url', 'release_date', 'year'
  ];
  for (const key of fields) {
    const prev = before?.[key];
    const next = after?.[key];
    if ((prev === null || prev === undefined || prev === '') && (next !== null && next !== undefined && next !== '')) {
      return true;
    }
  }
  return false;
}

function pickBestBarcodeMatch(matches = [], sourceTitle = '') {
  if (!Array.isArray(matches) || !matches.length) return null;
  const target = normalizeTitleForMatch(sourceTitle);
  if (!target) return matches[0];
  let best = null;
  let bestScore = -1;
  for (const match of matches) {
    const title = normalizeTitleForMatch(match?.title || '');
    if (!title) continue;
    let score = 0;
    if (title === target) score = 100;
    else if (title.includes(target) || target.includes(title)) score = 60;
    if (score > bestScore) {
      best = match;
      bestScore = score;
    }
  }
  return best || matches[0];
}

async function enrichMovieFromBarcode(item, config, cache, identifiers = {}) {
  const normalizedType = normalizeMediaType(item.media_type || 'movie', 'movie');
  if (normalizedType !== 'movie') return { item, attempted: false, barcodeTitleHint: '', matched: false };
  const eanUpc = String(identifiers.eanUpc || identifiers.ean_upc || item.upc || '').trim();
  if (!eanUpc) return { item, attempted: false, barcodeTitleHint: '', matched: false };
  if (!config?.barcodeApiUrl || !config?.barcodeApiKey) return { item, attempted: false, barcodeTitleHint: '', matched: false };

  const cacheKey = `movie:barcode:${eanUpc}`;
  if (cache.has(cacheKey)) {
    const cached = cache.get(cacheKey) || {};
    return {
      item: {
        ...item,
        overview: item.overview || cached.overview || null,
        poster_path: item.poster_path || cached.poster_path || null,
        upc: item.upc || eanUpc
      },
      attempted: true,
      barcodeTitleHint: cached.titleHint || '',
      matched: Boolean(cached.titleHint || cached.poster_path || cached.overview)
    };
  }

  try {
    const barcodeResponse = await axios.get(config.barcodeApiUrl, {
      params: { [config.barcodeQueryParam || 'upc']: eanUpc },
      headers: config.barcodeApiKeyHeader ? { [config.barcodeApiKeyHeader]: config.barcodeApiKey } : {},
      timeout: 20000,
      validateStatus: () => true
    });
    if (barcodeResponse.status >= 400) {
      cache.set(cacheKey, {});
      return { item, attempted: true, barcodeTitleHint: '', matched: false };
    }
    const matches = normalizeBarcodeMatches(barcodeResponse.data);
    const best = pickBestBarcodeMatch(matches, item.title);
    if (!best) {
      cache.set(cacheKey, {});
      return { item, attempted: true, barcodeTitleHint: '', matched: false };
    }
    const cached = {
      titleHint: best.title || '',
      overview: best.description || null,
      poster_path: best.image || null
    };
    cache.set(cacheKey, cached);
    return {
      item: {
        ...item,
        overview: item.overview || cached.overview || null,
        poster_path: item.poster_path || cached.poster_path || null,
        upc: item.upc || eanUpc
      },
      attempted: true,
      barcodeTitleHint: cached.titleHint,
      matched: true
    };
  } catch (_error) {
    cache.set(cacheKey, {});
    return { item, attempted: true, barcodeTitleHint: '', matched: false };
  }
}

async function runImportEnrichmentPipeline(item, config, caches, identifiers = {}) {
  const normalizedType = normalizeMediaType(item.media_type || 'movie', 'movie');
  let working = { ...item };
  let attempted = false;
  let enriched = false;
  const tracker = { lookupPath: new Set(), lookupStatus: new Set(), providerMatched: false };

  if (['book', 'audio', 'game', 'comic_book'].includes(normalizedType)) {
    attempted = true;
    const before = { ...working };
    working = await enrichImportItemByMediaType({ ...working, identifiers }, config, caches.providerCache, tracker);
    enriched = enriched || hasEnrichmentDelta(before, working);
  }

  if (normalizedType === 'movie') {
    const beforeBarcode = { ...working };
    if (identifiers.eanUpc) tracker.lookupPath.add('identifier_first:ean_upc');
    const barcode = await enrichMovieFromBarcode(working, config, caches.providerCache, identifiers);
    if (barcode.matched) tracker.providerMatched = true;
    if (barcode.attempted) attempted = true;
    working = barcode.item;
    enriched = enriched || hasEnrichmentDelta(beforeBarcode, working);

    const beforeTmdbHint = { ...working };
    if (barcode.barcodeTitleHint && normalizeTitleForMatch(barcode.barcodeTitleHint) !== normalizeTitleForMatch(working.title)) {
      tracker.lookupPath.add('title_fallback:barcode_hint');
      working = await enrichImportItemWithTmdb(working, config, caches.tmdbCache, { lookupTitle: barcode.barcodeTitleHint }, tracker);
      attempted = true;
      if (working.tmdb_id) tracker.providerMatched = true;
      enriched = enriched || hasEnrichmentDelta(beforeTmdbHint, working);
    }
  }

  if (['movie', 'tv_series', 'tv_episode'].includes(normalizedType)) {
    const beforeTmdb = { ...working };
    const candidates = buildLookupTitleCandidates(working.title, normalizedType);
    tracker.lookupPath.add('title_fallback');
    for (const lookupTitle of candidates) {
      // eslint-disable-next-line no-await-in-loop
      working = await enrichImportItemWithTmdb(working, config, caches.tmdbCache, { lookupTitle }, tracker);
      if (working.tmdb_id) tracker.providerMatched = true;
      if (working.tmdb_id) break;
    }
    attempted = true;
    enriched = enriched || hasEnrichmentDelta(beforeTmdb, working);
  }

  const enrichmentStatus = attempted ? ((enriched || tracker.providerMatched) ? 'enriched' : 'no_match') : 'not_applicable';
  const lookupPath = Array.from(tracker.lookupPath).join('|') || 'none';
  const lookupStatus = Array.from(tracker.lookupStatus).join('|') || 'none';
  return { item: working, enrichmentStatus, lookupPath, lookupStatus };
}

function resolveImportIdentifiers(item = {}, inputIdentifiers = {}) {
  return normalizeIdentifierSet({
    isbn: inputIdentifiers.isbn || item.type_details?.isbn || '',
    ean_upc: inputIdentifiers.eanUpc || inputIdentifiers.ean_upc || item.upc || '',
    asin: inputIdentifiers.asin || inputIdentifiers.amazon_item_id || item.amazon_item_id || ''
  });
}

function getIdentifierMatchPriority({ mediaType, importSource }) {
  const normalizedMediaType = normalizeMediaType(mediaType || 'movie', 'movie');
  const normalizedSource = String(importSource || '').trim().toLowerCase();
  if (normalizedMediaType === 'book') return ['isbn', 'ean_upc', 'asin'];
  if (normalizedMediaType === 'game') {
    return normalizedSource === 'csv_delicious'
      ? ['ean_upc', 'asin', 'isbn']
      : ['ean_upc', 'isbn', 'asin'];
  }
  if (normalizedMediaType === 'audio') return ['ean_upc', 'asin', 'isbn'];
  return ['ean_upc', 'isbn', 'asin'];
}

async function findExistingByIdentifier({
  identifierType, identifierValue, normalizedMediaType, scopeContext = null,
  bookOrbitBook = false, client = pool
}) {
  if (!identifierValue) return { row: null, conflict: false };
  const params = [normalizedMediaType, identifierValue];
  let condition = '';
  if (identifierType === 'isbn') {
    const aliasKey = buildMediaIdentityAliasKey('isbn', identifierValue);
    const legacyBarcode = bookOrbitBook
      ? `OR (NULLIF(regexp_replace(COALESCE(m.type_details->>'isbn', ''), '[^0-9]', '', 'g'), '') IS NULL
             AND regexp_replace(COALESCE(m.upc, ''), '[^0-9]', '', 'g') = $2
             AND NOT EXISTS (
               SELECT 1 FROM media_metadata isbn
               WHERE isbn.media_id = m.id AND isbn."key" = 'isbn' AND isbn."value" <> $2
             ))`
      : '';
    condition = `(COALESCE(m.type_details->>'isbn', '') = $2 OR (mm."key" = 'isbn' AND mm."value" = $2)${appendMetadataKeyMatchSql(params, aliasKey)} ${legacyBarcode})`;
  } else if (identifierType === 'ean_upc') {
    const aliasKey = buildMediaIdentityAliasKey('eanUpc', identifierValue);
    condition = `(COALESCE(m.upc, '') = $2 OR (mm."key" IN ('ean', 'ean_upc', 'upc') AND mm."value" = $2)${appendMetadataKeyMatchSql(params, aliasKey)})`;
  } else if (identifierType === 'asin') {
    const aliasKey = buildMediaIdentityAliasKey('amazonItemId', identifierValue);
    condition = `((mm."key" = 'amazon_item_id' AND mm."value" = $2)${appendMetadataKeyMatchSql(params, aliasKey)})`;
  } else {
    return { row: null, conflict: false };
  }
  const scopeClause = appendScopeSql(params, scopeContext, {
    spaceColumn: 'm.space_id',
    libraryColumn: 'm.library_id'
  });

  const result = await client.query(
    `SELECT DISTINCT m.id
     FROM media m
     LEFT JOIN media_metadata mm ON mm.media_id = m.id
     WHERE COALESCE(m.media_type, 'movie') = $1
       AND ${condition}
       ${scopeClause}
     ORDER BY m.id DESC
     LIMIT 2`,
    params
  );
  return {
    row: result.rows[0] || null,
    conflict: result.rows.length > 1
  };
}

function providerIdentityMetricLabel(item, importSource) {
  return item?.type_details?.provider_name || importSource || 'unknown';
}

function recordLegacyProviderIdentityWrite(item, importSource, outcome) {
  const details = item?.type_details || {};
  if (!details.provider_item_id && !details.calibre_entry_id && !details.provider_issue_id &&
      !item?.plex_guid && !item?.plex_item_key && !item?.plex_rating_key) return;
  recordProviderIdentityCompatibilityEvent(
    providerIdentityMetricLabel(item, importSource),
    'legacy_write',
    outcome
  );
}

async function findExistingByProviderIds({
  item,
  importSource,
  normalizedMediaType,
  normalizedTmdbType,
  scopeContext = null,
  client = pool
}) {
  const providerMetricLabel = providerIdentityMetricLabel(item, importSource);
  const providerItemId = String(
    item?.type_details?.provider_item_id || item?.type_details?.calibre_entry_id || item?.provider_item_id || ''
  ).trim();
  if (providerItemId) {
    const providerItemAliasKey = buildMediaIdentityAliasKey('providerItemId', providerItemId);
    const calibreEntryAliasKey = buildMediaIdentityAliasKey('calibreEntryId', providerItemId);
    const params = [providerItemId, normalizedMediaType];
    const providerItemAliasClause = appendMetadataKeyMatchSql(params, providerItemAliasKey);
    const calibreEntryAliasClause = appendMetadataKeyMatchSql(params, calibreEntryAliasKey);
    const scopeClause = appendScopeSql(params, scopeContext, {
      spaceColumn: 'm.space_id',
      libraryColumn: 'm.library_id'
    });
    const byProviderItemId = await client.query(
      `SELECT DISTINCT m.id
       FROM media m
       LEFT JOIN media_metadata mm ON mm.media_id = m.id
       WHERE COALESCE(m.media_type, 'movie') = $2
         AND (
           COALESCE(m.type_details->>'provider_item_id', '') = $1
           OR COALESCE(m.type_details->>'calibre_entry_id', '') = $1
           OR (mm."key" = 'provider_item_id' AND mm."value" = $1)
           OR (mm."key" = 'calibre_entry_id' AND mm."value" = $1)
           ${providerItemAliasClause}
           ${calibreEntryAliasClause}
         )
         ${scopeClause}
       ORDER BY m.id DESC
       LIMIT 1`,
      params
    );
    if (byProviderItemId.rows[0]) {
      recordProviderIdentityCompatibilityEvent(providerMetricLabel, 'legacy_read_provider_item', 'matched');
      return { row: byProviderItemId.rows[0], matchedBy: 'provider_item_id' };
    }
    recordProviderIdentityCompatibilityEvent(providerMetricLabel, 'legacy_read_provider_item', 'missed');
  }

  if (normalizedMediaType === 'comic_book') {
    const providerIssueId = String(
      item?.type_details?.provider_issue_id || item?.provider_issue_id || ''
    ).trim();
    if (providerIssueId) {
      const providerIssueAliasKey = buildMediaIdentityAliasKey('providerIssueId', providerIssueId);
      const params = [providerIssueId, normalizedMediaType];
      const providerIssueAliasClause = appendMetadataKeyMatchSql(params, providerIssueAliasKey);
      const scopeClause = appendScopeSql(params, scopeContext, {
        spaceColumn: 'm.space_id',
        libraryColumn: 'm.library_id'
      });
      const byProviderIssueId = await client.query(
        `SELECT DISTINCT m.id
         FROM media m
         LEFT JOIN media_metadata mm ON mm.media_id = m.id
         WHERE COALESCE(m.media_type, 'movie') = $2
           AND (
             COALESCE(m.type_details->>'provider_issue_id', '') = $1
             OR (mm."key" = 'provider_issue_id' AND mm."value" = $1)
             OR (mm."key" = 'metron_issue_id' AND mm."value" = $1)
             ${providerIssueAliasClause}
           )
           ${scopeClause}
         ORDER BY m.id DESC
         LIMIT 1`,
        params
      );
      if (byProviderIssueId.rows[0]) {
        recordProviderIdentityCompatibilityEvent(providerMetricLabel, 'legacy_read_provider_issue', 'matched');
        return { row: byProviderIssueId.rows[0], matchedBy: 'provider_issue_id' };
      }
      recordProviderIdentityCompatibilityEvent(providerMetricLabel, 'legacy_read_provider_issue', 'missed');
    }
  }

  if (item.tmdb_id) {
    const params = [item.tmdb_id, normalizedTmdbType, normalizedMediaType];
    const scopeClause = appendScopeSql(params, scopeContext);
    const byTmdb = await client.query(
      `SELECT id
       FROM media
       WHERE tmdb_id = $1
         AND COALESCE(tmdb_media_type, 'movie') = $2
         AND COALESCE(media_type, 'movie') = $3
         ${scopeClause}
       ORDER BY id DESC
       LIMIT 1`,
      params
    );
    if (byTmdb.rows[0]) return { row: byTmdb.rows[0], matchedBy: 'provider_tmdb' };
  }

  const plexGuid = item.plex_guid || null;
  if (plexGuid) {
    const plexGuidAliasKey = buildMediaIdentityAliasKey('plexGuid', plexGuid);
    const params = [plexGuid];
    const plexGuidAliasClause = appendMetadataKeyMatchSql(params, plexGuidAliasKey);
    const scopeClause = appendScopeSql(params, scopeContext, {
      spaceColumn: 'm.space_id',
      libraryColumn: 'm.library_id'
    });
    const byPlexGuid = await client.query(
      `SELECT m.id
       FROM media m
       JOIN media_metadata mm ON mm.media_id = m.id
       WHERE ((mm."key" = 'plex_guid' AND mm."value" = $1)${plexGuidAliasClause})
         ${scopeClause}
       ORDER BY m.id DESC
       LIMIT 1`,
      params
    );
    if (byPlexGuid.rows[0]) {
      recordProviderIdentityCompatibilityEvent(providerMetricLabel, 'legacy_read_plex_guid', 'matched');
      return { row: byPlexGuid.rows[0], matchedBy: 'provider_plex_guid' };
    }
    recordProviderIdentityCompatibilityEvent(providerMetricLabel, 'legacy_read_plex_guid', 'missed');
  }

  const plexRatingKey = item.plex_rating_key || null;
  if (plexRatingKey) {
    const plexItemAliasKey = buildMediaIdentityAliasKey('plexItemKey', plexRatingKey);
    const params = [plexRatingKey];
    const plexItemAliasClause = appendMetadataKeyMatchSql(params, plexItemAliasKey);
    const scopeClause = appendScopeSql(params, scopeContext, {
      spaceColumn: 'm.space_id',
      libraryColumn: 'm.library_id'
    });
    const byPlexRatingKey = await client.query(
      `SELECT m.id
       FROM media m
       JOIN media_metadata mm ON mm.media_id = m.id
       WHERE ((mm."key" = 'plex_item_key' AND mm."value" = $1)${plexItemAliasClause})
         ${scopeClause}
       ORDER BY m.id DESC
       LIMIT 1`,
      params
    );
    if (byPlexRatingKey.rows[0]) {
      recordProviderIdentityCompatibilityEvent(providerMetricLabel, 'legacy_read_plex_item', 'matched');
      return { row: byPlexRatingKey.rows[0], matchedBy: 'provider_plex_item_key' };
    }
    recordProviderIdentityCompatibilityEvent(providerMetricLabel, 'legacy_read_plex_item', 'missed');
  }

  return { row: null, matchedBy: null };
}

function buildNormalizationIdentityForImportedItem({ normalizedMediaType, title, normalizedTypeDetails, resolvedIdentifiers }) {
  const normalizationTypeDetails = normalizedMediaType === 'comic_book'
    && String(normalizedTypeDetails?.provider_name || '').trim().toLowerCase() === 'kavita'
    && String(normalizedTypeDetails?.kavita_chapter_fanout || '').trim().toLowerCase() === 'true'
      ? {
          ...normalizedTypeDetails,
          provider_name: null,
          provider_item_id: null,
          provider_issue_id: null
        }
      : normalizedTypeDetails;
  const payload = {
    title,
    media_type: normalizedMediaType,
    isbn: resolvedIdentifiers?.isbn || '',
    type_details: normalizationTypeDetails || {}
  };
  if (normalizedMediaType === 'book') return buildBookNormalizationIdentity(payload);
  if (normalizedMediaType === 'comic_book') return buildComicNormalizationIdentity(payload);
  return null;
}

function buildNormalizationReviewCandidatesForRows({
  rows = [],
  normalizedMediaType,
  normalizationIdentity
}) {
  if (!Array.isArray(rows) || rows.length === 0 || !normalizationIdentity?.key || normalizationIdentity.confidence !== 'medium') {
    return [];
  }

  let matches = [];
  if (normalizedMediaType === 'book' && normalizationIdentity.kind === 'title_author') {
    const keyBody = String(normalizationIdentity.key).replace(/^book:title_author:/, '');
    const [normalizedTitle = '', normalizedAuthor = ''] = keyBody.split('::');
    matches = rows.filter((candidate) => {
      const typeDetails = candidate?.type_details && typeof candidate.type_details === 'object' ? candidate.type_details : {};
      return (
        normalizeText(candidate?.title || '') === normalizedTitle
        && normalizeText(typeDetails.author || '') === normalizedAuthor
      );
    });
  } else if (normalizedMediaType === 'comic_book' && normalizationIdentity.kind === 'series_issue') {
    const keyBody = String(normalizationIdentity.key).replace(/^comic:series_issue:/, '');
    const [normalizedSeries = '', , normalizedIssue = ''] = keyBody.split('::');
    matches = rows.filter((candidate) => {
      const typeDetails = candidate?.type_details && typeof candidate.type_details === 'object' ? candidate.type_details : {};
      return (
        normalizeText(typeDetails.series || '') === normalizedSeries
        && normalizeIssueToken(typeDetails.issue_number || '') === normalizedIssue
      );
    });
  }

  return matches.slice(0, 5).map((candidate) => {
    const typeDetails = candidate?.type_details && typeof candidate.type_details === 'object' ? candidate.type_details : {};
    return {
      media_id: Number(candidate.id || 0) || null,
      title: String(candidate.title || '').trim() || null,
      media_type: String(candidate.media_type || normalizedMediaType || '').trim() || null,
      confidence: normalizationIdentity.confidence,
      action: normalizationIdentity.action,
      matched_by: `normalization_${normalizationIdentity.kind}`,
      rationale: Array.isArray(normalizationIdentity.rationale) ? normalizationIdentity.rationale : [],
      type_details: {
        author: String(typeDetails.author || '').trim() || null,
        series: String(typeDetails.series || '').trim() || null,
        issue_number: String(typeDetails.issue_number || '').trim() || null,
        volume: String(typeDetails.volume || '').trim() || null,
        isbn: String(typeDetails.isbn || '').trim() || null
      }
    };
  });
}

function shouldRefreshKavitaSeriesImportTitle({
  itemTitle = '',
  normalizedTypeDetails = {},
  currentRow = {}
} = {}) {
  const incomingTitle = String(itemTitle || '').trim();
  const currentTitle = String(currentRow?.title || '').trim();
  const details = normalizedTypeDetails && typeof normalizedTypeDetails === 'object'
    ? normalizedTypeDetails
    : {};
  if (!incomingTitle || !currentTitle) return false;
  if (normalizeText(incomingTitle) === normalizeText(currentTitle)) return false;
  if (String(details.provider_name || '').trim().toLowerCase() !== 'kavita') return false;
  if (String(details.kavita_chapter_fanout || '').trim().toLowerCase() === 'true') return false;
  if (!String(details.provider_item_id || '').trim().startsWith('kavita:series:')) return false;
  return true;
}

async function findNormalizationReviewCandidates({
  normalizedMediaType,
  normalizationIdentity,
  scopeContext = null,
  client = pool
}) {
  if (!normalizationIdentity?.key || normalizationIdentity.confidence !== 'medium') {
    return [];
  }

  const params = [normalizedMediaType];
  let scopeClause = '';
  let candidateQuery = '';

  if (normalizedMediaType === 'book' && normalizationIdentity.kind === 'title_author') {
    scopeClause = appendScopeSql(params, scopeContext, {
      spaceColumn: 'm.space_id',
      libraryColumn: 'm.library_id'
    });
    candidateQuery = `
      SELECT m.id, m.title, m.type_details, m.media_type
      FROM media m
      WHERE COALESCE(m.media_type, 'movie') = $1
        ${scopeClause}
      ORDER BY m.id DESC
      LIMIT 250`;
  } else if (normalizedMediaType === 'comic_book' && normalizationIdentity.kind === 'series_issue') {
    scopeClause = appendScopeSql(params, scopeContext, {
      spaceColumn: 'm.space_id',
      libraryColumn: 'm.library_id'
    });
    candidateQuery = `
      SELECT m.id, m.title, m.type_details, m.media_type
      FROM media m
      WHERE COALESCE(m.media_type, 'movie') = $1
        ${scopeClause}
      ORDER BY m.id DESC
      LIMIT 250`;
  } else {
    return [];
  }

  const result = await client.query(candidateQuery, params);
  return buildNormalizationReviewCandidatesForRows({
    rows: result.rows || [],
    normalizedMediaType,
    normalizationIdentity
  });
}

async function findExistingByNormalizationIdentity({
  normalizedMediaType,
  normalizationIdentity,
  title,
  normalizedTypeDetails,
  scopeContext = null,
  client = pool
}) {
  if (!normalizationIdentity?.key || normalizationIdentity.confidence !== 'high') {
    return { row: null, matchedBy: null, matchMode: null };
  }

  const params = [normalizedMediaType];
  let scopeClause = '';

  let candidateQuery = '';
  if (normalizedMediaType === 'book' && normalizationIdentity.kind === 'isbn') {
    params.push(String(normalizedTypeDetails?.isbn || '').replace(/\D+/g, ''));
    scopeClause = appendScopeSql(params, scopeContext, {
      spaceColumn: 'm.space_id',
      libraryColumn: 'm.library_id'
    });
    candidateQuery = `
      SELECT DISTINCT m.id, m.title, m.type_details, m.media_type
      FROM media m
      LEFT JOIN media_metadata mm ON mm.media_id = m.id
      WHERE COALESCE(m.media_type, 'movie') = $1
        AND (
          regexp_replace(COALESCE(m.type_details->>'isbn', ''), '\\D+', '', 'g') = $2
          OR (mm."key" = 'isbn' AND regexp_replace(COALESCE(mm."value", ''), '\\D+', '', 'g') = $2)
        )
        ${scopeClause}
      ORDER BY m.id DESC
      LIMIT 10`;
  } else if (normalizedMediaType === 'comic_book' && normalizationIdentity.kind === 'series_issue_volume') {
    params.push(String(normalizedTypeDetails?.series || '').trim().toLowerCase());
    scopeClause = appendScopeSql(params, scopeContext, {
      spaceColumn: 'm.space_id',
      libraryColumn: 'm.library_id'
    });
    candidateQuery = `
      SELECT m.id, m.title, m.type_details, m.media_type
      FROM media m
      WHERE COALESCE(m.media_type, 'movie') = $1
        AND lower(trim(COALESCE(m.type_details->>'series', ''))) = $2
        ${scopeClause}
      ORDER BY m.id DESC
      LIMIT 100`;
  } else if (normalizedMediaType === 'comic_book' && normalizationIdentity.kind === 'provider_item') {
    return { row: null, matchedBy: null, matchMode: null };
  } else {
    return { row: null, matchedBy: null, matchMode: null };
  }

  const result = await client.query(candidateQuery, params);
  const builder = normalizedMediaType === 'book' ? buildBookNormalizationIdentity : buildComicNormalizationIdentity;
  const matchedRow = (result.rows || []).find((candidate) => {
    const candidateIdentity = builder(candidate);
    return candidateIdentity?.confidence === 'high' && candidateIdentity?.key === normalizationIdentity.key;
  });

  if (!matchedRow) return { row: null, matchedBy: null, matchMode: null };
  return {
    row: { id: matchedRow.id },
    matchedBy: `normalization_${normalizationIdentity.kind}`,
    matchMode: 'matched_by_normalization_high'
  };
}

async function canonicalHasIdentityFromConnection(client, mediaId, providerConnectionId) {
  if (!providerConnectionId || !mediaId) return false;
  const result = await client.query(
    `SELECT 1
       FROM external_media_identities
      WHERE media_id = $1 AND provider_connection_id = $2 AND active
      LIMIT 1`,
    [mediaId, providerConnectionId]
  );
  return Boolean(result.rows[0]);
}

async function upsertImportedMedia({
  userId,
  item,
  importSource,
  scopeContext = null,
  identifiers = null,
  client = pool,
  authoritativeProviderMode = false,
  authoritativeProviderConnectionId = null,
  preferredMediaId = null,
  preferredMatchedBy = null,
  forceCreate = false
}) {
  const title = String(item.title || '').trim();
  if (!title) {
    return { type: 'invalid', detail: 'Missing title' };
  }
  const normalizedMediaType = normalizeMediaType(item.media_type || 'movie', 'movie');
  const normalizedTmdbType = normalizedMediaType === 'tv_series' || normalizedMediaType === 'tv_episode' ? 'tv' : 'movie';
  const normalizedTypeDetailsResult = normalizeTypeDetails(normalizedMediaType, item.type_details, { strict: false });
  const normalizedTypeDetails = normalizedTypeDetailsResult.value;
  const baseIdentifiers = resolveImportIdentifiers(item, identifiers || {});
  const resolvedIdentifiers = normalizedMediaType === 'comic_book'
    ? {
        isbn: '',
        eanUpc: '',
        asin: ''
      }
    : baseIdentifiers;
  const identifierAttempted = Boolean(resolvedIdentifiers.isbn || resolvedIdentifiers.eanUpc || resolvedIdentifiers.asin);
  const bookOrbitBook = authoritativeProviderMode && importSource === 'bookorbit' && normalizedMediaType === 'book';
  const dedupLockKey = buildMediaDedupLockKey({ ...item, title, ...resolvedIdentifiers }, scopeContext);
  return withDedupLock(dedupLockKey, async () => {
    let existingRow = null;
    let matchMode = identifierAttempted ? 'identifier_no_match_fallback_title' : 'fallback_title_only';
    let matchedBy = 'title_year_media_type';
    let identifierConflict = false;
    let normalizationReviewCandidates = [];
    let normalizationIdentity = null;
    let forceDistinctCanonical = Boolean(forceCreate);

    const preferredId = Number(preferredMediaId);
    if (Number.isInteger(preferredId) && preferredId > 0) {
      const preferredParams = [preferredId, normalizedMediaType];
      const preferredScopeClause = appendScopeSql(preferredParams, scopeContext);
      const preferred = await client.query(
        `SELECT id
           FROM media
          WHERE id = $1
            AND COALESCE(media_type, 'movie') = $2
            ${preferredScopeClause}
          FOR UPDATE`,
        preferredParams
      );
      if (!preferred.rows[0]) {
        const error = new Error('Authoritative provider target was not found in the import scope');
        error.code = 'CANONICAL_OBJECT_NOT_FOUND';
        error.status = 404;
        throw error;
      }
      existingRow = preferred.rows[0];
      matchedBy = preferredMatchedBy || 'external_identity';
      matchMode = 'matched_by_provider_identity';
    }

    const identifierPriority = getIdentifierMatchPriority({
      mediaType: normalizedMediaType,
      importSource
    });
    for (const identifierType of forceDistinctCanonical ? [] : identifierPriority) {
      if (existingRow) break;
      let identifierValue = '';
      if (identifierType === 'isbn') identifierValue = resolvedIdentifiers.isbn;
      if (identifierType === 'ean_upc') identifierValue = resolvedIdentifiers.eanUpc;
      if (identifierType === 'asin') identifierValue = resolvedIdentifiers.asin;
      if (!identifierValue) continue;
      // eslint-disable-next-line no-await-in-loop
      const matchByIdentifier = await findExistingByIdentifier({
        identifierType,
        identifierValue,
        normalizedMediaType,
        bookOrbitBook,
        scopeContext,
        client
      });
      if (matchByIdentifier.row) {
        if (bookOrbitBook && matchByIdentifier.conflict) {
          const error = new Error('BookOrbit book identifier matches multiple records in this library');
          error.code = 'EXTERNAL_IDENTITY_CONFLICT';
          throw error;
        }
        matchedBy = `identifier_${identifierType}`;
        identifierConflict = matchByIdentifier.conflict;
        let sameConnectionIdentity = false;
        if (authoritativeProviderMode && authoritativeProviderConnectionId) {
          // A new identity from the same provider connection is a separate provider record.
          // ISBN alone cannot collapse it into an already-linked canonical object.
          // eslint-disable-next-line no-await-in-loop
          sameConnectionIdentity = await canonicalHasIdentityFromConnection(
            client,
            matchByIdentifier.row.id,
            authoritativeProviderConnectionId
          );
        }
        if (sameConnectionIdentity) {
          forceDistinctCanonical = true;
          identifierConflict = true;
          matchMode = 'strong_identifier_conflict_guarded';
          break;
        }
        existingRow = matchByIdentifier.row;
        matchMode = matchByIdentifier.conflict ? 'identifier_conflict' : 'matched_by_identifier';
      }
    }

    if (!existingRow && !authoritativeProviderMode) {
      const providerMatch = await findExistingByProviderIds({
        item,
        importSource,
        normalizedMediaType,
        normalizedTmdbType,
        scopeContext,
        client
      });
      if (providerMatch.row) {
        existingRow = providerMatch.row;
        matchedBy = providerMatch.matchedBy || 'provider';
      }
    }

    if (!existingRow && !forceDistinctCanonical && ['book', 'comic_book'].includes(normalizedMediaType)) {
      const identityTypeDetails = authoritativeProviderMode
        ? {
            ...normalizedTypeDetails,
            provider_name: null,
            provider_item_id: null,
            provider_issue_id: null
          }
        : normalizedTypeDetails;
      normalizationIdentity = buildNormalizationIdentityForImportedItem({
        normalizedMediaType,
        title,
        normalizedTypeDetails: identityTypeDetails,
        resolvedIdentifiers
      });
      const normalizationMatch = await findExistingByNormalizationIdentity({
        normalizedMediaType,
        normalizationIdentity,
        title,
        normalizedTypeDetails: identityTypeDetails,
        scopeContext,
        client
      });
      if (normalizationMatch.row) {
        existingRow = normalizationMatch.row;
        matchedBy = normalizationMatch.matchedBy || 'normalization_high';
        matchMode = normalizationMatch.matchMode || 'matched_by_normalization_high';
      }
    }

    if (!existingRow && !forceDistinctCanonical && normalizationIdentity?.confidence === 'medium') {
      normalizationReviewCandidates = await findNormalizationReviewCandidates({
        normalizedMediaType,
        normalizationIdentity,
        scopeContext,
        client
      });
      if (normalizationReviewCandidates.length > 0) {
        matchMode = 'normalization_review_medium';
        matchedBy = `normalization_${normalizationIdentity.kind}`;
      }
    }

    if (!existingRow && !forceDistinctCanonical) {
      const comicProviderIssueId = normalizedMediaType === 'comic_book'
        ? String(normalizedTypeDetails?.provider_issue_id || '').trim()
        : '';
      const shouldSkipTitleFallback = (normalizedMediaType === 'comic_book' && Boolean(comicProviderIssueId))
        || normalizationReviewCandidates.length > 0;
      if (!shouldSkipTitleFallback) {
        const year = item.year ?? null;
        const existingParams = [title, year, normalizedMediaType];
        const existingScopeClause = appendScopeSql(existingParams, scopeContext);
        const existing = await client.query(
          `SELECT id, title, media_type, type_details, upc, tmdb_id
           FROM media
           WHERE LOWER(TRIM(title)) = LOWER(TRIM($1))
             AND (($2::int IS NOT NULL AND year = $2::int) OR ($2::int IS NULL))
             AND COALESCE(media_type, 'movie') = $3
             ${existingScopeClause}
           ORDER BY created_at DESC
           LIMIT 5`,
          existingParams
        );
        const titleFallbackCandidates = existing.rows || [];
        const safeTitleFallbackCandidate = titleFallbackCandidates.find((candidate) => {
          const conflicts = assessTitleFallbackStrongIdentifierConflicts({
            item,
            normalizedTypeDetails,
            resolvedIdentifiers,
            candidateRow: candidate
          });
          return conflicts.length === 0;
        }) || null;
        if (safeTitleFallbackCandidate) {
          existingRow = safeTitleFallbackCandidate;
        } else if (titleFallbackCandidates.length > 0) {
          matchMode = 'strong_identifier_conflict_guarded';
          matchedBy = 'title_year_media_type';
        }
      }
    }

    if (existingRow) {
      if (authoritativeProviderMode) {
        if (importSource) {
          await client.query(
            `UPDATE media
                SET import_source = $2
              WHERE id = $1`,
            [existingRow.id, importSource]
          );
        }
        return {
          type: 'updated',
          mediaId: existingRow.id,
          matchMode,
          matchedBy,
          identifiers: resolvedIdentifiers,
          identifierConflict,
          normalizationReviewCandidates
        };
      }
      const currentFormatStateResult = await client.query(
        'SELECT title, media_type, format, owned_formats, import_source, type_details FROM media WHERE id = $1 LIMIT 1',
        [existingRow.id]
      );
      const currentFormatState = currentFormatStateResult.rows[0] || {};
      const mergedOwnedFormats = sortOwnedFormats(
        normalizedMediaType,
        [
          ...(Array.isArray(currentFormatState.owned_formats) ? currentFormatState.owned_formats : []),
          ...(Array.isArray(item.owned_formats) ? item.owned_formats : [])
        ]
      );
      const ownedFormatState = buildOwnedFormatsPayload(
        normalizedMediaType,
        mergedOwnedFormats,
        item.format || currentFormatState.format
      );
      const updateParams = [
        normalizedMediaType,
        item.original_title || null,
        item.release_date || null,
        item.year || null,
        ownedFormatState.format || null,
        ownedFormatState.ownedFormats,
        item.genre || null,
        item.director || null,
        item.cast || null,
        item.rating || null,
        item.user_rating || null,
        item.tmdb_id || null,
        item.tmdb_media_type || normalizedTmdbType,
        item.tmdb_url || null,
        item.poster_path || null,
        item.backdrop_path || null,
        item.overview || null,
        item.trailer_url || null,
        item.runtime || null,
        item.upc || null,
        item.signed_by || null,
        item.signed_role || null,
        item.signed_on || null,
        item.signed_at || null,
        item.signed_proof_path || null,
        item.location || null,
        item.notes || null,
        normalizedTypeDetails ? JSON.stringify(normalizedTypeDetails) : null,
        importSource || null,
        existingRow.id
      ];
      const updateScopeClause = appendScopeSql(updateParams, scopeContext);
      await client.query(
        `UPDATE media SET
           media_type = COALESCE($1, media_type),
           original_title = COALESCE($2, original_title),
           release_date = COALESCE($3, release_date),
           year = COALESCE($4, year),
           format = COALESCE($5, format),
           owned_formats = COALESCE($6::text[], owned_formats),
           genre = COALESCE($7, genre),
           director = COALESCE($8, director),
           cast_members = COALESCE($9, cast_members),
           rating = COALESCE($10, rating),
           user_rating = COALESCE($11, user_rating),
           tmdb_id = COALESCE($12, tmdb_id),
           tmdb_media_type = COALESCE($13, tmdb_media_type),
           tmdb_url = COALESCE($14, tmdb_url),
           poster_path = COALESCE($15, poster_path),
           backdrop_path = COALESCE($16, backdrop_path),
           overview = COALESCE($17, overview),
           trailer_url = COALESCE($18, trailer_url),
           runtime = COALESCE($19, runtime),
           upc = COALESCE($20, upc),
           signed_by = COALESCE($21, signed_by),
           signed_role = COALESCE($22, signed_role),
           signed_on = COALESCE($23, signed_on),
           signed_at = COALESCE($24, signed_at),
           signed_proof_path = COALESCE($25, signed_proof_path),
           location = COALESCE($26, location),
           notes = COALESCE($27, notes),
           type_details = CASE
             WHEN $28::jsonb IS NULL THEN type_details
             ELSE COALESCE(type_details, '{}'::jsonb) || $28::jsonb
           END,
           import_source = COALESCE($29, import_source)
         WHERE id = $30${updateScopeClause}
         RETURNING id, genre, director, cast_members AS cast`,
        updateParams
      );
      if (shouldRefreshKavitaSeriesImportTitle({
        itemTitle: title,
        normalizedTypeDetails,
        currentRow: currentFormatState
      })) {
        const titleParams = [title, existingRow.id];
        const titleScopeClause = appendScopeSql(titleParams, scopeContext);
        await client.query(
          `UPDATE media
              SET title = $1
            WHERE id = $2${titleScopeClause}`,
          titleParams
        );
      }
      const refreshed = await client.query('SELECT id, genre, director, cast_members AS cast FROM media WHERE id = $1', [existingRow.id]);
      const updatedRow = refreshed.rows[0] || {
        id: existingRow.id,
        genre: item.genre || null,
        director: item.director || null,
        cast: item.cast || null
      };
      await syncNormalizedMetadataForMedia({
        mediaId: updatedRow.id,
        genre: updatedRow.genre,
        director: updatedRow.director,
        cast: updatedRow.cast,
        client
      });
      recordLegacyProviderIdentityWrite(item, importSource, 'updated');
      return {
        type: 'updated',
        mediaId: existingRow.id,
        matchMode,
        matchedBy,
        identifiers: resolvedIdentifiers,
        identifierConflict,
        normalizationReviewCandidates
      };
    }

    const ownedFormatState = buildOwnedFormatsPayload(normalizedMediaType, item.owned_formats, item.format);
    const inserted = authoritativeProviderMode
      ? await client.query(
        `INSERT INTO media
           (title, media_type, library_id, space_id, added_by, import_source)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, genre, director, cast_members AS cast`,
        [
          title,
          normalizedMediaType,
          item.library_id || scopeContext?.libraryId || null,
          item.space_id || scopeContext?.spaceId || null,
          userId,
          importSource || null
        ]
      )
      : await client.query(
      `INSERT INTO media (
         title, media_type, original_title, release_date, year, format, owned_formats, genre, director, cast_members,
         rating, user_rating, tmdb_id, tmdb_media_type, tmdb_url, poster_path, backdrop_path, overview, trailer_url,
         runtime, upc, signed_by, signed_role, signed_on, signed_at, signed_proof_path, location, notes, type_details, library_id, space_id, added_by, import_source
       ) VALUES (
         $1,$2,$3,$4,$5,$6,$7::text[],$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29::jsonb,$30,$31,$32,$33
       )
       RETURNING id, genre, director, cast_members AS cast`,
      [
        title,
        normalizedMediaType,
        item.original_title || null,
        item.release_date || null,
        item.year || null,
        ownedFormatState.format || (normalizedMediaType === 'book' &&
          ['barcode_scanner', 'capture_lookup', 'capture_review'].includes(importSource) ? null : 'Digital'),
        ownedFormatState.ownedFormats,
        item.genre || null,
        item.director || null,
        item.cast || null,
        item.rating || null,
        item.user_rating || null,
        item.tmdb_id || null,
        item.tmdb_media_type || normalizedTmdbType,
        item.tmdb_url || null,
        item.poster_path || null,
        item.backdrop_path || null,
        item.overview || null,
        item.trailer_url || null,
        item.runtime || null,
        item.upc || null,
        item.signed_by || null,
        item.signed_role || null,
        item.signed_on || null,
        item.signed_at || null,
        item.signed_proof_path || null,
        item.location || null,
        item.notes || null,
        normalizedTypeDetails ? JSON.stringify(normalizedTypeDetails) : null,
        item.library_id || scopeContext?.libraryId || null,
        item.space_id || scopeContext?.spaceId || null,
        userId,
        importSource || null
      ]
    );
    const insertedRow = inserted.rows[0] || null;
    if (insertedRow?.id) {
      await syncNormalizedMetadataForMedia({
        mediaId: insertedRow.id,
        genre: insertedRow.genre,
        director: insertedRow.director,
        cast: insertedRow.cast,
        client
      });
    }
    if (!authoritativeProviderMode) recordLegacyProviderIdentityWrite(item, importSource, 'created');
    return {
      type: 'created',
      mediaId: insertedRow?.id || null,
      matchMode,
      matchedBy,
      identifiers: resolvedIdentifiers,
      identifierConflict,
      normalizationReviewCandidates
    };
  });
}

async function upsertMediaMetadataEntry(mediaId, key, value, client = pool) {
  if (!mediaId || !key || value === undefined || value === null || value === '') return;
  await client.query(
    `INSERT INTO media_metadata (media_id, "key", "value")
     VALUES ($1::int, $2::varchar, $3::text)
     ON CONFLICT (media_id, "key")
     DO UPDATE SET "value" = EXCLUDED."value"`,
    [mediaId, String(key), String(value)]
  );
}

async function findMediaByPlexRatingKey(ratingKey, scopeContext = {}) {
  const key = String(ratingKey || '').trim();
  if (!key) return null;
  const params = [key, `%:${key}`];
  const scopeClause = appendScopeSql(params, scopeContext, {
    spaceColumn: 'm.space_id',
    libraryColumn: 'm.library_id'
  });
  const result = await pool.query(
    `SELECT m.id, m.title, m.media_type
       FROM media m
       JOIN media_metadata mm ON mm.media_id = m.id
      WHERE mm."key" = 'plex_item_key'
        AND (mm."value" = $1 OR mm."value" LIKE $2)
        ${scopeClause}
      ORDER BY m.updated_at DESC, m.created_at DESC
      LIMIT 1`,
    params
  );
  return result.rows[0] || null;
}

async function findPlexLinkedMediaForWriteback({ mediaId = null, ratingKey = null, scopeContext = {} } = {}) {
  const params = [];
  const scopeClause = appendScopeSql(params, scopeContext, {
    spaceColumn: 'm.space_id',
    libraryColumn: 'm.library_id'
  });
  const id = Number(mediaId);
  if (Number.isInteger(id) && id > 0) {
    params.push(id);
    const result = await pool.query(
      `SELECT m.id, m.title, m.media_type, m.user_rating, mm."value" AS plex_item_key
         FROM media m
         JOIN media_metadata mm ON mm.media_id = m.id
        WHERE m.id = $${params.length}
          AND mm."key" = 'plex_item_key'
          AND COALESCE(mm."value", '') <> ''
          ${scopeClause}
        LIMIT 1`,
      params
    );
    return result.rows[0] || null;
  }

  const key = String(ratingKey || '').trim();
  if (!key) return null;
  params.push(key, `%:${key}`);
  const result = await pool.query(
    `SELECT m.id, m.title, m.media_type, m.user_rating, mm."value" AS plex_item_key
       FROM media m
       JOIN media_metadata mm ON mm.media_id = m.id
      WHERE mm."key" = 'plex_item_key'
        AND (mm."value" = $${params.length - 1} OR mm."value" LIKE $${params.length})
        ${scopeClause}
      ORDER BY m.updated_at DESC, m.created_at DESC
      LIMIT 1`,
    params
  );
  return result.rows[0] || null;
}

async function findPlexLinkedMediaForWatchStateWriteback({ mediaId = null, ratingKey = null, scopeContext = {} } = {}) {
  return findPlexLinkedMediaForWriteback({ mediaId, ratingKey, scopeContext });
}

function normalizePositiveInteger(value) {
  const numeric = Number(value);
  return Number.isInteger(numeric) && numeric > 0 ? numeric : null;
}

async function applyPlexTvEpisodeWritebackState({ media, entries = [], action, seasonNumber = null } = {}) {
  const groupedBySeason = new Map();
  for (const entry of entries) {
    const entrySeason = normalizePositiveInteger(entry?.seasonNumber);
    if (!entrySeason) continue;
    const group = groupedBySeason.get(entrySeason) || [];
    group.push(entry);
    groupedBySeason.set(entrySeason, group);
  }

  const updatedAt = new Date().toISOString();
  const watchState = action === 'scrobble' ? 'completed' : 'unwatched';
  for (const [entrySeason, seasonEntries] of groupedBySeason.entries()) {
    if (seasonNumber && entrySeason !== seasonNumber) continue;
    const availableEpisodes = seasonEntries.length;
    await pool.query(
      `INSERT INTO media_seasons (
         media_id, season_number, source, available_episodes, watch_state, last_watched_at, is_complete
       )
       VALUES ($1, $2, 'plex_watch_writeback', $3, $4, $5, $6)
       ON CONFLICT (media_id, season_number)
       DO UPDATE SET
         source = 'plex_watch_writeback',
         available_episodes = GREATEST(COALESCE(media_seasons.available_episodes, 0), EXCLUDED.available_episodes),
         watch_state = EXCLUDED.watch_state,
         last_watched_at = COALESCE(EXCLUDED.last_watched_at, media_seasons.last_watched_at),
         is_complete = CASE
           WHEN EXCLUDED.watch_state = 'completed' THEN TRUE
           WHEN EXCLUDED.watch_state = 'unwatched' THEN FALSE
           ELSE media_seasons.is_complete
         END`,
      [
        media.id,
        entrySeason,
        availableEpisodes,
        watchState,
        action === 'scrobble' ? updatedAt : null,
        action === 'scrobble'
      ]
    );
  }

  return {
    updatedAt,
    watchState,
    seasonCount: groupedBySeason.size
  };
}

async function writePlexWatchStateForMedia({ mediaId = null, ratingKey = null, action, seasonNumber = null, scopeContext = {} } = {}) {
  const normalizedAction = String(action || '').trim().toLowerCase();
  if (!['scrobble', 'unscrobble'].includes(normalizedAction)) {
    const error = new Error('action must be scrobble or unscrobble');
    error.status = 400;
    throw error;
  }

  const media = await findPlexLinkedMediaForWatchStateWriteback({ mediaId, ratingKey, scopeContext });
  if (!media) {
    const error = new Error('No existing Plex-linked media row matched this watched-state writeback request');
    error.status = 404;
    throw error;
  }

  const resolvedRatingKey = normalizePlexRatingKeyValue(ratingKey || media.plex_item_key);
  if (!resolvedRatingKey) {
    const error = new Error('Matched media row does not have a usable Plex rating key');
    error.status = 400;
    throw error;
  }

  const config = await loadPlexWebhookImportConfig(scopeContext);
  if (!config.plexApiUrl || !config.plexApiKey) {
    const error = new Error('Plex API URL and key are required before watched-state writeback');
    error.status = 400;
    throw error;
  }

  const requestedSeasonNumber = normalizePositiveInteger(seasonNumber);
  if (media.media_type === 'tv_series') {
    const snapshot = await fetchPlexWatchStateSnapshot(config, {
      leafRatingKeys: [resolvedRatingKey]
    });
    const episodeEntries = (snapshot.entries || []).filter((entry) => {
      if (String(entry?.type || '').trim().toLowerCase() !== 'episode') return false;
      if (!normalizePlexRatingKeyValue(entry.ratingKey)) return false;
      if (!requestedSeasonNumber) return true;
      return normalizePositiveInteger(entry.seasonNumber) === requestedSeasonNumber;
    });
    if (episodeEntries.length === 0) {
      const error = new Error(requestedSeasonNumber
        ? `Plex did not return episode keys for season ${requestedSeasonNumber}; TV watched-state writeback needs episode-level Plex rows`
        : 'Plex did not return episode keys for this series; TV watched-state writeback needs episode-level Plex rows');
      error.status = 400;
      throw error;
    }

    const writebacks = [];
    for (const entry of episodeEntries) {
      writebacks.push(await sendPlexWatchedStateWriteback(config, {
        ratingKey: normalizePlexRatingKeyValue(entry.ratingKey),
        action: normalizedAction
      }));
    }
    const stateUpdate = await applyPlexTvEpisodeWritebackState({
      media,
      entries: episodeEntries,
      action: normalizedAction,
      seasonNumber: requestedSeasonNumber
    });
    const updatedAt = stateUpdate.updatedAt;
    await upsertMediaMetadataEntry(media.id, 'plex_watch_writeback_last_action', normalizedAction);
    await upsertMediaMetadataEntry(media.id, 'plex_watch_writeback_rating_key', resolvedRatingKey);
    await upsertMediaMetadataEntry(media.id, 'plex_watch_writeback_episode_count', String(episodeEntries.length));
    await upsertMediaMetadataEntry(media.id, 'plex_watch_writeback_updated_at', updatedAt);
    await upsertMediaMetadataEntry(media.id, 'plex_watch_writeback_status', 'success');
    if (!requestedSeasonNumber) {
      await upsertMediaMetadataEntry(media.id, 'plex_watch_state', stateUpdate.watchState);
    }
    await upsertMediaMetadataEntry(media.id, 'plex_watch_state_updated_at', updatedAt);

    return {
      media: {
        id: Number(media.id),
        title: media.title || null,
        mediaType: media.media_type
      },
      ratingKey: resolvedRatingKey,
      action: normalizedAction,
      watched: normalizedAction === 'scrobble',
      episodeWriteback: {
        episodeCount: episodeEntries.length,
        seasonNumber: requestedSeasonNumber,
        seasonCount: stateUpdate.seasonCount,
        readbacks: snapshot.readbacks || []
      },
      writeback: writebacks[0],
      writebacks
    };
  }

  const writeback = await sendPlexWatchedStateWriteback(config, {
    ratingKey: resolvedRatingKey,
    action: normalizedAction
  });
  const updatedAt = new Date().toISOString();
  await upsertMediaMetadataEntry(media.id, 'plex_watch_writeback_last_action', normalizedAction);
  await upsertMediaMetadataEntry(media.id, 'plex_watch_writeback_rating_key', resolvedRatingKey);
  await upsertMediaMetadataEntry(media.id, 'plex_watch_writeback_updated_at', updatedAt);
  await upsertMediaMetadataEntry(media.id, 'plex_watch_writeback_status', 'success');
  await upsertMediaMetadataEntry(media.id, 'plex_watch_state', normalizedAction === 'scrobble' ? 'completed' : 'unwatched');
  await upsertMediaMetadataEntry(media.id, 'plex_watch_state_updated_at', updatedAt);

  return {
    media: {
      id: Number(media.id),
      title: media.title || null,
      mediaType: media.media_type
    },
    ratingKey: resolvedRatingKey,
    action: normalizedAction,
    watched: writeback.request.watched,
    writeback
  };
}

async function writePlexRatingForMedia({ mediaId = null, ratingKey = null, rating = null, scopeContext = {} } = {}) {
  const media = await findPlexLinkedMediaForWriteback({ mediaId, ratingKey, scopeContext });
  if (!media) {
    const error = new Error('No existing Plex-linked media row matched this rating writeback request');
    error.status = 404;
    throw error;
  }

  const resolvedRatingKey = normalizePlexRatingKeyValue(ratingKey || media.plex_item_key);
  if (!resolvedRatingKey) {
    const error = new Error('Matched media row does not have a usable Plex rating key');
    error.status = 400;
    throw error;
  }

  const effectiveRating = rating === null || rating === undefined || rating === ''
    ? Number(media.user_rating)
    : Number(rating);
  if (!Number.isFinite(effectiveRating) || effectiveRating < 0 || effectiveRating > 10) {
    const error = new Error('Plex rating writeback requires a collectZ rating from 0 to 10');
    error.status = 400;
    throw error;
  }

  const config = await loadPlexWebhookImportConfig(scopeContext);
  if (!config.plexApiUrl || !config.plexApiKey) {
    const error = new Error('Plex API URL and key are required before rating writeback');
    error.status = 400;
    throw error;
  }

  const updatedAt = new Date().toISOString();
  const writeback = await sendPlexRatingWriteback(config, {
    ratingKey: resolvedRatingKey,
    rating: effectiveRating,
    ratedAt: updatedAt
  });

  await pool.query(
    `UPDATE media
        SET user_rating = $1,
            updated_at = NOW()
      WHERE id = $2`,
    [effectiveRating, media.id]
  );
  await upsertMediaMetadataEntry(media.id, 'plex_rating_writeback_rating_key', resolvedRatingKey);
  await upsertMediaMetadataEntry(media.id, 'plex_rating_writeback_rating', String(effectiveRating));
  await upsertMediaMetadataEntry(media.id, 'plex_rating_writeback_updated_at', updatedAt);
  await upsertMediaMetadataEntry(media.id, 'plex_rating_writeback_status', 'success');
  await upsertMediaMetadataEntry(media.id, 'plex_user_rating', String(effectiveRating));
  await upsertMediaMetadataEntry(media.id, 'plex_rating_source_rating_key', resolvedRatingKey);
  await upsertMediaMetadataEntry(media.id, 'plex_rating_updated_at', updatedAt);

  return {
    media: {
      id: Number(media.id),
      title: media.title || null,
      mediaType: media.media_type
    },
    ratingKey: resolvedRatingKey,
    rating: effectiveRating,
    writeback
  };
}

function maxIsoTimestamp(values = []) {
  let max = null;
  for (const value of values) {
    if (!value) continue;
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) continue;
    if (!max || parsed.getTime() > max.getTime()) max = parsed;
  }
  return max ? max.toISOString() : null;
}

function deriveSeasonWatchState(entries = []) {
  const validEntries = entries.filter(Boolean);
  if (validEntries.length === 0) return 'unwatched';
  const completed = validEntries.filter((entry) => entry.watchState === 'completed').length;
  const inProgress = validEntries.some((entry) => entry.watchState === 'in_progress');
  if (completed > 0 && completed >= validEntries.length) return 'completed';
  if (completed > 0 || inProgress) return 'in_progress';
  return 'unwatched';
}

async function applyPlexWatchStateEntries({ entries = [], scopeContext = {} } = {}) {
  const summary = {
    readEntries: Array.isArray(entries) ? entries.length : 0,
    mediaMatched: 0,
    mediaMetadataUpdated: 0,
    seasonsCreated: 0,
    seasonsUpdated: 0,
    skippedNoMatch: 0,
    skippedNoSeason: 0,
    skippedUnsupported: 0
  };
  const matchedMediaIds = new Set();
  const seasonGroups = new Map();

  for (const entry of entries || []) {
    const type = String(entry?.type || '').trim().toLowerCase();
    if (type === 'episode') {
      const seriesRatingKey = entry.grandparentRatingKey || entry.parentRatingKey || null;
      const seasonNumber = Number(entry.seasonNumber);
      if (!Number.isInteger(seasonNumber) || seasonNumber <= 0) {
        summary.skippedNoSeason += 1;
        continue;
      }
      const media = await findMediaByPlexRatingKey(seriesRatingKey, scopeContext);
      if (!media) {
        summary.skippedNoMatch += 1;
        continue;
      }
      if (media.media_type !== 'tv_series') {
        summary.skippedUnsupported += 1;
        continue;
      }
      matchedMediaIds.add(Number(media.id));
      const key = `${media.id}:${seasonNumber}`;
      const group = seasonGroups.get(key) || { media, seasonNumber, entries: [] };
      group.entries.push(entry);
      seasonGroups.set(key, group);
      continue;
    }

    const media = await findMediaByPlexRatingKey(entry.ratingKey, scopeContext);
    if (!media) {
      summary.skippedNoMatch += 1;
      continue;
    }
    if (media.media_type === 'tv_series') {
      summary.skippedNoSeason += 1;
      continue;
    }
    matchedMediaIds.add(Number(media.id));
    await upsertMediaMetadataEntry(media.id, 'plex_watch_state', entry.watchState || 'unwatched');
    await upsertMediaMetadataEntry(media.id, 'plex_watch_progress_percent', Number.isFinite(Number(entry.progressPercent)) ? String(entry.progressPercent) : '0');
    await upsertMediaMetadataEntry(media.id, 'plex_watch_last_viewed_at', entry.lastViewedAt || 'none');
    await upsertMediaMetadataEntry(media.id, 'plex_watch_view_count', Number.isFinite(Number(entry.viewCount)) ? String(entry.viewCount) : '0');
    await upsertMediaMetadataEntry(media.id, 'plex_watch_view_offset_ms', Number.isFinite(Number(entry.viewOffsetMs)) ? String(entry.viewOffsetMs) : '0');
    await upsertMediaMetadataEntry(media.id, 'plex_watch_duration_ms', Number.isFinite(Number(entry.durationMs)) ? String(entry.durationMs) : '0');
    await upsertMediaMetadataEntry(media.id, 'plex_watch_state_updated_at', new Date().toISOString());
    summary.mediaMetadataUpdated += 1;
  }

  for (const group of seasonGroups.values()) {
    const availableEpisodes = group.entries.length;
    const watchState = deriveSeasonWatchState(group.entries);
    const lastWatchedAt = maxIsoTimestamp(group.entries.map((entry) => entry.lastViewedAt));
    const existing = await pool.query(
      `SELECT id FROM media_seasons WHERE media_id = $1 AND season_number = $2`,
      [group.media.id, group.seasonNumber]
    );
    const updated = await pool.query(
      `INSERT INTO media_seasons (
         media_id, season_number, source, available_episodes, watch_state, last_watched_at, is_complete
       )
       VALUES ($1, $2, 'plex_watch_state', $3, $4, $5, FALSE)
       ON CONFLICT (media_id, season_number)
       DO UPDATE SET
         source = 'plex_watch_state',
         available_episodes = GREATEST(COALESCE(media_seasons.available_episodes, 0), EXCLUDED.available_episodes),
         watch_state = EXCLUDED.watch_state,
         last_watched_at = COALESCE(EXCLUDED.last_watched_at, media_seasons.last_watched_at),
         is_complete = CASE
           WHEN media_seasons.expected_episodes IS NOT NULL
            AND media_seasons.expected_episodes > 0
            AND GREATEST(COALESCE(media_seasons.available_episodes, 0), EXCLUDED.available_episodes) >= media_seasons.expected_episodes
             THEN TRUE
           ELSE media_seasons.is_complete
         END
       RETURNING id`,
      [group.media.id, group.seasonNumber, availableEpisodes, watchState, lastWatchedAt]
    );
    if (updated.rows[0]) {
      if (existing.rows[0]) summary.seasonsUpdated += 1;
      else summary.seasonsCreated += 1;
    }
  }

  summary.mediaMatched = matchedMediaIds.size;
  return summary;
}

async function applyPlexRatingEntries({ entries = [], scopeContext = {} } = {}) {
  const summary = {
    readEntries: Array.isArray(entries) ? entries.length : 0,
    mediaMatched: 0,
    ratingsUpdated: 0,
    skippedNoRating: 0,
    skippedNoMatch: 0,
    skippedUnsupported: 0
  };
  const matchedMediaIds = new Set();

  for (const entry of entries || []) {
    const rating = Number(entry?.userRating);
    if (!Number.isFinite(rating) || rating < 0 || rating > 10) {
      summary.skippedNoRating += 1;
      continue;
    }
    const media = await findMediaByPlexRatingKey(entry.ratingKey, scopeContext);
    if (!media) {
      summary.skippedNoMatch += 1;
      continue;
    }
    matchedMediaIds.add(Number(media.id));
    await pool.query(
      `UPDATE media
          SET user_rating = $1,
              updated_at = NOW()
        WHERE id = $2`,
      [rating, media.id]
    );
    await upsertMediaMetadataEntry(media.id, 'plex_user_rating', String(rating));
    await upsertMediaMetadataEntry(media.id, 'plex_rating_source_rating_key', entry.ratingKey);
    await upsertMediaMetadataEntry(media.id, 'plex_rating_updated_at', new Date().toISOString());
    summary.ratingsUpdated += 1;
  }

  summary.mediaMatched = matchedMediaIds.size;
  return summary;
}

function getPlexWatchStateRefreshRuntimeConfig() {
  const enabledRaw = String(process.env.PLEX_WATCH_STATE_REFRESH_ENABLED ?? 'false').trim().toLowerCase();
  const intervalMinutes = Math.max(15, Number(process.env.PLEX_WATCH_STATE_REFRESH_INTERVAL_MINUTES || 60));
  const maxItems = Math.max(1, Math.min(500, Number(process.env.PLEX_WATCH_STATE_REFRESH_MAX_ITEMS || 100)));
  return {
    enabled: ['1', 'true', 'on', 'yes'].includes(enabledRaw),
    intervalMinutes,
    maxItems,
    source: 'env'
  };
}

function hasPlexWatchStateRefreshEnvOverride() {
  return process.env.PLEX_WATCH_STATE_REFRESH_ENABLED !== undefined
    || process.env.PLEX_WATCH_STATE_REFRESH_INTERVAL_MINUTES !== undefined
    || process.env.PLEX_WATCH_STATE_REFRESH_MAX_ITEMS !== undefined;
}

async function getEffectivePlexWatchStateRefreshRuntimeConfig() {
  if (hasPlexWatchStateRefreshEnvOverride()) return getPlexWatchStateRefreshRuntimeConfig();
  try {
    const result = await pool.query(
      `SELECT COUNT(*)::int AS enabled_count,
              MIN(COALESCE(plex_readback_refresh_interval_minutes, 60))::int AS interval_minutes,
              MAX(COALESCE(plex_readback_refresh_max_items, 100))::int AS max_items
         FROM app_integrations
        WHERE space_id IS NOT NULL
          AND plex_readback_refresh_enabled = TRUE
          AND COALESCE(plex_api_url, '') <> ''
          AND plex_api_key_encrypted IS NOT NULL`
    );
    const row = result.rows[0] || {};
    return normalizePlexReadbackRefreshSettings({
      enabled: Number(row.enabled_count || 0) > 0,
      intervalMinutes: row.interval_minutes,
      maxItems: row.max_items,
      source: 'workspace'
    });
  } catch (error) {
    logError('Load Plex readback refresh settings', error);
    return getPlexWatchStateRefreshRuntimeConfig();
  }
}

const plexWatchStateRefreshState = {
  enabled: false,
  intervalMinutes: 0,
  maxItems: 0,
  running: false,
  lastStartedAt: null,
  lastFinishedAt: null,
  lastScopeCount: 0,
  lastReadEntries: 0,
  lastMediaMatched: 0,
  lastUpdated: 0,
  lastRatingReadEntries: 0,
  lastRatingMediaMatched: 0,
  lastRatingsUpdated: 0,
  lastSkippedNoMatch: 0,
  lastError: null
};

function parsePlexReconciliationLimit(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const numeric = Number(raw);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return Math.max(1, Math.min(50000, Math.floor(numeric)));
}

function normalizePlexRatingKeyValue(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const parts = raw.split(':').map((part) => part.trim()).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : raw;
}

async function collectPlexWatchStateRefreshTargets({ maxItems = 100, enabledOnly = false } = {}) {
  const limit = Math.max(1, Math.min(500, Number(maxItems || 100)));
  const result = await pool.query(
    `SELECT m.id, m.media_type, m.library_id, m.space_id, mm."value" AS plex_item_key
       FROM media m
       JOIN media_metadata mm ON mm.media_id = m.id
       ${enabledOnly ? 'JOIN app_integrations ai ON ai.space_id = m.space_id' : ''}
       WHERE mm."key" = 'plex_item_key'
        AND COALESCE(mm."value", '') <> ''
        AND m.library_id IS NOT NULL
        ${enabledOnly ? 'AND ai.plex_readback_refresh_enabled = TRUE' : ''}
      ORDER BY m.updated_at DESC, m.created_at DESC, m.id DESC
      LIMIT $1`,
    [limit]
  );
  const groups = new Map();
  let skippedNoRatingKey = 0;

  for (const row of result.rows) {
    const ratingKey = normalizePlexRatingKeyValue(row.plex_item_key);
    if (!ratingKey) {
      skippedNoRatingKey += 1;
      continue;
    }
    const scopeContext = {
      spaceId: row.space_id ? Number(row.space_id) : null,
      libraryId: Number(row.library_id)
    };
    const groupKey = `${scopeContext.spaceId || 'global'}:${scopeContext.libraryId}`;
    const group = groups.get(groupKey) || {
      scopeContext,
      ratingKeys: new Set(),
      leafRatingKeys: new Set(),
      ratingReadbackKeys: new Set()
    };
    group.ratingReadbackKeys.add(ratingKey);
    if (row.media_type === 'tv_series') group.leafRatingKeys.add(ratingKey);
    else group.ratingKeys.add(ratingKey);
    groups.set(groupKey, group);
  }

  return {
    scannedRows: result.rows.length,
    skippedNoRatingKey,
    scopes: Array.from(groups.values()).map((group) => ({
      scopeContext: group.scopeContext,
      ratingKeys: Array.from(group.ratingKeys),
      leafRatingKeys: Array.from(group.leafRatingKeys),
      ratingReadbackKeys: Array.from(group.ratingReadbackKeys)
    }))
  };
}

function mergePlexWatchStateApplySummary(target, applySummary = {}) {
  target.readEntries += Number(applySummary.readEntries || 0);
  target.mediaMatched += Number(applySummary.mediaMatched || 0);
  target.mediaMetadataUpdated += Number(applySummary.mediaMetadataUpdated || 0);
  target.seasonsCreated += Number(applySummary.seasonsCreated || 0);
  target.seasonsUpdated += Number(applySummary.seasonsUpdated || 0);
  target.skippedNoMatch += Number(applySummary.skippedNoMatch || 0);
  target.skippedNoSeason += Number(applySummary.skippedNoSeason || 0);
  target.skippedUnsupported += Number(applySummary.skippedUnsupported || 0);
}

function mergePlexRatingApplySummary(target, applySummary = {}) {
  target.ratingReadEntries += Number(applySummary.readEntries || 0);
  target.ratingMediaMatched += Number(applySummary.mediaMatched || 0);
  target.ratingsUpdated += Number(applySummary.ratingsUpdated || 0);
  target.ratingSkippedNoRating += Number(applySummary.skippedNoRating || 0);
  target.ratingSkippedNoMatch += Number(applySummary.skippedNoMatch || 0);
  target.ratingSkippedUnsupported += Number(applySummary.skippedUnsupported || 0);
}

async function runPlexWatchStateRefreshOnce({ reason = 'manual', maxItems = null } = {}) {
  const runtimeConfig = await getEffectivePlexWatchStateRefreshRuntimeConfig();
  const targetReadback = await collectPlexWatchStateRefreshTargets({
    maxItems: maxItems || runtimeConfig.maxItems,
    enabledOnly: reason === 'scheduled' && !hasPlexWatchStateRefreshEnvOverride()
  });
  const summary = {
    reason,
    enabled: runtimeConfig.enabled,
    maxItems: maxItems || runtimeConfig.maxItems,
    readOnlyPlex: true,
    plexWriteback: false,
    scopeCount: targetReadback.scopes.length,
    scannedRows: targetReadback.scannedRows,
    skippedNoRatingKey: targetReadback.skippedNoRatingKey,
    configMissing: 0,
    scopesProcessed: 0,
    readbacks: 0,
    readEntries: 0,
    mediaMatched: 0,
    mediaMetadataUpdated: 0,
    seasonsCreated: 0,
    seasonsUpdated: 0,
    skippedNoMatch: 0,
    skippedNoSeason: 0,
    skippedUnsupported: 0,
    ratingReadbacks: 0,
    ratingReadEntries: 0,
    ratingMediaMatched: 0,
    ratingsUpdated: 0,
    ratingSkippedNoRating: 0,
    ratingSkippedNoMatch: 0,
    ratingSkippedUnsupported: 0,
    errorsSample: []
  };

  for (const target of targetReadback.scopes) {
    try {
      const config = await loadPlexWebhookImportConfig(target.scopeContext);
      if (!config.plexApiUrl || !config.plexApiKey) {
        summary.configMissing += 1;
        continue;
      }
      const snapshot = await fetchPlexWatchStateSnapshot(config, {
        ratingKeys: target.ratingKeys,
        leafRatingKeys: target.leafRatingKeys
      });
      const applySummary = await applyPlexWatchStateEntries({
        entries: snapshot.entries,
        scopeContext: target.scopeContext
      });
      const ratingSnapshot = await fetchPlexRatingSnapshot(config, {
        ratingKeys: target.ratingReadbackKeys || []
      });
      const ratingApplySummary = await applyPlexRatingEntries({
        entries: ratingSnapshot.entries,
        scopeContext: target.scopeContext
      });
      summary.scopesProcessed += 1;
      summary.readbacks += Array.isArray(snapshot.readbacks) ? snapshot.readbacks.length : 0;
      mergePlexWatchStateApplySummary(summary, applySummary);
      summary.ratingReadbacks += Array.isArray(ratingSnapshot.readbacks) ? ratingSnapshot.readbacks.length : 0;
      mergePlexRatingApplySummary(summary, ratingApplySummary);
    } catch (error) {
      if (summary.errorsSample.length < 10) {
        summary.errorsSample.push({
          scope: {
            spaceId: target.scopeContext.spaceId || null,
            libraryId: target.scopeContext.libraryId || null
          },
          error: error.message || 'Plex watched-state refresh failed'
        });
      }
    }
  }

  if (summary.scopeCount > 0 || reason !== 'scheduled') {
    await logActivity({
      user: { id: null, role: 'system', email: 'system@collectz.local', name: 'collectZ system' },
      headers: {},
      ip: 'system',
      socket: null
    }, 'media.plex.watch_state.refresh', 'media', null, {
      reason,
      scopeCount: summary.scopeCount,
      scopesProcessed: summary.scopesProcessed,
      scannedRows: summary.scannedRows,
      readEntries: summary.readEntries,
      mediaMatched: summary.mediaMatched,
      mediaMetadataUpdated: summary.mediaMetadataUpdated,
      seasonsCreated: summary.seasonsCreated,
      seasonsUpdated: summary.seasonsUpdated,
      ratingReadEntries: summary.ratingReadEntries,
      ratingMediaMatched: summary.ratingMediaMatched,
      ratingsUpdated: summary.ratingsUpdated,
      skippedNoMatch: summary.skippedNoMatch,
      errorCount: summary.errorsSample.length
    });
  }

  return summary;
}

function startPlexWatchStateRefreshScheduler() {
  const startup = async () => {
    const runtimeConfig = await getEffectivePlexWatchStateRefreshRuntimeConfig();
    Object.assign(plexWatchStateRefreshState, {
      enabled: runtimeConfig.enabled,
      intervalMinutes: runtimeConfig.intervalMinutes,
      maxItems: runtimeConfig.maxItems
    });
    if (!runtimeConfig.enabled) return null;

    const runSweep = async () => {
      if (plexWatchStateRefreshState.running) return;
      plexWatchStateRefreshState.running = true;
      plexWatchStateRefreshState.lastStartedAt = new Date().toISOString();
      plexWatchStateRefreshState.lastError = null;
      try {
        const summary = await runPlexWatchStateRefreshOnce({
          reason: 'scheduled',
          maxItems: runtimeConfig.maxItems
        });
        plexWatchStateRefreshState.lastScopeCount = summary.scopeCount;
        plexWatchStateRefreshState.lastReadEntries = summary.readEntries;
        plexWatchStateRefreshState.lastMediaMatched = summary.mediaMatched;
        plexWatchStateRefreshState.lastUpdated = summary.mediaMetadataUpdated + summary.seasonsCreated + summary.seasonsUpdated + summary.ratingsUpdated;
        plexWatchStateRefreshState.lastRatingReadEntries = summary.ratingReadEntries;
        plexWatchStateRefreshState.lastRatingMediaMatched = summary.ratingMediaMatched;
        plexWatchStateRefreshState.lastRatingsUpdated = summary.ratingsUpdated;
        plexWatchStateRefreshState.lastSkippedNoMatch = summary.skippedNoMatch;
        if (summary.errorsSample.length > 0) {
          plexWatchStateRefreshState.lastError = summary.errorsSample[0].error;
        }
      } catch (error) {
        plexWatchStateRefreshState.lastError = error.message || 'Plex watched-state refresh scheduler failed';
        logError('Plex watched-state refresh scheduler failed', error);
      } finally {
        plexWatchStateRefreshState.running = false;
        plexWatchStateRefreshState.lastFinishedAt = new Date().toISOString();
      }
    };

    const timer = setInterval(runSweep, runtimeConfig.intervalMinutes * 60 * 1000);
    timer.unref();
    setTimeout(runSweep, Math.min(5000, runtimeConfig.intervalMinutes * 60 * 1000)).unref();
    return timer;
  };
  return startup();
}

const TMDB_IMPORT_MIN_INTERVAL_MS = Math.max(0, Number(process.env.TMDB_IMPORT_MIN_INTERVAL_MS || 50));
const PLEX_JOB_PROGRESS_BATCH_SIZE = Math.max(1, Number(process.env.PLEX_JOB_PROGRESS_BATCH_SIZE || 25));
const CSV_JOB_PROGRESS_BATCH_SIZE = Math.max(1, Number(process.env.CSV_JOB_PROGRESS_BATCH_SIZE || 25));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function buildTmdbThrottle() {
  let lastAt = 0;
  return async () => {
    if (TMDB_IMPORT_MIN_INTERVAL_MS <= 0) return;
    const now = Date.now();
    const waitMs = (lastAt + TMDB_IMPORT_MIN_INTERVAL_MS) - now;
    if (waitMs > 0) await sleep(waitMs);
    lastAt = Date.now();
  };
}

function parseAsyncFlag(value) {
  if (value === true) return true;
  if (value === false || value === undefined || value === null) return false;
  const normalized = String(value).trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

function shouldQueueImportByDefault(req) {
  const syncRequested = parseAsyncFlag(req.query?.sync) || parseAsyncFlag(req.body?.sync);
  if (syncRequested) return false;

  if (req.query?.async !== undefined || req.body?.async !== undefined) {
    return parseAsyncFlag(req.query?.async) || parseAsyncFlag(req.body?.async);
  }

  return true;
}

function resolveValuationExecutionMode(req) {
  const normalized = String(req.get('x-valuation-refresh-mode') || 'live').trim().toLowerCase();
  if (normalized === 'fixture' && process.env.NODE_ENV !== 'production') {
    return 'fixture';
  }
  return 'live';
}

function resolveImportEnrichmentExecutionMode(req) {
  const normalized = String(req.get('x-import-enrichment-mode') || 'live').trim().toLowerCase();
  if (normalized === 'skip' && process.env.NODE_ENV !== 'production') {
    return 'skip';
  }
  return 'live';
}

function buildQueuedJobResponse(job, provider) {
  return {
    ok: true,
    queued: true,
    provider: provider || job.provider,
    job_id: job.id,
    status: job.status,
    status_url: `/api/media/sync-jobs/${job.id}`,
    job: {
      id: job.id,
      status: job.status,
      provider: provider || job.provider,
      progress: job.progress
    }
  };
}

function jobScopePayload(scopeContext, sectionIds = []) {
  return {
    spaceId: scopeContext?.spaceId ?? null,
    libraryId: scopeContext?.libraryId ?? null,
    sectionIds: Array.isArray(sectionIds) ? sectionIds : []
  };
}

function bindInlineImportJob(req, scopeContext, jobType, provider) {
  return inlineImportJobStore.bind({
    actorId: req.user.id,
    spaceId: scopeContext?.spaceId,
    libraryId: scopeContext?.libraryId,
    jobType,
    provider
  });
}

function scopedActivityDetails(scopeContext, details = {}) {
  return {
    spaceId: scopeContext?.spaceId ?? null,
    libraryId: scopeContext?.libraryId ?? null,
    ...details
  };
}

function shouldRepairPlexAudioTitle(currentRow = {}, incomingMedia = {}) {
  const incomingType = normalizeMediaType(incomingMedia.media_type || '', '');
  if (incomingType !== 'audio') return false;
  const incomingTitle = String(incomingMedia.title || '').trim();
  const incomingDetails = incomingMedia.type_details && typeof incomingMedia.type_details === 'object'
    ? incomingMedia.type_details
    : {};
  const incomingAlbum = String(incomingDetails.album || '').trim();
  const incomingArtist = String(incomingDetails.artist || '').trim();
  if (!incomingTitle || !incomingAlbum || normalizeTitleForMatch(incomingTitle) !== normalizeTitleForMatch(incomingAlbum)) {
    return false;
  }

  const currentTitle = String(currentRow.title || '').trim();
  if (!currentTitle || normalizeTitleForMatch(currentTitle) === normalizeTitleForMatch(incomingTitle)) return false;
  if (String(currentRow.import_source || '').trim().toLowerCase() !== 'plex') return false;
  if (normalizeMediaType(currentRow.media_type || '', '') !== 'audio') return false;

  const currentDetails = currentRow.type_details && typeof currentRow.type_details === 'object'
    ? currentRow.type_details
    : {};
  const currentAlbum = String(currentDetails.album || '').trim();
  const currentArtist = String(currentDetails.artist || '').trim();

  return !currentAlbum
    || (incomingArtist && normalizeTitleForMatch(currentTitle) === normalizeTitleForMatch(incomingArtist))
    || (currentArtist && normalizeTitleForMatch(currentTitle) === normalizeTitleForMatch(currentArtist));
}

function resolveValuationProviderForConfig(config = {}, mode = 'live') {
  const normalizedMode = String(mode || 'live').trim().toLowerCase();
  if (normalizedMode === 'fixture') {
    if (config.priceChartingEnabled) return 'pricecharting';
    if (config.eBayBrowseEnabled) return 'ebay_browse';
    return 'pricecharting';
  }
  if (config.priceChartingEnabled && config.priceChartingApiKey) return 'pricecharting';
  if (config.eBayBrowseEnabled && config.eBayBrowseClientId && config.eBayBrowseClientSecret) return 'ebay_browse';
  return 'unknown';
}

function canExecuteValuationForConfig(config = {}, mode = 'live') {
  const normalizedMode = String(mode || 'live').trim().toLowerCase();
  if (normalizedMode === 'fixture') {
    return Boolean(config.priceChartingEnabled || config.eBayBrowseEnabled);
  }
  return Boolean(
    (config.priceChartingEnabled && config.priceChartingApiKey)
    || (config.eBayBrowseEnabled && config.eBayBrowseClientId && config.eBayBrowseClientSecret)
  );
}

function buildDedupScopeKey(scopeContext = null) {
  const space = scopeContext?.spaceId ? `s:${scopeContext.spaceId}` : 's:global';
  const library = scopeContext?.libraryId ? `l:${scopeContext.libraryId}` : 'l:all';
  return `${space}|${library}`;
}

function buildMediaDedupLockKey(item = {}, scopeContext = null) {
  const scope = buildDedupScopeKey(scopeContext);
  const normalizedMediaType = normalizeMediaType(item.media_type || 'movie', 'movie');
  const tmdbType = item.tmdb_media_type || (normalizedMediaType === 'tv_series' || normalizedMediaType === 'tv_episode' ? 'tv' : 'movie');
  if (item.isbn) return `media|${scope}|isbn|${item.isbn}|${normalizedMediaType}`;
  if (item.eanUpc || item.ean_upc) return `media|${scope}|ean_upc|${item.eanUpc || item.ean_upc}|${normalizedMediaType}`;
  if (item.asin) return `media|${scope}|asin|${item.asin}|${normalizedMediaType}`;
  if (item.plex_guid) return `media|${scope}|plex_guid|${item.plex_guid}`;
  if (item.plex_rating_key) return `media|${scope}|plex_rating_key|${item.plex_rating_key}`;
  if (item.tmdb_id) return `media|${scope}|tmdb|${tmdbType}|${item.tmdb_id}`;
  const title = normalizeTitleForMatch(item.title || '');
  const year = item.year || 'na';
  return `media|${scope}|title_year_type|${title}|${year}|${normalizedMediaType}`;
}

async function withDedupLock(lockKey, fn) {
  const client = await pool.connect();
  let locked = false;
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [lockKey]);
    locked = true;
    return await fn();
  } finally {
    try {
      if (locked) await client.query('SELECT pg_advisory_unlock(hashtext($1))', [lockKey]);
    } finally {
      client.release();
    }
  }
}

async function queueImportedValuationRefresh({
  mediaIds = [],
  userId = null,
  scopeContext = null,
  mode = 'live',
  auditReq = null,
  importSource = null
}) {
  const uniqueMediaIds = [...new Set(
    (Array.isArray(mediaIds) ? mediaIds : [])
      .map((value) => Number(value))
      .filter((value) => Number.isFinite(value) && value > 0)
  )];
  if (uniqueMediaIds.length === 0) {
    return { queued: false, count: 0, jobId: null, provider: null };
  }
  const actorId = Number(userId || 0);
  if (!Number.isSafeInteger(actorId) || actorId <= 0) {
    return { queued: false, count: 0, jobId: null, provider: null, reason: 'actor_required' };
  }

  const ownershipResult = await pool.query(
    `SELECT DISTINCT space_id
       FROM media
      WHERE id = ANY($1::int[])
        AND space_id IS NOT NULL`,
    [uniqueMediaIds]
  );
  const ownedSpaceIds = ownershipResult.rows
    .map((row) => Number(row.space_id || 0))
    .filter((spaceId) => Number.isSafeInteger(spaceId) && spaceId > 0);
  if (ownedSpaceIds.length !== 1) {
    return { queued: false, count: 0, jobId: null, provider: null, reason: 'workspace_ownership_unresolved' };
  }
  const ownedSpaceId = ownedSpaceIds[0];
  if (scopeContext?.spaceId && Number(scopeContext.spaceId) !== ownedSpaceId) {
    return { queued: false, count: 0, jobId: null, provider: null, reason: 'workspace_scope_mismatch' };
  }
  const effectiveScopeContext = { ...(scopeContext || {}), spaceId: ownedSpaceId };
  const config = await loadWorkspaceValuationIntegrationConfig(ownedSpaceId);
  if (!canExecuteValuationForConfig(config, mode)) {
    return { queued: false, count: 0, jobId: null, provider: null };
  }

  const provider = resolveValuationProviderForConfig(config, mode);
  const job = await valuationRefreshRequestStore.enqueue({
    actorId,
    jobType: 'valuation_refresh',
    provider,
    spaceId: ownedSpaceId,
    libraryId: effectiveScopeContext.libraryId || null,
    targetRef: {
      importSource: importSource || null,
      mediaIds: uniqueMediaIds,
      mode
    },
    progress: {
      total: uniqueMediaIds.length,
      processed: 0,
      matched: 0,
      skipped: 0,
      errorCount: 0
    }
  });
  const worker = startValuationRefreshDurableWorker();
  setImmediate(() => worker.runOnce({ jobId: job.id }).catch((error) => {
    console.error('Valuation refresh worker dispatch failed:', error.message);
  }));

  return {
    queued: true,
    count: uniqueMediaIds.length,
    jobId: job.id,
    provider
  };
}

async function queueImportedValuationRefreshForRequest(req, {
  mediaIds = [],
  scopeContext = null,
  importSource = null
} = {}) {
  return queueImportedValuationRefresh({
    mediaIds,
    userId: req?.user?.id,
    scopeContext,
    mode: resolveValuationExecutionMode(req),
    auditReq: req,
    importSource
  });
}

async function executeValuationRefreshDurableJob(job, context) {
  const target = job.targetRef || {};
  const mediaIds = [...new Set(
    (Array.isArray(target.mediaIds) ? target.mediaIds : [])
      .map((value) => Number(value))
      .filter((value) => Number.isSafeInteger(value) && value > 0)
  )];
  const mode = new Set(['fixture', 'preview']).has(target.mode) ? target.mode : 'live';
  const importSource = target.importSource || null;
  const scopeContext = { spaceId: job.spaceId, libraryId: job.libraryId };
  const actor = await loadPlexReconciliationJobActor(job);
  if (!actor || mediaIds.length === 0) {
    const error = new Error('Valuation refresh target or workspace actor is unavailable');
    error.code = 'VALUATION_REFRESH_CONFIGURATION_INVALID';
    throw error;
  }
  const auditReq = { user: actor, headers: {}, ip: 'system', socket: null };
  const config = await loadWorkspaceValuationIntegrationConfig(job.spaceId);
  if (!canExecuteValuationForConfig(config, mode)) {
    const error = new Error('Valuation refresh integration is unavailable');
    error.code = 'VALUATION_REFRESH_CONFIGURATION_INVALID';
    throw error;
  }
  const provider = resolveValuationProviderForConfig(config, mode);
  const summary = {
    importSource,
    total: mediaIds.length,
    matched: 0,
    skipped: 0,
    errorCount: 0,
    providerCounts: {},
    errorsSample: []
  };

  try {
    for (let index = 0; index < mediaIds.length; index += 1) {
      const mediaId = mediaIds[index];
      try {
        const media = await loadScopedMediaItem(mediaId, scopeContext);
        if (!media) {
          summary.skipped += 1;
        } else {
          const result = await refreshMediaValuation(media, config, { mode, httpClient: axios });
          if (result?.matched && result?.valuation) {
            await persistMediaValuation(mediaId, result.valuation);
            summary.matched += 1;
          } else {
            summary.skipped += 1;
          }
          const providerKey = String(result?.provider || provider || 'unknown');
          summary.providerCounts[providerKey] = (summary.providerCounts[providerKey] || 0) + 1;
        }
      } catch (error) {
        summary.errorCount += 1;
        if (summary.errorsSample.length < 20) {
          summary.errorsSample.push({ mediaId, detail: error.message || 'Valuation refresh failed' });
        }
      }
      await context.reportProgress({
        total: mediaIds.length,
        processed: index + 1,
        matched: summary.matched,
        skipped: summary.skipped,
        errorCount: summary.errorCount
      });
    }
    await logActivity(auditReq, 'media.valuation.import_refresh', 'media', null, {
      importSource,
      provider,
      mode,
      mediaCount: mediaIds.length,
      matched: summary.matched,
      skipped: summary.skipped,
      errorCount: summary.errorCount,
      jobId: job.id,
      spaceId: job.spaceId
    });
    return { summary };
  } catch (error) {
    await logActivity(auditReq, 'media.valuation.import_refresh.failed', 'media', null, {
      importSource,
      provider,
      mode,
      mediaCount: mediaIds.length,
      detail: error.message || 'Import valuation refresh failed',
      jobId: job.id,
      spaceId: job.spaceId
    });
    throw error;
  }
}

function startValuationRefreshDurableWorker() {
  if (valuationRefreshDurableWorker) return valuationRefreshDurableWorker;
  valuationRefreshDurableWorker = createDurableJobWorker({
    store: valuationRefreshWorkerStore,
    workerId: `valuation-refresh:${process.pid}:${crypto.randomUUID()}`,
    jobTypes: ['valuation_refresh'],
    leaseSeconds: 300,
    pollIntervalMs: 1000,
    classifyError: (error) => (
      error?.code === 'VALUATION_REFRESH_CONFIGURATION_INVALID' ? 'failed' : 'retry'
    ),
    execute: executeValuationRefreshDurableJob
  });
  valuationRefreshDurableWorker.start({ initialDelayMs: 250 });
  return valuationRefreshDurableWorker;
}

async function emitImportDiagnosticFlag({
  auditReq,
  jobId = null,
  importSource = null,
  provider = null,
  rowNumber = null,
  sourceTitle = null,
  mediaType = null,
  upsertStatus = null,
  matchMode = null,
  matchedBy = null,
  enrichmentStatus = null,
  proposedMediaId = null,
  confidenceScore = null,
  lookupPath = null,
  lookupStatus = null,
  identifiers = null,
  collectionId = null,
  classificationDetail = null,
  auditOutcome = null
}) {
  if (!auditReq || !isDebugAt(2)) return false;
  await logActivity(auditReq, 'media.import.diagnostic.flagged', jobId ? 'sync_job' : 'media_import', jobId || null, {
    provider: provider || null,
    importSource: importSource || null,
    rowNumber: Number.isFinite(Number(rowNumber)) ? Number(rowNumber) : null,
    sourceTitle: sourceTitle || null,
    mediaType: normalizeMediaType(mediaType || 'movie', 'movie'),
    upsertStatus: upsertStatus || null,
    matchMode: matchMode || null,
    matchedBy: matchedBy || null,
    enrichmentStatus: enrichmentStatus || null,
    proposedMediaId: proposedMediaId || null,
    confidenceScore: Number.isFinite(Number(confidenceScore)) ? Number(confidenceScore) : null,
    lookupPath: lookupPath || 'none',
    lookupStatus: lookupStatus || 'none',
    identifiers: identifiers || null,
    collectionId: collectionId || null,
    classificationDetail: classificationDetail || null,
    auditOutcome: auditOutcome || null
  });
  return true;
}

async function ensureImportCollection({
  userId,
  scopeContext,
  importSource = null,
  mediaType = null,
  sourceTitle = '',
  expectedItemCount = null,
  metadata = null
}) {
  const normalizedSourceTitle = String(sourceTitle || '').trim();
  if (!normalizedSourceTitle) return { id: null, created: false };
  const params = [
    normalizedSourceTitle,
    importSource || null,
    normalizeMediaType(mediaType || 'movie', 'movie'),
    scopeContext?.libraryId || null,
    scopeContext?.spaceId || null
  ];
  const existing = await pool.query(
    `SELECT id
     FROM collections
     WHERE lower(trim(source_title)) = lower(trim($1))
       AND COALESCE(import_source, '') = COALESCE($2, '')
       AND COALESCE(media_type, '') = COALESCE($3, '')
       AND COALESCE(library_id, 0) = COALESCE($4, 0)
       AND COALESCE(space_id, 0) = COALESCE($5, 0)
     ORDER BY id DESC
     LIMIT 1`,
    params
  );
  if (existing.rows[0]?.id) return { id: existing.rows[0].id, created: false };

  const alias = normalizeCollectionImportAlias({
    sourceTitle: normalizedSourceTitle,
    importSource,
    mediaType
  });
  if (alias) {
    const aliasCandidates = await pool.query(
      `SELECT id, source_title, import_source, media_type, metadata
         FROM collections
        WHERE COALESCE(media_type, '') = COALESCE($1, '')
          AND COALESCE(library_id, 0) = COALESCE($2, 0)
          AND COALESCE(space_id, 0) = COALESCE($3, 0)
        ORDER BY id DESC`,
      [
        alias.media_type || null,
        scopeContext?.libraryId || null,
        scopeContext?.spaceId || null
      ]
    );
    const aliasMatch = aliasCandidates.rows.find((row) => collectionMatchesImportAlias(row, alias));
    if (aliasMatch?.id) return { id: aliasMatch.id, created: false };
  }

  const created = await pool.query(
    `INSERT INTO collections (
       name, media_type, source_title, import_source, expected_item_count, metadata,
       library_id, space_id, created_by
     )
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9)
     RETURNING id`,
    [
      normalizedSourceTitle,
      normalizeMediaType(mediaType || 'movie', 'movie'),
      normalizedSourceTitle,
      importSource || null,
      Number.isFinite(Number(expectedItemCount)) ? Number(expectedItemCount) : null,
      metadata ? JSON.stringify(metadata) : null,
      scopeContext?.libraryId || null,
      scopeContext?.spaceId || null,
      userId || null
    ]
  );
  return { id: created.rows[0]?.id || null, created: true };
}

async function addCollectionItem({
  collectionId,
  mediaId = null,
  containedTitle = null,
  position = null,
  confidenceScore = null,
  sourcePayload = null
}) {
  if (!collectionId) return null;
  if (mediaId && containedTitle) {
    const relink = await pool.query(
      `UPDATE collection_items
       SET media_id = $2,
           confidence_score = COALESCE($3, confidence_score),
           source_payload = COALESCE($4::jsonb, source_payload),
           resolution_status = CASE WHEN resolution_status = 'pending' THEN 'resolved' ELSE resolution_status END
       WHERE id = (
         SELECT id
         FROM collection_items
         WHERE collection_id = $1
           AND media_id IS NULL
           AND COALESCE(contained_title, '') = COALESCE($5, '')
         ORDER BY id DESC
         LIMIT 1
       )
       RETURNING id`,
      [
        collectionId,
        mediaId,
        Number.isFinite(Number(confidenceScore)) ? Number(confidenceScore) : null,
        sourcePayload ? JSON.stringify(sourcePayload) : null,
        containedTitle
      ]
    );
    if (relink.rows[0]?.id) return relink.rows[0].id;
  }

  const existing = await pool.query(
    `SELECT id
     FROM collection_items
     WHERE collection_id = $1
       AND COALESCE(media_id, 0) = COALESCE($2, 0)
       AND COALESCE(contained_title, '') = COALESCE($3, '')
     ORDER BY id DESC
     LIMIT 1`,
    [collectionId, mediaId || null, containedTitle || null]
  );
  if (existing.rows[0]?.id) return existing.rows[0].id;
  const inserted = await pool.query(
    `INSERT INTO collection_items (
       collection_id, media_id, contained_title, position, confidence_score, source_payload
     )
     VALUES ($1,$2,$3,$4,$5,$6::jsonb)
     RETURNING id`,
    [
      collectionId,
      mediaId || null,
      containedTitle || null,
      Number.isFinite(Number(position)) ? Number(position) : null,
      Number.isFinite(Number(confidenceScore)) ? Number(confidenceScore) : null,
      sourcePayload ? JSON.stringify(sourcePayload) : null
    ]
  );
  return inserted.rows[0]?.id || null;
}

async function runPlexImport({ req, config, sectionIds = [], scopeContext = null, onProgress = null, itemsOverride = null }) {
  const summary = {
    created: 0,
    updated: 0,
    skipped: 0,
    errors: [],
    enrichmentErrors: [],
    enrichmentMisses: []
  };
  const createdMediaIds = [];
  const tmdbPosterLookupMissSamples = [];
  let tmdbPosterEnriched = 0;
  let tmdbPosterLookupMisses = 0;
  let tmdbPosterLookupNoMatch = 0;
  let tmdbPosterLookupNoImage = 0;
  let variantsCreated = 0;
  let variantsUpdated = 0;
  let seasonsCreated = 0;
  let seasonsUpdated = 0;
  let audioTitlesRepaired = 0;
  const processedShowSeasonKeys = new Set();
  let items = [];
  const tmdbEnrichmentCache = new Map();
  const providerEnrichmentCache = new Map();
  const throttleTmdb = buildTmdbThrottle();
  const updateProgress = async (progress) => {
    if (typeof onProgress !== 'function') return;
    await onProgress(progress);
  };
  const shouldPersistVariant = (mediaType, variant) => {
    if (!variant) return false;
    if (mediaType !== 'tv_series') return true;
    const hasStreamData = Boolean(
      variant.resolution
      || Number.isFinite(Number(variant.video_height))
      || Number.isFinite(Number(variant.video_width))
      || variant.file_path
    );
    const isDerivedSeasonVariant = Number.isInteger(Number(variant.season_number)) && Number(variant.season_number) > 0;
    return hasStreamData || isDerivedSeasonVariant;
  };
  const upsertMediaMetadata = async (mediaId, key, value, client = pool) => {
    if (!value) return;
    await client.query(
      `INSERT INTO media_metadata (media_id, "key", "value")
       VALUES ($1::int, $2::varchar, $3::text)
       ON CONFLICT (media_id, "key")
       DO UPDATE SET "value" = EXCLUDED."value"`,
      [mediaId, key, String(value)]
    );
  };
  const upsertMediaVariant = async (mediaId, variant, client = pool) => {
    if (!variant) return;
    const payload = [
      mediaId,
      variant.source || 'plex',
      variant.source_item_key || null,
      variant.source_media_id || null,
      variant.source_part_id || null,
      variant.edition || null,
      variant.file_path || null,
      variant.container || null,
      variant.video_codec || null,
      variant.audio_codec || null,
      variant.resolution || null,
      variant.video_width || null,
      variant.video_height || null,
      variant.audio_channels || null,
      variant.duration_ms || null,
      variant.runtime_minutes || null,
      variant.raw_json ? JSON.stringify(variant.raw_json) : null
    ];

    const byPart = variant.source_part_id
      ? await client.query(
        `UPDATE media_variants
         SET media_id = $1,
             source_item_key = COALESCE($3, source_item_key),
             source_media_id = COALESCE($4, source_media_id),
             source_part_id = COALESCE($5, source_part_id),
             edition = COALESCE($6, edition),
             file_path = COALESCE($7, file_path),
             container = COALESCE($8, container),
             video_codec = COALESCE($9, video_codec),
             audio_codec = COALESCE($10, audio_codec),
             resolution = COALESCE($11, resolution),
             video_width = COALESCE($12, video_width),
             video_height = COALESCE($13, video_height),
             audio_channels = COALESCE($14, audio_channels),
             duration_ms = COALESCE($15, duration_ms),
             runtime_minutes = COALESCE($16, runtime_minutes),
             raw_json = COALESCE($17::jsonb, raw_json)
         WHERE source = $2
           AND source_part_id = $5
         RETURNING id`,
        payload
      )
      : { rows: [] };
    if (byPart.rows.length > 0) {
      return 'updated';
    }

    const byItem = variant.source_item_key
      ? await client.query(
        `UPDATE media_variants
         SET media_id = $1,
             source_item_key = COALESCE($3, source_item_key),
             source_media_id = COALESCE($4, source_media_id),
             source_part_id = COALESCE($5, source_part_id),
             edition = COALESCE($6, edition),
             file_path = COALESCE($7, file_path),
             container = COALESCE($8, container),
             video_codec = COALESCE($9, video_codec),
             audio_codec = COALESCE($10, audio_codec),
             resolution = COALESCE($11, resolution),
             video_width = COALESCE($12, video_width),
             video_height = COALESCE($13, video_height),
             audio_channels = COALESCE($14, audio_channels),
             duration_ms = COALESCE($15, duration_ms),
             runtime_minutes = COALESCE($16, runtime_minutes),
             raw_json = COALESCE($17::jsonb, raw_json)
         WHERE source = $2
           AND source_item_key = $3
         RETURNING id`,
        payload
      )
      : { rows: [] };
    if (byItem.rows.length > 0) {
      return 'updated';
    }

    await client.query(
      `INSERT INTO media_variants (
         media_id, source, source_item_key, source_media_id, source_part_id,
         edition, file_path, container, video_codec, audio_codec, resolution,
         video_width, video_height, audio_channels, duration_ms, runtime_minutes, raw_json
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17::jsonb
       )`,
      payload
    );
    return 'created';
  };
  const countVariantWrite = (result) => {
    if (result === 'created') variantsCreated += 1;
    if (result === 'updated') variantsUpdated += 1;
  };
  const upsertMediaSeason = async (mediaId, mediaRow, variant) => {
    if (!mediaId || !mediaRow || mediaRow.media_type !== 'tv_series') return;
    const fromVariant = Number(variant?.season_number);
    const fromMedia = Number(mediaRow?.season_number);
    let seasonNumber = Number.isInteger(fromVariant) && fromVariant > 0 ? fromVariant : null;
    if (!seasonNumber && Number.isInteger(fromMedia) && fromMedia > 0) seasonNumber = fromMedia;
    if (!seasonNumber && variant?.source_item_key) {
      const keyMatch = String(variant.source_item_key).match(/:season:(\d+)/i);
      if (keyMatch?.[1]) seasonNumber = Number(keyMatch[1]);
    }
    if (!seasonNumber && variant?.edition) {
      const editionMatch = String(variant.edition).match(/season\s*(\d+)/i);
      if (editionMatch?.[1]) seasonNumber = Number(editionMatch[1]);
    }
    if (!Number.isInteger(seasonNumber) || seasonNumber <= 0) return;

    const updated = await pool.query(
      `UPDATE media_seasons
       SET source = $3
       WHERE media_id = $1
         AND season_number = $2
       RETURNING id`,
      [mediaId, seasonNumber, variant?.source || 'plex']
    );
    if (updated.rows.length > 0) {
      seasonsUpdated += 1;
      return;
    }
    await pool.query(
      `INSERT INTO media_seasons (media_id, season_number, source)
       VALUES ($1, $2, $3)
       ON CONFLICT (media_id, season_number) DO NOTHING`,
      [mediaId, seasonNumber, variant?.source || 'plex']
    );
    seasonsCreated += 1;
  };
  const upsertPlexShowSeasons = async (mediaId, sectionId, plexRatingKey) => {
    if (!mediaId || !sectionId || !plexRatingKey) return;
    const dedupeKey = `${sectionId}:${plexRatingKey}`;
    if (processedShowSeasonKeys.has(dedupeKey)) return;
    processedShowSeasonKeys.add(dedupeKey);
    let seasons = [];
    let seasonVariants = [];
    try {
      seasons = await fetchPlexShowSeasons(config, plexRatingKey);
      seasonVariants = await fetchPlexShowSeasonVariants(config, plexRatingKey, sectionId);
    } catch (error) {
      summary.enrichmentErrors.push({
        title: `show:${plexRatingKey}`,
        type: 'plex_season_fetch',
        detail: error.message || 'Plex season fetch failed'
      });
      return;
    }
    for (const season of seasons) {
      const seasonNumber = Number(season?.season_number);
      if (!Number.isInteger(seasonNumber) || seasonNumber <= 0) continue;
      const availableEpisodes = Number.isInteger(Number(season?.available_episodes))
        ? Number(season.available_episodes)
        : null;
      const watchedEpisodes = Number.isInteger(Number(season?.watched_episodes))
        ? Number(season.watched_episodes)
        : 0;
      let watchState = 'unwatched';
      if (availableEpisodes !== null && watchedEpisodes >= availableEpisodes && availableEpisodes > 0) {
        watchState = 'completed';
      } else if (watchedEpisodes > 0) {
        watchState = 'in_progress';
      }
      const updated = await pool.query(
        `UPDATE media_seasons
         SET source = 'plex',
             available_episodes = COALESCE($3, available_episodes),
             watch_state = $4,
             is_complete = CASE
               WHEN expected_episodes IS NOT NULL
                AND expected_episodes > 0
                AND COALESCE($3, available_episodes) IS NOT NULL
                AND COALESCE($3, available_episodes) >= expected_episodes
                 THEN TRUE
               ELSE is_complete
             END
         WHERE media_id = $1
           AND season_number = $2
         RETURNING id`,
        [mediaId, seasonNumber, availableEpisodes, watchState]
      );
      if (updated.rows.length > 0) {
        seasonsUpdated += 1;
        continue;
      }
      await pool.query(
        `INSERT INTO media_seasons (media_id, season_number, source, available_episodes, watch_state, is_complete)
         VALUES ($1, $2, 'plex', $3, $4, FALSE)
         ON CONFLICT (media_id, season_number) DO NOTHING`,
        [
          mediaId,
          seasonNumber,
          availableEpisodes,
          watchState
        ]
      );
      seasonsCreated += 1;
    }
    for (const variant of seasonVariants) {
      try {
        countVariantWrite(await upsertMediaVariant(mediaId, variant));
      } catch (error) {
        summary.enrichmentErrors.push({
          title: `show:${plexRatingKey}:season:${variant?.season_number || 'unknown'}`,
          type: 'plex_season_variant_upsert',
          detail: error.message || 'Plex season variant upsert failed'
        });
      }
    }
  };
  const tmdbSeasonSummaryCache = new Map();
  const hydrateTmdbSeasonExpectedCounts = async (mediaId, tmdbId, mediaContext = {}) => {
    if (!mediaId || !tmdbId || !config.tmdbApiKey) return;
    const normalizedMediaType = normalizeMediaType(mediaContext?.mediaType || '', '');
    const normalizedTmdbMediaType = String(mediaContext?.tmdbMediaType || '').trim().toLowerCase();
    if (normalizedMediaType !== 'tv_series' || normalizedTmdbMediaType !== 'tv') return;
    const cacheKey = String(tmdbId);
    let summaries = tmdbSeasonSummaryCache.get(cacheKey);
    if (summaries === undefined) {
      try {
        await throttleTmdb();
        summaries = await fetchTmdbTvShowSeasonSummary(tmdbId, config);
      } catch (error) {
        summaries = [];
        const isTmdbNotFound = Number(error?.tmdb?.status || error?.status || 0) === 404;
        const bucket = isTmdbNotFound ? summary.enrichmentMisses : summary.enrichmentErrors;
        bucket.push({
          mediaId,
          mediaTitle: mediaContext?.title || null,
          mediaYear: Number.isFinite(Number(mediaContext?.year)) ? Number(mediaContext.year) : null,
          title: `tmdb:${tmdbId}`,
          type: 'tmdb_season_summary_fetch',
          detail: error.message || 'TMDB season summary fetch failed'
        });
      }
      tmdbSeasonSummaryCache.set(cacheKey, summaries);
    }
    if (!Array.isArray(summaries) || summaries.length === 0) return;
    for (const season of summaries) {
      if (!Number.isInteger(season?.season_number) || season.season_number <= 0) continue;
      if (!Number.isInteger(season?.episode_count) || season.episode_count <= 0) continue;
      await pool.query(
        `UPDATE media_seasons
         SET expected_episodes = $3,
             is_complete = CASE
               WHEN available_episodes IS NOT NULL AND $3 IS NOT NULL AND $3 > 0 AND available_episodes >= $3 THEN TRUE
               ELSE FALSE
             END
         WHERE media_id = $1
           AND season_number = $2
           AND (expected_episodes IS DISTINCT FROM $3)`,
        [mediaId, season.season_number, season.episode_count]
      );
    }
  };

  items = Array.isArray(itemsOverride)
    ? itemsOverride
    : await fetchPlexLibraryItems(config, sectionIds);
  const plexIdentitySession = await plexImportIdentity.open({
    spaceId: scopeContext?.spaceId,
    libraryId: scopeContext?.libraryId,
    actorId: req.user.id,
    endpointUrl: config.plexApiUrl
  });
  await updateProgress({
    total: items.length,
    processed: 0,
    created: 0,
    updated: 0,
    skipped: 0,
    errorCount: 0
  });

  for (let idx = 0; idx < items.length; idx += 1) {
    const item = items[idx];
    let media = { ...item.normalized };
    if (!media.title) {
      summary.skipped += 1;
      continue;
    }

    media = await enrichImportItemByMediaType(media, config, providerEnrichmentCache);

    const mediaType = normalizeMediaType(media.media_type || item.normalized.media_type || 'movie', 'movie');
    const canUseTmdb = mediaType === 'movie' || mediaType === 'tv_series' || mediaType === 'tv_episode';
    if (config.tmdbApiKey && canUseTmdb && (!media.poster_path || !media.cast || !media.director)) {
      const tmdbType = media.tmdb_media_type === 'tv' ? 'tv' : 'movie';
      const cacheKey = media.tmdb_id
        ? `${tmdbType}:id:${media.tmdb_id}`
        : `${tmdbType}:q:${String(media.title || '').toLowerCase()}|${media.year || ''}`;
      let cached = tmdbEnrichmentCache.get(cacheKey);
      if (cached === undefined) {
        cached = null;
        try {
          await throttleTmdb();
          if (media.tmdb_id) {
            const details = await fetchTmdbMovieDetails(media.tmdb_id, config, tmdbType);
            cached = {
              tmdb_id: media.tmdb_id,
              tmdb_url: details?.tmdb_url || `https://www.themoviedb.org/${tmdbType}/${media.tmdb_id}`,
              poster_path: details?.poster_path || null,
              backdrop_path: details?.backdrop_path || null,
              director: details?.director || null,
              cast: details?.cast || null
            };
          } else if (media.title) {
            const resolved = await findBestTmdbCandidate({
              title: media.title,
              year: media.year,
              config,
              tmdbType,
              mediaType,
              allowMultiFallback: tmdbType === 'movie'
            });
            const best = resolved.candidate;
            if (best) {
              let details = null;
              try {
                if (best.id) {
                  details = await fetchTmdbMovieDetails(best.id, config, tmdbType);
                }
              } catch (_) {
                details = null;
              }
              cached = {
                tmdb_id: best.id || null,
                tmdb_url: details?.tmdb_url || (best.id ? `https://www.themoviedb.org/${tmdbType}/${best.id}` : null),
                poster_path: details?.poster_path || best.poster_path || null,
                backdrop_path: details?.backdrop_path || best.backdrop_path || null,
                director: details?.director || null,
                cast: details?.cast || null
              };
            }
          }
        } catch (error) {
          cached = null;
          summary.enrichmentErrors.push({
            title: media.title,
            type: 'tmdb_poster_enrichment',
            detail: error.message || 'TMDB enrichment failed'
          });
          logError('Plex import TMDB poster enrichment failed', error);
        }
        tmdbEnrichmentCache.set(cacheKey, cached);
      }

      if (cached) {
        media.poster_path = media.poster_path || cached.poster_path || null;
        media.backdrop_path = media.backdrop_path || cached.backdrop_path || media.poster_path || null;
        media.tmdb_id = media.tmdb_id || cached.tmdb_id || null;
        media.tmdb_url = media.tmdb_url || cached.tmdb_url || (media.tmdb_id ? `https://www.themoviedb.org/${tmdbType}/${media.tmdb_id}` : null);
        media.director = media.director || cached.director || null;
        media.cast = media.cast || cached.cast || null;
      }
      if (cached?.poster_path) {
        tmdbPosterEnriched += 1;
      } else {
        tmdbPosterLookupMisses += 1;
        if (cached?.tmdb_id || media.tmdb_id) tmdbPosterLookupNoImage += 1;
        else tmdbPosterLookupNoMatch += 1;
        if (tmdbPosterLookupMissSamples.length < 50) {
          tmdbPosterLookupMissSamples.push({
            mediaId: null,
            mediaTitle: media.title || null,
            mediaYear: Number.isFinite(Number(media.year)) ? Number(media.year) : null,
            mediaType: mediaType,
            tmdbId: media.tmdb_id || null,
            tmdbMediaType: tmdbType,
            lookupTitleCandidates: buildLookupTitleCandidates(media.title, mediaType).slice(0, 6),
            posterPresentAfterEnrichment: Boolean(media.poster_path)
          });
        }
      }
    }

    try {
      const plexGuid = media.plex_guid || null;
      const rawPlexRatingKey = media.plex_rating_key || item.raw?.ratingKey || item.raw?.key || null;
      const plexRatingKey = parsePlexRatingKeyFromItemKey(rawPlexRatingKey);
      const rawPlexItemKey = rawPlexRatingKey ? `${item.sectionId}:${rawPlexRatingKey}` : null;
      const plexItemKey = plexRatingKey ? `${item.sectionId}:${plexRatingKey}` : rawPlexItemKey;
      const dedupKey = buildMediaDedupLockKey({
        ...media,
        plex_rating_key: plexItemKey
      }, scopeContext);
      const isMovie = media.media_type === 'movie';
      const reconciled = await withDedupLock(dedupKey, async () =>
        plexIdentitySession.reconcileItem({ plexGuid, plexItemKey, item: media }, async ({
          client,
          identityKind,
          preferredMediaId,
          matchedBy
        }) => {
          let existing = null;
          let existingMatchedBy = matchedBy;
          if (preferredMediaId) {
            const preferredParams = [preferredMediaId];
            const preferredScopeClause = appendScopeSql(preferredParams, scopeContext, {
              spaceColumn: 'm.space_id',
              libraryColumn: 'm.library_id'
            });
            const preferred = await client.query(
              `SELECT m.id, m.title, m.media_type, m.import_source, m.type_details, m.upc, m.tmdb_id
                 FROM media m
                WHERE m.id = $1${preferredScopeClause}
                FOR UPDATE`,
              preferredParams
            );
            if (!preferred.rows[0]) {
              const error = new Error('Authoritative Plex target was not found in the import scope');
              error.code = 'EXTERNAL_IDENTITY_TARGET_SCOPE_CONFLICT';
              error.status = 409;
              throw error;
            }
            existing = preferred.rows[0];
          }

          if (!existing && identityKind === 'guid' && (plexItemKey || rawPlexItemKey)) {
            const candidates = [...new Set([plexItemKey, rawPlexItemKey].filter(Boolean))];
            const aliasKeys = candidates.map((value) => buildMediaIdentityAliasKey('plexItemKey', value)).filter(Boolean);
            const params = [candidates];
            const aliasClause = appendMetadataKeyAnySql(params, aliasKeys);
            const scopeClause = appendScopeSql(params, scopeContext, {
              spaceColumn: 'm.space_id',
              libraryColumn: 'm.library_id'
            });
            const byItemKey = await client.query(
              `SELECT m.id, m.title, m.media_type, m.import_source, m.type_details, m.upc, m.tmdb_id
                 FROM media m
                 JOIN media_metadata mm ON mm.media_id = m.id
                WHERE ((mm."key" = 'plex_item_key' AND mm."value" = ANY($1::text[]))${aliasClause})
                  ${scopeClause}
                ORDER BY m.created_at DESC
                LIMIT 1`,
              params
            );
            existing = byItemKey.rows[0] || null;
            recordProviderIdentityCompatibilityEvent('plex', 'legacy_read_plex_item', existing ? 'matched' : 'missed');
            if (existing) existingMatchedBy = 'plex_item_key';
          }

          if (!existing && media.tmdb_id) {
            const params = [
              media.tmdb_id,
              media.tmdb_media_type || 'movie',
              normalizeMediaType(media.media_type || 'movie', 'movie')
            ];
            const scopeClause = appendScopeSql(params, scopeContext);
            const byTmdb = await client.query(
              `SELECT id, title, media_type, import_source, type_details, upc, tmdb_id
                 FROM media
                WHERE tmdb_id = $1
                  AND COALESCE(tmdb_media_type, 'movie') = COALESCE($2, COALESCE(tmdb_media_type, 'movie'))
                  AND COALESCE(media_type, 'movie') = $3
                  ${scopeClause}
                LIMIT 1`,
              params
            );
            existing = byTmdb.rows[0] || null;
            if (existing) existingMatchedBy = 'tmdb_id';
          }

          if (!existing) {
            const params = [
              media.title,
              media.year || null,
              normalizeMediaType(media.media_type || 'movie', 'movie')
            ];
            const scopeClause = appendScopeSql(params, scopeContext);
            const byTitleYear = await client.query(
              `SELECT id, title, media_type, import_source, type_details, upc, tmdb_id
                 FROM media
                WHERE LOWER(TRIM(title)) = LOWER(TRIM($1))
                  AND (($2::int IS NOT NULL AND year = $2::int) OR $2::int IS NULL)
                  AND COALESCE(media_type, 'movie') = $3
                  ${scopeClause}
                ORDER BY created_at DESC
                LIMIT 5`,
              params
            );
            existing = (byTitleYear.rows || []).find((candidate) => {
              const conflicts = assessTitleFallbackStrongIdentifierConflicts({
                item: media,
                normalizedTypeDetails: media.type_details,
                resolvedIdentifiers: { isbn: '', eanUpc: '', asin: '' },
                candidateRow: candidate
              });
              return conflicts.length === 0;
            }) || null;
            if (existing) existingMatchedBy = 'title_year';
          }

          const ownedFormatState = buildOwnedFormatsPayload(media.media_type || 'movie', media.owned_formats, media.format);
          if (existing) {
            let ownedFormats = ownedFormatState.ownedFormats;
            if (isMovie) {
              const { rows: [current] } = await client.query(
                'SELECT owned_formats, format FROM media WHERE id = $1 FOR UPDATE',
                [existing.id]
              );
              if (!current) throw new Error('Plex canonical update target was not found');
              ownedFormats = buildMergedOwnedFormatsPayload(
                'movie', current.owned_formats, current.format, media.owned_formats, media.format
              ).ownedFormats;
            }
            const adoptProviderTitle = ['external_identity', 'legacy_plex_guid', 'legacy_plex_item', 'plex_item_key']
              .includes(existingMatchedBy)
              && shouldRepairPlexAudioTitle(existing, media);
            const updateParams = [
              ownedFormats,
              `Imported from Plex section ${item.sectionId}`,
              existing.id
            ];
            const updateScopeClause = appendScopeSql(updateParams, scopeContext);
            const updated = await client.query(
              `UPDATE media
                  SET owned_formats = COALESCE($1::text[], owned_formats),
                      notes = COALESCE(notes, $2),
                      import_source = 'plex'
                WHERE id = $3${updateScopeClause}
                RETURNING id`,
              updateParams
            );
            if (!updated.rows[0]) throw new Error('Plex canonical update target was not found');
            if (identityKind !== 'guid') await upsertMediaMetadata(existing.id, 'plex_guid', plexGuid, client);
            if (identityKind !== 'item') await upsertMediaMetadata(existing.id, 'plex_item_key', plexItemKey, client);
            await upsertMediaMetadata(existing.id, 'plex_section_id', item.sectionId, client);
            const variantWrite = isMovie ? await upsertMediaVariant(existing.id, item.variant, client) : null;
            return { type: 'updated', mediaId: existing.id, adoptProviderTitle, variantWrite };
          }

          const inserted = await client.query(
            `INSERT INTO media (
               title, owned_formats, media_type, notes, library_id, space_id, added_by, import_source
             ) VALUES (
               $1,$2::text[],$3,$4,$5,$6,$7,'plex'
             )
             RETURNING id`,
            [
              media.title,
              ownedFormatState.ownedFormats,
              normalizeMediaType(media.media_type || 'movie', 'movie'),
              `Imported from Plex section ${item.sectionId}`,
              scopeContext.libraryId,
              scopeContext.spaceId,
              req.user.id
            ]
          );
          const insertedId = inserted.rows[0]?.id;
          if (!insertedId) throw new Error('Plex canonical insert did not return an id');
          if (identityKind !== 'guid') await upsertMediaMetadata(insertedId, 'plex_guid', plexGuid, client);
          if (identityKind !== 'item') await upsertMediaMetadata(insertedId, 'plex_item_key', plexItemKey, client);
          await upsertMediaMetadata(insertedId, 'plex_section_id', item.sectionId, client);
          const variantWrite = isMovie ? await upsertMediaVariant(insertedId, item.variant, client) : null;
          return { type: 'created', mediaId: insertedId, variantWrite };
        })
      );

      const mediaId = reconciled.mediaId;
      countVariantWrite(reconciled.value?.variantWrite);
      if (reconciled.value?.type === 'created') {
        createdMediaIds.push(mediaId);
        summary.created += 1;
      } else {
        summary.updated += 1;
      }
      if (reconciled.value?.adoptProviderTitle && reconciled.canonicalFields.applied.some(({ fieldPath }) => fieldPath === 'media.title')) {
        audioTitlesRepaired += 1;
      }
      try {
        if (!isMovie && shouldPersistVariant(media.media_type, item.variant)) {
          countVariantWrite(await upsertMediaVariant(mediaId, item.variant));
        }
        await upsertMediaSeason(mediaId, media, item.variant);
        if (String(item.raw?.type || '').toLowerCase() === 'show') {
          await upsertPlexShowSeasons(mediaId, item.sectionId, plexRatingKey);
        }
        await hydrateTmdbSeasonExpectedCounts(mediaId, media.tmdb_id, {
          title: media.title,
          year: media.year,
          mediaType: media.media_type,
          tmdbMediaType: media.tmdb_media_type
        });
      } catch (error) {
        summary.enrichmentErrors.push({
          title: media.title,
          type: 'plex_ancillary_persistence',
          detail: error.message || 'Plex ancillary persistence failed'
        });
      }
    } catch (error) {
      summary.errors.push({ title: media.title, detail: error.message });
    }

    const processed = idx + 1;
    if (processed === items.length || processed % PLEX_JOB_PROGRESS_BATCH_SIZE === 0) {
      await updateProgress({
        total: items.length,
        processed,
        created: summary.created,
        updated: summary.updated,
        skipped: summary.skipped,
        errorCount: summary.errors.length
      });
    }
  }

  return {
    imported: items.length,
    createdMediaIds,
    summary: {
      ...summary,
      tmdbPosterLookupMissSamples
    },
    tmdbPosterEnriched,
    tmdbPosterLookupMisses,
    tmdbPosterLookupNoMatch,
    tmdbPosterLookupNoImage,
    variantsCreated,
    variantsUpdated,
    seasonsCreated,
    seasonsUpdated,
    audioTitlesRepaired
  };
}

function buildPlexReconciliationItemIdentity(item = {}) {
  const media = item.normalized || {};
  const plexGuid = media.plex_guid || null;
  const rawPlexRatingKey = media.plex_rating_key || item.raw?.ratingKey || item.raw?.key || null;
  const plexRatingKey = parsePlexRatingKeyFromItemKey(rawPlexRatingKey);
  const rawPlexItemKey = rawPlexRatingKey ? `${item.sectionId}:${rawPlexRatingKey}` : null;
  const plexItemKey = plexRatingKey ? `${item.sectionId}:${plexRatingKey}` : rawPlexItemKey;
  return {
    plexGuid,
    rawPlexRatingKey: rawPlexRatingKey ? String(rawPlexRatingKey) : null,
    plexRatingKey,
    rawPlexItemKey,
    plexItemKey
  };
}

function formatPlexReconciliationMediaRow(row = null) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title || null,
    media_type: row.media_type || null,
    year: row.year || null,
    tmdb_id: row.tmdb_id || null,
    import_source: row.import_source || null
  };
}

function formatPlexReconciliationItem(item = {}, identity = {}) {
  const media = item.normalized || {};
  return {
    title: media.title || null,
    media_type: normalizeMediaType(media.media_type || 'movie', 'movie'),
    year: media.year || null,
    tmdb_id: media.tmdb_id || null,
    tmdb_media_type: media.tmdb_media_type || null,
    sectionId: item.sectionId ? String(item.sectionId) : null,
    plex_item_key: identity.plexItemKey || null,
    plex_guid: identity.plexGuid || null
  };
}

async function findPlexReconciliationMatch(item = {}, scopeContext = null) {
  const media = item.normalized || {};
  const identity = buildPlexReconciliationItemIdentity(item);
  const mediaType = normalizeMediaType(media.media_type || 'movie', 'movie');

  const selectColumns = 'm.id, m.title, m.media_type, m.year, m.tmdb_id, m.import_source, m.type_details, m.upc';

  if (identity.plexGuid) {
    const plexGuidAliasKey = buildMediaIdentityAliasKey('plexGuid', identity.plexGuid);
    const params = [identity.plexGuid];
    const plexGuidAliasClause = appendMetadataKeyMatchSql(params, plexGuidAliasKey);
    const scopeClause = appendScopeSql(params, scopeContext, {
      spaceColumn: 'm.space_id',
      libraryColumn: 'm.library_id'
    });
    const result = await pool.query(
      `SELECT ${selectColumns}
         FROM media m
         JOIN media_metadata mm ON mm.media_id = m.id
        WHERE ((mm."key" = 'plex_guid' AND mm."value" = $1)${plexGuidAliasClause})
          ${scopeClause}
        ORDER BY m.created_at DESC
        LIMIT 1`,
      params
    );
    if (result.rows[0]) {
      return { bucket: 'alreadyLinked', matchedBy: 'plex_guid', row: result.rows[0], identity };
    }
  }

  const plexItemKeyCandidates = [...new Set([identity.plexItemKey, identity.rawPlexItemKey].filter(Boolean))];
  if (plexItemKeyCandidates.length > 0) {
    const plexItemAliasKeys = plexItemKeyCandidates
      .map((value) => buildMediaIdentityAliasKey('plexItemKey', value))
      .filter(Boolean);
    const params = [plexItemKeyCandidates];
    const plexItemAliasClause = appendMetadataKeyAnySql(params, plexItemAliasKeys);
    const scopeClause = appendScopeSql(params, scopeContext, {
      spaceColumn: 'm.space_id',
      libraryColumn: 'm.library_id'
    });
    const result = await pool.query(
      `SELECT ${selectColumns}
         FROM media m
         JOIN media_metadata mm ON mm.media_id = m.id
        WHERE ((mm."key" = 'plex_item_key' AND mm."value" = ANY($1::text[]))${plexItemAliasClause})
          ${scopeClause}
        ORDER BY m.created_at DESC
        LIMIT 1`,
      params
    );
    if (result.rows[0]) {
      return { bucket: 'alreadyLinked', matchedBy: 'plex_item_key', row: result.rows[0], identity };
    }
  }

  if (media.tmdb_id) {
    const params = [media.tmdb_id, media.tmdb_media_type || 'movie', mediaType];
    const scopeClause = appendScopeSql(params, scopeContext);
    const result = await pool.query(
      `SELECT id, title, media_type, year, tmdb_id, import_source, type_details, upc
         FROM media
        WHERE tmdb_id = $1
          AND COALESCE(tmdb_media_type, 'movie') = COALESCE($2, COALESCE(tmdb_media_type, 'movie'))
          AND COALESCE(media_type, 'movie') = $3
          ${scopeClause}
        ORDER BY created_at DESC
        LIMIT 1`,
      params
    );
    if (result.rows[0]) {
      return { bucket: 'wouldUpdate', matchedBy: 'tmdb_id', row: result.rows[0], identity };
    }
  }

  if (media.title) {
    const params = [media.title, media.year || null, mediaType];
    const scopeClause = appendScopeSql(params, scopeContext);
    const result = await pool.query(
      `SELECT id, title, media_type, year, tmdb_id, import_source, type_details, upc
         FROM media
        WHERE LOWER(TRIM(title)) = LOWER(TRIM($1))
          AND COALESCE(media_type, 'movie') = $3
          AND (($2::int IS NOT NULL AND year = $2::int) OR $2::int IS NULL)
          ${scopeClause}
        ORDER BY created_at DESC
        LIMIT 5`,
      params
    );
    const candidates = result.rows || [];
    const safeCandidate = candidates.find((candidate) => assessTitleFallbackStrongIdentifierConflicts({
      item: media,
      normalizedTypeDetails: media.type_details,
      resolvedIdentifiers: { isbn: '', eanUpc: '', asin: '' },
      candidateRow: candidate
    }).length === 0);
    if (safeCandidate) {
      return { bucket: 'wouldUpdate', matchedBy: 'title_year', row: safeCandidate, identity };
    }
    if (candidates.length > 0) {
      return {
        bucket: 'conflict',
        matchedBy: 'title_year_conflict',
        row: candidates[0],
        identity,
        reason: 'A same-title row exists, but strong identifiers disagree.'
      };
    }
  }

  return { bucket: 'wouldCreate', matchedBy: null, row: null, identity };
}

async function buildPlexFullLibraryReconciliationPreview({ config, sectionIds = [], scopeContext = null, limit = null, includeSourceItem = false } = {}) {
  const fetchedItems = await fetchPlexLibraryItems(config, sectionIds);
  const items = Number.isInteger(limit) && limit > 0 ? fetchedItems.slice(0, limit) : fetchedItems;
  const summary = {
    scanned: items.length,
    alreadyLinked: 0,
    wouldUpdate: 0,
    wouldCreate: 0,
    conflict: 0
  };
  const buckets = {
    alreadyLinked: [],
    wouldUpdate: [],
    wouldCreate: [],
    conflict: []
  };

  for (const item of items) {
    const match = await findPlexReconciliationMatch(item, scopeContext);
    const bucket = buckets[match.bucket] ? match.bucket : 'conflict';
    summary[bucket] += 1;
    const entry = {
      item: formatPlexReconciliationItem(item, match.identity),
      existing: formatPlexReconciliationMediaRow(match.row),
      matchedBy: match.matchedBy,
      reason: match.reason || null
    };
    if (includeSourceItem) entry.sourceItem = item;
    buckets[bucket].push(entry);
  }

  return {
    provider: 'plex',
    processingMode: 'full_library_reconciliation_preview',
    readOnly: true,
    plexWriteback: false,
    importMutation: false,
    paths: [
      '/library/sections',
      '/library/sections/:sectionId/all'
    ],
    sectionIds: [...new Set((sectionIds.length > 0 ? sectionIds : config.plexLibrarySections || []).map(String).filter(Boolean))],
    fetched: fetchedItems.length,
    limited: items.length !== fetchedItems.length,
    summary,
    buckets
  };
}

function stripPlexReconciliationSourceItems(entries = []) {
  return (Array.isArray(entries) ? entries : []).map((entry) => ({
    item: entry?.item || null,
    existing: entry?.existing || null,
    matchedBy: entry?.matchedBy || null,
    reason: entry?.reason || null
  }));
}

function getPlexReconciliationReviewSourceKey(entry = {}) {
  const item = entry?.item || {};
  if (item.plex_item_key) return `plex_item_key:${item.plex_item_key}`;
  if (item.plex_guid) return `plex_guid:${item.plex_guid}`;
  return `title:${normalizeText(item.title || '')}|year:${item.year || ''}|type:${item.media_type || ''}|section:${item.sectionId || ''}`;
}

function formatPlexReconciliationReview(row = {}) {
  return {
    id: Number(row.id),
    provider: row.provider || 'plex',
    sourceKey: row.source_key || null,
    status: row.status || 'open',
    resolution: row.resolution || null,
    reason: row.reason || null,
    matchedBy: row.matched_by || null,
    item: row.item_snapshot || null,
    existing: row.existing_snapshot || null,
    existingMediaId: row.existing_media_id ? Number(row.existing_media_id) : null,
    resolvedMediaId: row.resolved_media_id ? Number(row.resolved_media_id) : null,
    jobId: row.job_id ? Number(row.job_id) : null,
    libraryId: row.library_id ? Number(row.library_id) : null,
    spaceId: row.space_id ? Number(row.space_id) : null,
    notes: row.notes || null,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
    resolvedAt: row.resolved_at || null
  };
}

async function persistPlexReconciliationConflictReviews({
  jobId = null,
  entries = [],
  scopeContext = null,
  createdBy = null
} = {}) {
  const reviews = Array.isArray(entries) ? entries : [];
  for (const entry of reviews) {
    const sourceKey = getPlexReconciliationReviewSourceKey(entry);
    await pool.query(
      `INSERT INTO plex_reconciliation_reviews (
         provider, source_key, status, resolution, reason, matched_by,
         item_snapshot, existing_snapshot, source_item_snapshot,
         job_id, existing_media_id, library_id, space_id, created_by,
         resolved_by, resolved_at, notes
       )
       VALUES (
         'plex', $1, 'open', NULL, $2, $3,
         $4::jsonb, $5::jsonb, $6::jsonb,
         $7, $8, $9, $10, $11,
         NULL, NULL, NULL
       )
       ON CONFLICT (provider, library_id, source_key)
       DO UPDATE SET
         status = 'open',
         resolution = NULL,
         reason = EXCLUDED.reason,
         matched_by = EXCLUDED.matched_by,
         item_snapshot = EXCLUDED.item_snapshot,
         existing_snapshot = EXCLUDED.existing_snapshot,
         source_item_snapshot = EXCLUDED.source_item_snapshot,
         job_id = EXCLUDED.job_id,
         existing_media_id = EXCLUDED.existing_media_id,
         space_id = EXCLUDED.space_id,
         resolved_media_id = NULL,
         resolved_by = NULL,
         resolved_at = NULL,
         notes = NULL`,
      [
        sourceKey,
        entry?.reason || null,
        entry?.matchedBy || null,
        JSON.stringify(entry?.item || {}),
        JSON.stringify(entry?.existing || null),
        JSON.stringify(entry?.sourceItem || null),
        jobId,
        entry?.existing?.id || null,
        scopeContext?.libraryId || null,
        scopeContext?.spaceId || null,
        createdBy || null
      ]
    );
  }
}

async function validatePlexAttachExistingTarget({ review = {}, targetMediaId = null, scopeContext = null } = {}) {
  const numericTargetId = Number(targetMediaId || review.existing_media_id || 0);
  if (!Number.isFinite(numericTargetId) || numericTargetId <= 0) {
    const error = new Error('targetMediaId is required for attach_existing conflict resolution');
    error.status = 400;
    throw error;
  }
  const item = review.item_snapshot || {};
  if (!item.plex_item_key && !item.plex_guid) {
    const error = new Error('Cannot attach Plex identity because the conflict review does not include a Plex item key or GUID');
    error.status = 400;
    throw error;
  }
  const params = [numericTargetId];
  const scopeClause = appendScopeSql(params, scopeContext);
  const targetResult = await pool.query(
    `SELECT id, title, media_type, year, tmdb_id, import_source, type_details, upc
       FROM media
      WHERE id = $1${scopeClause}
      LIMIT 1`,
    params
  );
  const target = targetResult.rows[0] || null;
  if (!target) {
    const error = new Error('Target media row was not found in the active library');
    error.status = 404;
    throw error;
  }

  const itemTmdbId = Number(item.tmdb_id || 0) || null;
  const targetTmdbId = Number(target.tmdb_id || 0) || null;
  if (itemTmdbId && targetTmdbId && itemTmdbId !== targetTmdbId) {
    const error = new Error('Cannot attach Plex identity because TMDB identifiers conflict');
    error.status = 409;
    throw error;
  }
  const itemType = normalizeMediaType(item.media_type || 'movie', 'movie');
  const targetType = normalizeMediaType(target.media_type || 'movie', 'movie');
  if (itemType && targetType && itemType !== targetType) {
    const error = new Error('Cannot attach Plex identity because media types conflict');
    error.status = 409;
    throw error;
  }

  const metadata = await pool.query(
    `SELECT "key", "value"
       FROM media_metadata
      WHERE media_id = $1
        AND "key" IN ('plex_guid', 'plex_item_key', 'plex_section_id')`,
    [target.id]
  );
  const metadataMap = new Map(metadata.rows.map((row) => [row.key, row.value]));
  if (metadataMap.get('plex_item_key') && item.plex_item_key && metadataMap.get('plex_item_key') !== item.plex_item_key) {
    const error = new Error('Cannot attach Plex identity because the target already has a different Plex item key');
    error.status = 409;
    throw error;
  }
  if (metadataMap.get('plex_guid') && item.plex_guid && metadataMap.get('plex_guid') !== item.plex_guid) {
    const error = new Error('Cannot attach Plex identity because the target already has a different Plex GUID');
    error.status = 409;
    throw error;
  }

  return target;
}

async function attachPlexIdentityToExistingMedia({ review = {}, targetMediaId = null, scopeContext = null } = {}) {
  const target = await validatePlexAttachExistingTarget({ review, targetMediaId, scopeContext });
  const item = review.item_snapshot || {};
  if (item.plex_guid) await upsertMediaMetadataEntry(target.id, 'plex_guid', item.plex_guid);
  if (item.plex_item_key) await upsertMediaMetadataEntry(target.id, 'plex_item_key', item.plex_item_key);
  if (item.sectionId) await upsertMediaMetadataEntry(target.id, 'plex_section_id', String(item.sectionId));
  return target;
}

function buildPlexReconciliationJobSummary(preview = {}) {
  const buckets = preview.buckets || {};
  return {
    provider: 'plex',
    processingMode: preview.processingMode || 'full_library_reconciliation_preview',
    readOnly: preview.readOnly === true,
    plexWriteback: preview.plexWriteback === true,
    importMutation: preview.importMutation === true,
    paths: Array.isArray(preview.paths) ? preview.paths : [],
    sectionIds: Array.isArray(preview.sectionIds) ? preview.sectionIds : [],
    fetched: Number(preview.fetched || 0),
    limited: Boolean(preview.limited),
    scanned: Number(preview.summary?.scanned || 0),
    alreadyLinked: Number(preview.summary?.alreadyLinked || 0),
    wouldUpdate: Number(preview.summary?.wouldUpdate || 0),
    wouldCreate: Number(preview.summary?.wouldCreate || 0),
    conflict: Number(preview.summary?.conflict || 0),
    buckets: {
      alreadyLinked: stripPlexReconciliationSourceItems(buckets.alreadyLinked),
      wouldUpdate: stripPlexReconciliationSourceItems(buckets.wouldUpdate),
      wouldCreate: stripPlexReconciliationSourceItems(buckets.wouldCreate),
      conflict: stripPlexReconciliationSourceItems(buckets.conflict)
    }
  };
}

function buildPlexReconciliationSyncPlan(preview = {}) {
  const buckets = preview.buckets || {};
  const strongUpdateMatches = new Set(['tmdb_id']);
  const wouldCreate = Array.isArray(buckets.wouldCreate) ? buckets.wouldCreate : [];
  const wouldUpdate = Array.isArray(buckets.wouldUpdate) ? buckets.wouldUpdate : [];
  const alreadyLinked = Array.isArray(buckets.alreadyLinked) ? buckets.alreadyLinked : [];
  const conflicts = Array.isArray(buckets.conflict) ? buckets.conflict : [];
  const safeUpdates = wouldUpdate.filter((entry) => strongUpdateMatches.has(entry?.matchedBy));
  const reviewUpdates = wouldUpdate
    .filter((entry) => !strongUpdateMatches.has(entry?.matchedBy))
    .map((entry) => ({
      ...entry,
      reason: entry?.reason || 'Title/year match requires review before automated sync.'
    }));
  const applyItems = [...safeUpdates, ...wouldCreate]
    .map((entry) => entry?.sourceItem)
    .filter(Boolean);

  return {
    applyItems,
    safeUpdates,
    wouldCreate,
    alreadyLinked,
    conflictReview: [...conflicts, ...reviewUpdates]
  };
}

function buildPlexReconciliationSyncSummary({ preview = {}, plan = {}, importResult = null } = {}) {
  const previewSummary = buildPlexReconciliationJobSummary(preview);
  const importSummary = importResult?.summary || {};
  const autoApplied = {
    created: Number(importSummary.created || 0),
    updated: Number(importSummary.updated || 0),
    skippedAlreadyLinked: Array.isArray(plan.alreadyLinked) ? plan.alreadyLinked.length : 0,
    skippedUnsafeUpdate: (Array.isArray(plan.conflictReview) ? plan.conflictReview : [])
      .filter((entry) => entry?.matchedBy === 'title_year')
      .length
  };
  const conflictReview = stripPlexReconciliationSourceItems(plan.conflictReview || []);
  return {
    ...previewSummary,
    processingMode: 'full_library_reconciliation_sync',
    readOnly: false,
    plexWriteback: false,
    importMutation: true,
    autoApplyPolicy: {
      create: 'enabled',
      update: 'strong_identity_only',
      alreadyLinked: 'no_op',
      conflicts: 'review_required',
      plexWriteback: 'disabled'
    },
    autoApplied,
    conflictReviewCount: conflictReview.length,
    conflictReview,
    importSummary: {
      created: Number(importSummary.created || 0),
      updated: Number(importSummary.updated || 0),
      skipped: Number(importSummary.skipped || 0),
      errorCount: Array.isArray(importSummary.errors) ? importSummary.errors.length : 0
    },
    createdMediaIds: Array.isArray(importResult?.createdMediaIds) ? importResult.createdMediaIds : []
  };
}

async function runPlexReconciliationPreviewJob(job, context) {
  const target = job.targetRef || {};
  const sectionIds = Array.isArray(target.sectionIds) ? target.sectionIds.map(String).filter(Boolean) : [];
  const limit = parsePlexReconciliationLimit(target.limit);
  const scopeContext = { spaceId: job.spaceId, libraryId: job.libraryId };
  const actor = await loadPlexReconciliationJobActor(job);
  if (!actor) {
    const error = new Error('Plex reconciliation preview has no workspace automation actor');
    error.code = 'PLEX_RECONCILIATION_PREVIEW_CONFIGURATION_INVALID';
    throw error;
  }
  const req = { user: actor, headers: {}, ip: 'system', socket: null };
  const config = await loadPlexWebhookImportConfig(scopeContext);
  if (!config.plexApiUrl || !config.plexApiKey) {
    const error = new Error('Plex reconciliation preview configuration is incomplete');
    error.code = 'PLEX_RECONCILIATION_PREVIEW_CONFIGURATION_INVALID';
    throw error;
  }
  try {
    await context.reportProgress({
      total: 0,
      processed: 0,
      alreadyLinked: 0,
      wouldUpdate: 0,
      wouldCreate: 0,
      conflict: 0,
      errorCount: 0
    });
    const preview = await buildPlexFullLibraryReconciliationPreview({
      config,
      sectionIds,
      scopeContext,
      limit
    });
    const summary = buildPlexReconciliationJobSummary(preview);
    await context.reportProgress({
      total: summary.scanned,
      processed: summary.scanned,
      alreadyLinked: summary.alreadyLinked,
      wouldUpdate: summary.wouldUpdate,
      wouldCreate: summary.wouldCreate,
      conflict: summary.conflict,
      errorCount: 0
    });
    await logActivity(req, 'media.plex.reconciliation.preview_job', 'sync_jobs', job.id, {
      sectionIds: summary.sectionIds,
      scanned: summary.scanned,
      alreadyLinked: summary.alreadyLinked,
      wouldUpdate: summary.wouldUpdate,
      wouldCreate: summary.wouldCreate,
      conflict: summary.conflict,
      limited: summary.limited
    });
    return { summary };
  } catch (error) {
    logError('Plex reconciliation preview job failed', error);
    await logActivity(req, 'media.plex.reconciliation.preview_job.failed', 'sync_jobs', job.id, {
      sectionIds,
      detail: error.message || 'Plex reconciliation preview job failed'
    });
    throw error;
  }
}

function startPlexReconciliationPreviewDurableWorker() {
  if (plexReconciliationPreviewDurableWorker) return plexReconciliationPreviewDurableWorker;
  plexReconciliationPreviewDurableWorker = createDurableJobWorker({
    store: plexReconciliationPreviewWorkerStore,
    workerId: `plex-reconciliation-preview:${process.pid}:${crypto.randomUUID()}`,
    jobTypes: ['plex_reconciliation_preview'],
    leaseSeconds: 300,
    pollIntervalMs: 1000,
    classifyError: (error) => (
      error?.code === 'PLEX_RECONCILIATION_PREVIEW_CONFIGURATION_INVALID' ? 'failed' : 'retry'
    ),
    execute: runPlexReconciliationPreviewJob
  });
  plexReconciliationPreviewDurableWorker.start({ initialDelayMs: 250 });
  return plexReconciliationPreviewDurableWorker;
}

async function performPlexReconciliationSync({
  jobId,
  req,
  config,
  sectionIds = [],
  scopeContext = null,
  limit = null,
  onProgress = null
}) {
  const reportProgress = typeof onProgress === 'function' ? onProgress : async () => {};
  const preview = await buildPlexFullLibraryReconciliationPreview({
    config,
    sectionIds,
    scopeContext,
    limit,
    includeSourceItem: true
  });
  const plan = buildPlexReconciliationSyncPlan(preview);
  await reportProgress({
    total: Number(preview.summary?.scanned || 0),
    processed: Number(preview.summary?.scanned || 0),
    created: 0,
    updated: 0,
    conflictReview: plan.conflictReview.length,
    errorCount: 0
  });

  const importResult = plan.applyItems.length > 0
    ? await runPlexImport({
      req,
      config,
      sectionIds,
      scopeContext,
      itemsOverride: plan.applyItems,
      onProgress: async (progress) => reportProgress({
        ...progress,
        total: Number(preview.summary?.scanned || progress.total || 0),
        conflictReview: plan.conflictReview.length
      })
    })
    : {
      imported: 0,
      createdMediaIds: [],
      summary: { created: 0, updated: 0, skipped: 0, errors: [] }
    };

  const summary = buildPlexReconciliationSyncSummary({ preview, plan, importResult });
  await persistPlexReconciliationConflictReviews({
    jobId,
    entries: plan.conflictReview,
    scopeContext,
    createdBy: req?.user?.id || null
  });
  await reportProgress({
    total: summary.scanned,
    processed: summary.scanned,
    created: summary.autoApplied.created,
    updated: summary.autoApplied.updated,
    conflictReview: summary.conflictReviewCount,
    errorCount: summary.importSummary.errorCount
  });
  await logActivity(req, 'media.plex.reconciliation.sync_job', 'sync_jobs', jobId, {
    sectionIds: summary.sectionIds,
    scanned: summary.scanned,
    created: summary.autoApplied.created,
    updated: summary.autoApplied.updated,
    skippedAlreadyLinked: summary.autoApplied.skippedAlreadyLinked,
    conflictReviewCount: summary.conflictReviewCount,
    plexWriteback: false,
    importMutation: true,
    limited: summary.limited
  });
  return summary;
}

async function claimQueuedPlexWebhookImportHint({ jobId = null, ratingKey = null } = {}) {
  return plexWebhookWorkerStore.claimNext({
    workerId: plexWebhookWorkerId,
    leaseSeconds: 300,
    jobId,
    ratingKey
  });
}

function createPlexWebhookLifecycle(job) {
  const scope = {
    jobType: job.jobType,
    spaceId: Number(job.spaceId),
    libraryId: Number(job.libraryId),
    workerId: plexWebhookWorkerId
  };
  const renewLease = () => plexWebhookWorkerStore.renewLease({
    ...scope,
    jobId: job.id,
    leaseSeconds: 300
  });
  return Object.freeze({
    reportProgress: async (progress) => {
      const renewed = await renewLease();
      if (!renewed) throw new Error('Plex webhook worker lease was lost');
      const updated = await plexWebhookWorkerStore.reportProgress({ ...scope, jobId: job.id, progress });
      if (!updated) throw new Error('Plex webhook worker lease was lost');
      return updated;
    },
    settle: async ({ status, summary = {}, error = null } = {}) => {
      const settled = await plexWebhookWorkerStore.settle({
        ...scope,
        jobId: job.id,
        status,
        summary,
        error
      });
      if (!settled) throw new Error('Plex webhook worker lease was lost before settlement');
      return settled;
    }
  });
}

async function processPlexWebhookStateHint({
  job,
  lifecycle,
  action,
  ratingKey,
  target,
  config,
  auditReq
} = {}) {
  const isWatchRefresh = action === 'refresh_watched_state';
  const isRatingRefresh = action === 'refresh_rating';
  if (!isWatchRefresh && !isRatingRefresh) return null;

  const processingMode = isWatchRefresh
    ? 'single_rating_key_watch_state_refresh'
    : 'single_rating_key_rating_refresh';
  await lifecycle.reportProgress({
    total: 1,
    processed: 0,
    updated: 0,
    skipped: 0,
    errorCount: 0
  });

  let snapshot;
  let applySummary;
  if (isWatchRefresh) {
    snapshot = await fetchPlexWatchStateSnapshot(config, { ratingKeys: [ratingKey] });
    applySummary = await applyPlexWatchStateEntries({
      entries: snapshot.entries,
      scopeContext: target.scopeContext
    });
  } else {
    snapshot = await fetchPlexRatingSnapshot(config, { ratingKeys: [ratingKey] });
    applySummary = await applyPlexRatingEntries({
      entries: snapshot.entries,
      scopeContext: target.scopeContext
    });
  }

  const updated = isWatchRefresh
    ? Number(applySummary.mediaMetadataUpdated || 0) + Number(applySummary.seasonsCreated || 0) + Number(applySummary.seasonsUpdated || 0)
    : Number(applySummary.ratingsUpdated || 0);
  const skipped = Number(applySummary.skippedNoMatch || 0)
    + Number(applySummary.skippedNoRating || 0)
    + Number(applySummary.skippedNoSeason || 0)
    + Number(applySummary.skippedUnsupported || 0);
  const finalSummary = {
    processingMode,
    action,
    ratingKey,
    targetScope: {
      spaceId: target.scopeContext?.spaceId ?? null,
      libraryId: target.scopeContext?.libraryId ?? null
    },
    readbacks: Array.isArray(snapshot.readbacks) ? snapshot.readbacks.length : 0,
    readEntries: Number(applySummary.readEntries || 0),
    mediaMatched: Number(applySummary.mediaMatched || 0),
    updated,
    skipped,
    applySummary,
    autoProcessorTarget: target.source,
    targetUserId: target.targetUserId
  };
  await lifecycle.reportProgress({
    total: 1,
    processed: 1,
    updated,
    skipped,
    errorCount: 0
  });
  const updatedJob = await lifecycle.settle({
    status: 'succeeded',
    summary: finalSummary,
    error: null
  });
  await logActivity(auditReq, isWatchRefresh
    ? 'media.plex.webhook.watch_state.refresh'
    : 'media.plex.webhook.rating.refresh', 'sync_jobs', job.id, {
    ratingKey,
    readEntries: finalSummary.readEntries,
    mediaMatched: finalSummary.mediaMatched,
    updated,
    skipped
  });
  return {
    processed: true,
    ok: true,
    status: 'succeeded',
    ratingKey,
    job: updatedJob,
    result: finalSummary
  };
}

function buildPlexWebhookHintJobSummary(result = {}, extras = {}) {
  const summary = result.summary || {};
  return {
    processingMode: 'single_rating_key_import',
    ratingKey: extras.ratingKey || null,
    metadataReadbackPath: extras.ratingKey ? `/library/metadata/${encodeURIComponent(extras.ratingKey)}` : null,
    targetScope: {
      spaceId: extras.scopeContext?.spaceId ?? null,
      libraryId: extras.scopeContext?.libraryId ?? null
    },
    imported: result.imported || 0,
    created: summary.created || 0,
    updated: summary.updated || 0,
    skipped: summary.skipped || 0,
    errorCount: (summary.errors || []).length,
    tmdbPosterEnriched: result.tmdbPosterEnriched || 0,
    tmdbPosterLookupMisses: result.tmdbPosterLookupMisses || 0,
    variantsCreated: result.variantsCreated || 0,
    variantsUpdated: result.variantsUpdated || 0,
    seasonsCreated: result.seasonsCreated || 0,
    seasonsUpdated: result.seasonsUpdated || 0,
    valuationRefresh: extras.valuationRefresh || null,
    enrichmentErrors: summary.enrichmentErrors || [],
    enrichmentMisses: summary.enrichmentMisses || [],
    errorsSample: (summary.errors || []).slice(0, 50)
  };
}

function getPlexWebhookImportAutoProcessorRuntimeConfig() {
  const enabledRaw = String(process.env.PLEX_WEBHOOK_IMPORT_AUTO_PROCESSOR_ENABLED ?? 'true').trim().toLowerCase();
  const intervalSeconds = Math.max(5, Number(process.env.PLEX_WEBHOOK_IMPORT_AUTO_PROCESSOR_INTERVAL_SECONDS || 15));
  const batchSize = Math.max(1, Math.min(25, Number(process.env.PLEX_WEBHOOK_IMPORT_AUTO_PROCESSOR_BATCH_SIZE || 3)));
  return {
    enabled: !['0', 'false', 'off', 'no'].includes(enabledRaw),
    intervalSeconds,
    batchSize
  };
}

const plexWebhookImportAutoProcessorState = {
  enabled: false,
  intervalSeconds: 0,
  batchSize: 0,
  running: false,
  lastStartedAt: null,
  lastFinishedAt: null,
  lastProcessed: 0,
  lastSucceeded: 0,
  lastFailed: 0,
  lastError: null
};

async function resolvePlexWebhookImportHintTarget(job = {}, actorUser = null) {
  const jobScope = job.compatibilityScope && typeof job.compatibilityScope === 'object'
    ? job.compatibilityScope
    : (job.scope && typeof job.scope === 'object' ? job.scope : {});
  const scopedLibraryId = Number(jobScope.libraryId || 0);
  const scopedSpaceId = Number(jobScope.spaceId || 0);
  let targetUserId = Number(actorUser?.id || job.createdBy || job.created_by || 0);

  if (!targetUserId && Number.isFinite(scopedLibraryId) && scopedLibraryId > 0) {
    const owner = await pool.query(
      `SELECT COALESCE(lm.user_id, l.created_by) AS user_id, l.space_id
         FROM libraries l
         LEFT JOIN library_memberships lm
           ON lm.library_id = l.id
          AND lm.role IN ('owner', 'admin')
        WHERE l.id = $1
          AND l.archived_at IS NULL
        ORDER BY CASE lm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, lm.created_at ASC
        LIMIT 1`,
      [scopedLibraryId]
    );
    targetUserId = Number(owner.rows[0]?.user_id || 0);
  }

  if (!targetUserId) {
    const admin = await pool.query(
      `SELECT id
         FROM users
        WHERE role = 'admin'
        ORDER BY id ASC
        LIMIT 1`
    );
    targetUserId = Number(admin.rows[0]?.id || 0);
  }

  if (!targetUserId) {
    const error = new Error('No admin user is available to own Plex webhook import processing');
    error.status = 400;
    throw error;
  }

  const ensuredScope = Number.isFinite(scopedLibraryId) && scopedLibraryId > 0
    ? { spaceId: Number.isFinite(scopedSpaceId) && scopedSpaceId > 0 ? scopedSpaceId : null, libraryId: scopedLibraryId }
    : await ensureUserDefaultScope(targetUserId);
  if (!ensuredScope?.libraryId) {
    const error = new Error('Active library is required before Plex webhook import hint processing');
    error.status = 400;
    throw error;
  }

  return {
    user: actorUser || { id: targetUserId, role: 'admin', email: 'system@collectz.local', name: 'collectZ system' },
    scopeContext: {
      spaceId: ensuredScope.spaceId ?? null,
      libraryId: ensuredScope.libraryId
    },
    targetUserId,
    source: actorUser ? 'request_user' : ((job.createdBy || job.created_by) ? 'job_creator' : 'first_admin_default_scope')
  };
}

async function loadPlexWebhookImportConfig(scopeContext = {}) {
  return loadScopedIntegrationConfig(scopeContext.spaceId || null);
}

async function processPlexWebhookImportHintJob({ jobId = null, ratingKey = null, actorUser = null, auditReq = null, valuationMode = 'live' } = {}) {
  const job = await claimQueuedPlexWebhookImportHint({ jobId, ratingKey });
  if (!job) return { processed: false, reason: 'no_queued_job' };

  const lifecycle = createPlexWebhookLifecycle(job);
  const jobScope = job.compatibilityScope && typeof job.compatibilityScope === 'object'
    ? job.compatibilityScope
    : {};
  const normalizedRatingKey = String(jobScope.ratingKey || ratingKey || '').trim();
  const webhookAction = String(jobScope.action || '').trim();
  let target = null;
  let effectiveAuditReq = auditReq || {
    user: { id: null, role: 'system', email: 'system@collectz.local', name: 'collectZ system' },
    headers: {},
    ip: 'system',
    socket: null
  };

  if (!normalizedRatingKey) {
    const failed = await lifecycle.settle({
      status: 'failed',
      error: 'Queued Plex webhook import hint is missing a ratingKey'
    });
    return { processed: true, ok: false, status: 'failed', error: failed.error, job: failed };
  }

  try {
    target = await resolvePlexWebhookImportHintTarget(job, actorUser);
    effectiveAuditReq = auditReq || {
      user: target.user,
      headers: {},
      ip: 'system',
      socket: null
    };
    const config = await loadPlexWebhookImportConfig(target.scopeContext);
    if (!config.plexApiUrl || !config.plexApiKey) {
      const failed = await lifecycle.settle({
        status: 'failed',
        error: 'Plex API URL and key are required before webhook import hint processing'
      });
      return { processed: true, ok: false, status: 'failed', error: failed.error, job: failed };
    }
    const sectionId = String(
      jobScope.librarySectionId
      || (Array.isArray(config.plexLibrarySections) && config.plexLibrarySections.length === 1 ? config.plexLibrarySections[0] : '')
      || ''
    ).trim();
    const stateResult = await processPlexWebhookStateHint({
      job,
      lifecycle,
      action: webhookAction,
      ratingKey: normalizedRatingKey,
      target,
      config,
      auditReq: effectiveAuditReq
    });
    if (stateResult) return stateResult;

    const item = await fetchPlexMetadataItem(config, normalizedRatingKey, { sectionId });
    const itemSectionId = String(item.sectionId || sectionId || '').trim();
    const sectionIds = itemSectionId ? [itemSectionId] : [];
    await lifecycle.reportProgress({
      total: 1,
      processed: 0,
      created: 0,
      updated: 0,
      skipped: 0,
      errorCount: 0
    });
    const result = await runPlexImport({
      req: effectiveAuditReq,
      config,
      sectionIds,
      scopeContext: target.scopeContext,
      itemsOverride: [{ ...item, sectionId: itemSectionId }],
      onProgress: async (progress) => {
        await lifecycle.reportProgress(progress);
      }
    });
    const valuationRefresh = await queueImportedValuationRefresh({
      mediaIds: result.createdMediaIds,
      userId: target.targetUserId,
      scopeContext: target.scopeContext,
      mode: valuationMode,
      auditReq: effectiveAuditReq,
      importSource: 'plex_webhook'
    });
    const finalSummary = buildPlexWebhookHintJobSummary(result, {
      ratingKey: normalizedRatingKey,
      scopeContext: target.scopeContext,
      valuationRefresh
    });
    finalSummary.autoProcessorTarget = target.source;
    finalSummary.targetUserId = target.targetUserId;

    const importErrorCount = finalSummary.errorCount;
    const changedRows = finalSummary.created + finalSummary.updated;
    const status = importErrorCount > 0 && changedRows === 0 ? 'failed' : 'succeeded';
    await lifecycle.reportProgress({
      total: result.imported,
      processed: result.imported,
      created: finalSummary.created,
      updated: finalSummary.updated,
      skipped: finalSummary.skipped,
      errorCount: importErrorCount
    });
    const updatedJob = await lifecycle.settle({
      status,
      summary: finalSummary,
      error: status === 'failed' ? 'Plex webhook import hint processing did not import a title' : null
    });
    recordImportJobEvent('plex_webhook', status);
    recordPlexEnrichmentMetrics(result);
    await logActivity(effectiveAuditReq, status === 'succeeded' ? 'media.import.plex_webhook_hint' : 'media.import.plex_webhook_hint.failed', 'sync_jobs', job.id, {
      ratingKey: normalizedRatingKey,
      imported: finalSummary.imported,
      created: finalSummary.created,
      updated: finalSummary.updated,
      skipped: finalSummary.skipped,
      errorCount: finalSummary.errorCount,
      valuationRefresh,
      autoProcessorTarget: target?.source || 'unresolved_scope'
    });
    return { processed: true, ok: status === 'succeeded', status, ratingKey: normalizedRatingKey, job: updatedJob, result: finalSummary };
  } catch (error) {
    const processingLabel = webhookAction === 'refresh_watched_state'
      ? 'Plex webhook watched-state refresh failed'
      : (webhookAction === 'refresh_rating' ? 'Plex webhook rating refresh failed' : 'Plex webhook import hint processing failed');
    logError(processingLabel, error);
    recordImportJobEvent('plex_webhook', 'failed');
    const failed = await lifecycle.settle({
      status: 'failed',
      error: error.message || processingLabel
    });
    await logActivity(effectiveAuditReq, webhookAction === 'refresh_watched_state'
      ? 'media.plex.webhook.watch_state.refresh.failed'
      : (webhookAction === 'refresh_rating' ? 'media.plex.webhook.rating.refresh.failed' : 'media.import.plex_webhook_hint.failed'), 'sync_jobs', job.id, {
      ratingKey: normalizedRatingKey,
      detail: error.message || processingLabel,
      autoProcessorTarget: target?.source || 'unresolved_scope'
    });
    return {
      processed: true,
      ok: false,
      status: 'failed',
      ratingKey: normalizedRatingKey,
      error: error.message || processingLabel,
      job: failed
    };
  }
}

function getPlexReconciliationSyncRuntimeConfig() {
  const enabledRaw = String(process.env.PLEX_RECONCILIATION_SYNC_ENABLED ?? 'false').trim().toLowerCase();
  const intervalMinutes = Math.max(60, Number(process.env.PLEX_RECONCILIATION_SYNC_INTERVAL_MINUTES || 360));
  const limit = parsePlexReconciliationLimit(process.env.PLEX_RECONCILIATION_SYNC_LIMIT);
  return {
    enabled: ['1', 'true', 'on', 'yes'].includes(enabledRaw),
    intervalMinutes,
    limit,
    source: 'env'
  };
}

function hasPlexReconciliationSyncEnvOverride() {
  return process.env.PLEX_RECONCILIATION_SYNC_ENABLED !== undefined
    || process.env.PLEX_RECONCILIATION_SYNC_INTERVAL_MINUTES !== undefined
    || process.env.PLEX_RECONCILIATION_SYNC_LIMIT !== undefined;
}

async function getEffectivePlexReconciliationSyncRuntimeConfig() {
  if (hasPlexReconciliationSyncEnvOverride()) return getPlexReconciliationSyncRuntimeConfig();
  try {
    const result = await pool.query(
      `SELECT COUNT(*)::int AS enabled_count,
              MIN(COALESCE(plex_reconciliation_sync_interval_minutes, 360))::int AS interval_minutes,
              MIN(plex_reconciliation_sync_limit)::int AS reconciliation_limit
         FROM app_integrations
        WHERE space_id IS NOT NULL
          AND plex_reconciliation_sync_enabled = TRUE
          AND COALESCE(plex_api_url, '') <> ''
          AND plex_api_key_encrypted IS NOT NULL`
    );
    const row = result.rows[0] || {};
    return normalizePlexReconciliationSyncSettings({
      enabled: Number(row.enabled_count || 0) > 0,
      intervalMinutes: row.interval_minutes,
      limit: row.reconciliation_limit,
      source: 'workspace'
    });
  } catch (error) {
    logError('Load Plex reconciliation sync settings', error);
    return getPlexReconciliationSyncRuntimeConfig();
  }
}

const plexReconciliationSyncState = {
  enabled: false,
  intervalMinutes: 0,
  limit: null,
  running: false,
  lastStartedAt: null,
  lastFinishedAt: null,
  lastTargetCount: 0,
  lastJobsQueued: 0,
  lastJobsReused: 0,
  lastJobsSucceeded: 0,
  lastJobsFailed: 0,
  lastScanned: 0,
  lastCreated: 0,
  lastUpdated: 0,
  lastConflictReviewCount: 0,
  lastError: null
};

async function findFirstAdminUser() {
  const result = await pool.query(
    `SELECT id, role, email, name
       FROM users
      WHERE role = 'admin'
      ORDER BY id ASC
      LIMIT 1`
  );
  return result.rows[0] || null;
}

async function findSpaceAutomationUser(spaceId) {
  const result = await pool.query(
    `SELECT u.id, u.role, u.email, u.name
       FROM users u
       JOIN space_memberships sm ON sm.user_id = u.id
      WHERE sm.space_id = $1
        AND sm.role IN ('owner', 'admin')
      ORDER BY CASE sm.role WHEN 'owner' THEN 0 ELSE 1 END, u.id ASC
      LIMIT 1`,
    [spaceId]
  );
  if (result.rows[0]) return result.rows[0];
  const fallback = await pool.query(
    `SELECT u.id, u.role, u.email, u.name
       FROM users u
       JOIN spaces s ON s.created_by = u.id
      WHERE s.id = $1
      LIMIT 1`,
    [spaceId]
  );
  return fallback.rows[0] || null;
}

async function findFirstLibraryForSpace(spaceId) {
  const result = await pool.query(
    `SELECT id
       FROM libraries
      WHERE space_id = $1
      ORDER BY id ASC
      LIMIT 1`,
    [spaceId]
  );
  return Number(result.rows[0]?.id || 0) || null;
}

async function collectPlexReconciliationSyncTargets({ enabledOnly = false } = {}) {
  const targets = [];
  const firstAdmin = await findFirstAdminUser();

  const scoped = await pool.query(
    `SELECT DISTINCT space_id
       FROM app_integrations
      WHERE space_id IS NOT NULL
        AND plex_api_url IS NOT NULL
        AND plex_api_key_encrypted IS NOT NULL
        ${enabledOnly ? 'AND plex_reconciliation_sync_enabled = TRUE' : ''}
      ORDER BY space_id ASC`
  );
  for (const row of scoped.rows) {
    const spaceId = Number(row.space_id || 0) || null;
    if (!spaceId) continue;
    const libraryId = await findFirstLibraryForSpace(spaceId);
    if (!libraryId) continue;
    const user = await findSpaceAutomationUser(spaceId) || firstAdmin;
    if (!user) continue;
    const config = await loadPlexWebhookImportConfig({ spaceId, libraryId });
    if (!config.plexApiUrl || !config.plexApiKey) continue;
    targets.push({
      user,
      config,
      scopeContext: { spaceId, libraryId },
      source: 'workspace_integration'
    });
  }

  return targets;
}

function plexReconciliationProgress() {
  return {
    total: 0,
    processed: 0,
    created: 0,
    updated: 0,
    conflictReview: 0,
    errorCount: 0
  };
}

function buildPlexReconciliationIdempotencyKey({
  spaceId,
  libraryId,
  reason = 'manual',
  intervalMinutes = 360,
  now = Date.now()
} = {}) {
  if (reason !== 'scheduled') return `plex-reconciliation:request:${crypto.randomUUID()}`;
  const cadenceMs = Math.max(60, Number(intervalMinutes || 360)) * 60 * 1000;
  const cadenceBucket = Math.floor(Number(now) / cadenceMs);
  return `plex-reconciliation:scheduled:${spaceId}:${libraryId}:${cadenceBucket}`;
}

async function enqueuePlexReconciliationDurableJob({
  userId,
  scopeContext,
  sectionIds = [],
  limit = null,
  reason = 'manual',
  intervalMinutes = 360
}) {
  const requestedSections = [...new Set((sectionIds || []).map(String).filter(Boolean))];
  return durableRequestStore.enqueue({
    jobType: 'plex_reconciliation_sync',
    provider: 'plex',
    actorId: userId,
    createdBy: userId,
    spaceId: scopeContext?.spaceId,
    libraryId: scopeContext?.libraryId,
    maxAttempts: 3,
    idempotencyKey: buildPlexReconciliationIdempotencyKey({
      spaceId: scopeContext?.spaceId,
      libraryId: scopeContext?.libraryId,
      reason,
      intervalMinutes
    }),
    targetRef: {
      sectionIds: requestedSections,
      processingMode: 'full_library_reconciliation_sync',
      readOnly: false,
      plexWriteback: false,
      importMutation: true,
      automation: reason !== 'manual',
      reason,
      limit: parsePlexReconciliationLimit(limit)
    },
    progress: plexReconciliationProgress()
  });
}

async function loadPlexReconciliationJobActor(job) {
  if (job.createdBy) {
    const result = await pool.query(
      `SELECT id, role, email, name
         FROM users
        WHERE id = $1
        LIMIT 1`,
      [job.createdBy]
    );
    if (result.rows[0]) return result.rows[0];
  }
  return (await findSpaceAutomationUser(job.spaceId)) || findFirstAdminUser();
}

async function executePlexReconciliationDurableJob(job, context) {
  const scopeContext = { spaceId: job.spaceId, libraryId: job.libraryId };
  const actor = await loadPlexReconciliationJobActor(job);
  if (!actor) {
    const error = new Error('Plex reconciliation has no workspace automation actor');
    error.code = 'PLEX_RECONCILIATION_CONFIGURATION_INVALID';
    throw error;
  }
  const config = await loadPlexWebhookImportConfig(scopeContext);
  if (!config.plexApiUrl || !config.plexApiKey) {
    const error = new Error('Plex reconciliation configuration is incomplete');
    error.code = 'PLEX_RECONCILIATION_CONFIGURATION_INVALID';
    throw error;
  }
  const target = job.targetRef || {};
  const sectionIds = Array.isArray(target.sectionIds) && target.sectionIds.length > 0
    ? target.sectionIds.map(String).filter(Boolean)
    : (config.plexLibrarySections || []).map(String).filter(Boolean);
  const auditReq = { user: actor, headers: {}, ip: 'system', socket: null };
  try {
    const summary = await performPlexReconciliationSync({
      jobId: job.id,
      req: auditReq,
      config,
      sectionIds,
      scopeContext,
      limit: parsePlexReconciliationLimit(target.limit),
      onProgress: context.reportProgress
    });
    return { summary };
  } catch (error) {
    await logActivity(auditReq, 'media.plex.reconciliation.sync_job.failed', 'sync_jobs', job.id, {
      sectionIds,
      detail: error.message || 'Plex reconciliation sync job failed'
    });
    throw error;
  }
}

function startPlexReconciliationDurableWorker() {
  if (plexReconciliationDurableWorker) return plexReconciliationDurableWorker;
  plexReconciliationDurableWorker = createDurableJobWorker({
    store: durableWorkerStore,
    workerId: `plex-reconciliation:${process.pid}:${crypto.randomUUID()}`,
    jobTypes: ['plex_reconciliation_sync'],
    leaseSeconds: 300,
    pollIntervalMs: 1000,
    classifyError: (error) => (
      error?.code === 'PLEX_RECONCILIATION_CONFIGURATION_INVALID' ? 'failed' : 'retry'
    ),
    execute: executePlexReconciliationDurableJob
  });
  plexReconciliationDurableWorker.start({ initialDelayMs: 250 });
  return plexReconciliationDurableWorker;
}

async function runPlexReconciliationSyncSchedulerOnce({ reason = 'manual', limit = null } = {}) {
  const runtimeConfig = await getEffectivePlexReconciliationSyncRuntimeConfig();
  const effectiveLimit = parsePlexReconciliationLimit(limit) || runtimeConfig.limit || null;
  const targets = await collectPlexReconciliationSyncTargets({
    enabledOnly: reason === 'scheduled' && !hasPlexReconciliationSyncEnvOverride()
  });
  const summary = {
    reason,
    enabled: runtimeConfig.enabled,
    limit: effectiveLimit,
    targetCount: targets.length,
    jobsQueued: 0,
    jobsReused: 0,
    jobsSucceeded: 0,
    jobsFailed: 0,
    scanned: 0,
    created: 0,
    updated: 0,
    conflictReviewCount: 0,
    errorsSample: []
  };

  for (const target of targets) {
    const sectionIds = Array.isArray(target.config.plexLibrarySections) ? target.config.plexLibrarySections : [];
    const job = await enqueuePlexReconciliationDurableJob({
      userId: target.user.id,
      scopeContext: target.scopeContext,
      sectionIds,
      limit: effectiveLimit,
      reason,
      intervalMinutes: runtimeConfig.intervalMinutes
    });
    if (job.created) summary.jobsQueued += 1;
    else summary.jobsReused += 1;
  }

  if (summary.jobsQueued > 0 || reason !== 'scheduled') {
    await logActivity({
      user: { id: null, role: 'system', email: 'system@collectz.local', name: 'collectZ system' },
      headers: {},
      ip: 'system',
      socket: null
    }, 'media.plex.reconciliation.sync_scheduler', 'sync_jobs', null, {
      reason,
      targetCount: summary.targetCount,
      jobsQueued: summary.jobsQueued,
      jobsReused: summary.jobsReused,
      jobsSucceeded: summary.jobsSucceeded,
      jobsFailed: summary.jobsFailed,
      scanned: summary.scanned,
      created: summary.created,
      updated: summary.updated,
      conflictReviewCount: summary.conflictReviewCount,
      limit: summary.limit
    });
  }

  return summary;
}

async function startPlexReconciliationSyncScheduler() {
  const runtimeConfig = await getEffectivePlexReconciliationSyncRuntimeConfig();
  Object.assign(plexReconciliationSyncState, {
    enabled: runtimeConfig.enabled,
    intervalMinutes: runtimeConfig.intervalMinutes,
    limit: runtimeConfig.limit
  });
  if (!runtimeConfig.enabled) return null;

  const runSweep = async () => {
    if (plexReconciliationSyncState.running) return;
    plexReconciliationSyncState.running = true;
    plexReconciliationSyncState.lastStartedAt = new Date().toISOString();
    plexReconciliationSyncState.lastError = null;
    try {
      const summary = await runPlexReconciliationSyncSchedulerOnce({
        reason: 'scheduled',
        limit: runtimeConfig.limit
      });
      plexReconciliationSyncState.lastTargetCount = summary.targetCount;
      plexReconciliationSyncState.lastJobsQueued = summary.jobsQueued;
      plexReconciliationSyncState.lastJobsReused = summary.jobsReused;
      plexReconciliationSyncState.lastJobsSucceeded = summary.jobsSucceeded;
      plexReconciliationSyncState.lastJobsFailed = summary.jobsFailed;
      plexReconciliationSyncState.lastScanned = summary.scanned;
      plexReconciliationSyncState.lastCreated = summary.created;
      plexReconciliationSyncState.lastUpdated = summary.updated;
      plexReconciliationSyncState.lastConflictReviewCount = summary.conflictReviewCount;
      if (summary.errorsSample.length > 0) {
        plexReconciliationSyncState.lastError = summary.errorsSample[0].error;
      }
    } catch (error) {
      plexReconciliationSyncState.lastError = error.message || 'Plex reconciliation sync scheduler failed';
      logError('Plex reconciliation sync scheduler failed', error);
    } finally {
      plexReconciliationSyncState.running = false;
      plexReconciliationSyncState.lastFinishedAt = new Date().toISOString();
    }
  };

  const timer = setInterval(runSweep, runtimeConfig.intervalMinutes * 60 * 1000);
  timer.unref();
  setTimeout(runSweep, Math.min(5000, runtimeConfig.intervalMinutes * 60 * 1000)).unref();
  return timer;
}

async function runPlexWebhookImportHintAutoProcessorOnce({ reason = 'manual', batchSize = null } = {}) {
  const runtimeConfig = getPlexWebhookImportAutoProcessorRuntimeConfig();
  const limit = Math.max(1, Math.min(25, Number(batchSize || runtimeConfig.batchSize || 1)));
  const summary = {
    reason,
    enabled: runtimeConfig.enabled,
    batchSize: limit,
    processed: 0,
    succeeded: 0,
    failed: 0,
    recovered: 0,
    empty: false,
    errorsSample: []
  };
  const recovered = await plexWebhookWorkerStore.recoverExpiredLeases({
    workerId: `${plexWebhookWorkerId}:recovery`,
    limit: Math.max(limit, 25)
  });
  summary.recovered = recovered.length;
  for (let index = 0; index < limit; index += 1) {
    const result = await processPlexWebhookImportHintJob({ valuationMode: 'live' });
    if (!result.processed) {
      summary.empty = summary.processed === 0;
      break;
    }
    summary.processed += 1;
    if (result.ok) summary.succeeded += 1;
    else {
      summary.failed += 1;
      if (summary.errorsSample.length < 10) {
        summary.errorsSample.push({
          jobId: result.job?.id || null,
          ratingKey: result.ratingKey || null,
          error: result.error || result.job?.error || 'processing_failed'
        });
      }
    }
  }
  if (summary.processed > 0 || reason !== 'scheduled') {
    await logActivity({
      user: { id: null, role: 'system', email: 'system@collectz.local', name: 'collectZ system' },
      headers: {},
      ip: 'system',
      socket: null
    }, 'media.import.plex_webhook_hint.auto_run', 'sync_jobs', null, summary);
  }
  return summary;
}

function startPlexWebhookImportHintAutoProcessor() {
  const runtimeConfig = getPlexWebhookImportAutoProcessorRuntimeConfig();
  Object.assign(plexWebhookImportAutoProcessorState, {
    enabled: runtimeConfig.enabled,
    intervalSeconds: runtimeConfig.intervalSeconds,
    batchSize: runtimeConfig.batchSize
  });
  if (!runtimeConfig.enabled) return null;

  const runSweep = async () => {
    if (plexWebhookImportAutoProcessorState.running) return;
    plexWebhookImportAutoProcessorState.running = true;
    plexWebhookImportAutoProcessorState.lastStartedAt = new Date().toISOString();
    plexWebhookImportAutoProcessorState.lastError = null;
    try {
      const summary = await runPlexWebhookImportHintAutoProcessorOnce({
        reason: 'scheduled',
        batchSize: runtimeConfig.batchSize
      });
      plexWebhookImportAutoProcessorState.lastProcessed = summary.processed;
      plexWebhookImportAutoProcessorState.lastSucceeded = summary.succeeded;
      plexWebhookImportAutoProcessorState.lastFailed = summary.failed;
    } catch (error) {
      plexWebhookImportAutoProcessorState.lastError = error.message || 'Plex webhook import auto-processor failed';
      logError('Plex webhook import auto-processor failed', error);
    } finally {
      plexWebhookImportAutoProcessorState.running = false;
      plexWebhookImportAutoProcessorState.lastFinishedAt = new Date().toISOString();
    }
  };

  const timer = setInterval(runSweep, runtimeConfig.intervalSeconds * 1000);
  timer.unref();
  setTimeout(runSweep, Math.min(5000, runtimeConfig.intervalSeconds * 1000)).unref();
  return timer;
}

async function runMetronImport({ req, config, scopeContext = null, onProgress = null }) {
  const summary = { created: 0, updated: 0, skipped: 0, skipped_existing: 0, errors: [] };
  const createdMediaIds = [];
  const detailCache = new Map();
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const fetchDetailWithRetry = async (providerIssueId) => {
    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await fetchMetronIssueDetails(config, providerIssueId);
      } catch (error) {
        lastError = error;
        if (attempt < 2) {
          await sleep(300 * (attempt + 1));
        }
      }
    }
    throw lastError || new Error('Metron detail lookup failed');
  };
  const updateProgress = async (progress) => {
    if (typeof onProgress !== 'function') return;
    await onProgress(progress);
  };

  const spaceId = Number(scopeContext?.spaceId || 0);
  const libraryId = Number(scopeContext?.libraryId || 0) || null;
  if (!Number.isInteger(spaceId) || spaceId <= 0) {
    const error = new Error('Metron import requires an explicit workspace');
    error.code = 'workspace_scope_required';
    error.status = 400;
    throw error;
  }
  const identitySession = await metronImportIdentity.open({
    spaceId,
    actorId: req.user.id,
    libraryId,
    endpointUrl: config.comicsApiUrl
  });

  const { issues, endpoint } = await fetchMetronCollectionIssues(config, { limit: 2500 });
  const incomingProviderIssueIds = [...new Set(
    issues
      .map((issue) => String(issue?.type_details?.provider_issue_id || issue?.id || '').trim())
      .filter(Boolean)
  )];
  const authoritativeIssueIds = await identitySession.knownIssueIds(incomingProviderIssueIds);
  const pendingIssues = issues;

  await updateProgress({
    total: pendingIssues.length,
    processed: 0,
    created: 0,
    updated: 0,
    skipped: summary.skipped_existing,
    errorCount: 0
  });

  for (let idx = 0; idx < pendingIssues.length; idx += 1) {
    const issue = pendingIssues[idx];
    if (!issue?.title) {
      summary.skipped += 1;
      continue;
    }
    try {
      let mergedIssue = issue;
      const providerIssueId = String(issue?.type_details?.provider_issue_id || issue?.id || '').trim();
      if (!providerIssueId) {
        const error = new Error('Metron issue is missing its provider identity');
        error.code = 'INVALID_EXTERNAL_IDENTITY';
        throw error;
      }
      const normalizedProviderIssueId = identitySession.normalizeIssueId(providerIssueId);
      const authoritativeExisting = authoritativeIssueIds.has(normalizedProviderIssueId);
      if (!detailCache.has(providerIssueId)) {
        try {
          const detailed = await fetchDetailWithRetry(providerIssueId);
          detailCache.set(providerIssueId, detailed);
        } catch (_detailError) {
          detailCache.set(providerIssueId, null);
        }
      }
      const detailed = detailCache.get(providerIssueId);
      if (detailed) {
        mergedIssue = {
          ...issue,
          ...detailed,
          type_details: {
            ...(issue.type_details || {}),
            ...(detailed.type_details || {}),
            provider_issue_id: providerIssueId
          },
          tmdb_url: detailed.external_url || issue.external_url || null,
          poster_path: detailed.poster_path || issue.poster_path || null,
          overview: detailed.overview || issue.overview || null,
          upc: detailed.upc || issue.upc || null
        };
      }

      const prepared = {
        title: mergedIssue.title,
        media_type: 'comic_book',
        year: mergedIssue.year || null,
        release_date: mergedIssue.release_date || null,
        format: 'Digital',
        overview: mergedIssue.overview || null,
        tmdb_url: mergedIssue.external_url || null,
        poster_path: mergedIssue.poster_path || null,
        upc: mergedIssue.upc || null,
        type_details: {
          ...(mergedIssue.type_details || {}),
          provider_issue_id: providerIssueId || null
        },
        library_id: scopeContext?.libraryId || null,
        space_id: scopeContext?.spaceId || null
      };
      const reconciled = await identitySession.reconcileIssue({
        providerIssueId,
        item: prepared,
        sourceUrl: mergedIssue.external_url || null
      }, async ({ client, preferredMediaId, matchedBy }) => {
          return upsertImportedMedia({
            userId: req.user.id,
            item: prepared,
            importSource: 'metron',
            scopeContext,
            client,
            authoritativeProviderMode: true,
            preferredMediaId,
            preferredMatchedBy: matchedBy
          });
      });
      const result = reconciled.value;
      if (authoritativeExisting) {
        summary.skipped_existing += 1;
      } else if (result.type === 'created') {
        summary.created += 1;
        if (result.mediaId) createdMediaIds.push(result.mediaId);
      }
      else if (result.type === 'updated') summary.updated += 1;
      else summary.skipped += 1;
    } catch (error) {
      summary.errors.push({ title: issue.title, detail: error.message || 'Metron import failed' });
    }

    const processed = idx + 1;
    if (processed === pendingIssues.length || processed % CSV_JOB_PROGRESS_BATCH_SIZE === 0) {
      await updateProgress({
        total: pendingIssues.length,
        processed,
        created: summary.created,
        updated: summary.updated,
        skipped: summary.skipped + summary.skipped_existing,
        errorCount: summary.errors.length
      });
    }
  }

  return {
    imported: pendingIssues.length,
    totalAvailable: issues.length,
    createdMediaIds,
    summary,
    collectionEndpoint: endpoint
  };
}

async function maybePushComicToMetron({ req, mediaRow }) {
  if (!mediaRow || mediaRow.media_type !== 'comic_book') return;
  const scopeContext = resolveScopeContext(req);
  const config = await loadScopedIntegrationConfig(mediaRow.space_id || scopeContext?.spaceId || null);
  if (String(config.comicsProvider || '').toLowerCase() !== 'metron') return;
  if (!config.comicsApiKey || !config.comicsApiUrl) return;

  const details = mediaRow.type_details && typeof mediaRow.type_details === 'object'
    ? mediaRow.type_details
    : {};
  let issueId = details.provider_issue_id || null;
  if (!issueId) {
    try {
      const matches = await searchComicsByTitle(String(mediaRow.title || '').trim(), config, 6);
      const best = pickBestProviderMatch(matches, mediaRow.title, mediaRow.year);
      issueId = best?.id || null;
    } catch (_error) {
      issueId = null;
    }
  }
  if (!issueId) return;

  try {
    await pushMetronCollectionIssue(config, issueId);
    await logActivity(req, 'media.metron.push.success', 'media', mediaRow.id, {
      issueId: String(issueId),
      title: mediaRow.title
    });
  } catch (error) {
    await logActivity(req, 'media.metron.push.failed', 'media', mediaRow.id, {
      issueId: String(issueId),
      title: mediaRow.title,
      detail: error.message || 'Metron push failed'
    });
  }
}

async function runGenericCsvImport({
  rows,
  userId,
  scopeContext,
  onProgress = null,
  importSource = 'csv_generic',
  reviewContext = null,
  enrichmentMode = 'live',
  authoritativeIdentitySession = null
}) {
  const summary = {
    created: 0,
    updated: 0,
    skipped_invalid: 0,
    skipped_collection: 0,
    diagnosticsFlagged: 0,
    normalizationReviewCandidates: 0,
    normalizationReviewRows: 0,
    collectionsDetected: 0,
    collectionsCreated: 0,
    collectionItemsSeeded: 0,
    errors: [],
    matchModes: buildImportMatchCounters(),
    enrichment: buildImportEnrichmentCounters(),
    auditOutcomes: buildImportAuditOutcomeCounters()
  };
  const auditRows = [];
  const createdMediaIds = [];
  const config = await loadScopedIntegrationConfig(scopeContext?.spaceId || null);
  const caches = { tmdbCache: new Map(), providerCache: new Map() };
  const updateProgress = async (progress) => {
    if (typeof onProgress !== 'function') return;
    await onProgress(progress);
  };

  await updateProgress({
    total: rows.length,
    processed: 0,
    created: 0,
    updated: 0,
    skipped: 0,
    errorCount: 0
  });

  for (let idx = 0; idx < rows.length; idx += 1) {
    const row = rows[idx];
    const rowTypeDetails = row?.type_details || {};
    const sourceProviderItemId = String(
      rowTypeDetails.provider_item_id || rowTypeDetails.calibre_entry_id || ''
    ).trim();
    const sourceReviewReasons = Array.isArray(row?.import_review_reasons)
      ? row.import_review_reasons.map((reason) => String(reason || '').trim()).filter(Boolean)
      : [];
    const value = (name) => getRowValue(row, name);
    const mappedMediaType = normalizeMediaType(
      value('media_type') || value('media type') || value('type') || value('item type') || 'movie',
      'movie'
    );
    const mapped = {
      title: value('title'),
      media_type: mappedMediaType,
      original_title: value('original_title') || '',
      release_date: parseDateOnly(value('release_date')),
      year: parseYear(value('year') || value('release_date')),
      owned_formats: parseOwnedFormatsInput(
        mappedMediaType,
        value('owned_formats') || value('owned formats'),
        value('format')
      ),
      format: normalizeMediaFormat(value('format')),
      genre: value('genre'),
      director: value('director'),
      cast: value('cast') || value('actors') || value('actor'),
      rating: value('rating') ? Number(value('rating')) : null,
      user_rating: value('user_rating') ? Number(value('user_rating')) : null,
      tmdb_url: value('tmdb_url')
        || (['movie', 'tv_series', 'tv_episode'].includes(mappedMediaType) ? value('external_url') : null)
        || null,
      poster_path: value('poster_path') || value('image_url') || null,
      overview: value('overview') || value('summary') || value('description') || null,
      runtime: value('runtime') ? Number(value('runtime')) : null,
      upc: value('upc'),
      signed_by: value('signed_by') || value('signed by'),
      signed_role: normalizeSignedRole(value('signed_role') || value('signed role')),
      signed_on: parseDateOnly(value('signed_on') || value('signed on')),
      signed_at: value('signed_at') || value('signed at'),
      location: value('location'),
      notes: value('notes'),
      bookorbit_series_memberships: Array.isArray(row?.bookorbit_series_memberships)
        ? row.bookorbit_series_memberships
        : undefined,
      bookorbit_edition: row?.bookorbit_edition && typeof row.bookorbit_edition === 'object'
        ? row.bookorbit_edition
        : undefined,
      bookorbit_edition_relationship: row?.bookorbit_edition_relationship
        && typeof row.bookorbit_edition_relationship === 'object'
        ? row.bookorbit_edition_relationship
        : undefined,
      type_details: {
        author: value('author') || rowTypeDetails.author || null,
        isbn: value('isbn') || value('isbn13') || rowTypeDetails.isbn || null,
        publisher: value('publisher') || rowTypeDetails.publisher || null,
        edition: value('edition') || rowTypeDetails.edition || null,
        series: value('series') || rowTypeDetails.series || null,
        series_index: value('series_index') || value('series index') || rowTypeDetails.series_index || null,
        issue_number: value('issue_number') || value('issue number') || rowTypeDetails.issue_number || null,
        volume: value('volume') || rowTypeDetails.volume || null,
        writer: value('writer') || rowTypeDetails.writer || null,
        artist: value('artist') || rowTypeDetails.artist || null,
        inker: value('inker') || rowTypeDetails.inker || null,
        colorist: value('colorist') || rowTypeDetails.colorist || null,
        cover_date: value('cover_date') || value('cover date') || rowTypeDetails.cover_date || null,
        album: value('album') || rowTypeDetails.album || null,
        track_count: value('track_count') || rowTypeDetails.track_count || null,
        platform: value('platform') || rowTypeDetails.platform || null,
        developer: value('developer') || rowTypeDetails.developer || null,
        region: value('region') || rowTypeDetails.region || null,
        provider_issue_id: value('provider_issue_id') || rowTypeDetails.provider_issue_id || null,
        provider_name: value('provider_name') || rowTypeDetails.provider_name || null,
        provider_item_id: value('provider_item_id') || rowTypeDetails.provider_item_id || rowTypeDetails.calibre_entry_id || null,
        provider_external_url: value('provider_external_url') || rowTypeDetails.provider_external_url || rowTypeDetails.calibre_external_url || value('external_url') || null,
        provider_download_url: value('provider_download_url') || rowTypeDetails.provider_download_url || rowTypeDetails.calibre_download_url || null,
        provider_series_url: value('provider_series_url') || rowTypeDetails.provider_series_url || null,
        kavita_library_id: value('kavita_library_id') || rowTypeDetails.kavita_library_id || null,
        kavita_library_name: value('kavita_library_name') || rowTypeDetails.kavita_library_name || null,
        kavita_library_type: value('kavita_library_type') || rowTypeDetails.kavita_library_type || null,
        kavita_series_id: value('kavita_series_id') || rowTypeDetails.kavita_series_id || null,
        kavita_series_name: value('kavita_series_name') || rowTypeDetails.kavita_series_name || null,
        kavita_localized_name: value('kavita_localized_name') || rowTypeDetails.kavita_localized_name || null,
        kavita_original_name: value('kavita_original_name') || rowTypeDetails.kavita_original_name || null,
        kavita_sort_name: value('kavita_sort_name') || rowTypeDetails.kavita_sort_name || null,
        kavita_title_parse_status: value('kavita_title_parse_status') || rowTypeDetails.kavita_title_parse_status || null,
        kavita_issue_title: value('kavita_issue_title') || rowTypeDetails.kavita_issue_title || null,
        kavita_format: value('kavita_format') || rowTypeDetails.kavita_format || null,
        kavita_pages: value('kavita_pages') || rowTypeDetails.kavita_pages || null,
        kavita_cover_image: value('kavita_cover_image') || rowTypeDetails.kavita_cover_image || null,
        kavita_cover_url: value('kavita_cover_url') || rowTypeDetails.kavita_cover_url || null,
        kavita_cover_proxy_url: value('kavita_cover_proxy_url') || rowTypeDetails.kavita_cover_proxy_url || null,
        kavita_cover_source: value('kavita_cover_source') || rowTypeDetails.kavita_cover_source || null,
        kavita_cover_status: value('kavita_cover_status') || rowTypeDetails.kavita_cover_status || null,
        kavita_series_url: value('kavita_series_url') || rowTypeDetails.kavita_series_url || null,
        kavita_launch_url: value('kavita_launch_url') || rowTypeDetails.kavita_launch_url || null,
        kavita_launch_label: value('kavita_launch_label') || rowTypeDetails.kavita_launch_label || null,
        kavita_launch_target: value('kavita_launch_target') || rowTypeDetails.kavita_launch_target || null,
        kavita_volume_detail_status: value('kavita_volume_detail_status') || rowTypeDetails.kavita_volume_detail_status || null,
        kavita_volume_count: value('kavita_volume_count') || rowTypeDetails.kavita_volume_count || null,
        kavita_chapter_count: value('kavita_chapter_count') || rowTypeDetails.kavita_chapter_count || null,
        kavita_volume_numbers: value('kavita_volume_numbers') || rowTypeDetails.kavita_volume_numbers || null,
        kavita_first_volume_number: value('kavita_first_volume_number') || rowTypeDetails.kavita_first_volume_number || null,
        kavita_first_chapter_id: value('kavita_first_chapter_id') || rowTypeDetails.kavita_first_chapter_id || null,
        kavita_first_chapter_number: value('kavita_first_chapter_number') || rowTypeDetails.kavita_first_chapter_number || null,
        kavita_first_chapter_title: value('kavita_first_chapter_title') || rowTypeDetails.kavita_first_chapter_title || null,
        kavita_first_chapter_release_date: value('kavita_first_chapter_release_date') || rowTypeDetails.kavita_first_chapter_release_date || null,
        kavita_first_chapter_pages: value('kavita_first_chapter_pages') || rowTypeDetails.kavita_first_chapter_pages || null,
        kavita_chapter_titles: value('kavita_chapter_titles') || rowTypeDetails.kavita_chapter_titles || null,
        kavita_chapter_pages_total: value('kavita_chapter_pages_total') || rowTypeDetails.kavita_chapter_pages_total || null,
        kavita_chapter_fanout: value('kavita_chapter_fanout') || rowTypeDetails.kavita_chapter_fanout || null,
        kavita_chapter_id: value('kavita_chapter_id') || rowTypeDetails.kavita_chapter_id || null,
        kavita_volume_id: value('kavita_volume_id') || rowTypeDetails.kavita_volume_id || null,
        kavita_chapter_number: value('kavita_chapter_number') || rowTypeDetails.kavita_chapter_number || null,
        kavita_chapter_title: value('kavita_chapter_title') || rowTypeDetails.kavita_chapter_title || null,
        kavita_chapter_sort_order: value('kavita_chapter_sort_order') || rowTypeDetails.kavita_chapter_sort_order || null,
        kavita_chapter_release_date: value('kavita_chapter_release_date') || rowTypeDetails.kavita_chapter_release_date || null,
        kavita_chapter_pages: value('kavita_chapter_pages') || rowTypeDetails.kavita_chapter_pages || null,
        kavita_chapter_special: value('kavita_chapter_special') || rowTypeDetails.kavita_chapter_special || null,
        kavita_parent_provider_item_id: value('kavita_parent_provider_item_id') || rowTypeDetails.kavita_parent_provider_item_id || null,
        kavita_series_provider_item_id: value('kavita_series_provider_item_id') || rowTypeDetails.kavita_series_provider_item_id || null,
        kavita_chapter_provider_item_id: value('kavita_chapter_provider_item_id') || rowTypeDetails.kavita_chapter_provider_item_id || null,
        calibre_entry_id: value('calibre_entry_id') || rowTypeDetails.calibre_entry_id || null,
        calibre_external_url: value('calibre_external_url') || rowTypeDetails.calibre_external_url || null,
        calibre_download_url: value('calibre_download_url') || rowTypeDetails.calibre_download_url || null,
        source_updated_at: value('source_updated_at') || rowTypeDetails.source_updated_at || null
      }
    };
    for (const field of BOOKORBIT_NATIVE_IMPORT_FIELDS) {
      mapped.type_details[field] = value(field) || rowTypeDetails[field] || null;
    }
    const importValidationError = String(row?.import_validation_error || '').trim();
    if (importValidationError) {
      summary.skipped_invalid += 1;
      incrementImportAuditOutcomeCounter(summary.auditOutcomes, 'skipped_invalid');
      auditRows.push({
        row: idx + 2,
        media_type: mapped.media_type || '',
        title: mapped.title || '',
        status: 'skipped_invalid',
        detail: importValidationError,
        match_mode: null,
        matched_by: null,
        enrichment_status: 'not_applicable',
        lookup_path: 'none',
        lookup_status: 'none',
        audit_outcome: 'skipped_invalid',
        classification_detail: deriveImportAuditClassificationDetail({
          upsertStatus: 'skipped_invalid',
          matchMode: null,
          matchedBy: null,
          enrichmentStatus: 'not_applicable',
          lookupPath: 'none',
          mediaType: mapped.media_type || 'movie',
          importSource
        }),
        diagnostic_flagged: false,
        review_reasons: sourceReviewReasons,
        provider_item_id: sourceProviderItemId
      });
      const processed = idx + 1;
      if (processed === rows.length || processed % CSV_JOB_PROGRESS_BATCH_SIZE === 0) {
        await updateProgress({
          total: rows.length,
          processed,
          created: summary.created,
          updated: summary.updated,
          skipped: summary.skipped_invalid + summary.skipped_collection,
          errorCount: summary.errors.length
        });
      }
      continue;
    }
    let collectionId = null;
    const boxedSet = detectBoxedSetCandidate(mapped.title, mapped.notes);
    const collectionOnly = boxedSet.isCandidate;
    if (boxedSet.isCandidate) {
      summary.collectionsDetected += 1;
      const collection = await ensureImportCollection({
        userId,
        scopeContext,
        importSource,
        mediaType: mapped.media_type || 'movie',
        sourceTitle: mapped.title,
        expectedItemCount: boxedSet.expectedItemCount,
        metadata: {
          detectedBy: 'title_pattern',
          rowNumber: idx + 2
        }
      });
      collectionId = collection.id;
      if (collectionId) {
        if (collection.created) summary.collectionsCreated += 1;
        if (boxedSet.containedTitles.length > 0) {
          for (let ci = 0; ci < boxedSet.containedTitles.length; ci += 1) {
            const containedTitle = boxedSet.containedTitles[ci];
            const itemId = await addCollectionItem({
              collectionId,
              containedTitle,
              position: ci + 1,
              confidenceScore: 40,
              sourcePayload: { source: 'import_parse' }
            });
            if (itemId) summary.collectionItemsSeeded += 1;
          }
        }
      }
    }
    if (collectionOnly) {
      summary.skipped_collection += 1;
      incrementImportAuditOutcomeCounter(summary.auditOutcomes, 'collection_only');
      auditRows.push({
        row: idx + 2,
        media_type: mapped.media_type || '',
        title: mapped.title || '',
        status: 'skipped_collection',
        detail: 'Collection source title handled in collections-only mode',
        enrichment_status: 'not_applicable',
        audit_outcome: 'collection_only',
        review_reasons: sourceReviewReasons,
        provider_item_id: sourceProviderItemId,
        classification_detail: deriveImportAuditClassificationDetail({
          upsertStatus: 'skipped_collection',
          matchMode: null,
          matchedBy: null,
          enrichmentStatus: 'not_applicable',
          lookupPath: 'none',
          mediaType: mapped.media_type || 'movie',
          importSource
        })
      });
      const processed = idx + 1;
      if (processed === rows.length || processed % CSV_JOB_PROGRESS_BATCH_SIZE === 0) {
        await updateProgress({
          total: rows.length,
          processed,
          created: summary.created,
          updated: summary.updated,
          skipped: summary.skipped_invalid + summary.skipped_collection,
          errorCount: summary.errors.length
        });
      }
      continue;
    }
    const rowIdentifiers = normalizeIdentifierSet({
      isbn: value('isbn') || value('isbn13') || rowTypeDetails.isbn || rowTypeDetails.isbn13,
      ean_upc: value('ean') || value('upc') || value('ean_upc'),
      asin: value('asin') || value('amazon_item_id') || value('amazon_link') || value('amazon link')
    });
    try {
      const enrichmentResult = enrichmentMode === 'skip'
        ? { item: mapped, enrichmentStatus: 'not_attempted', lookupPath: 'skipped_by_test_mode', lookupStatus: 'skipped' }
        : await runImportEnrichmentPipeline(
          { ...mapped, identifiers: rowIdentifiers },
          config,
          caches,
          rowIdentifiers
        );
      const enriched = enrichmentResult.item;
      incrementImportEnrichmentCounter(summary.enrichment, enrichmentResult.enrichmentStatus);
      const persistMetadata = async (upserted, client = pool) => {
        if (!upserted.mediaId) return;
        await upsertMediaMetadataEntry(upserted.mediaId, 'isbn', rowIdentifiers.isbn, client);
        await upsertMediaMetadataEntry(upserted.mediaId, 'ean', rowIdentifiers.eanUpc, client);
        await upsertMediaMetadataEntry(upserted.mediaId, 'ean_upc', rowIdentifiers.eanUpc, client);
        await upsertMediaMetadataEntry(upserted.mediaId, 'amazon_item_id', rowIdentifiers.asin, client);
        if (!authoritativeIdentitySession) {
          await upsertMediaMetadataEntry(upserted.mediaId, 'provider_item_id', mapped.type_details?.provider_item_id || '', client);
          await upsertMediaMetadataEntry(upserted.mediaId, 'provider_issue_id', mapped.type_details?.provider_issue_id || '', client);
          await upsertMediaMetadataEntry(upserted.mediaId, 'calibre_entry_id', mapped.type_details?.calibre_entry_id || '', client);
        }
      };
      let result;
      if (authoritativeIdentitySession) {
        const externalId = String(mapped.type_details?.provider_item_id || mapped.type_details?.calibre_entry_id || '').trim();
        if (!externalId) {
          const error = new Error('Provider import row is missing its authoritative external identity');
          error.code = 'INVALID_EXTERNAL_IDENTITY';
          throw error;
        }
        const reconciled = await authoritativeIdentitySession.reconcileItem({
          externalId,
          item: enriched,
          sourceUrl: mapped.type_details?.provider_external_url || null
        }, async ({ client, preferredMediaId, matchedBy }) => {
          const upserted = await upsertImportedMedia({
            userId,
            item: enriched,
            importSource,
            scopeContext,
            identifiers: rowIdentifiers,
            client,
            authoritativeProviderMode: true,
            authoritativeProviderConnectionId: importSource === 'bookorbit'
              ? authoritativeIdentitySession.connectionId
              : null,
            preferredMediaId,
            preferredMatchedBy: matchedBy
          });
          await persistMetadata(upserted, client);
          return upserted;
        });
        result = reconciled.value;
      } else {
        result = await upsertImportedMedia({
          userId,
          item: enriched,
          importSource,
          scopeContext,
          identifiers: rowIdentifiers
        });
        await persistMetadata(result);
      }
      if (result.mediaId) {
        if (collectionId) {
          const itemId = await addCollectionItem({
            collectionId,
            mediaId: result.mediaId,
            containedTitle: mapped.title || null,
            sourcePayload: { source: 'import_upsert' }
          });
          if (itemId) summary.collectionItemsSeeded += 1;
        }
      }
      incrementImportMatchCounter(summary.matchModes, result.matchMode);
      summary.normalizationReviewCandidates += Array.isArray(result.normalizationReviewCandidates)
        ? result.normalizationReviewCandidates.length
        : 0;
      const confidenceScore = deriveImportConfidenceScore({
        matchMode: result.matchMode,
        matchedBy: result.matchedBy,
        enrichmentStatus: enrichmentResult.enrichmentStatus,
        mediaType: mapped.media_type || 'movie',
        importSource,
        lookupStatus: enrichmentResult.lookupStatus
      });
      const diagnosticFlagged = sourceReviewReasons.length > 0 || shouldFlagImportDiagnostic({
        matchMode: result.matchMode,
        enrichmentStatus: enrichmentResult.enrichmentStatus,
        confidenceScore,
        upsertStatus: result.type,
        mediaType: mapped.media_type || 'movie',
        importSource
      });
      const classificationDetail = deriveImportAuditClassificationDetail({
        upsertStatus: result.type,
        matchMode: result.matchMode,
        matchedBy: result.matchedBy,
        enrichmentStatus: enrichmentResult.enrichmentStatus,
        lookupPath: enrichmentResult.lookupPath,
        mediaType: mapped.media_type || 'movie',
        importSource
      });
      const auditOutcome = deriveImportAuditOutcome({
        upsertStatus: result.type,
        matchedBy: result.matchedBy,
        matchMode: result.matchMode,
        diagnosticFlagged
      });
      if (auditOutcome === 'review_candidate_created') {
        summary.normalizationReviewRows += 1;
      }
      if (diagnosticFlagged) {
        await emitImportDiagnosticFlag({
          auditReq: reviewContext?.auditReq || null,
          jobId: reviewContext?.jobId || null,
          importSource,
          provider: reviewContext?.provider || 'csv_generic',
          rowNumber: idx + 2,
          sourceTitle: mapped.title || '',
          mediaType: mapped.media_type || 'movie',
          upsertStatus: result.type,
          matchMode: result.matchMode || null,
          matchedBy: result.matchedBy || null,
          enrichmentStatus: enrichmentResult.enrichmentStatus,
          proposedMediaId: result.mediaId || null,
          confidenceScore,
          lookupPath: enrichmentResult.lookupPath || 'none',
          lookupStatus: enrichmentResult.lookupStatus || 'none',
          identifiers: rowIdentifiers,
          collectionId,
          classificationDetail,
          auditOutcome
        });
        summary.diagnosticsFlagged += 1;
      }
      if (result.type === 'created') {
        summary.created += 1;
        if (result.mediaId) createdMediaIds.push(result.mediaId);
        incrementImportAuditOutcomeCounter(summary.auditOutcomes, auditOutcome);
        auditRows.push({
          row: idx + 2,
          media_type: mapped.media_type || '',
          title: mapped.title || '',
          status: 'created',
          detail: '',
          match_mode: result.matchMode || null,
          matched_by: result.matchedBy || null,
          enrichment_status: enrichmentResult.enrichmentStatus,
          lookup_path: enrichmentResult.lookupPath || 'none',
          lookup_status: enrichmentResult.lookupStatus || 'none',
          audit_outcome: auditOutcome,
          classification_detail: classificationDetail,
          confidence_score: confidenceScore,
          diagnostic_flagged: diagnosticFlagged,
          normalization_review_candidates: result.normalizationReviewCandidates || [],
          normalization_review_candidate_count: Array.isArray(result.normalizationReviewCandidates) ? result.normalizationReviewCandidates.length : 0,
          review_reasons: sourceReviewReasons,
          provider_item_id: sourceProviderItemId,
          provider_type_transition: result.providerTypeTransition || null,
          isbn: rowIdentifiers.isbn || '',
          ean_upc: rowIdentifiers.eanUpc || '',
          asin: rowIdentifiers.asin || ''
        });
      } else if (result.type === 'updated') {
        summary.updated += 1;
        incrementImportAuditOutcomeCounter(summary.auditOutcomes, auditOutcome);
        auditRows.push({
          row: idx + 2,
          media_type: mapped.media_type || '',
          title: mapped.title || '',
          status: 'updated',
          detail: '',
          match_mode: result.matchMode || null,
          matched_by: result.matchedBy || null,
          enrichment_status: enrichmentResult.enrichmentStatus,
          lookup_path: enrichmentResult.lookupPath || 'none',
          lookup_status: enrichmentResult.lookupStatus || 'none',
          audit_outcome: auditOutcome,
          classification_detail: classificationDetail,
          confidence_score: confidenceScore,
          diagnostic_flagged: diagnosticFlagged,
          normalization_review_candidates: result.normalizationReviewCandidates || [],
          normalization_review_candidate_count: Array.isArray(result.normalizationReviewCandidates) ? result.normalizationReviewCandidates.length : 0,
          review_reasons: sourceReviewReasons,
          provider_item_id: sourceProviderItemId,
          provider_type_transition: result.providerTypeTransition || null,
          isbn: rowIdentifiers.isbn || '',
          ean_upc: rowIdentifiers.eanUpc || '',
          asin: rowIdentifiers.asin || ''
        });
      } else {
        summary.skipped_invalid += 1;
        incrementImportAuditOutcomeCounter(summary.auditOutcomes, 'skipped_invalid');
        auditRows.push({
          row: idx + 2,
          media_type: mapped.media_type || '',
          title: mapped.title || '',
          status: 'skipped_invalid',
          detail: result.detail || 'Invalid row',
          match_mode: result.matchMode || null,
          matched_by: result.matchedBy || null,
          enrichment_status: enrichmentResult.enrichmentStatus,
          lookup_path: enrichmentResult.lookupPath || 'none',
          lookup_status: enrichmentResult.lookupStatus || 'none',
          audit_outcome: 'skipped_invalid',
          classification_detail: classificationDetail,
          confidence_score: confidenceScore,
          diagnostic_flagged: diagnosticFlagged,
          normalization_review_candidates: result.normalizationReviewCandidates || [],
          normalization_review_candidate_count: Array.isArray(result.normalizationReviewCandidates) ? result.normalizationReviewCandidates.length : 0,
          review_reasons: sourceReviewReasons,
          provider_item_id: sourceProviderItemId,
          isbn: rowIdentifiers.isbn || '',
          ean_upc: rowIdentifiers.eanUpc || '',
          asin: rowIdentifiers.asin || ''
        });
      }
    } catch (error) {
      if (error?.code === 'PROVIDER_TYPE_TRANSITION_REVIEW_REQUIRED') {
        summary.skipped_invalid += 1;
        summary.diagnosticsFlagged += 1;
        incrementImportAuditOutcomeCounter(summary.auditOutcomes, 'type_transition_review');
        auditRows.push({
          row: idx + 2,
          media_id: error.mediaId || null,
          media_type: mapped.media_type || '',
          current_media_type: error.currentMediaType || '',
          proposed_media_type: error.proposedMediaType || mapped.media_type || '',
          title: mapped.title || '',
          status: 'review_required',
          detail: error.message,
          transition_reason: error.transitionReason || 'review_required',
          dropped_fields: error.droppedFields || [],
          match_mode: 'matched_by_provider_identity',
          matched_by: 'external_identity',
          enrichment_status: 'not_applicable',
          lookup_path: 'none',
          lookup_status: 'none',
          audit_outcome: 'type_transition_review',
          diagnostic_flagged: true,
          review_reasons: [...sourceReviewReasons, 'provider_type_transition'],
          provider_item_id: sourceProviderItemId,
          classification_detail: 'Stable provider identity proposed a canonical media-type change that requires review.'
        });
      } else {
        summary.errors.push({ row: idx + 2, detail: error.message });
        incrementImportAuditOutcomeCounter(summary.auditOutcomes, 'error');
        auditRows.push({
          row: idx + 2,
          media_type: mapped.media_type || '',
          title: mapped.title || '',
          status: 'error',
          detail: error.message,
          enrichment_status: 'not_attempted',
          lookup_path: 'none',
          lookup_status: 'none',
          audit_outcome: 'error',
          review_reasons: sourceReviewReasons,
          provider_item_id: sourceProviderItemId,
          classification_detail: deriveImportAuditClassificationDetail({
            upsertStatus: 'error',
            matchMode: null,
            matchedBy: null,
            enrichmentStatus: 'not_attempted',
            lookupPath: 'none',
            mediaType: mapped.media_type || 'movie',
            importSource
          })
        });
      }
    }

    const processed = idx + 1;
    if (processed === rows.length || processed % CSV_JOB_PROGRESS_BATCH_SIZE === 0) {
      await updateProgress({
        total: rows.length,
        processed,
        created: summary.created,
        updated: summary.updated,
        skipped: summary.skipped_invalid + summary.skipped_collection,
        errorCount: summary.errors.length
      });
    }
  }

  return { rows: rows.length, summary, auditRows, createdMediaIds };
}

async function runDeliciousCsvImport({
  rows,
  userId,
  scopeContext,
  onProgress = null,
  reviewContext = null
}) {
  const summary = {
    created: 0,
    updated: 0,
    skipped_non_movie: 0,
    skipped_invalid: 0,
    skipped_collection: 0,
    diagnosticsFlagged: 0,
    normalizationReviewCandidates: 0,
    normalizationReviewRows: 0,
    collectionsDetected: 0,
    collectionsCreated: 0,
    collectionItemsSeeded: 0,
    errors: [],
    matchModes: buildImportMatchCounters(),
    enrichment: buildImportEnrichmentCounters(),
    auditOutcomes: buildImportAuditOutcomeCounters()
  };
  const auditRows = [];
  const createdMediaIds = [];
  const config = await loadScopedIntegrationConfig(scopeContext?.spaceId || null);
  const caches = { tmdbCache: new Map(), providerCache: new Map() };
  const updateProgress = async (progress) => {
    if (typeof onProgress !== 'function') return;
    await onProgress(progress);
  };

  await updateProgress({
    total: rows.length,
    processed: 0,
    created: 0,
    updated: 0,
    skipped: 0,
    errorCount: 0
  });

  for (let idx = 0; idx < rows.length; idx += 1) {
    const row = rows[idx];
    const normalizedRow = normalizeDeliciousRow(row);
    const itemType = String(normalizedRow.itemType || '').trim().toLowerCase();
    const mappedMediaType = mapDeliciousItemTypeToMediaType(itemType);
    if (!mappedMediaType) {
      summary.skipped_non_movie += 1;
      incrementImportAuditOutcomeCounter(summary.auditOutcomes, 'skipped_invalid');
      auditRows.push({
        row: idx + 2,
        media_type: mappedMediaType || '',
        title: normalizedRow.rawTitle,
        status: 'skipped_non_movie',
        detail: `unmapped item type: ${itemType || 'unknown'}`,
        enrichment_status: 'not_applicable',
        audit_outcome: 'skipped_invalid',
        classification_detail: deriveImportAuditClassificationDetail({
          upsertStatus: 'skipped_non_movie',
          matchMode: null,
          matchedBy: null,
          enrichmentStatus: 'not_applicable',
          lookupPath: 'none',
          mediaType: mappedMediaType || 'movie',
          importSource: 'csv_delicious'
        })
      });
    } else {
      const title = normalizedRow.normalizedTitle;
      if (!title) {
        summary.skipped_invalid += 1;
        incrementImportAuditOutcomeCounter(summary.auditOutcomes, 'skipped_invalid');
        auditRows.push({
          row: idx + 2,
          media_type: mappedMediaType || '',
          title: '',
          status: 'skipped_invalid',
          detail: 'Missing title',
          match_mode: null,
          matched_by: null,
          enrichment_status: 'not_attempted',
          audit_outcome: 'skipped_invalid',
          classification_detail: deriveImportAuditClassificationDetail({
            upsertStatus: 'skipped_invalid',
            matchMode: null,
            matchedBy: null,
            enrichmentStatus: 'not_attempted',
            lookupPath: 'none',
            mediaType: mappedMediaType || 'movie',
            importSource: 'csv_delicious'
          }),
          isbn: '',
          ean_upc: '',
          asin: ''
        });
      } else {
        const sourceNotes = [normalizedRow.notesRaw];
        if (normalizedRow.edition) sourceNotes.push(`Edition: ${normalizedRow.edition}`);
        if (normalizedRow.normalizedPlatform) sourceNotes.push(`Platform: ${normalizedRow.normalizedPlatform}`);
        const mapped = {
          title,
          media_type: mappedMediaType,
          original_title: normalizedRow.rawTitle && normalizedRow.rawTitle !== title ? normalizedRow.rawTitle : null,
          year: parseYear(normalizedRow.releaseDateRaw) || parseYear(normalizedRow.creationDateRaw),
          release_date: parseDateOnly(normalizedRow.releaseDateRaw),
          format: normalizeMediaFormat(normalizedRow.formatRaw),
          genre: null,
          director: normalizedRow.creator || null,
          user_rating: normalizedRow.ratingRaw ? Number(normalizedRow.ratingRaw) : null,
          upc: normalizedRow.ean || null,
          signed_by: normalizedRow.signedBy || null,
          signed_role: normalizeSignedRole(normalizedRow.signedRole) || null,
          signed_on: parseDateOnly(normalizedRow.signedOnRaw),
          signed_at: normalizedRow.signedAt || null,
          notes: sourceNotes.filter(Boolean).join(' | ') || null,
          type_details: {
            author: normalizedRow.creator || null,
            isbn: normalizedRow.isbn || null,
            edition: normalizedRow.edition || null,
            artist: normalizedRow.creator || null,
            album: title,
            platform: normalizedRow.normalizedPlatform || null
          }
        };
        let collectionId = null;
        const boxedSet = detectBoxedSetCandidate(title, mapped.notes);
        const collectionOnly = boxedSet.isCandidate;
        if (boxedSet.isCandidate) {
          summary.collectionsDetected += 1;
          const collection = await ensureImportCollection({
            userId,
            scopeContext,
            importSource: 'csv_delicious',
            mediaType: mapped.media_type || 'movie',
            sourceTitle: title,
            expectedItemCount: boxedSet.expectedItemCount,
            metadata: {
              detectedBy: 'title_pattern',
              rowNumber: idx + 2,
              itemType: itemType || null
            }
          });
          collectionId = collection.id;
          if (collectionId) {
            if (collection.created) summary.collectionsCreated += 1;
            if (boxedSet.containedTitles.length > 0) {
              for (let ci = 0; ci < boxedSet.containedTitles.length; ci += 1) {
                const itemId = await addCollectionItem({
                  collectionId,
                  containedTitle: boxedSet.containedTitles[ci],
                  position: ci + 1,
                  confidenceScore: 40,
                  sourcePayload: { source: 'import_parse' }
                });
                if (itemId) summary.collectionItemsSeeded += 1;
              }
            }
          }
        }
        if (collectionOnly) {
          summary.skipped_collection += 1;
          incrementImportAuditOutcomeCounter(summary.auditOutcomes, 'collection_only');
          auditRows.push({
            row: idx + 2,
            media_type: mapped.media_type || '',
            title,
            status: 'skipped_collection',
            detail: 'Collection source title handled in collections-only mode',
            enrichment_status: 'not_applicable',
            audit_outcome: 'collection_only',
            classification_detail: deriveImportAuditClassificationDetail({
              upsertStatus: 'skipped_collection',
              matchMode: null,
              matchedBy: null,
              enrichmentStatus: 'not_applicable',
              lookupPath: 'none',
              mediaType: mapped.media_type || 'movie',
              importSource: 'csv_delicious'
            })
          });
          const processed = idx + 1;
          if (processed === rows.length || processed % CSV_JOB_PROGRESS_BATCH_SIZE === 0) {
            await updateProgress({
              total: rows.length,
              processed,
              created: summary.created,
              updated: summary.updated,
              skipped: summary.skipped_invalid + summary.skipped_non_movie + summary.skipped_collection,
              errorCount: summary.errors.length
            });
          }
          continue;
        }
        const rowIdentifiers = normalizeIdentifierSet({
          isbn: normalizedRow.isbn || '',
          ean_upc: normalizedRow.ean || '',
          asin: normalizedRow.amazonItemId || ''
        });

        try {
          const enrichmentResult = await runImportEnrichmentPipeline(
            { ...mapped, identifiers: rowIdentifiers },
            config,
            caches,
            rowIdentifiers
          );
          const enriched = enrichmentResult.item;
          incrementImportEnrichmentCounter(summary.enrichment, enrichmentResult.enrichmentStatus);
          const result = await upsertImportedMedia({
            userId,
            item: enriched,
            importSource: 'csv_delicious',
            scopeContext,
            identifiers: rowIdentifiers
          });
          incrementImportMatchCounter(summary.matchModes, result.matchMode);
          summary.normalizationReviewCandidates += Array.isArray(result.normalizationReviewCandidates)
            ? result.normalizationReviewCandidates.length
            : 0;
          const confidenceScore = deriveImportConfidenceScore({
            matchMode: result.matchMode,
            matchedBy: result.matchedBy,
            enrichmentStatus: enrichmentResult.enrichmentStatus,
            mediaType: mapped.media_type || 'movie',
            importSource: 'csv_delicious',
            lookupStatus: enrichmentResult.lookupStatus
          });
          const diagnosticFlagged = shouldFlagImportDiagnostic({
            matchMode: result.matchMode,
            enrichmentStatus: enrichmentResult.enrichmentStatus,
            confidenceScore,
            upsertStatus: result.type,
            mediaType: mapped.media_type || 'movie',
            importSource: 'csv_delicious'
          });
          const classificationDetail = deriveImportAuditClassificationDetail({
            upsertStatus: result.type,
            matchMode: result.matchMode,
            matchedBy: result.matchedBy,
            enrichmentStatus: enrichmentResult.enrichmentStatus,
            lookupPath: enrichmentResult.lookupPath,
            mediaType: mapped.media_type || 'movie',
            importSource: 'csv_delicious'
          });
          const auditOutcome = deriveImportAuditOutcome({
            upsertStatus: result.type,
            matchedBy: result.matchedBy,
            matchMode: result.matchMode,
            diagnosticFlagged
          });
          if (auditOutcome === 'review_candidate_created') {
            summary.normalizationReviewRows += 1;
          }
          if (diagnosticFlagged) {
            await emitImportDiagnosticFlag({
              auditReq: reviewContext?.auditReq || null,
              jobId: reviewContext?.jobId || null,
              importSource: 'csv_delicious',
              provider: reviewContext?.provider || 'csv_delicious',
              rowNumber: idx + 2,
              sourceTitle: title,
              mediaType: mapped.media_type || 'movie',
              upsertStatus: result.type,
              matchMode: result.matchMode || null,
              matchedBy: result.matchedBy || null,
              enrichmentStatus: enrichmentResult.enrichmentStatus,
              proposedMediaId: result.mediaId || null,
              confidenceScore,
              lookupPath: enrichmentResult.lookupPath || 'none',
              lookupStatus: enrichmentResult.lookupStatus || 'none',
              identifiers: rowIdentifiers,
              collectionId,
              classificationDetail,
              auditOutcome
            });
            summary.diagnosticsFlagged += 1;
          }
          if (result.mediaId) {
            await upsertMediaMetadataEntry(result.mediaId, 'amazon_item_id', normalizedRow.amazonItemId);
            await upsertMediaMetadataEntry(result.mediaId, 'ean', normalizedRow.ean);
            await upsertMediaMetadataEntry(result.mediaId, 'ean_upc', normalizedRow.ean);
            await upsertMediaMetadataEntry(result.mediaId, 'isbn', normalizedRow.isbn);
            await upsertMediaMetadataEntry(result.mediaId, 'source_creator', normalizedRow.creator);
            await upsertMediaMetadataEntry(result.mediaId, 'source_edition', normalizedRow.edition);
            await upsertMediaMetadataEntry(result.mediaId, 'source_format', normalizedRow.formatRaw);
            await upsertMediaMetadataEntry(result.mediaId, 'normalized_platform', normalizedRow.normalizedPlatform);
            if (collectionId) {
              const itemId = await addCollectionItem({
                collectionId,
                mediaId: result.mediaId,
                containedTitle: title,
                sourcePayload: { source: 'import_upsert' }
              });
              if (itemId) summary.collectionItemsSeeded += 1;
            }
          }
          if (result.type === 'created') {
            summary.created += 1;
            if (result.mediaId) createdMediaIds.push(result.mediaId);
            incrementImportAuditOutcomeCounter(summary.auditOutcomes, auditOutcome);
            auditRows.push({
              row: idx + 2,
              media_type: mapped.media_type || '',
              title,
              status: 'created',
              detail: '',
              match_mode: result.matchMode || null,
              matched_by: result.matchedBy || null,
              enrichment_status: enrichmentResult.enrichmentStatus,
              lookup_path: enrichmentResult.lookupPath || 'none',
              lookup_status: enrichmentResult.lookupStatus || 'none',
              audit_outcome: auditOutcome,
              classification_detail: classificationDetail,
              confidence_score: confidenceScore,
              diagnostic_flagged: diagnosticFlagged,
              normalization_review_candidates: result.normalizationReviewCandidates || [],
              normalization_review_candidate_count: Array.isArray(result.normalizationReviewCandidates) ? result.normalizationReviewCandidates.length : 0,
              isbn: rowIdentifiers.isbn || '',
              ean_upc: rowIdentifiers.eanUpc || '',
              asin: rowIdentifiers.asin || ''
            });
          } else if (result.type === 'updated') {
            summary.updated += 1;
            incrementImportAuditOutcomeCounter(summary.auditOutcomes, auditOutcome);
            auditRows.push({
              row: idx + 2,
              media_type: mapped.media_type || '',
              title,
              status: 'updated',
              detail: '',
              match_mode: result.matchMode || null,
              matched_by: result.matchedBy || null,
              enrichment_status: enrichmentResult.enrichmentStatus,
              lookup_path: enrichmentResult.lookupPath || 'none',
              lookup_status: enrichmentResult.lookupStatus || 'none',
              audit_outcome: auditOutcome,
              classification_detail: classificationDetail,
              confidence_score: confidenceScore,
              diagnostic_flagged: diagnosticFlagged,
              normalization_review_candidates: result.normalizationReviewCandidates || [],
              normalization_review_candidate_count: Array.isArray(result.normalizationReviewCandidates) ? result.normalizationReviewCandidates.length : 0,
              isbn: rowIdentifiers.isbn || '',
              ean_upc: rowIdentifiers.eanUpc || '',
              asin: rowIdentifiers.asin || ''
            });
          } else {
            summary.skipped_invalid += 1;
            incrementImportAuditOutcomeCounter(summary.auditOutcomes, 'skipped_invalid');
            auditRows.push({
              row: idx + 2,
              media_type: mapped.media_type || '',
              title,
              status: 'skipped_invalid',
              detail: result.detail || 'Invalid row',
              match_mode: result.matchMode || null,
              matched_by: result.matchedBy || null,
              enrichment_status: enrichmentResult.enrichmentStatus,
              lookup_path: enrichmentResult.lookupPath || 'none',
              lookup_status: enrichmentResult.lookupStatus || 'none',
              audit_outcome: 'skipped_invalid',
              classification_detail: classificationDetail,
              confidence_score: confidenceScore,
              diagnostic_flagged: diagnosticFlagged,
              normalization_review_candidates: result.normalizationReviewCandidates || [],
              normalization_review_candidate_count: Array.isArray(result.normalizationReviewCandidates) ? result.normalizationReviewCandidates.length : 0,
              isbn: rowIdentifiers.isbn || '',
              ean_upc: rowIdentifiers.eanUpc || '',
              asin: rowIdentifiers.asin || ''
            });
          }
        } catch (error) {
          summary.errors.push({ row: idx + 2, detail: error.message });
          incrementImportAuditOutcomeCounter(summary.auditOutcomes, 'error');
          auditRows.push({
            row: idx + 2,
            media_type: mapped.media_type || '',
            title,
            status: 'error',
            detail: error.message,
            enrichment_status: 'not_attempted',
            lookup_path: 'none',
            lookup_status: 'none',
            audit_outcome: 'error',
            classification_detail: deriveImportAuditClassificationDetail({
              upsertStatus: 'error',
              matchMode: null,
              matchedBy: null,
              enrichmentStatus: 'not_attempted',
              lookupPath: 'none',
              mediaType: mapped.media_type || 'movie',
              importSource: 'csv_delicious'
            })
          });
        }
      }
    }

    const processed = idx + 1;
    if (processed === rows.length || processed % CSV_JOB_PROGRESS_BATCH_SIZE === 0) {
      await updateProgress({
        total: rows.length,
        processed,
        created: summary.created,
        updated: summary.updated,
        skipped: summary.skipped_invalid + summary.skipped_non_movie + summary.skipped_collection,
        errorCount: summary.errors.length
      });
    }
  }

  return { rows: rows.length, summary, auditRows, createdMediaIds };
}

router.post('/lookup/barcode', authenticateToken, enforceScopeAccess({ allowedHintRoles: ['admin'] }), validate(barcodeLookupSchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const { barcode, symbology, mediaType, limit = 10 } = req.body;
  const lookup = await router.lookupScannerBarcodeCandidates({ barcode, symbology, mediaType, limit, scopeContext });
  res.json(lookup);
}));

// All routes require auth
router.use(authenticateToken);
router.use(enforceScopeAccess({ allowedHintRoles: ['admin'] }));
router.use(requireWorkspaceContentManageForMutation);

router.get('/feature-flags', asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const scopeContext = resolveScopeContext(req);
  const eventsEnabled = await isFeatureEnabledForSpace(scopeContext?.spaceId || null, 'events_enabled', false);
  const collectiblesEnabled = await isFeatureEnabledForSpace(scopeContext?.spaceId || null, 'collectibles_enabled', false);
  res.json({
    flags: {
      events_enabled: Boolean(eventsEnabled),
      collectibles_enabled: Boolean(collectiblesEnabled)
    }
  });
}));

router.get('/bookorbit-cover/:connectionId/:bookId', requireSessionAuth, asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const spaceId = Number(scopeContext?.spaceId || 0);
  const bookId = Number(req.params.bookId || 0);
  if (!Number.isInteger(spaceId) || spaceId <= 0 || !Number.isSafeInteger(bookId) || bookId <= 0) {
    return res.status(400).json({ error: 'Valid BookOrbit cover scope and book id are required' });
  }
  const runtime = await bookOrbitConnections.loadRuntime({
    spaceId,
    actorId: req.user.id,
    connectionId: req.params.connectionId,
    providerType: 'bookorbit'
  });
  if (!runtime.credentials.apiKey) {
    return res.status(404).json({ error: 'BookOrbit native cover access is not configured' });
  }
  const importedIdentity = await withAuthorizedScopeTransaction(
    pool,
    { spaceId, libraryId: scopeContext?.libraryId || null },
    req.user.id,
    (client) => client.query(
      `SELECT 1
         FROM external_media_identities
        WHERE space_id = $1
          AND provider_connection_id = $2
          AND identity_kind = 'book'
          AND external_id_normalized = $3
          AND active
        LIMIT 1`,
      [spaceId, runtime.connection.id, `urn:bookorbit:book:${bookId}`]
    )
  );
  if (importedIdentity.rows.length === 0) {
    return res.status(404).json({ error: 'BookOrbit cover is not linked to an imported item' });
  }
  const cover = await fetchBookOrbitNativeCover({
    baseUrl: runtime.connection.endpointUrl,
    apiKey: runtime.credentials.apiKey,
    timeoutMs: runtime.settings.timeoutMs
  }, bookId, { ifNoneMatch: req.get('if-none-match') || '' });
  if (cover.notModified) return res.status(304).end();
  res.setHeader('Content-Type', cover.contentType);
  res.setHeader('Cache-Control', 'private, max-age=300');
  if (cover.etag) res.setHeader('ETag', cover.etag);
  if (cover.lastModified) res.setHeader('Last-Modified', cover.lastModified);
  return res.send(cover.body);
}));

async function canManageWorkspaceIntegration(req, spaceId) {
  const numericSpaceId = Number(spaceId || 0) || null;
  if (!numericSpaceId) return false;
  if (req.user?.role === 'admin') return true;
  const result = await pool.query(
    `SELECT role
       FROM space_memberships
      WHERE user_id = $1
        AND space_id = $2
        AND suspended_at IS NULL
        AND role IN ('owner', 'admin')
      LIMIT 1`,
    [req.user?.id || null, numericSpaceId]
  );
  return result.rows.length > 0;
}

function firstNonEmptyString(...values) {
  for (const value of values) {
    const text = String(value || '').trim();
    if (text) return text;
  }
  return '';
}

function splitKavitaMetadataList(value) {
  if (Array.isArray(value)) return value.filter((entry) => String(entry || '').trim() !== '');
  return String(value || '')
    .split(/[|,;]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function formatKavitaWritebackDate(...values) {
  const value = firstNonEmptyString(...values);
  if (!value) return '';
  const text = String(value).trim();
  const iso = text.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const parsed = new Date(text);
  if (Number.isFinite(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  return text;
}

function buildKavitaWebLinks(row = {}, details = {}) {
  return [
    row.external_url,
    details.provider_external_url,
    details.kavita_series_url,
    details.kavita_launch_url
  ]
    .map((entry) => String(entry || '').trim())
    .filter((entry, index, list) => entry && list.indexOf(entry) === index);
}

function buildKavitaProposedMetadata(row = {}, target = 'series') {
  const details = row.type_details && typeof row.type_details === 'object' ? row.type_details : {};
  const webLinks = buildKavitaWebLinks(row, details);
  if (target === 'chapter') {
    return {
      summary: firstNonEmptyString(row.overview),
      genres: splitKavitaMetadataList(row.genre),
      tags: [],
      writers: splitKavitaMetadataList(firstNonEmptyString(details.writer, details.author)),
      publishers: splitKavitaMetadataList(details.publisher),
      isbn: firstNonEmptyString(details.isbn),
      releaseDate: formatKavitaWritebackDate(row.release_date, details.kavita_chapter_release_date, details.cover_date),
      titleName: firstNonEmptyString(details.kavita_chapter_title, row.title),
      webLinks
    };
  }
  return {
    summary: firstNonEmptyString(row.overview),
    genres: splitKavitaMetadataList(row.genre),
    tags: [],
    writers: splitKavitaMetadataList(firstNonEmptyString(details.writer, details.author)),
    publishers: splitKavitaMetadataList(details.publisher),
    releaseYear: row.year || null,
    language: firstNonEmptyString(details.language),
    webLinks
  };
}

function findKavitaChapterMetadata(volumes = [], chapterId = null) {
  const numericChapterId = Number(chapterId || 0) || null;
  if (!numericChapterId) return {};
  for (const volume of Array.isArray(volumes) ? volumes : []) {
    for (const chapter of Array.isArray(volume?.chapters) ? volume.chapters : []) {
      if (Number(chapter?.id || 0) !== numericChapterId) continue;
      return {
        id: numericChapterId,
        titleName: firstNonEmptyString(chapter.titleName, chapter.title),
        releaseDate: firstNonEmptyString(chapter.releaseDate, chapter.createdUtc, chapter.created),
        summary: firstNonEmptyString(chapter.summary),
        genres: Array.isArray(chapter.genres) ? chapter.genres : [],
        tags: Array.isArray(chapter.tags) ? chapter.tags : [],
        writers: Array.isArray(chapter.writers) ? chapter.writers : [],
        publishers: Array.isArray(chapter.publishers) ? chapter.publishers : [],
        isbn: firstNonEmptyString(chapter.isbn),
        webLinks: Array.isArray(chapter.webLinks) ? chapter.webLinks : [],
        titleNameLocked: chapter.titleNameLocked === true,
        releaseDateLocked: chapter.releaseDateLocked === true,
        summaryLocked: chapter.summaryLocked === true,
        genresLocked: chapter.genresLocked === true,
        tagsLocked: chapter.tagsLocked === true,
        writersLocked: chapter.writersLocked === true,
        publishersLocked: chapter.publishersLocked === true,
        isbnLocked: chapter.isbnLocked === true,
        webLinksLocked: chapter.webLinksLocked === true
      };
    }
  }
  return {};
}

async function buildKavitaWritebackContext(req, mediaId) {
  const scopeContext = resolveScopeContext(req);
  const params = [mediaId];
  const scopeClause = appendScopeSql(params, scopeContext, {
    spaceColumn: 'space_id',
    libraryColumn: 'library_id'
  });
  const result = await pool.query(
    `SELECT id, title, media_type, year, release_date, overview, genre, space_id, library_id, type_details
       FROM media
      WHERE id = $1
        ${scopeClause}
      LIMIT 1`,
    params
  );
  const row = result.rows[0] || null;
  if (!row) {
    const error = new Error('Media item was not found in the active scope');
    error.status = 404;
    throw error;
  }

  const details = row.type_details && typeof row.type_details === 'object' ? row.type_details : {};
  if (String(details.provider_name || '').trim().toLowerCase() !== 'kavita') {
    const error = new Error('Kavita metadata writeback requires a Kavita-linked media row');
    error.status = 400;
    throw error;
  }
  if (!await canManageWorkspaceIntegration(req, row.space_id || scopeContext?.spaceId || null)) {
    const error = new Error('Kavita metadata writeback requires workspace admin access');
    error.status = 403;
    throw error;
  }

  const config = await loadWorkspaceKavitaIntegrationConfig(row.space_id || scopeContext?.spaceId || null);
  if (!config.kavitaBaseUrl || !config.kavitaApiKey) {
    const error = new Error('Kavita is not configured for the active workspace');
    error.status = 400;
    throw error;
  }

  const requestedTarget = String(req.body?.target || 'auto').trim().toLowerCase();
  const chapterId = Number(details.kavita_chapter_id || details.kavita_first_chapter_id || 0) || null;
  const seriesId = Number(details.kavita_series_id || 0) || null;
  const target = requestedTarget === 'chapter' || (requestedTarget === 'auto' && chapterId && details.kavita_chapter_fanout === 'true')
    ? 'chapter'
    : 'series';
  const targetId = target === 'chapter' ? chapterId : seriesId;
  if (!targetId || !seriesId) {
    const error = new Error('Kavita metadata writeback requires stored Kavita series/chapter identifiers');
    error.status = 400;
    throw error;
  }

  const auth = await authenticateKavita(config);
  const currentMetadata = target === 'chapter'
    ? findKavitaChapterMetadata(await fetchKavitaSeriesVolumes(config, auth.token, seriesId), chapterId)
    : await fetchKavitaSeriesMetadata(config, auth.token, seriesId);
  const selectedFields = Array.isArray(req.body?.selectedFields) && req.body.selectedFields.length > 0
    ? req.body.selectedFields
    : (target === 'chapter' ? CHAPTER_WRITEBACK_FIELDS : SERIES_WRITEBACK_FIELDS);
  const proposedMetadata = buildKavitaProposedMetadata(row, target);
  const preview = buildKavitaMetadataWritebackPreview({
    target,
    targetId,
    currentMetadata,
    proposedMetadata,
    selectedFields
  });

  return {
    scopeContext,
    row,
    details,
    config,
    auth,
    target,
    targetId,
    seriesId,
    chapterId,
    currentMetadata,
    proposedMetadata,
    selectedFields,
    preview
  };
}

function isKavitaChapterBackedDetails(details = {}) {
  const providerItemId = String(details.provider_item_id || '').trim().toLowerCase();
  const chapterProviderItemId = String(details.kavita_chapter_provider_item_id || '').trim().toLowerCase();
  return providerItemId.startsWith('kavita:chapter:')
    || chapterProviderItemId.startsWith('kavita:chapter:')
    || String(details.kavita_chapter_fanout || '').trim().toLowerCase() === 'true';
}

async function buildKavitaProgressContext(req, mediaId) {
  const scopeContext = resolveScopeContext(req);
  const params = [mediaId];
  const scopeClause = appendScopeSql(params, scopeContext, {
    spaceColumn: 'space_id',
    libraryColumn: 'library_id'
  });
  const result = await pool.query(
    `SELECT id, title, media_type, space_id, library_id, type_details
       FROM media
      WHERE id = $1
        ${scopeClause}
      LIMIT 1`,
    params
  );
  const row = result.rows[0] || null;
  if (!row) {
    const error = new Error('Media item was not found in the active scope');
    error.status = 404;
    throw error;
  }

  const details = row.type_details && typeof row.type_details === 'object' ? row.type_details : {};
  if (String(details.provider_name || '').trim().toLowerCase() !== 'kavita') {
    const error = new Error('Kavita progress read requires a Kavita-linked media row');
    error.status = 400;
    throw error;
  }
  const libraryId = Number(details.kavita_library_id || 0) || null;
  const seriesId = Number(details.kavita_series_id || 0) || null;
  const volumeId = Number(details.kavita_volume_id || 0) || null;
  const chapterId = Number(details.kavita_chapter_id || 0) || null;
  if (!chapterId || !isKavitaChapterBackedDetails(details)) {
    const error = new Error('Kavita progress read requires a Kavita chapter-backed media row');
    error.status = 400;
    throw error;
  }

  const config = await loadWorkspaceKavitaIntegrationConfig(row.space_id || scopeContext?.spaceId || null);
  if (!config.kavitaBaseUrl || !config.kavitaApiKey) {
    const error = new Error('Kavita is not configured for the active workspace');
    error.status = 400;
    throw error;
  }
  const auth = await authenticateKavita(config);
  return {
    scopeContext,
    row,
    details,
    config,
    auth,
    libraryId,
    seriesId,
    volumeId,
    chapterId
  };
}

async function findKavitaCoverRow(req, seriesId, scopeContext = null) {
  const scopedParams = [String(seriesId)];
  const scopedClause = appendScopeSql(scopedParams, scopeContext, {
    spaceColumn: 'space_id',
    libraryColumn: 'library_id'
  });
  const baseWhere = `
      WHERE type_details->>'provider_name' = 'kavita'
        AND type_details->>'kavita_series_id' = $1`;
  const scopedResult = await pool.query(
    `SELECT id, space_id, library_id, type_details
       FROM media
       ${baseWhere}
        ${scopedClause}
      ORDER BY id ASC
      LIMIT 1`,
    scopedParams
  );
  if (scopedResult.rows[0]) return scopedResult.rows[0];

  const userId = Number(req.user?.id || 0) || null;
  const role = String(req.user?.role || '').trim();
  if (!userId) return null;

  const fallbackParams = [String(seriesId)];
  let accessJoin = '';
  let accessClause = '';
  if (role === 'admin') {
    accessClause = '';
  } else if (role === 'support_admin' && Number(req.user?.supportSpaceId || 0) > 0) {
    fallbackParams.push(Number(req.user.supportSpaceId));
    accessClause = ` AND media.space_id = $${fallbackParams.length}`;
  } else {
    fallbackParams.push(userId);
    accessJoin = `
      JOIN library_memberships lm
        ON lm.library_id = media.library_id
       AND lm.user_id = $${fallbackParams.length}
      JOIN space_memberships sm
        ON sm.space_id = media.space_id
       AND sm.user_id = lm.user_id
       AND sm.suspended_at IS NULL`;
  }

  const fallbackResult = await pool.query(
    `SELECT media.id, media.space_id, media.library_id, media.type_details
       FROM media
       ${accessJoin}
      WHERE media.type_details->>'provider_name' = 'kavita'
        AND media.type_details->>'kavita_series_id' = $1
        ${accessClause}
      ORDER BY media.id ASC
      LIMIT 1`,
    fallbackParams
  );
  return fallbackResult.rows[0] || null;
}

async function findKavitaChapterCoverRow(req, chapterId, scopeContext = null) {
  const scopedParams = [String(chapterId)];
  const scopedClause = appendScopeSql(scopedParams, scopeContext, {
    spaceColumn: 'space_id',
    libraryColumn: 'library_id'
  });
  const baseWhere = `
      WHERE type_details->>'provider_name' = 'kavita'
        AND type_details->>'kavita_chapter_id' = $1`;
  const scopedResult = await pool.query(
    `SELECT id, space_id, library_id, type_details
       FROM media
       ${baseWhere}
        ${scopedClause}
      ORDER BY id ASC
      LIMIT 1`,
    scopedParams
  );
  if (scopedResult.rows[0]) return scopedResult.rows[0];

  const userId = Number(req.user?.id || 0) || null;
  const role = String(req.user?.role || '').trim();
  if (!userId) return null;

  const fallbackParams = [String(chapterId)];
  let accessJoin = '';
  let accessClause = '';
  if (role === 'admin') {
    accessClause = '';
  } else if (role === 'support_admin' && Number(req.user?.supportSpaceId || 0) > 0) {
    fallbackParams.push(Number(req.user.supportSpaceId));
    accessClause = ` AND media.space_id = $${fallbackParams.length}`;
  } else {
    fallbackParams.push(userId);
    accessJoin = `
      JOIN library_memberships lm
        ON lm.library_id = media.library_id
       AND lm.user_id = $${fallbackParams.length}
      JOIN space_memberships sm
        ON sm.space_id = media.space_id
       AND sm.user_id = lm.user_id
       AND sm.suspended_at IS NULL`;
  }

  const fallbackResult = await pool.query(
    `SELECT media.id, media.space_id, media.library_id, media.type_details
       FROM media
       ${accessJoin}
      WHERE media.type_details->>'provider_name' = 'kavita'
        AND media.type_details->>'kavita_chapter_id' = $1
        ${accessClause}
      ORDER BY media.id ASC
      LIMIT 1`,
    fallbackParams
  );
  return fallbackResult.rows[0] || null;
}

router.get('/kavita-cover/:seriesId', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const seriesId = Number(req.params.seriesId || 0) || null;
  if (!seriesId) {
    return res.status(400).json({ error: 'Invalid Kavita series id' });
  }

  const row = await findKavitaCoverRow(req, seriesId, scopeContext);
  if (!row) {
    return res.status(404).json({ error: 'Kavita cover was not found in the active scope' });
  }

  const details = row.type_details || {};
  const config = await loadWorkspaceKavitaIntegrationConfig(row.space_id || scopeContext?.spaceId || null);
  if (!config.kavitaBaseUrl || !config.kavitaApiKey) {
    return res.status(404).json({ error: 'Kavita cover settings were not found for the active workspace' });
  }
  const auth = await authenticateKavita(config);
  const cover = await fetchKavitaCoverImage(config, auth.token, details.kavita_cover_image, { seriesId });
  res.setHeader('Content-Type', cover.contentType);
  res.setHeader('Cache-Control', 'private, max-age=300');
  return res.send(cover.body);
}));

router.get('/kavita-chapter-cover/:chapterId', requireSessionAuth, asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const chapterId = Number(req.params.chapterId || 0) || null;
  if (!chapterId) {
    return res.status(400).json({ error: 'Invalid Kavita chapter id' });
  }

  const row = await findKavitaChapterCoverRow(req, chapterId, scopeContext);
  if (!row) {
    return res.status(404).json({ error: 'Kavita chapter cover was not found in the active scope' });
  }

  const config = await loadWorkspaceKavitaIntegrationConfig(row.space_id || scopeContext?.spaceId || null);
  if (!config.kavitaBaseUrl || !config.kavitaApiKey) {
    return res.status(404).json({ error: 'Kavita cover settings were not found for the active workspace' });
  }
  const auth = await authenticateKavita(config);
  const image = await fetchKavitaReaderImage(config, auth.token, chapterId, 0);
  res.setHeader('Content-Type', image.contentType);
  res.setHeader('Cache-Control', 'private, max-age=300');
  return res.send(image.body);
}));

router.post('/:id/kavita-writeback-preview', requireSessionAuth, validate(kavitaMetadataWritebackPreviewSchema), asyncHandler(async (req, res) => {
  const mediaId = Number(req.params.id || 0) || null;
  if (!mediaId) {
    return res.status(400).json({ error: 'Invalid media id' });
  }

  const { row, scopeContext, target, targetId, preview } = await buildKavitaWritebackContext(req, mediaId);

  await logActivity(req, 'media.kavita.writeback.preview', 'media', mediaId, {
    workspaceId: row.space_id || scopeContext?.spaceId || null,
    mediaId,
    target,
    targetId,
    selectedFields: preview.selectedFields,
    skippedFields: preview.skippedFields,
    changedFields: preview.changedFields,
    mutationEnabled: false
  });

  res.json({
    ok: true,
    previewOnly: true,
    media: {
      id: row.id,
      title: row.title,
      media_type: row.media_type
    },
    preview
  });
}));

router.post('/:id/kavita-writeback-apply', requireSessionAuth, validate(kavitaMetadataWritebackApplySchema), asyncHandler(async (req, res) => {
  const mediaId = Number(req.params.id || 0) || null;
  if (!mediaId) {
    return res.status(400).json({ error: 'Invalid media id' });
  }

  const context = await buildKavitaWritebackContext(req, mediaId);
  const {
    row,
    scopeContext,
    config,
    auth,
    target,
    targetId,
    proposedMetadata,
    preview
  } = context;
  const changedFields = Array.isArray(preview.changedFields) ? preview.changedFields : [];
  if (changedFields.length === 0) {
    await logActivity(req, 'media.kavita.writeback.apply.skipped', 'media', mediaId, {
      workspaceId: row.space_id || scopeContext?.spaceId || null,
      mediaId,
      target,
      targetId,
      selectedFields: preview.selectedFields,
      skippedFields: preview.skippedFields,
      changedFields,
      outcome: 'no_changes'
    });
    return res.status(409).json({
      error: 'No changed unlocked Kavita metadata fields are available to write',
      preview
    });
  }

  const payload = target === 'chapter'
    ? buildKavitaChapterMetadataWritebackPayload({
      chapterId: targetId,
      metadata: proposedMetadata,
      selectedFields: changedFields,
      implementationEnabled: true
    })
    : buildKavitaSeriesMetadataWritebackPayload({
      seriesId: targetId,
      metadata: proposedMetadata,
      selectedFields: changedFields,
      implementationEnabled: true
    });

  try {
    const writebackResult = target === 'chapter'
      ? await updateKavitaChapterMetadata(config, auth.token, payload.body)
      : await updateKavitaSeriesMetadata(config, auth.token, payload.body);
    await logActivity(req, 'media.kavita.writeback.apply', 'media', mediaId, {
      workspaceId: row.space_id || scopeContext?.spaceId || null,
      mediaId,
      target,
      targetId,
      selectedFields: payload.selectedFields,
      skippedFields: [...preview.skippedFields, ...payload.skippedFields],
      changedFields,
      outcome: 'applied'
    });
    return res.json({
      ok: true,
      previewOnly: false,
      applied: true,
      media: {
        id: row.id,
        title: row.title,
        media_type: row.media_type
      },
      target,
      targetId,
      appliedFields: changedFields,
      skippedFields: [...preview.skippedFields, ...payload.skippedFields],
      preview: {
        ...preview,
        implementationEnabled: true,
        mutationEnabled: true
      },
      kavita: {
        status: 'accepted',
        responseReturned: Boolean(writebackResult && Object.keys(writebackResult).length > 0)
      }
    });
  } catch (error) {
    await logActivity(req, 'media.kavita.writeback.apply.failed', 'media', mediaId, {
      workspaceId: row.space_id || scopeContext?.spaceId || null,
      mediaId,
      target,
      targetId,
      selectedFields: payload.selectedFields,
      skippedFields: [...preview.skippedFields, ...payload.skippedFields],
      changedFields,
      outcome: 'failed',
      status: error.status || null,
      message: error.message
    });
    const status = Number(error.status || 502);
    return res.status(status >= 400 && status < 600 ? status : 502).json({
      error: error.message || 'Kavita metadata writeback failed',
      preview,
      applied: false
    });
  }
}));

router.get('/:id/kavita-progress', requireSessionAuth, asyncHandler(async (req, res) => {
  const mediaId = Number(req.params.id || 0) || null;
  if (!mediaId) {
    return res.status(400).json({ error: 'Invalid media id' });
  }

  const {
    row,
    scopeContext,
    config,
    auth,
    chapterId
  } = await buildKavitaProgressContext(req, mediaId);
  const rawProgress = await fetchKavitaReaderProgress(config, auth.token, chapterId);
  const progress = normalizeKavitaProgressReadback(rawProgress);

  await logActivity(req, 'media.kavita.progress.read', 'media', mediaId, {
    workspaceId: row.space_id || scopeContext?.spaceId || null,
    mediaId,
    chapterId,
    readOnly: true,
    fields: Object.keys(progress)
  });

  res.json({
    ok: true,
    readOnly: true,
    provider: 'kavita',
    media: {
      id: row.id,
      title: row.title,
      media_type: row.media_type
    },
    target: {
      chapterId
    },
    progress
  });
}));

router.post('/:id/kavita-progress', requireSessionAuth, validate(kavitaProgressWriteSchema), asyncHandler(async (req, res) => {
  const mediaId = Number(req.params.id || 0) || null;
  if (!mediaId) {
    return res.status(400).json({ error: 'Invalid media id' });
  }

  const {
    row,
    scopeContext,
    config,
    auth,
    libraryId,
    seriesId,
    volumeId,
    chapterId
  } = await buildKavitaProgressContext(req, mediaId);
  if (!await canManageWorkspaceIntegration(req, row.space_id || scopeContext?.spaceId || null)) {
    return res.status(403).json({ error: 'Kavita progress writeback requires workspace admin access' });
  }
  let payload;
  try {
    payload = buildKavitaProgressWritePayload({
      libraryId,
      seriesId,
      volumeId,
      chapterId,
      pageNum: req.body.pageNum,
      bookScrollId: req.body.bookScrollId,
      lastModifiedUtc: req.body.lastModifiedUtc
    });
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }

  await updateKavitaReaderProgress(config, auth.token, payload);
  const rawProgress = await fetchKavitaReaderProgress(config, auth.token, chapterId).catch(() => payload);
  const progress = normalizeKavitaProgressReadback(rawProgress);

  await logActivity(req, 'media.kavita.progress.write', 'media', mediaId, {
    workspaceId: row.space_id || scopeContext?.spaceId || null,
    mediaId,
    chapterId,
    pageNum: payload.pageNum,
    fields: Object.keys(progress)
  });

  res.json({
    ok: true,
    readOnly: false,
    provider: 'kavita',
    media: {
      id: row.id,
      title: row.title,
      media_type: row.media_type
    },
    target: {
      libraryId: payload.libraryId,
      seriesId: payload.seriesId,
      volumeId: payload.volumeId,
      chapterId: payload.chapterId
    },
    progress
  });
}));

router.post('/:id/kavita-reset-progress', requireSessionAuth, validate(kavitaProgressResetSchema), asyncHandler(async (req, res) => {
  const mediaId = Number(req.params.id || 0) || null;
  if (!mediaId) {
    return res.status(400).json({ error: 'Invalid media id' });
  }

  const {
    row,
    scopeContext,
    config,
    auth,
    libraryId,
    seriesId,
    volumeId,
    chapterId
  } = await buildKavitaProgressContext(req, mediaId);
  if (!await canManageWorkspaceIntegration(req, row.space_id || scopeContext?.spaceId || null)) {
    return res.status(403).json({ error: 'Kavita progress reset requires workspace admin access' });
  }

  let payload;
  try {
    payload = buildKavitaResetProgressPayload({
      libraryId,
      seriesId,
      volumeId,
      chapterId
    });
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }

  await updateKavitaReaderProgress(config, auth.token, payload);
  const rawProgress = await fetchKavitaReaderProgress(config, auth.token, chapterId).catch(() => payload);
  const progress = normalizeKavitaProgressReadback(rawProgress);

  await logActivity(req, 'media.kavita.progress.reset', 'media', mediaId, {
    workspaceId: row.space_id || scopeContext?.spaceId || null,
    mediaId,
    seriesId: payload.seriesId,
    volumeId: payload.volumeId,
    chapterId: payload.chapterId,
    pageNum: payload.pageNum,
    fields: Object.keys(progress)
  });

  res.json({
    ok: true,
    readOnly: false,
    provider: 'kavita',
    action: 'reset_progress',
    caveat: 'Kavita exposes no chapter-level mark-unread endpoint; collectZ resets chapter progress to page 0 instead.',
    media: {
      id: row.id,
      title: row.title,
      media_type: row.media_type
    },
    target: {
      libraryId: payload.libraryId,
      seriesId: payload.seriesId,
      volumeId: payload.volumeId,
      chapterId: payload.chapterId
    },
    progress
  });
}));

router.post('/:id/kavita-read-state', requireSessionAuth, validate(kavitaChapterReadStateSchema), asyncHandler(async (req, res) => {
  const mediaId = Number(req.params.id || 0) || null;
  if (!mediaId) {
    return res.status(400).json({ error: 'Invalid media id' });
  }

  const {
    row,
    scopeContext,
    config,
    auth,
    seriesId,
    chapterId
  } = await buildKavitaProgressContext(req, mediaId);
  if (!await canManageWorkspaceIntegration(req, row.space_id || scopeContext?.spaceId || null)) {
    return res.status(403).json({ error: 'Kavita chapter mark-read requires workspace admin access' });
  }

  let payload;
  try {
    payload = buildKavitaChapterReadStatePayload({
      seriesId,
      chapterId,
      generateReadingSession: req.body.generateReadingSession
    });
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }

  await markKavitaReaderChapterRead(config, auth.token, payload);

  await logActivity(req, 'media.kavita.read_state.mark_chapter_read', 'media', mediaId, {
    workspaceId: row.space_id || scopeContext?.spaceId || null,
    mediaId,
    seriesId: payload.seriesId,
    chapterId: payload.chapterId,
    generateReadingSession: payload.generateReadingSession
  });

  res.json({
    ok: true,
    readOnly: false,
    provider: 'kavita',
    action: 'mark_chapter_read',
    media: {
      id: row.id,
      title: row.title,
      media_type: row.media_type
    },
    target: {
      seriesId: payload.seriesId,
      chapterId: payload.chapterId
    },
    generateReadingSession: payload.generateReadingSession
  });
}));

router.get('/:id/kavita-reader-info', requireSessionAuth, asyncHandler(async (req, res) => {
  const mediaId = Number(req.params.id || 0) || null;
  if (!mediaId) {
    return res.status(400).json({ error: 'Invalid media id' });
  }

  const {
    row,
    scopeContext,
    config,
    auth,
    chapterId
  } = await buildKavitaProgressContext(req, mediaId);
  const info = await fetchKavitaReaderChapterInfo(config, auth.token, chapterId, {
    extractPdf: String(req.query.extractPdf || '').trim().toLowerCase() === 'true',
    includeDimensions: String(req.query.includeDimensions || '').trim().toLowerCase() === 'true'
  });
  const normalizedInfo = {
    chapterId,
    chapterNumber: info.chapterNumber ?? null,
    volumeNumber: info.volumeNumber ?? null,
    volumeId: info.volumeId ?? null,
    seriesName: info.seriesName ?? null,
    seriesId: info.seriesId ?? null,
    libraryId: info.libraryId ?? null,
    libraryType: info.libraryType ?? null,
    chapterTitle: info.chapterTitle ?? null,
    pages: info.pages ?? null,
    title: info.title ?? null,
    subtitle: info.subtitle ?? null,
    seriesTotalPages: info.seriesTotalPages ?? null,
    seriesTotalPagesRead: info.seriesTotalPagesRead ?? null,
    pageDimensions: Array.isArray(info.pageDimensions)
      ? info.pageDimensions.slice(0, 500).map((entry) => ({
        width: entry?.width ?? null,
        height: entry?.height ?? null,
        pageNumber: entry?.pageNumber ?? null,
        isWide: entry?.isWide === true
      }))
      : []
  };

  await logActivity(req, 'media.kavita.reader.info', 'media', mediaId, {
    workspaceId: row.space_id || scopeContext?.spaceId || null,
    mediaId,
    chapterId,
    pages: normalizedInfo.pages
  });

  res.json({
    ok: true,
    provider: 'kavita',
    media: {
      id: row.id,
      title: row.title,
      media_type: row.media_type
    },
    reader: normalizedInfo
  });
}));

router.get('/:id/kavita-reader-page', requireSessionAuth, asyncHandler(async (req, res) => {
  const mediaId = Number(req.params.id || 0) || null;
  const page = Number(req.query.page || 0);
  if (!mediaId) {
    return res.status(400).json({ error: 'Invalid media id' });
  }
  if (!Number.isInteger(page) || page < 0) {
    return res.status(400).json({ error: 'Invalid Kavita reader page' });
  }

  const {
    row,
    scopeContext,
    config,
    auth,
    chapterId
  } = await buildKavitaProgressContext(req, mediaId);
  const image = await fetchKavitaReaderImage(config, auth.token, chapterId, page, {
    extractPdf: String(req.query.extractPdf || '').trim().toLowerCase() === 'true'
  });
  await logActivity(req, 'media.kavita.reader.page', 'media', mediaId, {
    workspaceId: row.space_id || scopeContext?.spaceId || null,
    mediaId,
    chapterId,
    page
  });
  res.setHeader('Content-Type', image.contentType);
  res.setHeader('Cache-Control', 'private, max-age=60');
  return res.send(image.body);
}));

// ── List / search ─────────────────────────────────────────────────────────────

function appendMediaSearchSql(params, normalizedSearch) {
  params.push(normalizedSearch);
  const tsqIdx = params.length;
  params.push(`%${normalizedSearch}%`);
  const likeIdx = params.length;
  return ` AND (
    to_tsvector('simple', coalesce(title,'') || ' ' || coalesce(original_title,'') || ' ' || coalesce(notes,'')) @@ plainto_tsquery('simple', $${tsqIdx})
    OR title ILIKE $${likeIdx}
    OR original_title ILIKE $${likeIdx}
    OR EXISTS (
      SELECT 1
      FROM media_directors md
      JOIN directors d ON d.id = md.director_id
      WHERE md.media_id = media.id
        AND d.name ILIKE $${likeIdx}
    )
    OR EXISTS (
      SELECT 1
      FROM media_genres mg
      JOIN genres g ON g.id = mg.genre_id
      WHERE mg.media_id = media.id
        AND g.name ILIKE $${likeIdx}
    )
    OR EXISTS (
      SELECT 1
      FROM media_actors ma
      JOIN actors a ON a.id = ma.actor_id
      WHERE ma.media_id = media.id
        AND a.name ILIKE $${likeIdx}
    )
    OR notes ILIKE $${likeIdx}
    OR COALESCE(upc, '') ILIKE $${likeIdx}
    OR (
      regexp_replace($${likeIdx}, '\\D+', '', 'g') <> ''
      AND regexp_replace(COALESCE(upc, ''), '\\D+', '', 'g') ILIKE ('%' || regexp_replace($${likeIdx}, '\\D+', '', 'g') || '%')
    )
    OR tmdb_id::text = $${tsqIdx}
    OR COALESCE(type_details->>'series', '') ILIKE $${likeIdx}
    OR COALESCE(type_details->>'writer', '') ILIKE $${likeIdx}
    OR COALESCE(type_details->>'artist', '') ILIKE $${likeIdx}
    OR COALESCE(type_details->>'isbn', '') ILIKE $${likeIdx}
    OR (
      regexp_replace($${likeIdx}, '\\D+', '', 'g') <> ''
      AND regexp_replace(COALESCE(type_details->>'isbn', ''), '\\D+', '', 'g') ILIKE ('%' || regexp_replace($${likeIdx}, '\\D+', '', 'g') || '%')
    )
    OR COALESCE(type_details->>'provider_item_id', '') ILIKE $${likeIdx}
    OR COALESCE(type_details->>'provider_issue_id', '') ILIKE $${likeIdx}
    OR COALESCE(type_details->>'calibre_entry_id', '') ILIKE $${likeIdx}
    OR COALESCE(type_details->>'kavita_series_id', '') ILIKE $${likeIdx}
    OR COALESCE(type_details->>'kavita_chapter_id', '') ILIKE $${likeIdx}
    OR COALESCE(type_details->>'kavita_series_provider_item_id', '') ILIKE $${likeIdx}
    OR COALESCE(type_details->>'kavita_chapter_provider_item_id', '') ILIKE $${likeIdx}
    OR EXISTS (
      SELECT 1
      FROM media_metadata mm
      WHERE mm.media_id = media.id
        AND mm."key" IN (
          'upc', 'ean', 'ean_upc', 'isbn', 'barcode',
          'tmdb_id', 'provider_item_id', 'provider_issue_id', 'calibre_entry_id',
          'plex_item_key', 'plex_rating_key', 'identity_alias'
        )
        AND (
          mm."value" ILIKE $${likeIdx}
          OR (
            regexp_replace($${likeIdx}, '\\D+', '', 'g') <> ''
            AND regexp_replace(mm."value", '\\D+', '', 'g') ILIKE ('%' || regexp_replace($${likeIdx}, '\\D+', '', 'g') || '%')
          )
        )
    )
  )`;
}

router.get('/', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const {
    format, search, page, limit,
    sortBy, sortDir,
    media_type,
    review_filter,
    director, genre, cast, resolution, platform, publisher,
    yearMin, yearMax,
    ratingMin, ratingMax,
    userRatingMin, userRatingMax
  } = req.query;
  const pageNum = Number.isFinite(Number(page)) ? Math.max(1, Number(page)) : 1;
  const mediaTypeFilter = String(media_type || '').toLowerCase();
  const maxLimit = mediaTypeFilter === 'comic_book' ? 5000 : 200;
  const limitNum = Number.isFinite(Number(limit)) ? Math.max(1, Math.min(maxLimit, Number(limit))) : 50;
  const offset = (pageNum - 1) * limitNum;
  let where = 'WHERE 1=1';
  const params = [];
  const safeSortBy = SORT_COLUMNS[String(sortBy || '').toLowerCase()] || 'title';
  const safeSortDir = String(sortDir || '').toLowerCase() === 'desc' ? 'DESC' : 'ASC';
  const normalizedSearch = typeof search === 'string' ? search.trim() : '';
  const comicSeriesSortExpr = `
    lower(
      coalesce(
        nullif(trim(coalesce(type_details->>'series', '')), ''),
        nullif(trim(regexp_replace(coalesce(title, ''), '\\s+#\\s*[A-Za-z0-9.-]+.*$', '', '')), ''),
        coalesce(title, '')
      )
    )
  `;
  const comicIssueRawExpr = `
    nullif(
      trim(
        coalesce(
          nullif(trim(coalesce(type_details->>'issue_number', '')), ''),
          substring(coalesce(title, '') from '#\\s*([A-Za-z0-9.-]+)')
        )
      ),
      ''
    )
  `;
  const comicIssueNumericExpr = `
    CASE
      WHEN ${comicIssueRawExpr} ~ '^\\d+(?:\\.\\d+)?' THEN regexp_replace(${comicIssueRawExpr}, '^(\\d+(?:\\.\\d+)?).*$' , '\\1')::numeric
      ELSE NULL
    END
  `;
  const comicIssueSuffixExpr = `
    lower(
      trim(
        regexp_replace(
          coalesce(${comicIssueRawExpr}, ''),
          '^\\d+(?:\\.\\d+)?',
          ''
        )
      )
    )
  `;
  const comicVolumeExpr = `
    CASE
      WHEN nullif(trim(coalesce(type_details->>'volume', '')), '') ~ '^\\d+$'
        THEN (type_details->>'volume')::int
      ELSE NULL
    END
  `;
  const sortExpression = safeSortBy === 'comic_issue'
    ? `${comicSeriesSortExpr} ${safeSortDir},
       ${comicVolumeExpr} ${safeSortDir} NULLS LAST,
       CASE
         WHEN ${comicIssueRawExpr} IS NULL THEN 2
         WHEN ${comicIssueRawExpr} ~ '^\\d+(?:\\.\\d+)?' THEN 0
         ELSE 1
       END ${safeSortDir},
       ${comicIssueNumericExpr} ${safeSortDir} NULLS LAST,
       ${comicIssueSuffixExpr} ${safeSortDir},
       lower(title) ${safeSortDir}`
    : safeSortBy === 'title'
      ? `regexp_replace(lower(coalesce(title, '')), '^(the|an|a)\\s+', '', 'i') ${safeSortDir}, lower(title) ${safeSortDir}`
      : `${safeSortBy} ${safeSortDir} NULLS LAST, lower(title) ASC`;

  const normalizedFormatFilter = normalizeOwnedFormatFilterValue(format);
  if (format && format !== 'all' && (normalizedFormatFilter || ALL_DISPLAY_FORMAT_LABELS.includes(format))) {
    params.push(normalizedFormatFilter || normalizeOwnedFormatFilterValue(normalizeMediaFormat(format)));
    where += ` AND owned_formats @> ARRAY[$${params.length}]::text[]`;
  }

  if (media_type === 'tv') {
    where += ` AND media_type IN ('tv_series', 'tv_episode')`;
  } else if (media_type && media_type !== 'all' && MEDIA_TYPES.includes(String(media_type))) {
    params.push(media_type);
    where += ` AND media_type = $${params.length}`;
  }

  const normalizedReviewFilter = String(review_filter || '').trim().toLowerCase().replace(/-/g, '_');
  if (normalizedReviewFilter === 'missing_covers' || normalizedReviewFilter === 'missing_cover') {
    where += ` AND COALESCE(NULLIF(TRIM(media.poster_path), ''), NULL) IS NULL`;
  } else if (normalizedReviewFilter === 'missing_identifiers' || normalizedReviewFilter === 'missing_identifier') {
    where += ` AND ${buildMissingIdentifierReviewSql('media')}`;
  } else if (normalizedReviewFilter === 'sparse_metadata' || normalizedReviewFilter === 'missing_metadata' || normalizedReviewFilter === 'metadata') {
    where += ` AND ${buildSparseMetadataReviewSql('media')}`;
  }

  if (normalizedSearch) where += appendMediaSearchSql(params, normalizedSearch);

  if (director) {
    params.push(`%${director}%`);
    where += ` AND EXISTS (
      SELECT 1
      FROM media_directors md
      JOIN directors d ON d.id = md.director_id
      WHERE md.media_id = media.id
        AND d.name ILIKE $${params.length}
    )`;
  }

  if (genre) {
    params.push(`%${genre}%`);
    where += ` AND EXISTS (
      SELECT 1
      FROM media_genres mg
      JOIN genres g ON g.id = mg.genre_id
      WHERE mg.media_id = media.id
        AND g.name ILIKE $${params.length}
    )`;
  }

  if (cast) {
    params.push(`%${cast}%`);
    where += ` AND EXISTS (
      SELECT 1
      FROM media_actors ma
      JOIN actors a ON a.id = ma.actor_id
      WHERE ma.media_id = media.id
        AND a.name ILIKE $${params.length}
    )`;
  }

  if (Number.isFinite(Number(yearMin))) {
    params.push(Number(yearMin));
    where += ` AND year >= $${params.length}`;
  }

  if (Number.isFinite(Number(yearMax))) {
    params.push(Number(yearMax));
    where += ` AND year <= $${params.length}`;
  }

  if (Number.isFinite(Number(ratingMin))) {
    params.push(Number(ratingMin));
    where += ` AND rating >= $${params.length}`;
  }

  if (Number.isFinite(Number(ratingMax))) {
    params.push(Number(ratingMax));
    where += ` AND rating <= $${params.length}`;
  }

  if (Number.isFinite(Number(userRatingMin))) {
    params.push(Number(userRatingMin));
    where += ` AND user_rating >= $${params.length}`;
  }

  if (Number.isFinite(Number(userRatingMax))) {
    params.push(Number(userRatingMax));
    where += ` AND user_rating <= $${params.length}`;
  }

  const normalizedResolution = normalizeResolution(resolution);
  if (normalizedResolution) {
    params.push(normalizedResolution);
    const idx = params.length;
    where += ` AND EXISTS (
      SELECT 1
      FROM media_variants mv
      WHERE mv.media_id = media.id
        AND (
          ($${idx} = '4k' AND (
            mv.video_height >= 2000
            OR mv.resolution ILIKE '%4k%'
            OR mv.resolution ILIKE '%2160%'
            OR mv.resolution ILIKE '%uhd%'
          ))
          OR ($${idx} = '1080' AND (
            (mv.video_height >= 1000 AND mv.video_height < 2000)
            OR mv.resolution ILIKE '%1080%'
          ))
          OR ($${idx} = '720' AND (
            (mv.video_height >= 700 AND mv.video_height < 1000)
            OR mv.resolution ILIKE '%720%'
          ))
          OR ($${idx} = 'sd' AND (
            (mv.video_height > 0 AND mv.video_height < 700)
            OR mv.resolution ILIKE '%sd%'
            OR mv.resolution ILIKE '%480%'
            OR mv.resolution ILIKE '%576%'
          ))
        )
    )`;
  }

  const normalizedPlatform = String(platform || '').trim();
  if (normalizedPlatform && normalizedPlatform.toLowerCase() !== 'all') {
    params.push(`%${normalizedPlatform}%`);
    where += ` AND COALESCE(type_details->>'platform', '') ILIKE $${params.length}`;
  }

  const normalizedPublisher = String(publisher || '').trim();
  if (normalizedPublisher && normalizedPublisher.toLowerCase() !== 'all') {
    params.push(`%${normalizedPublisher}%`);
    where += ` AND COALESCE(type_details->>'publisher', '') ILIKE $${params.length}`;
  }

  where += appendScopeSql(params, scopeContext);

  const countResult = await pool.query(
    `SELECT COUNT(*)::int AS total FROM media ${where}`,
    params
  );
  const total = countResult.rows[0]?.total || 0;

  params.push(limitNum);
  params.push(offset);
  const result = await pool.query(
    `SELECT media.*,
            EXISTS (
              SELECT 1
              FROM media_metadata pm
              WHERE pm.media_id = media.id
                AND pm."key" = 'plex_item_key'
                AND COALESCE(pm."value", '') <> ''
            ) AS plex_linked,
            COALESCE(season_stats.season_count, 0) AS tv_season_count,
            COALESCE(season_stats.completed_count, 0) AS tv_completed_season_count,
            CASE
              WHEN media.media_type = 'tv_series'
               AND COALESCE(season_stats.season_count, 0) > 0
               AND COALESCE(season_stats.season_count, 0) = COALESCE(season_stats.completed_count, 0)
                THEN TRUE
              ELSE FALSE
            END AS tv_all_seasons_completed
     FROM media
     LEFT JOIN LATERAL (
       SELECT COUNT(*)::int AS season_count,
              COUNT(*) FILTER (WHERE ms.is_complete = TRUE OR ms.watch_state = 'completed')::int AS completed_count
       FROM media_seasons ms
       WHERE ms.media_id = media.id
     ) season_stats ON TRUE
     ${where}
     ORDER BY ${sortExpression}
     LIMIT $${params.length - 1}
     OFFSET $${params.length}`,
    params
  );
  const rowsWithTraits = await attachPersistedTraitsToMediaRows(result.rows);
  const normalizedItems = rowsWithTraits.map((row) => applyMediaReviewClues(row, normalizedReviewFilter));
  const totalPages = total > 0 ? Math.ceil(total / limitNum) : 1;
  res.json({
    items: normalizedItems,
    pagination: {
      page: pageNum,
      limit: limitNum,
      total,
      totalPages,
      hasMore: pageNum < totalPages
    }
  });
}));

router.get('/comic-series', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const {
    search,
    page,
    limit,
    publisher,
    sortDir
  } = req.query;

  const pageNum = Number.isFinite(Number(page)) ? Math.max(1, Number(page)) : 1;
  const limitNum = Number.isFinite(Number(limit)) ? Math.max(1, Math.min(200, Number(limit))) : 50;
  const offset = (pageNum - 1) * limitNum;
  const safeSortDir = String(sortDir || '').toLowerCase() === 'desc' ? 'DESC' : 'ASC';
  const normalizedSearch = typeof search === 'string' ? search.trim() : '';
  let where = `WHERE media.media_type = 'comic_book'`;
  const params = [];

  if (normalizedSearch) {
    params.push(normalizedSearch);
    const tsqIdx = params.length;
    params.push(`%${normalizedSearch}%`);
    const likeIdx = params.length;
    where += ` AND (
      to_tsvector('simple', coalesce(media.title,'') || ' ' || coalesce(media.original_title,'') || ' ' || coalesce(media.notes,'')) @@ plainto_tsquery('simple', $${tsqIdx})
      OR media.title ILIKE $${likeIdx}
      OR media.original_title ILIKE $${likeIdx}
      OR media.notes ILIKE $${likeIdx}
      OR COALESCE(media.type_details->>'series', '') ILIKE $${likeIdx}
      OR COALESCE(media.type_details->>'writer', '') ILIKE $${likeIdx}
      OR COALESCE(media.type_details->>'artist', '') ILIKE $${likeIdx}
    )`;
  }

  const normalizedPublisher = String(publisher || '').trim();
  if (normalizedPublisher && normalizedPublisher.toLowerCase() !== 'all') {
    params.push(`%${normalizedPublisher}%`);
    where += ` AND COALESCE(media.type_details->>'publisher', '') ILIKE $${params.length}`;
  }

  where += appendScopeSql(params, scopeContext);

  const countResult = await pool.query(
    `WITH filtered AS (
       SELECT lower(
         coalesce(
           nullif(trim(coalesce(media.type_details->>'series', '')), ''),
           nullif(trim(regexp_replace(coalesce(media.title, ''), '\\s+#\\s*[A-Za-z0-9.-]+.*$', '', '')), ''),
           coalesce(media.title, '')
         )
       ) AS series_sort_key
       FROM media
       ${where}
     )
     SELECT COUNT(DISTINCT series_sort_key)::int AS total FROM filtered`,
    params
  );
  const total = Number(countResult.rows[0]?.total || 0);

  params.push(limitNum);
  params.push(offset);
  const result = await pool.query(
    `WITH filtered AS (
       SELECT
         media.id,
         media.title,
         media.year,
         media.poster_path,
         lower(
           coalesce(
             nullif(trim(coalesce(media.type_details->>'series', '')), ''),
             nullif(trim(regexp_replace(coalesce(media.title, ''), '\\s+#\\s*[A-Za-z0-9.-]+.*$', '', '')), ''),
             coalesce(media.title, '')
           )
         ) AS series_sort_key,
         coalesce(
           nullif(trim(coalesce(media.type_details->>'series', '')), ''),
           nullif(trim(regexp_replace(coalesce(media.title, ''), '\\s+#\\s*[A-Za-z0-9.-]+.*$', '', '')), ''),
           coalesce(media.title, ''),
           'Unknown Series'
         ) AS series_name
       FROM media
       ${where}
     ),
     grouped AS (
       SELECT
         series_sort_key,
         MIN(series_name) AS name,
         COUNT(*)::int AS count,
         MIN(year) FILTER (WHERE year IS NOT NULL) AS year_min,
         MAX(year) FILTER (WHERE year IS NOT NULL) AS year_max
       FROM filtered
       GROUP BY series_sort_key
     )
     SELECT
       grouped.name,
       grouped.count,
       grouped.year_min,
       grouped.year_max,
       (
         SELECT f.poster_path
         FROM filtered f
         WHERE f.series_sort_key = grouped.series_sort_key
           AND f.poster_path IS NOT NULL
         ORDER BY f.year DESC NULLS LAST, f.id DESC
         LIMIT 1
       ) AS poster_path
     FROM grouped
     ORDER BY grouped.series_sort_key ${safeSortDir}
     LIMIT $${params.length - 1}
     OFFSET $${params.length}`,
    params
  );

  const totalPages = total > 0 ? Math.ceil(total / limitNum) : 1;
  res.json({
    items: result.rows.map((row) => ({
      name: row.name,
      count: Number(row.count || 0),
      yearMin: row.year_min === null ? null : Number(row.year_min),
      yearMax: row.year_max === null ? null : Number(row.year_max),
      poster_path: row.poster_path || null
    })),
    pagination: {
      page: pageNum,
      limit: limitNum,
      total,
      totalPages,
      hasMore: pageNum < totalPages
    }
  });
}));

router.get('/comic-series/issues', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const {
    series,
    search,
    page,
    limit,
    publisher,
    sortDir
  } = req.query;

  const normalizedSeries = String(series || '').trim();
  if (!normalizedSeries) {
    return res.status(400).json({ error: 'series is required' });
  }

  const pageNum = Number.isFinite(Number(page)) ? Math.max(1, Number(page)) : 1;
  const limitNum = Number.isFinite(Number(limit)) ? Math.max(1, Math.min(200, Number(limit))) : 50;
  const offset = (pageNum - 1) * limitNum;
  const safeSortDir = String(sortDir || '').toLowerCase() === 'desc' ? 'DESC' : 'ASC';
  const normalizedSearch = typeof search === 'string' ? search.trim() : '';
  const params = [];
  let where = `WHERE media.media_type = 'comic_book'`;

  const comicSeriesSortExpr = `
    lower(
      coalesce(
        nullif(trim(coalesce(media.type_details->>'series', '')), ''),
        nullif(trim(regexp_replace(coalesce(media.title, ''), '\\s+#\\s*[A-Za-z0-9.-]+.*$', '', '')), ''),
        coalesce(media.title, '')
      )
    )
  `;
  const comicIssueRawExpr = `
    nullif(
      trim(
        coalesce(
          nullif(trim(coalesce(media.type_details->>'issue_number', '')), ''),
          substring(coalesce(media.title, '') from '#\\s*([A-Za-z0-9.-]+)')
        )
      ),
      ''
    )
  `;
  const comicIssueNumericExpr = `
    CASE
      WHEN ${comicIssueRawExpr} ~ '^\\d+(?:\\.\\d+)?' THEN regexp_replace(${comicIssueRawExpr}, '^(\\d+(?:\\.\\d+)?).*$' , '\\1')::numeric
      ELSE NULL
    END
  `;
  const comicIssueSuffixExpr = `
    lower(
      trim(
        regexp_replace(
          coalesce(${comicIssueRawExpr}, ''),
          '^\\d+(?:\\.\\d+)?',
          ''
        )
      )
    )
  `;
  const comicVolumeExpr = `
    CASE
      WHEN nullif(trim(coalesce(media.type_details->>'volume', '')), '') ~ '^\\d+$'
        THEN (media.type_details->>'volume')::int
      ELSE NULL
    END
  `;
  const targetSeriesExpr = `
    coalesce(
      nullif(trim(coalesce(media.type_details->>'series', '')), ''),
      nullif(trim(regexp_replace(coalesce(media.title, ''), '\\s+#\\s*[A-Za-z0-9.-]+.*$', '', '')), ''),
      coalesce(media.title, ''),
      'Unknown Series'
    )
  `;

  params.push(normalizedSeries);
  where += ` AND ${targetSeriesExpr} = $${params.length}`;

  if (normalizedSearch) {
    params.push(normalizedSearch);
    const tsqIdx = params.length;
    params.push(`%${normalizedSearch}%`);
    const likeIdx = params.length;
    where += ` AND (
      to_tsvector('simple', coalesce(media.title,'') || ' ' || coalesce(media.original_title,'') || ' ' || coalesce(media.notes,'')) @@ plainto_tsquery('simple', $${tsqIdx})
      OR media.title ILIKE $${likeIdx}
      OR media.original_title ILIKE $${likeIdx}
      OR media.notes ILIKE $${likeIdx}
      OR COALESCE(media.type_details->>'series', '') ILIKE $${likeIdx}
      OR COALESCE(media.type_details->>'writer', '') ILIKE $${likeIdx}
      OR COALESCE(media.type_details->>'artist', '') ILIKE $${likeIdx}
    )`;
  }

  const normalizedPublisher = String(publisher || '').trim();
  if (normalizedPublisher && normalizedPublisher.toLowerCase() !== 'all') {
    params.push(`%${normalizedPublisher}%`);
    where += ` AND COALESCE(media.type_details->>'publisher', '') ILIKE $${params.length}`;
  }

  where += appendScopeSql(params, scopeContext);

  const countResult = await pool.query(
    `SELECT COUNT(*)::int AS total FROM media ${where}`,
    params
  );
  const total = Number(countResult.rows[0]?.total || 0);

  params.push(limitNum);
  params.push(offset);
  const result = await pool.query(
    `SELECT media.*,
            EXISTS (
              SELECT 1
              FROM media_metadata pm
              WHERE pm.media_id = media.id
                AND pm."key" = 'plex_item_key'
                AND COALESCE(pm."value", '') <> ''
            ) AS plex_linked,
            COALESCE(season_stats.season_count, 0) AS tv_season_count,
            COALESCE(season_stats.completed_count, 0) AS tv_completed_season_count,
            CASE
              WHEN media.media_type = 'tv_series'
               AND COALESCE(season_stats.season_count, 0) > 0
               AND COALESCE(season_stats.season_count, 0) = COALESCE(season_stats.completed_count, 0)
                THEN TRUE
              ELSE FALSE
            END AS tv_all_seasons_completed
     FROM media
     LEFT JOIN LATERAL (
       SELECT COUNT(*)::int AS season_count,
              COUNT(*) FILTER (WHERE ms.is_complete = TRUE OR ms.watch_state = 'completed')::int AS completed_count
       FROM media_seasons ms
       WHERE ms.media_id = media.id
     ) season_stats ON TRUE
     ${where}
     ORDER BY ${comicSeriesSortExpr} ${safeSortDir},
              ${comicVolumeExpr} ${safeSortDir} NULLS LAST,
              CASE
                WHEN ${comicIssueRawExpr} IS NULL THEN 2
                WHEN ${comicIssueRawExpr} ~ '^\\d+(?:\\.\\d+)?' THEN 0
                ELSE 1
              END ${safeSortDir},
              ${comicIssueNumericExpr} ${safeSortDir} NULLS LAST,
              ${comicIssueSuffixExpr} ${safeSortDir},
              lower(media.title) ${safeSortDir}
     LIMIT $${params.length - 1}
     OFFSET $${params.length}`,
    params
  );

  const normalizedItems = await attachPersistedTraitsToMediaRows(result.rows);
  const totalPages = total > 0 ? Math.ceil(total / limitNum) : 1;
  res.json({
    items: normalizedItems,
    pagination: {
      page: pageNum,
      limit: limitNum,
      total,
      totalPages,
      hasMore: pageNum < totalPages
    }
  });
}));

router.get('/bookorbit-connections', requireSessionAuth, asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const spaceId = Number(scopeContext?.spaceId || 0);
  if (!Number.isInteger(spaceId) || spaceId <= 0) {
    return res.status(400).json({ error: 'BookOrbit connections require an explicit workspace' });
  }
  const connections = await bookOrbitConnections.list({
    spaceId,
    actorId: req.user.id,
    providerType: 'bookorbit'
  });
  return res.json({
    connections: connections
      .filter((connection) => connection.status === 'active' && connection.credentialsConfigured)
      .map((connection) => ({
        id: connection.id,
        displayName: connection.displayName
      }))
  });
}));

router.get('/:id', asyncHandler(async (req, res, next) => {
  const scopeContext = resolveScopeContext(req);
  if (!/^\d+$/.test(String(req.params.id || ''))) {
    return next();
  }
  const mediaId = Number(req.params.id);
  if (!Number.isFinite(mediaId) || mediaId <= 0) {
    return res.status(400).json({ error: 'Invalid media id' });
  }
  const media = await withAuthorizedScopeTransaction(
    pool,
    { spaceId: scopeContext.spaceId, libraryId: scopeContext.libraryId || null },
    req.user.id,
    (client) => loadScopedMediaItem(mediaId, scopeContext, client)
  );
  if (!media) {
    return res.status(404).json({ error: 'Media item not found' });
  }
  res.json(media);
}));

router.get('/provider-observation-proposals', requireSessionAuth, asyncHandler(async (req, res) => {
  const scope = resolveScopeContext(req);
  if (!scope.spaceId || !scope.libraryId || extractScopeHints(req).hasHints) {
    return res.status(403).json({ error: 'Scope access denied' });
  }
  const page = Math.max(1, Math.min(10000, Number.parseInt(String(req.query.page || '1'), 10) || 1));
  const result = await withAuthorizedScopeTransaction(pool, scope, req.user.id, (client) =>
    listProviderObservationProposals(client, { ...scope, page, limit: 20 })
  );
  res.set('Cache-Control', 'no-store');
  return res.json(result);
}));

router.get('/:id/provider-observations', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  if (!Number.isInteger(mediaId) || mediaId <= 0) {
    return res.status(400).json({ error: 'Invalid media id' });
  }
  const page = Math.max(1, Number.parseInt(String(req.query?.page || '1'), 10) || 1);
  const limit = Math.max(1, Math.min(100, Number.parseInt(String(req.query?.limit || '25'), 10) || 25));
  const observationId = req.query.observation_id;
  if (observationId !== undefined &&
      (typeof observationId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(observationId))) {
    return res.status(400).json({ error: 'Invalid observation id' });
  }
  const result = await withAuthorizedScopeTransaction(
    pool,
    { spaceId: scopeContext.spaceId, libraryId: scopeContext.libraryId || null },
    req.user.id,
    async (client) => {
      const media = await loadScopedMediaItem(mediaId, scopeContext, client);
      if (!media) return null;
      const readback = await listProviderSourceObservations(client, {
        spaceId: scopeContext.spaceId,
        mediaId,
        canonicalMedia: media,
        proposalsLibraryId: req.authContext?.type === 'session' ? media.library_id : null,
        observationId,
        page,
        limit
      });
      return {
        media: {
          id: media.id,
          publicId: media.public_id,
          title: media.title
        },
        ...readback
      };
    }
  );
  if (!result) return res.status(404).json({ error: 'Media item not found' });
  return res.json(result);
}));

router.get('/:id/provider-observations/:observationId/rematch-preview', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  if (!Number.isInteger(mediaId) || mediaId <= 0) {
    return res.status(400).json({ error: 'Invalid media id' });
  }
  const limit = Math.max(1, Math.min(10, Number.parseInt(String(req.query?.limit || '5'), 10) || 5));
  const preview = await withAuthorizedScopeTransaction(
    pool,
    { spaceId: scopeContext.spaceId, libraryId: scopeContext.libraryId || null },
    req.user.id,
    async (client) => {
      const media = await loadScopedMediaItem(mediaId, scopeContext, client);
      if (!media) return null;
      return loadBookOrbitIdentityRematchPreview(client, {
        spaceId: scopeContext.spaceId,
        libraryId: media.library_id,
        mediaId,
        observationId: req.params.observationId,
        limit
      });
    }
  );
  if (!preview) return res.status(404).json({ error: 'Provider observation not found in the active scope' });
  return res.json(preview);
}));

router.post('/:id/provider-observations/:observationId/reviews',
  validate(providerObservationFieldReviewSchema),
  asyncHandler(async (req, res) => {
    const scopeContext = resolveScopeContext(req);
    const mediaId = Number(req.params.id);
    if (!Number.isInteger(mediaId) || mediaId <= 0) {
      return res.status(400).json({ error: 'Invalid media id' });
    }
    let result;
    try {
      result = await withAuthorizedScopeTransaction(
        pool,
        { spaceId: scopeContext.spaceId, libraryId: scopeContext.libraryId || null },
        req.user.id,
        async (client) => {
          const media = await loadScopedMediaItem(mediaId, scopeContext, client);
          if (!media) return null;
          return appendProviderObservationFieldReview(client, {
            spaceId: scopeContext.spaceId,
            libraryId: media.library_id,
            mediaId,
            observationId: req.params.observationId,
            actorId: req.user.id,
            canonicalMedia: media,
            ...req.body
          });
        }
      );
    } catch (error) {
      if (error.code === 'PROVIDER_OBSERVATION_FIELD_NOT_DIFFERENT') {
        return res.status(409).json({ error: error.message });
      }
      throw error;
    }
    if (!result) return res.status(404).json({ error: 'Provider observation not found in the active scope' });
    await logActivity(req, 'provider_observation.field_reviewed', 'media', mediaId, {
      observationId: result.observationId,
      fieldPath: result.fieldPath,
      decision: result.review.decision
    });
    return res.status(201).json(result);
  }));

router.get('/:id/provider-observations/:observationId/apply-preview', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  if (!Number.isInteger(mediaId) || mediaId <= 0) {
    return res.status(400).json({ error: 'Invalid media id' });
  }
  const preview = await withAuthorizedScopeTransaction(
    pool,
    { spaceId: scopeContext.spaceId, libraryId: scopeContext.libraryId || null },
    req.user.id,
    async (client) => {
      const media = await loadScopedMediaItem(mediaId, scopeContext, client);
      if (!media) return null;
      return loadProviderObservationApplyPreview(client, {
        spaceId: scopeContext.spaceId,
        mediaId,
        observationId: req.params.observationId,
        canonicalMedia: media
      });
    }
  );
  if (!preview) return res.status(404).json({ error: 'Provider observation not found in the active scope' });
  return res.json(preview);
}));

router.post('/:id/provider-observations/:observationId/apply', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  if (!Number.isInteger(mediaId) || mediaId <= 0) {
    return res.status(400).json({ error: 'Invalid media id' });
  }
  const result = await withAuthorizedScopeTransaction(
    pool,
    { spaceId: scopeContext.spaceId, libraryId: scopeContext.libraryId || null },
    req.user.id,
    async (client) => {
      const media = await loadScopedMediaItem(mediaId, scopeContext, client);
      if (!media) return null;
      return applyProviderObservationPreview(client, {
        spaceId: scopeContext.spaceId,
        libraryId: media.library_id,
        mediaId,
        observationId: req.params.observationId,
        actorId: req.user.id,
        planFingerprint: req.body?.planFingerprint
      });
    }
  );
  if (!result) return res.status(404).json({ error: 'Provider observation not found in the active scope' });
  return res.json(result);
}));

router.get('/:id/merge-details', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  if (!Number.isFinite(mediaId) || mediaId <= 0) {
    return res.status(400).json({ error: 'Invalid media id' });
  }
  const details = await loadScopedMergeDetails(mediaId, scopeContext);
  if (!details) {
    return res.status(404).json({ error: 'Media item not found' });
  }
  res.json(details);
}));

router.get('/merge-recommendations', requireSessionAuth, requireRole('admin', 'support_admin'), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const limit = Math.max(1, Math.min(50, Number(req.query?.limit || 12) || 12));
  const mediaType = normalizeMergeReviewMediaTypeFilter(req.query?.media_type);
  const recommendations = await withAuthorizedScopeTransaction(
    pool,
    { spaceId: scopeContext.spaceId, libraryId: scopeContext.libraryId || null },
    req.user.id,
    (client) => loadScopedManualMergeRecommendations({ scopeContext, limit, mediaType, db: client })
  );
  res.json(recommendations);
}));

router.get('/discovery-candidates', requireSessionAuth, requireRole('admin', 'support_admin'), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const limit = Math.max(1, Math.min(50, Number(req.query?.limit || 12) || 12));
  const search = String(req.query?.search || '').trim();
  const mediaId = Number(req.query?.media_id || 0) || null;
  const mediaType = normalizeMergeReviewMediaTypeFilter(req.query?.media_type);
  const discovery = await withAuthorizedScopeTransaction(
    pool,
    { spaceId: scopeContext.spaceId, libraryId: scopeContext.libraryId || null },
    req.user.id,
    (client) => loadScopedDuplicateDiscoveryCandidates({ scopeContext, limit, search, mediaId, mediaType, db: client })
  );
  res.json(discovery);
}));

router.get('/comics/duplicate-candidates', requireSessionAuth, requireRole('admin', 'support_admin'), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const limit = Math.max(1, Math.min(50, Number(req.query?.limit || 12) || 12));
  const search = String(req.query?.search || '').trim();
  const mediaType = normalizeMergeReviewMediaTypeFilter(req.query?.media_type);
  const candidates = await withAuthorizedScopeTransaction(
    pool,
    { spaceId: scopeContext.spaceId, libraryId: scopeContext.libraryId || null },
    req.user.id,
    (client) => loadScopedComicDuplicateCandidates({ scopeContext, limit, search, mediaType, db: client })
  );
  res.json(candidates);
}));

router.get('/collections/duplicates', requireSessionAuth, requireRole('admin', 'support_admin'), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const limit = Math.max(1, Math.min(50, Number(req.query?.limit || 12) || 12));
  const search = String(req.query?.search || '').trim();
  const mediaType = normalizeMergeReviewMediaTypeFilter(req.query?.media_type);
  const duplicates = await loadScopedCollectionDuplicateGroups({
    scopeContext,
    limit,
    search,
    mediaType
  });
  res.json(duplicates);
}));

router.get('/collections/duplicate-preview', requireSessionAuth, requireRole('admin', 'support_admin'), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const leftCollectionId = Number(req.query?.left_id || 0);
  const rightCollectionId = Number(req.query?.right_id || 0);
  if (!leftCollectionId || !rightCollectionId || leftCollectionId === rightCollectionId) {
    return res.status(400).json({ error: 'left_id and right_id must be different positive integers' });
  }
  const preview = await loadScopedCollectionDuplicatePreview({
    leftCollectionId,
    rightCollectionId,
    scopeContext
  });
  if (!preview) {
    return res.status(404).json({ error: 'One or both collections were not found in the active scope' });
  }
  if (!preview.allowed) {
    return res.status(409).json({
      error: 'Cross-type collection previews are not allowed',
      details: preview.details,
      left: preview.left,
      right: preview.right
    });
  }
  res.json(preview);
}));

router.get('/collections/:id/merge-details', requireSessionAuth, requireRole('admin', 'support_admin'), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const collectionId = Number(req.params.id || 0);
  if (!collectionId) {
    return res.status(400).json({ error: 'Invalid collection id' });
  }
  const details = await loadScopedCollectionMergeDetails(collectionId, scopeContext);
  if (!details) {
    return res.status(404).json({ error: 'Collection not found in the active scope' });
  }
  res.json(details);
}));

router.get('/loans', requireSessionAuth, asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const page = Math.max(1, Number(req.query?.page || 1) || 1);
  const limit = Math.max(1, Math.min(100, Number(req.query?.limit || 25) || 25));
  const offset = (page - 1) * limit;
  const status = ['active', 'overdue', 'returned', 'all'].includes(String(req.query?.status || '').trim().toLowerCase())
    ? String(req.query.status || '').trim().toLowerCase()
    : 'active';
  const search = String(req.query?.search || '').trim();

  const params = [];
  let where = ' WHERE 1=1';
  where += appendScopeSql(params, scopeContext, {
    spaceColumn: 'ml.space_id',
    libraryColumn: 'ml.library_id'
  });
  if (status === 'active') {
    where += ` AND ml.returned_at IS NULL AND ml.due_at >= CURRENT_DATE`;
  } else if (status === 'overdue') {
    where += ` AND ml.returned_at IS NULL AND ml.due_at < CURRENT_DATE`;
  } else if (status === 'returned') {
    where += ` AND ml.returned_at IS NOT NULL`;
  }
  if (search) {
    params.push(`%${search.toLowerCase()}%`);
    where += ` AND (
      lower(m.title) LIKE $${params.length}
      OR lower(COALESCE(ml.borrower_name, '')) LIKE $${params.length}
      OR lower(COALESCE(ml.borrower_email, '')) LIKE $${params.length}
    )`;
  }

  const countResult = await pool.query(
    `SELECT COUNT(*)::int AS total
       FROM media_loans ml
       JOIN media m ON m.id = ml.media_id
      ${where}`,
    params
  );
  const total = Number(countResult.rows[0]?.total || 0);
  const dueSoonResult = await pool.query(
    `SELECT COUNT(*)::int AS total
       FROM media_loans ml
       JOIN media m ON m.id = ml.media_id
      ${where}
        AND ml.returned_at IS NULL
        AND ml.due_at >= CURRENT_DATE
        AND ml.due_at <= (CURRENT_DATE + INTERVAL '3 days')`,
    params
  );
  const dueSoonTotal = Number(dueSoonResult.rows[0]?.total || 0);

  const rowParams = [...params, limit, offset];
  const rows = await pool.query(
    `SELECT ml.*,
            m.title AS media_title,
            m.media_type,
            m.poster_path,
            m.year
       FROM media_loans ml
       JOIN media m ON m.id = ml.media_id
      ${where}
      ORDER BY
        CASE WHEN ml.returned_at IS NULL THEN 0 ELSE 1 END ASC,
        CASE WHEN ml.returned_at IS NULL THEN ml.due_at END ASC NULLS LAST,
        COALESCE(ml.returned_at, ml.created_at) DESC,
        ml.id DESC
      LIMIT $${rowParams.length - 1}
      OFFSET $${rowParams.length}`,
    rowParams
  );

  res.json({
    items: rows.rows.map(formatMediaLoanRow),
    summary: {
      dueSoon: dueSoonTotal
    },
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      hasMore: offset + rows.rows.length < total
    }
  });
}));

router.get('/:id/loans', requireSessionAuth, asyncHandler(async (req, res, next) => {
  const scopeContext = resolveScopeContext(req);
  if (!/^\d+$/.test(String(req.params.id || ''))) {
    return next();
  }
  const mediaId = Number(req.params.id || 0);
  if (!mediaId) {
    return res.status(400).json({ error: 'Invalid media id' });
  }
  const media = await loadScopedMediaItem(mediaId, scopeContext);
  if (!media) {
    return res.status(404).json({ error: 'Media item not found' });
  }
  const params = [mediaId];
  const scopeClause = appendScopeSql(params, scopeContext, {
    spaceColumn: 'ml.space_id',
    libraryColumn: 'ml.library_id'
  });
  const result = await pool.query(
    `SELECT ml.*,
            m.title AS media_title,
            m.media_type,
            m.poster_path,
            m.year
       FROM media_loans ml
       JOIN media m ON m.id = ml.media_id
      WHERE ml.media_id = $1${scopeClause}
      ORDER BY
        CASE WHEN ml.returned_at IS NULL THEN 0 ELSE 1 END ASC,
        COALESCE(ml.returned_at, ml.due_at, ml.created_at) DESC,
        ml.id DESC`,
    params
  );
  const items = result.rows.map(formatMediaLoanRow);
  const reminderEventsByLoanId = await loadLoanReminderEventsByLoanIds(items.map((entry) => entry.id), scopeContext);
  const itemsWithReminderEvents = items.map((entry) => ({
    ...entry,
    reminder_events: reminderEventsByLoanId.get(Number(entry.id || 0)) || []
  }));
  res.json({
    media: {
      id: media.id,
      title: media.title,
      media_type: media.media_type,
      poster_path: media.poster_path,
      year: media.year
    },
    active_loan: itemsWithReminderEvents.find((entry) => !entry.returned_at) || null,
    history: itemsWithReminderEvents
  });
}));

router.post('/:id/loans', requireSessionAuth, validate(mediaLoanCreateSchema), asyncHandler(async (req, res, next) => {
  const scopeContext = resolveScopeContext(req);
  if (!/^\d+$/.test(String(req.params.id || ''))) {
    return next();
  }
  const mediaId = Number(req.params.id || 0);
  if (!mediaId) {
    return res.status(400).json({ error: 'Invalid media id' });
  }
  const media = await loadScopedMediaItem(mediaId, scopeContext);
  if (!media) {
    return res.status(404).json({ error: 'Media item not found' });
  }
  const existingActiveParams = [mediaId];
  const existingActiveScopeClause = appendScopeSql(existingActiveParams, scopeContext, {
    spaceColumn: 'space_id',
    libraryColumn: 'library_id'
  });
  const existingActive = await pool.query(
    `SELECT id
       FROM media_loans
      WHERE media_id = $1
        AND returned_at IS NULL${existingActiveScopeClause}
      LIMIT 1`,
    existingActiveParams
  );
  if (existingActive.rows[0]) {
    return res.status(409).json({ error: 'This item already has an active loan' });
  }

  const payload = buildOwnedFormatsPayload(media.media_type || 'movie', media.owned_formats, media.format);
  const defaultLoanFormat = media.format || (payload.ownedFormats[0] ? getOwnedFormatLabel(media.media_type || 'movie', payload.ownedFormats[0]) : null);
  const result = await pool.query(
    `INSERT INTO media_loans (
       media_id, library_id, space_id, borrower_name, borrower_email, loaned_at, due_at, loan_format, notes, created_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10
     )
     RETURNING *`,
    [
      media.id,
      media.library_id || scopeContext.libraryId || null,
      media.space_id || scopeContext.spaceId || null,
      req.body.borrower_name,
      req.body.borrower_email || null,
      req.body.loaned_at,
      req.body.due_at,
      req.body.loan_format || defaultLoanFormat || null,
      req.body.notes || null,
      req.user.id
    ]
  );
  const loan = await loadScopedMediaLoan(result.rows[0].id, scopeContext);
  await logActivity(req, 'media.loan.create', 'media_loan', loan.id, {
    mediaId: media.id,
    title: media.title || null,
    borrowerName: loan.borrower_name || null,
    dueAt: loan.due_at || null,
    libraryId: media.library_id || null,
    spaceId: media.space_id || scopeContext.spaceId || null
  });
  res.status(201).json(loan);
}));

router.patch('/loans/:loanId', requireSessionAuth, validate(mediaLoanUpdateSchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const loanId = Number(req.params.loanId || 0);
  if (!loanId) {
    return res.status(400).json({ error: 'Invalid loan id' });
  }
  const existing = await loadScopedMediaLoan(loanId, scopeContext);
  if (!existing) {
    return res.status(404).json({ error: 'Loan not found' });
  }
  if (existing.returned_at) {
    return res.status(409).json({ error: 'Returned loans cannot be edited' });
  }
  const nextLoanedAt = req.body.loaned_at || existing.loaned_at;
  const nextDueAt = req.body.due_at || existing.due_at;
  if (nextLoanedAt && nextDueAt && nextDueAt < nextLoanedAt) {
    return res.status(400).json({ error: 'due_at must be on or after loaned_at' });
  }
  const fields = Object.fromEntries(
    Object.entries(req.body).filter(([, value]) => value !== undefined)
  );
  const keys = Object.keys(fields);
  if (keys.length === 0) {
    return res.status(400).json({ error: 'No valid fields provided for update' });
  }
  const values = keys.map((key) => fields[key]);
  const params = [...values, loanId];
  const scopeClause = appendScopeSql(params, scopeContext, {
    spaceColumn: 'space_id',
    libraryColumn: 'library_id'
  });
  const setClause = keys.map((key, index) => `${key} = $${index + 1}`).join(', ');
  await pool.query(
    `UPDATE media_loans
        SET ${setClause},
            updated_at = CURRENT_TIMESTAMP
      WHERE id = $${keys.length + 1}${scopeClause}`,
    params
  );
  const updated = await loadScopedMediaLoan(loanId, scopeContext);
  await logActivity(req, 'media.loan.update', 'media_loan', updated.id, {
    mediaId: updated.media_id || null,
    borrowerName: updated.borrower_name || null,
    dueAt: updated.due_at || null,
    fields: keys
  });
  res.json(updated);
}));

router.patch('/loans/:loanId/return', requireSessionAuth, validate(mediaLoanReturnSchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const loanId = Number(req.params.loanId || 0);
  if (!loanId) {
    return res.status(400).json({ error: 'Invalid loan id' });
  }
  const existing = await loadScopedMediaLoan(loanId, scopeContext);
  if (!existing) {
    return res.status(404).json({ error: 'Loan not found' });
  }
  if (existing.returned_at) {
    return res.status(409).json({ error: 'Loan is already returned' });
  }
  const returnedAt = req.body.returned_at || new Date().toISOString().slice(0, 10);
  const params = [returnedAt, loanId];
  const scopeClause = appendScopeSql(params, scopeContext, {
    spaceColumn: 'space_id',
    libraryColumn: 'library_id'
  });
  await pool.query(
    `UPDATE media_loans
        SET returned_at = $1,
            updated_at = CURRENT_TIMESTAMP
      WHERE id = $2${scopeClause}`,
    params
  );
  const updated = await loadScopedMediaLoan(loanId, scopeContext);
  await logActivity(req, 'media.loan.return', 'media_loan', updated.id, {
    mediaId: updated.media_id || null,
    borrowerName: updated.borrower_name || null,
    returnedAt: updated.returned_at || null
  });
  res.json(updated);
}));

router.post('/loans/:loanId/reminder', requireSessionAuth, validate(mediaLoanReminderSendSchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const loanId = Number(req.params.loanId || 0);
  if (!loanId) {
    return res.status(400).json({ error: 'Invalid loan id' });
  }
  const existing = await loadScopedMediaLoan(loanId, scopeContext);
  if (!existing) {
    return res.status(404).json({ error: 'Loan not found' });
  }
  if (existing.returned_at) {
    return res.status(409).json({ error: 'Returned loans cannot receive reminders' });
  }
  if (!existing.borrower_email) {
    return res.status(409).json({ error: 'Add a borrower email before sending reminders' });
  }
  const reminderPhase = buildLoanReminderPhase(existing);
  if (!reminderPhase) {
    return res.status(409).json({ error: 'Reminders can only be sent for due-soon or overdue loans' });
  }
  if (wasLoanReminderSentToday(existing)) {
    return res.status(409).json({ error: 'A reminder has already been sent today for this loan' });
  }
  const reminderResult = await sendReminderForLoanRow(existing, reminderPhase, { source: 'manual', req });
  if (!reminderResult?.sent) {
    if (reminderResult?.reason === 'smtp_not_configured') {
      return res.status(503).json({ error: 'Email delivery is not configured for reminders' });
    }
    return res.status(502).json({ error: 'Failed to send reminder email' });
  }
  const updated = await loadScopedMediaLoan(loanId, scopeContext);
  res.json(updated);
}));

router.post('/loan-reminders/run-auto', requireSessionAuth, requireRole('admin', 'support_admin'), asyncHandler(async (_req, res) => {
  const summary = await runAutomaticLoanReminderSweep({
    reason: 'manual_trigger',
    logSummary: true
  });
  res.json(summary);
}));

router.post('/collections/merge-apply', requireSessionAuth, requireRole('admin', 'support_admin'), validate(collectionMergeApplySchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const canonicalCollectionId = Number(req.body?.canonical_id);
  const duplicateCollectionId = Number(req.body?.duplicate_id);
  const preview = await loadScopedCollectionDuplicatePreview({
    leftCollectionId: canonicalCollectionId,
    rightCollectionId: duplicateCollectionId,
    scopeContext
  });
  if (!preview) {
    return res.status(404).json({ error: 'One or both collections were not found in the active scope' });
  }
  if (!preview.allowed) {
    return res.status(409).json({
      error: 'Cross-type collection merges are not allowed',
      details: preview.details,
      canonical: preview.left,
      duplicate: preview.right
    });
  }

  const result = await runManualCollectionMergeApply({
    canonicalCollectionId,
    duplicateCollectionId,
    userId: req.user?.id || null,
    preview
  });
  const mergeDetails = await loadScopedCollectionMergeDetails(canonicalCollectionId, scopeContext);

  await logActivity(req, 'media.collection.merge_apply', 'collection', canonicalCollectionId, {
    canonical_collection_id: canonicalCollectionId,
    duplicate_collection_id: duplicateCollectionId,
    media_type: preview.preview?.media_type || null,
    moved_item_count: Number(result.moved_item_count || 0) || 0,
    skipped_item_count: Number(result.skipped_item_count || 0) || 0
  });

  res.json({
    applied: true,
    canonical: mergeDetails?.collection || preview.left,
    duplicate: preview.right,
    result,
    merge_details: mergeDetails
  });
}));

router.post('/collections/merge-revert', requireSessionAuth, requireRole('admin', 'support_admin'), validate(collectionMergeRevertSchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const canonicalCollectionId = Number(req.body?.canonical_id);
  const duplicateCollectionId = Number(req.body?.duplicate_id);
  const beforeDetails = await loadScopedCollectionMergeDetails(canonicalCollectionId, scopeContext);
  if (!beforeDetails?.collection) {
    return res.status(404).json({ error: 'Canonical collection was not found in the active scope' });
  }
  const matchingEntry = Array.isArray(beforeDetails.entries)
    ? beforeDetails.entries.find((entry) => Number(entry?.duplicate_id || 0) === duplicateCollectionId)
    : null;
  if (!matchingEntry) {
    return res.status(404).json({ error: 'Active collection merge event was not found for the requested duplicate id' });
  }

  try {
    const result = await runManualCollectionMergeRevert({
      canonicalCollectionId,
      duplicateCollectionId
    });
    const mergeDetails = await loadScopedCollectionMergeDetails(canonicalCollectionId, scopeContext);
    const restoredCollections = await loadScopedCollectionsByIds([duplicateCollectionId], scopeContext);
    const restoredDuplicate = restoredCollections[0] || matchingEntry.duplicate || null;

    await logActivity(req, 'media.collection.merge_revert', 'collection', canonicalCollectionId, {
      canonical_collection_id: canonicalCollectionId,
      duplicate_collection_id: duplicateCollectionId,
      media_type: beforeDetails.collection?.media_type || null
    });

    res.json({
      reverted: true,
      canonical: mergeDetails?.collection || beforeDetails.collection,
      duplicate: restoredDuplicate,
      result,
      merge_details: mergeDetails
    });
  } catch (error) {
    if (Number(error?.statusCode || 0) === 409) {
      return res.status(409).json({ error: error.message });
    }
    throw error;
  }
}));

router.get('/merge-recommendations/history', requireSessionAuth, requireRole('admin', 'support_admin'), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const limit = Math.max(1, Math.min(50, Number(req.query?.limit || 12) || 12));
  const search = String(req.query?.search || '').trim();
  const mediaType = normalizeMergeReviewMediaTypeFilter(req.query?.media_type);
  const outcome = normalizeRecommendationFeedbackOutcomeFilter(req.query?.outcome);
  const history = await withAuthorizedScopeTransaction(
    pool,
    { spaceId: scopeContext.spaceId, libraryId: scopeContext.libraryId || null },
    req.user.id,
    (client) => loadScopedMergeRecommendationFeedbackHistory({ scopeContext, limit, search, mediaType, outcome, db: client })
  );
  res.json(history);
}));

router.post('/merge-recommendations/reject', requireSessionAuth, requireRole('admin', 'support_admin'), validate(mediaMergeRecommendationRejectSchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const canonicalMediaId = Number(req.body?.canonical_id);
  const duplicateMediaId = Number(req.body?.duplicate_id);
  const reasonCode = MANUAL_MERGE_REJECTION_REASON_CODES.includes(String(req.body?.reason_code || '').trim())
    ? String(req.body.reason_code).trim()
    : null;
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() || null : null;
  const preview = await loadScopedManualMergePreview({
    canonicalMediaId,
    duplicateMediaId,
    scopeContext
  });
  if (!preview) {
    return res.status(404).json({ error: 'One or both media items were not found in the active scope' });
  }
  if (!preview.allowed) {
    return res.status(409).json({
      error: 'Cross-type merges are not allowed',
      details: preview.details,
      canonical: preview.canonical,
      duplicate: preview.duplicate
    });
  }

  const { feedback, recommendations } = await withAuthorizedScopeTransaction(
    pool,
    { spaceId: scopeContext.spaceId, libraryId: scopeContext.libraryId || null },
    req.user.id,
    async (client) => ({
      feedback: await recordManualMergeRecommendationFeedback({
        canonicalMediaId,
        duplicateMediaId,
        outcome: 'rejected',
        scopeContext,
        userId: req.user?.id || null,
        reasonCode,
        reason,
        preview,
        db: client
      }),
      recommendations: await loadScopedManualMergeRecommendations({
        scopeContext,
        limit: Math.max(1, Math.min(50, Number(req.query?.limit || 12) || 12)),
        db: client
      })
    })
  );
  await logActivity(req, 'media.merge_recommendation.reject', 'media', canonicalMediaId, {
    canonical_id: canonicalMediaId,
    duplicate_id: duplicateMediaId,
    pair_key: feedback.pair_key,
    reason_code: reasonCode,
    reason,
    media_type: preview.preview?.media_type || preview.canonical?.media_type || null
  });
  res.json({
    rejected: true,
    feedback,
    canonical: preview.canonical,
    duplicate: preview.duplicate,
    recommendations
  });
}));

router.post('/merge-recommendations/defer', requireSessionAuth, requireRole('admin', 'support_admin'), validate(mediaMergeRecommendationDeferSchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const canonicalMediaId = Number(req.body?.canonical_id);
  const duplicateMediaId = Number(req.body?.duplicate_id);
  const reasonCode = MANUAL_MERGE_REJECTION_REASON_CODES.includes(String(req.body?.reason_code || '').trim())
    ? String(req.body.reason_code).trim()
    : null;
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() || null : null;
  const preview = await loadScopedManualMergePreview({
    canonicalMediaId,
    duplicateMediaId,
    scopeContext
  });
  if (!preview) {
    return res.status(404).json({ error: 'One or both media items were not found in the active scope' });
  }
  if (!preview.allowed) {
    return res.status(409).json({
      error: 'Cross-type merges are not allowed',
      details: preview.details,
      canonical: preview.canonical,
      duplicate: preview.duplicate
    });
  }

  const { feedback, recommendations } = await withAuthorizedScopeTransaction(
    pool,
    { spaceId: scopeContext.spaceId, libraryId: scopeContext.libraryId || null },
    req.user.id,
    async (client) => ({
      feedback: await recordManualMergeRecommendationFeedback({
        canonicalMediaId,
        duplicateMediaId,
        outcome: 'deferred',
        scopeContext,
        userId: req.user?.id || null,
        reasonCode,
        reason,
        preview,
        db: client
      }),
      recommendations: await loadScopedManualMergeRecommendations({
        scopeContext,
        limit: Math.max(1, Math.min(50, Number(req.query?.limit || 12) || 12)),
        db: client
      })
    })
  );
  await logActivity(req, 'media.merge_recommendation.defer', 'media', canonicalMediaId, {
    canonical_id: canonicalMediaId,
    duplicate_id: duplicateMediaId,
    pair_key: feedback.pair_key,
    reason_code: reasonCode,
    reason,
    media_type: preview.preview?.media_type || preview.canonical?.media_type || null
  });
  res.json({
    deferred: true,
    feedback,
    canonical: preview.canonical,
    duplicate: preview.duplicate,
    recommendations
  });
}));

router.post('/merge-recommendations/restore', requireSessionAuth, requireRole('admin', 'support_admin'), validate(mediaMergeRecommendationRestoreSchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const restoredBundle = await withAuthorizedScopeTransaction(
    pool,
    { spaceId: scopeContext.spaceId, libraryId: scopeContext.libraryId || null },
    req.user.id,
    async (client) => {
      const restored = await restoreScopedMergeRecommendationFeedback({
        feedbackId: Number(req.body?.feedback_id || 0),
        scopeContext,
        db: client
      });
      if (!restored) return { restored: null };
      return {
        restored,
        recommendations: await loadScopedManualMergeRecommendations({
          scopeContext,
          limit: Math.max(1, Math.min(50, Number(req.query?.limit || 12) || 12)),
          mediaType: normalizeMergeReviewMediaTypeFilter(req.query?.media_type),
          db: client
        }),
        history: await loadScopedMergeRecommendationFeedbackHistory({
          scopeContext,
          limit: Math.max(1, Math.min(50, Number(req.query?.history_limit || 12) || 12)),
          search: String(req.query?.search || '').trim(),
          mediaType: normalizeMergeReviewMediaTypeFilter(req.query?.media_type),
          outcome: normalizeRecommendationFeedbackOutcomeFilter(req.query?.outcome),
          db: client
        })
      };
    }
  );
  const restored = restoredBundle.restored;
  if (!restored) {
    return res.status(404).json({ error: 'Suppressed pair entry was not found in the active scope' });
  }
  await logActivity(req, 'media.merge_recommendation.restore', 'media', restored.canonical_media_id, {
    canonical_id: restored.canonical_media_id,
    duplicate_id: restored.duplicate_media_id,
    pair_key: restored.pair_key,
    restored_outcome: restored.outcome,
    media_type: restored.media_type || null
  });
  res.json({
    restored: true,
    feedback: restored,
    recommendations: restoredBundle.recommendations,
    history: restoredBundle.history
  });
}));

router.post('/merge-preview', requireSessionAuth, requireRole('admin', 'support_admin'), validate(mediaMergePreviewSchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const canonicalMediaId = Number(req.body?.canonical_id);
  const duplicateMediaId = Number(req.body?.duplicate_id);
  const preview = await loadScopedManualMergePreview({
    canonicalMediaId,
    duplicateMediaId,
    scopeContext
  });
  if (!preview) {
    return res.status(404).json({ error: 'One or both media items were not found in the active scope' });
  }
  if (!preview.allowed) {
    return res.status(409).json({
      error: 'Cross-type merges are not allowed',
      details: preview.details,
      canonical: preview.canonical,
      duplicate: preview.duplicate
    });
  }
  res.json(preview);
}));

router.post('/merge-apply', requireSessionAuth, requireRole('admin', 'support_admin'), validate(mediaMergeApplySchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const canonicalMediaId = Number(req.body?.canonical_id);
  const duplicateMediaId = Number(req.body?.duplicate_id);
  const preview = await loadScopedManualMergePreview({
    canonicalMediaId,
    duplicateMediaId,
    scopeContext
  });
  if (!preview) {
    return res.status(404).json({ error: 'One or both media items were not found in the active scope' });
  }
  if (!preview.allowed) {
    return res.status(409).json({
      error: 'Cross-type merges are not allowed',
      details: preview.details,
      canonical: preview.canonical,
      duplicate: preview.duplicate
    });
  }

  const mergeEvidence = {
    ...(preview.preview?.evidence || {}),
    action: 'manual_merge',
    summary: String(preview.preview?.evidence?.summary || 'Manual merge').trim() || 'Manual merge',
    canonical_selection: {
      requested_canonical_id: canonicalMediaId,
      recommended_canonical_id: Number(preview.preview?.canonical_selection?.recommended_canonical_id || 0) || canonicalMediaId,
      requested_matches_recommended: Boolean(preview.preview?.canonical_selection?.requested_matches_recommended),
      selection_reason: String(preview.preview?.canonical_selection?.selection_reason || CANONICAL_SELECTION_REASON).trim() || CANONICAL_SELECTION_REASON
    }
  };

  let result;
  try {
    result = await runManualMediaMergeApply({
      canonicalId: canonicalMediaId,
      duplicateId: duplicateMediaId,
      spaceId: scopeContext.spaceId,
      libraryId: scopeContext.libraryId,
      actorId: req.user.id,
      mergeEvidence
    });
  } catch (error) {
    if (error.code === 'LIBRARY_CONSOLIDATION_REQUIRED') return res.status(409).json({ error: error.message });
    throw error;
  }
  const mergeDetails = await loadScopedMergeDetails(canonicalMediaId, scopeContext);
  const canonical = summarizeMergeSourceRow(await loadScopedMediaItem(canonicalMediaId, scopeContext));

  await logActivity(req, 'media.merge_apply', 'media', canonicalMediaId, {
    canonical_id: canonicalMediaId,
    duplicate_id: duplicateMediaId,
    media_type: preview.preview?.media_type || canonical?.media_type || null,
    evidence_summary: mergeEvidence.summary,
    evidence_confidence: mergeEvidence.confidence || null,
    attached_count: Number(result?.attached || 0) || 0
  });

  res.json({
    applied: true,
    canonical,
    duplicate: preview.duplicate,
    result,
    merge_details: mergeDetails
  });
}));

router.post('/merge-revert', requireSessionAuth, requireRole('admin', 'support_admin'), validate(mediaMergeRevertSchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const canonicalMediaId = Number(req.body?.canonical_id);
  const duplicateMediaId = Number(req.body?.duplicate_id);
  const canonical = await loadScopedMediaItem(canonicalMediaId, scopeContext);
  if (!canonical) {
    return res.status(404).json({ error: 'Canonical media item was not found in the active scope' });
  }
  const mergeDetailsBefore = await loadScopedMergeDetails(canonicalMediaId, scopeContext);
  const matchingEntry = Array.isArray(mergeDetailsBefore?.entries)
    ? mergeDetailsBefore.entries.find((entry) => Number(entry?.duplicate_id || 0) === duplicateMediaId)
    : null;
  if (!matchingEntry) {
    return res.status(404).json({ error: 'Active merge event was not found for the requested duplicate id' });
  }

  let result;
  try {
    result = await runManualMediaMergeRevert({
      canonicalId: canonicalMediaId,
      duplicateId: duplicateMediaId,
      spaceId: scopeContext.spaceId,
      libraryId: scopeContext.libraryId,
      actorId: req.user.id
    });
  } catch (error) {
    if (error.code === 'LIBRARY_CONSOLIDATION_REQUIRED') return res.status(409).json({ error: error.message });
    if (error.code === 'CANONICAL_FIELD_CONTROL_CONFLICT') {
      return res.status(409).json({ error: error.message, code: error.code });
    }
    throw error;
  }
  const mergeDetails = await loadScopedMergeDetails(canonicalMediaId, scopeContext);
  const restoredDuplicate = await loadScopedMediaItem(duplicateMediaId, scopeContext);

  await logActivity(req, 'media.merge_revert', 'media', canonicalMediaId, {
    canonical_id: canonicalMediaId,
    duplicate_id: duplicateMediaId,
    media_type: canonical.media_type || null,
    repair_type: matchingEntry?.repair_type || 'duplicate_attach'
  });

  res.json({
    reverted: true,
    canonical: summarizeMergeSourceRow(await loadScopedMediaItem(canonicalMediaId, scopeContext)),
    duplicate: restoredDuplicate ? summarizeMergeSourceRow(restoredDuplicate) : matchingEntry?.merged || null,
    result,
    merge_details: mergeDetails
  });
}));

router.post('/:id/valuation-refresh', validate(mediaValuationRefreshSchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  if (!Number.isFinite(mediaId) || mediaId <= 0) {
    return res.status(400).json({ error: 'Invalid media id' });
  }

  const media = await loadScopedMediaItem(mediaId, scopeContext);
  if (!media) {
    return res.status(404).json({ error: 'Media item not found' });
  }

  const mode = String(req.body?.mode || 'live').trim().toLowerCase();
  if (mode === 'fixture' && process.env.NODE_ENV === 'production' && !requestHasPlaywrightBypass(req)) {
    return res.status(403).json({ error: 'Fixture valuation mode is not available in production' });
  }

  const config = await loadWorkspaceValuationIntegrationConfig(media.space_id || scopeContext?.spaceId || null);
  const asyncMode = shouldQueueImportByDefault(req);

  const runRefresh = async () => {
    const outcome = await refreshMediaValuation(media, config, { mode, httpClient: axios });
    let refreshedMedia = media;
    if (outcome?.matched && outcome?.valuation) {
      refreshedMedia = await persistMediaValuation(media.id, outcome.valuation);
    }
    return {
      ...outcome,
      media: refreshedMedia
    };
  };

  if (asyncMode) {
    const provider = mode === 'fixture'
      ? (config.priceChartingEnabled ? 'pricecharting' : (config.eBayBrowseEnabled ? 'ebay_browse' : 'pricecharting'))
      : (config.priceChartingEnabled ? 'pricecharting' : (config.eBayBrowseEnabled ? 'ebay_browse' : 'unknown'));
    const job = await valuationRefreshRequestStore.enqueue({
      actorId: req.user.id,
      jobType: 'valuation_refresh',
      provider,
      spaceId: media.space_id || scopeContext.spaceId,
      libraryId: media.library_id || scopeContext.libraryId || null,
      targetRef: { mediaIds: [mediaId], mode, importSource: 'manual' },
      progress: {
        total: 1,
        processed: 0,
        matched: 0,
        errorCount: 0
      }
    });
    const worker = startValuationRefreshDurableWorker();
    setImmediate(() => worker.runOnce({ jobId: job.id }).catch((error) => {
      console.error('Valuation refresh worker dispatch failed:', error.message);
    }));

    return res.status(202).json(buildQueuedJobResponse(job, provider));
  }

  try {
    const result = await runRefresh();
    await logActivity(req, 'media.valuation.refresh', 'media', mediaId, {
      title: media.title || null,
      provider: result.provider || null,
      matched: Boolean(result.matched),
      liveNetwork: Boolean(result.liveNetwork),
      fixture: Boolean(result.fixture),
      mode
    });
    return res.json({
      ok: true,
      queued: false,
      provider: result.provider,
      matched: Boolean(result.matched),
      liveNetwork: Boolean(result.liveNetwork),
      fixture: Boolean(result.fixture),
      valuation: result.valuation || null,
      media: result.media,
      lookupPlan: result.lookupPlan || null
    });
  } catch (error) {
    await logActivity(req, 'media.valuation.refresh.failed', 'media', mediaId, {
      title: media.title || null,
      detail: error.message || 'Valuation refresh failed',
      mode
    });
    return res.status(502).json({ error: error.message || 'Valuation refresh failed' });
  }
}));

router.get('/:id/variants', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  if (!Number.isFinite(mediaId) || mediaId <= 0) {
    return res.status(400).json({ error: 'Invalid media id' });
  }
  const mediaScopeParams = [mediaId];
  const mediaScopeClause = appendScopeSql(mediaScopeParams, scopeContext);
  const mediaResult = await pool.query(
    `SELECT id, media_type FROM media WHERE id = $1${mediaScopeClause}`,
    mediaScopeParams
  );
  const media = mediaResult.rows[0];
  if (!media) {
    return res.status(404).json({ error: 'Media item not found' });
  }
  if (media.media_type === 'tv_series') {
    const seasonsResult = await pool.query(
      `SELECT id, media_id, source, season_number, expected_episodes, available_episodes,
              is_complete, watch_state, watchlist, last_watched_at, created_at, updated_at
       FROM media_seasons
       WHERE media_id = $1
       ORDER BY season_number ASC`,
      [mediaId]
    );
    const rows = seasonsResult.rows.map((row) => ({
      id: row.id,
      media_id: row.media_id,
      source: row.source,
      source_item_key: `season:${row.season_number}`,
      edition: `Season ${row.season_number}`,
      season_number: row.season_number,
      expected_episodes: row.expected_episodes,
      available_episodes: row.available_episodes,
      is_complete: row.is_complete,
      watch_state: row.watch_state,
      watchlist: row.watchlist,
      last_watched_at: row.last_watched_at,
      created_at: row.created_at,
      updated_at: row.updated_at
    }));
    return res.json(rows);
  }
  const result = await pool.query(
    `SELECT id, media_id, source, source_item_key, source_media_id, source_part_id,
            edition, file_path, container, video_codec, audio_codec, resolution,
            video_width, video_height, audio_channels, duration_ms, runtime_minutes,
            created_at, updated_at
     FROM media_variants
     WHERE media_id = $1
     ORDER BY created_at DESC`,
    [mediaId]
  );
  res.json(result.rows);
}));

router.get('/:id/tv-seasons', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  if (!Number.isFinite(mediaId) || mediaId <= 0) {
    return res.status(400).json({ error: 'Invalid media id' });
  }
  const mediaParams = [mediaId];
  const mediaScopeClause = appendScopeSql(mediaParams, scopeContext);
  const mediaResult = await pool.query(
    `SELECT id, media_type FROM media WHERE id = $1${mediaScopeClause}`,
    mediaParams
  );
  const media = mediaResult.rows[0];
  if (!media) return res.status(404).json({ error: 'Media item not found' });
  if (media.media_type !== 'tv_series') {
    return res.status(400).json({ error: 'TV seasons are only available for TV series' });
  }
  const seasonsResult = await pool.query(
    `SELECT id, media_id, season_number, expected_episodes, available_episodes, is_complete,
            watch_state, watchlist, last_watched_at, source, created_at, updated_at
     FROM media_seasons
     WHERE media_id = $1
     ORDER BY season_number ASC`,
    [mediaId]
  );
  res.json({ mediaId, seasons: seasonsResult.rows });
}));

router.get('/:id/tv-seasons/:seasonNumber', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  const seasonNumber = Number(req.params.seasonNumber);
  if (!Number.isFinite(mediaId) || mediaId <= 0 || !Number.isInteger(seasonNumber) || seasonNumber <= 0) {
    return res.status(400).json({ error: 'Invalid media id or season number' });
  }
  const mediaParams = [mediaId];
  const mediaScopeClause = appendScopeSql(mediaParams, scopeContext);
  const mediaResult = await pool.query(
    `SELECT id, media_type, tmdb_id
     FROM media
     WHERE id = $1${mediaScopeClause}`,
    mediaParams
  );
  const media = mediaResult.rows[0];
  if (!media) return res.status(404).json({ error: 'Media item not found' });
  if (media.media_type !== 'tv_series') {
    return res.status(400).json({ error: 'TV season details are only available for TV series' });
  }
  const seasonResult = await pool.query(
    `SELECT id, media_id, season_number, expected_episodes, available_episodes, is_complete,
            watch_state, watchlist, last_watched_at, source, created_at, updated_at
     FROM media_seasons
     WHERE media_id = $1
       AND season_number = $2`,
    [mediaId, seasonNumber]
  );
  const season = seasonResult.rows[0];
  if (!season) {
    return res.status(404).json({ error: 'Season not found for media item' });
  }
  if (Number(season.expected_episodes) === 0) {
    const normalized = await pool.query(
      `UPDATE media_seasons
       SET expected_episodes = NULL
       WHERE media_id = $1
         AND season_number = $2
       RETURNING id, media_id, season_number, expected_episodes, available_episodes, is_complete,
                 watch_state, watchlist, last_watched_at, source, created_at, updated_at`,
      [mediaId, seasonNumber]
    );
    if (normalized.rows[0]) {
      Object.assign(season, normalized.rows[0]);
    }
  }

  const plexMetaResult = await pool.query(
    `SELECT "value"
     FROM media_metadata
     WHERE media_id = $1
       AND "key" = 'plex_item_key'
     LIMIT 1`,
    [mediaId]
  );
  const plexItemKey = plexMetaResult.rows[0]?.value || null;
  const plexRatingKey = parsePlexRatingKeyFromItemKey(plexItemKey);

  let tmdb = null;
  let plexEpisodeState = { watchedEpisodeNumbers: [], availableEpisodeNumbers: [] };
  const needsIntegrationConfig = Boolean(media.tmdb_id) || Boolean(plexRatingKey);
  const config = needsIntegrationConfig ? await loadScopedIntegrationConfig(scopeContext?.spaceId || null) : null;
  if (media.tmdb_id && config) {
    try {
      tmdb = await fetchTmdbTvSeasonDetails(media.tmdb_id, seasonNumber, config);
      const expected = Number(tmdb?.episode_count);
      if (Number.isInteger(expected) && expected > 0 && season.expected_episodes !== expected) {
        const updated = await pool.query(
          `UPDATE media_seasons
           SET expected_episodes = $3
           WHERE media_id = $1
             AND season_number = $2
           RETURNING id, media_id, season_number, expected_episodes, available_episodes, is_complete,
                     watch_state, watchlist, last_watched_at, source, created_at, updated_at`,
          [mediaId, seasonNumber, expected]
        );
        if (updated.rows[0]) {
          res.json({ mediaId, season: updated.rows[0], tmdb });
          return;
        }
      }
    } catch (_error) {
      tmdb = null;
    }
  }
  if (plexRatingKey && config?.plexApiUrl && config?.plexApiKey) {
    try {
      plexEpisodeState = await fetchPlexSeasonEpisodeStates(config, plexRatingKey, seasonNumber);
    } catch (_error) {
      plexEpisodeState = { watchedEpisodeNumbers: [], availableEpisodeNumbers: [] };
    }
  }
  if (tmdb && Array.isArray(tmdb.episodes)) {
    const watched = new Set(plexEpisodeState.watchedEpisodeNumbers || []);
    const available = new Set(plexEpisodeState.availableEpisodeNumbers || []);
    tmdb.episodes = tmdb.episodes.map((episode) => ({
      ...episode,
      watched: watched.has(Number(episode.episode_number)),
      in_library: available.has(Number(episode.episode_number))
    }));
  }

  const hasAllEpisodes = Number.isFinite(Number(season?.available_episodes))
    && Number.isFinite(Number(season?.expected_episodes))
    ? Number(season.available_episodes) >= Number(season.expected_episodes)
    : null;

  res.json({
    mediaId,
    season,
    tmdb,
    plex: {
      ratingKey: plexRatingKey,
      watchedEpisodeNumbers: plexEpisodeState.watchedEpisodeNumbers,
      availableEpisodeNumbers: plexEpisodeState.availableEpisodeNumbers
    },
    derived: {
      hasAllEpisodes
    }
  });
}));

router.put('/:id/tv-seasons', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  if (!Number.isFinite(mediaId) || mediaId <= 0) {
    return res.status(400).json({ error: 'Invalid media id' });
  }

  const rawSeasons = Array.isArray(req.body?.seasons) ? req.body.seasons : [];
  const seasons = [...new Set(
    rawSeasons
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value) && value > 0 && value <= 999)
  )].sort((a, b) => a - b);

  const mediaParams = [mediaId];
  const mediaScopeClause = appendScopeSql(mediaParams, scopeContext);
  const mediaResult = await pool.query(
    `SELECT id, media_type FROM media WHERE id = $1${mediaScopeClause}`,
    mediaParams
  );
  const media = mediaResult.rows[0];
  if (!media) {
    return res.status(404).json({ error: 'Media item not found' });
  }
  if (media.media_type !== 'tv_series') {
    return res.status(400).json({ error: 'TV seasons can only be set for TV series' });
  }

  const source = 'manual_tv_season';
  if (seasons.length > 0) {
    await pool.query(
      `DELETE FROM media_seasons
       WHERE media_id = $1
         AND source = $2
         AND season_number <> ALL($3::int[])`,
      [mediaId, source, seasons]
    );
  } else {
    await pool.query(
      `DELETE FROM media_seasons
       WHERE media_id = $1
         AND source = $2`,
      [mediaId, source]
    );
  }

  for (const season of seasons) {
    await pool.query(
      `INSERT INTO media_seasons (media_id, season_number, source)
       VALUES ($1, $2, $3)
       ON CONFLICT (media_id, season_number)
       DO UPDATE SET source = EXCLUDED.source`,
      [mediaId, season, source]
    );
  }

  await logActivity(req, 'media.tv_seasons.update', 'media', mediaId, {
    seasons
  });

  res.json({ ok: true, mediaId, seasons });
}));

router.patch('/:id/tv-seasons/:seasonNumber', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  const seasonNumber = Number(req.params.seasonNumber);
  if (!Number.isFinite(mediaId) || mediaId <= 0 || !Number.isInteger(seasonNumber) || seasonNumber <= 0) {
    return res.status(400).json({ error: 'Invalid media id or season number' });
  }

  const mediaParams = [mediaId];
  const mediaScopeClause = appendScopeSql(mediaParams, scopeContext);
  const mediaResult = await pool.query(
    `SELECT id, media_type FROM media WHERE id = $1${mediaScopeClause}`,
    mediaParams
  );
  const media = mediaResult.rows[0];
  if (!media) return res.status(404).json({ error: 'Media item not found' });
  if (media.media_type !== 'tv_series') {
    return res.status(400).json({ error: 'TV seasons can only be updated for TV series' });
  }

  const raw = req.body || {};
  const updates = {};
  if (raw.expected_episodes !== undefined) {
    const val = raw.expected_episodes === null || raw.expected_episodes === '' ? null : Number(raw.expected_episodes);
    if (val !== null && (!Number.isInteger(val) || val < 0)) {
      return res.status(400).json({ error: 'expected_episodes must be a non-negative integer or null' });
    }
    updates.expected_episodes = val;
  }
  if (raw.available_episodes !== undefined) {
    const val = raw.available_episodes === null || raw.available_episodes === '' ? null : Number(raw.available_episodes);
    if (val !== null && (!Number.isInteger(val) || val < 0)) {
      return res.status(400).json({ error: 'available_episodes must be a non-negative integer or null' });
    }
    updates.available_episodes = val;
  }
  if (raw.is_complete !== undefined) {
    updates.is_complete = Boolean(raw.is_complete);
  }
  if (raw.watchlist !== undefined) {
    updates.watchlist = Boolean(raw.watchlist);
  }
  if (raw.watch_state !== undefined) {
    const state = String(raw.watch_state || '').trim().toLowerCase();
    if (!TV_WATCH_STATES.has(state)) {
      return res.status(400).json({ error: 'watch_state must be one of unwatched, in_progress, completed' });
    }
    updates.watch_state = state;
  }
  if (raw.last_watched_at !== undefined) {
    if (raw.last_watched_at === null || raw.last_watched_at === '') {
      updates.last_watched_at = null;
    } else {
      const parsed = new Date(raw.last_watched_at);
      if (Number.isNaN(parsed.getTime())) {
        return res.status(400).json({ error: 'last_watched_at must be a valid date or null' });
      }
      updates.last_watched_at = parsed.toISOString();
    }
  }

  if (Object.keys(updates).length === 0) {
    return res.status(400).json({ error: 'No season fields provided for update' });
  }

  const existing = await pool.query(
    `SELECT id FROM media_seasons WHERE media_id = $1 AND season_number = $2`,
    [mediaId, seasonNumber]
  );
  if (existing.rows.length === 0) {
    await pool.query(
      `INSERT INTO media_seasons (media_id, season_number, source)
       VALUES ($1, $2, $3)`,
      [mediaId, seasonNumber, 'manual_tv_season']
    );
  }

  const setParts = [];
  const values = [];
  Object.entries(updates).forEach(([key, value], idx) => {
    setParts.push(`${key} = $${idx + 1}`);
    values.push(value);
  });
  values.push(mediaId, seasonNumber);
  const updated = await pool.query(
    `UPDATE media_seasons
     SET ${setParts.join(', ')}
     WHERE media_id = $${values.length - 1}
       AND season_number = $${values.length}
     RETURNING id, media_id, season_number, expected_episodes, available_episodes,
               is_complete, watch_state, watchlist, last_watched_at, source, created_at, updated_at`,
    values
  );

  await logActivity(req, 'media.tv_season.update', 'media', mediaId, {
    season_number: seasonNumber,
    updates
  });

  res.json({ ok: true, mediaId, season: updated.rows[0] });
}));

// ── TMDB search ───────────────────────────────────────────────────────────────

router.post('/search-tmdb', validate(simpleSearchSchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const { title, year, mediaType } = req.body;
  const config = await loadScopedIntegrationConfig(scopeContext?.spaceId || null);
  const normalizedType = mediaType === 'tv' ? 'tv' : 'movie';
  const results = await searchTmdbMovie(title, year, config, normalizedType);
  res.json(results);
}));

router.post('/tmdb/trace-match', validate(simpleSearchSchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const { title, year, mediaType } = req.body;
  const lookupTitle = title;
  const config = await loadScopedIntegrationConfig(scopeContext?.spaceId || null);
  const normalizedType = mediaType === 'tv' ? 'tv' : 'movie';
  const searchResults = await searchTmdbMovie(lookupTitle, year, config, normalizedType);
  const scored = searchResults.map((row) => {
    const score = scoreTmdbMatchCandidate(row, lookupTitle, year);
    return {
      id: row.id || null,
      title: row.title || row.name || null,
      original_title: row.original_title || row.original_name || null,
      release_date: row.release_date || row.first_air_date || null,
      release_year: row.release_year || score.candidateYear,
      vote_average: row.vote_average ?? row.rating ?? null,
      vote_count: row.vote_count ?? null,
      overview: row.overview || null,
      poster_path: row.poster_path || null,
      tmdb_media_type: row.tmdb_media_type || normalizedType,
      score: score.score
    };
  });
  const chosen = pickBestTmdbMatch(searchResults, lookupTitle, year);
  res.json({
    title: lookupTitle,
    year: Number.isFinite(Number(year)) ? Number(year) : null,
    mediaType: normalizedType,
    chosen: chosen ? {
      id: chosen.id || null,
      title: chosen.title || chosen.name || null,
      original_title: chosen.original_title || chosen.original_name || null,
      release_date: chosen.release_date || chosen.first_air_date || null,
      release_year: chosen.release_year || parseYear(chosen.release_date || chosen.first_air_date || ''),
      vote_average: chosen.vote_average ?? chosen.rating ?? null,
      vote_count: chosen.vote_count ?? null,
      tmdb_media_type: chosen.tmdb_media_type || normalizedType
    } : null,
    candidates: scored
  });
}));

router.get('/tmdb/:id/details', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const movieId = Number(req.params.id);
  if (!Number.isFinite(movieId) || movieId <= 0) {
    return res.status(400).json({ error: 'Valid numeric TMDB id is required' });
  }
  const config = await loadScopedIntegrationConfig(scopeContext?.spaceId || null);
  const normalizedType = req.query.mediaType === 'tv' ? 'tv' : 'movie';
  const details = await fetchTmdbMovieDetails(movieId, config, normalizedType);
  res.json(details);
}));

router.get('/tmdb/:id/trace', asyncHandler(async (req, res) => {
  const tmdbId = Number(req.params.id);
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) {
    return res.status(400).json({ error: 'Valid numeric TMDB id is required' });
  }
  const scopeContext = resolveScopeContext(req);
  const normalizedType = req.query.mediaType === 'tv' ? 'tv' : 'movie';
  const limitRaw = Number(req.query?.limit);
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(50, limitRaw)) : 20;
  const params = [tmdbId, normalizedType, limit];
  const scopeClause = appendScopeSql(params, scopeContext, {
    spaceColumn: 'm.space_id',
    libraryColumn: 'm.library_id'
  });
  const result = await pool.query(
    `SELECT
       m.id,
       m.title,
       m.original_title,
       m.year,
       m.media_type,
       m.tmdb_id,
       m.tmdb_media_type,
       m.tmdb_url,
       m.import_source,
       m.library_id,
       m.space_id,
       MAX(CASE WHEN mm."key" = 'plex_guid' THEN mm."value" END) AS plex_guid,
       MAX(CASE WHEN mm."key" = 'plex_item_key' THEN mm."value" END) AS plex_item_key,
       MAX(CASE WHEN mm."key" = 'plex_section_id' THEN mm."value" END) AS plex_section_id
     FROM media m
     LEFT JOIN media_metadata mm
       ON mm.media_id = m.id
      AND mm."key" IN ('plex_guid', 'plex_item_key', 'plex_section_id')
     WHERE m.tmdb_id = $1
       AND COALESCE(m.tmdb_media_type, 'movie') = $2
       ${scopeClause}
     GROUP BY
       m.id, m.title, m.original_title, m.year, m.media_type, m.tmdb_id,
       m.tmdb_media_type, m.tmdb_url, m.import_source, m.library_id, m.space_id
     ORDER BY lower(m.title) ASC, m.id ASC
     LIMIT $3`,
    params
  );
  res.json({
    tmdb_id: tmdbId,
    tmdb_media_type: normalizedType,
    count: result.rows.length,
    items: result.rows
  });
}));

router.post('/enrich/book/search', validate(titleAuthorSearchSchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const { title, author } = req.body;
  const config = await loadScopedIntegrationConfig(scopeContext?.spaceId || null);
  const matches = await searchBooksByTitle(title, config, 10, String(author || '').trim());
  res.json({ provider: config.booksProvider || 'googlebooks', matches });
}));

router.post('/enrich/audio/search', validate(titleArtistSearchSchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const { title, artist } = req.body;
  const config = await loadScopedIntegrationConfig(scopeContext?.spaceId || null);
  const matches = await searchAudioByTitle(title, config, 10, String(artist || '').trim());
  res.json({ provider: config.audioProvider || 'discogs', matches });
}));

router.post('/enrich/game/search', validate(simpleSearchSchema.pick({ title: true })), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const { title } = req.body;
  const config = await loadScopedIntegrationConfig(scopeContext?.spaceId || null);
  const matches = await searchGamesByTitle(title, config, 10);
  res.json({ provider: config.gamesProvider || 'igdb', matches });
}));

router.post('/enrich/comic/search', validate(comicLookupSchema), asyncHandler(async (req, res) => {
  const { spaceId, libraryId } = resolveScopeContext(req);
  const { title, mediaId } = req.body;
  const config = await loadScopedIntegrationConfig(spaceId || null);
  const provider = String(config.comicsProvider || 'metron').trim().toLowerCase();
  if (provider === 'comicvine' && mediaId) {
    if (!spaceId || !libraryId || extractScopeHints(req).hasHints || req.authContext?.type !== 'session') {
      return res.status(403).json({ error: 'An active library browser session is required for Comic Vine identity lookup.' });
    }
    const workspaceConfig = await loadWorkspaceComicsIntegrationConfig(spaceId);
    if (String(workspaceConfig.comicsProvider).toLowerCase() !== 'comicvine') {
      return res.status(409).json({ error: 'Select Comic Vine in the workspace Comics integration before looking up this issue.' });
    }
    const result = await comicVineIdentityReview.lookup({ scope: { spaceId, libraryId }, actorId: req.user.id, mediaId }, workspaceConfig, title);
    res.set('Cache-Control', 'no-store');
    if (!result.matches.length && result.review.length) {
      return res.status(409).json({
        error: 'Open Dashboard Review → Comic Vine identities to review this issue.',
        provider,
        ...result
      });
    }
    return res.json({ provider, ...result });
  }
  const matches = await searchComicsByTitle(title, config, 10);
  return res.json({ provider, matches });
}));

// ── UPC lookup ────────────────────────────────────────────────────────────────

function normalizeBarcodeLookupCode(value) {
  return String(value || '')
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, '')
    .replace(/[^0-9A-Za-z-]/g, '')
    .trim();
}

function formatScannerCatalogMatch(row = {}, barcode = '', symbology = '') {
  const typeDetails = row.type_details && typeof row.type_details === 'object' ? row.type_details : {};
  return {
    id: `media:${row.id}`,
    source: 'catalog',
    match_type: 'existing_media',
    media_id: Number(row.id || 0) || null,
    title: row.title || '',
    normalizedTitle: row.title || '',
    searchTitle: row.title || '',
    description: row.overview || null,
    image: row.poster_path || null,
    upc: row.upc || barcode || null,
    barcode: barcode || row.upc || null,
    symbology: symbology || null,
    mediaTypeGuess: row.media_type || null,
    media_type: row.media_type || null,
    year: row.year || null,
    already_imported: true,
    typeDetails,
    type_details: typeDetails,
    media: normalizeMediaRecord(row)
  };
}

async function lookupCatalogMediaByBarcode({ barcode, mediaType = null, scopeContext = null, limit = 10, symbology = '' }) {
  const code = normalizeBarcodeLookupCode(barcode);
  if (!code) return [];
  const digits = code.replace(/\D+/g, '');
  const normalizedMediaType = normalizeScannerLookupMediaType(mediaType);
  const params = [code, digits || code];
  let typeClause = '';
  if (normalizedMediaType) {
    params.push(normalizedMediaType);
    typeClause = `AND COALESCE(m.media_type, 'movie') = $${params.length}`;
  }
  const scopeClause = appendScopeSql(params, scopeContext, {
    spaceColumn: 'm.space_id',
    libraryColumn: 'm.library_id'
  });
  params.push(Math.max(1, Math.min(25, Number(limit || 10))));
  const limitParam = `$${params.length}`;
  const result = await pool.query(
    `SELECT DISTINCT m.*, m.cast_members AS cast
       FROM media m
       LEFT JOIN media_metadata mm ON mm.media_id = m.id
      WHERE (
            COALESCE(m.upc, '') = $1
         OR regexp_replace(COALESCE(m.upc, ''), '\\D+', '', 'g') = $2
         OR COALESCE(m.type_details->>'isbn', '') = $1
         OR regexp_replace(COALESCE(m.type_details->>'isbn', ''), '\\D+', '', 'g') = $2
         OR (
              mm."key" IN ('upc', 'ean', 'ean_upc', 'isbn', 'barcode')
          AND (mm."value" = $1 OR regexp_replace(COALESCE(mm."value", ''), '\\D+', '', 'g') = $2)
            )
          )
        ${typeClause}
        ${scopeClause}
      ORDER BY m.updated_at DESC NULLS LAST, m.id DESC
      LIMIT ${limitParam}`,
    params
  );
  return result.rows.map((row) => formatScannerCatalogMatch(row, code, symbology));
}

function normalizeScannerProviderMatch(match = {}, barcode = '', symbology = '', options = {}) {
  const provider = String(options.provider || match.source || 'barcode_provider').trim() || 'barcode_provider';
  const index = Number.isInteger(options.index) && options.index >= 0 ? options.index : null;
  const rawId = match.raw?.id || match.raw?.product_id || match.raw?.asin || match.raw?.mpn || match.raw?.model || null;
  const idParts = [
    provider,
    match.upc || barcode || 'unknown',
    rawId || match.title || 'candidate',
    index === null ? '' : index
  ].map((part) => String(part || '').trim()).filter(Boolean);
  return {
    ...match,
    id: match.id || `barcode:${idParts.join(':')}`,
    source: match.source || provider,
    match_type: match.match_type || 'provider_candidate',
    media_id: match.media_id ?? null,
    media_type: match.media_type || match.mediaTypeGuess || null,
    barcode: barcode || match.upc || null,
    symbology: symbology || null,
    already_imported: Boolean(match.already_imported),
    provider_candidate_index: index
  };
}

async function lookupProviderMatchesForBarcode({ barcode, mediaType = null, config, limit = 10, symbology = '' }) {
  const upc = normalizeBarcodeLookupCode(barcode);
  const normalizedMediaType = normalizeScannerLookupMediaType(mediaType);
  const directBookIsbn = normalizeIsbn(upc);

  if (directBookIsbn) {
    const directBookMatches = await searchBooksByIsbn(directBookIsbn, config, Math.min(5, limit));
    return {
      provider: 'books:isbn-direct',
      request: {
        provider: 'books:isbn-direct',
        isbn: directBookIsbn
      },
      matches: directBookMatches.length
        ? directBookMatches.map((book, index) => normalizeScannerProviderMatch({
            title: book?.title || '',
            normalizedTitle: book?.title || '',
            searchTitle: book?.title || '',
            description: book?.overview || null,
            image: book?.poster_path || null,
            upc: upc || null,
            mediaTypeGuess: 'book',
            year: book?.year || null,
            source: 'books:isbn-direct',
            typeDetails: {
              author: book?.type_details?.author || null,
              isbn: directBookIsbn,
              format: book?.type_details?.edition || null,
              series: null,
              season_number: null,
              publisher: book?.type_details?.publisher || null
            },
            book
          }, upc, symbology, { provider: 'books:isbn-direct', index }))
        : []
    };
  }

  const {
    barcodeProvider,
    barcodeApiUrl,
    barcodeQueryParam,
    barcodeApiKey,
    barcodeApiKeyHeader
  } = config;
  if (!barcodeApiUrl) {
    return {
      provider: barcodeProvider,
      request: { provider: barcodeProvider, configured: false },
      matches: []
    };
  }

  const headers = {};
  if (barcodeApiKey) headers[barcodeApiKeyHeader] = barcodeApiKey;
  const request = {
    provider: barcodeProvider,
    url: barcodeApiUrl,
    params: { [barcodeQueryParam]: upc },
    headerNames: Object.keys(headers)
  };
  const barcodeResponse = await axios.get(barcodeApiUrl, {
    params: { [barcodeQueryParam]: upc },
    headers,
    timeout: 15000
  });

  const barcodeMatches = normalizeBarcodeMatches(barcodeResponse.data);
  const enrichedMatches = [];
  for (const [index, match] of barcodeMatches.slice(0, Math.max(1, Math.min(25, limit))).entries()) {
    let book = null;
    let typeEnrichment = null;
    let tmdb = null;
    const effectiveMediaType = normalizedMediaType || match.mediaTypeGuess || null;
    const queryTitle = String(match?.searchTitle || match?.normalizedTitle || match?.title || '').trim();

    try {
      if (effectiveMediaType === 'book') {
        const isbn = String(match?.typeDetails?.isbn || '').trim();
        const author = String(match?.typeDetails?.author || '').trim();
        let bookResults = [];
        if (isbn) bookResults = await searchBooksByIsbn(isbn, config, 5);
        if (!bookResults.length && queryTitle) {
          bookResults = await searchBooksByTitle(queryTitle, config, 5, author);
        }
        book = bookResults[0] || null;
      } else if (effectiveMediaType === 'audio' && queryTitle) {
        const audioResults = await searchAudioByTitle(queryTitle, config, 5, String(match?.typeDetails?.author || '').trim());
        typeEnrichment = audioResults[0] || null;
      } else if (effectiveMediaType === 'game' && queryTitle) {
        const gameResults = await searchGamesByTitle(queryTitle, config, 5);
        typeEnrichment = gameResults[0] || null;
      } else if (effectiveMediaType === 'comic_book' && queryTitle) {
        const comicResults = await searchComicsByTitle(queryTitle, config, 5);
        typeEnrichment = comicResults[0] || null;
      } else if (queryTitle) {
        const tmdbSearchType = effectiveMediaType === 'tv_series' || effectiveMediaType === 'tv_episode' || match.mediaTypeGuess === 'tv_series'
          ? 'tv'
          : 'movie';
        const tmdbResults = await searchTmdbMovie(queryTitle, undefined, config, tmdbSearchType);
        tmdb = tmdbResults[0] || null;
      }
    } catch (error) {
      logError('Barcode provider enrichment failed', error, {
        stage: 'scanner_barcode_lookup',
        mediaType: effectiveMediaType,
        provider: barcodeProvider
      });
    }

    enrichedMatches.push(normalizeScannerProviderMatch({ ...match, book, typeEnrichment, tmdb }, upc, symbology, {
      provider: barcodeProvider,
      index
    }));
  }

  return { provider: barcodeProvider, request, matches: enrichedMatches };
}

function pickScannerField(...values) {
  for (const value of values) {
    if (value === undefined || value === null) continue;
    const text = String(value).trim();
    if (text) return value;
  }
  return null;
}

function normalizeScannerLookupMediaType(mediaType = null) {
  const raw = String(mediaType || '').trim().toLowerCase();
  if (!raw || raw === 'other') return null;
  return normalizeMediaType(raw, null);
}

function buildImportItemFromBarcodeMatch({ match = {}, barcode = '', mediaType = null, scopeContext = null }) {
  const source = match.book || match.typeEnrichment || match.tmdb || {};
  const typeDetails = match.typeDetails || match.type_details || {};
  const normalizedMediaType = normalizeMediaType(mediaType || match.media_type || match.mediaTypeGuess || 'movie', 'movie');
  const normalizedTmdbType = normalizedMediaType === 'tv_series' || normalizedMediaType === 'tv_episode' ? 'tv' : 'movie';
  const upc = normalizeBarcodeLookupCode(match.upc || match.barcode || barcode);
  const title = String(pickScannerField(source.title, match.normalizedTitle, match.title, match.searchTitle) || '').trim();
  const sourceTypeDetails = source.type_details || {};
  const mergedTypeDetails = {
    ...typeDetails,
    ...sourceTypeDetails,
    provider_name: typeDetails.provider_name || sourceTypeDetails.provider_name || match.source || 'barcode_provider',
    provider_item_id: typeDetails.provider_item_id || sourceTypeDetails.provider_item_id || source.id || match.id || null
  };
  if (normalizedMediaType === 'book') {
    mergedTypeDetails.isbn = mergedTypeDetails.isbn || normalizeIsbn(upc) || null;
  }

  return {
    title,
    media_type: normalizedMediaType,
    original_title: source.original_title || source.original_name || null,
    release_date: source.release_date || null,
    year: source.year || match.year || parseYear(source.release_date) || null,
    format: source.format || match.format || null,
    owned_formats: source.owned_formats || null,
    genre: source.genre || null,
    director: source.director || null,
    cast: source.cast || null,
    rating: source.rating ?? source.vote_average ?? null,
    user_rating: null,
    tmdb_id: source.id && match.tmdb ? source.id : (source.tmdb_id || null),
    tmdb_media_type: source.tmdb_media_type || (match.tmdb ? normalizedTmdbType : null),
    tmdb_url: source.tmdb_url || source.external_url || null,
    poster_path: source.poster_path || source.image || match.image || null,
    backdrop_path: source.backdrop_path || null,
    overview: source.overview || source.description || match.description || null,
    trailer_url: source.trailer_url || null,
    runtime: source.runtime || null,
    upc: upc || null,
    type_details: mergedTypeDetails,
    library_id: scopeContext?.libraryId || null,
    space_id: scopeContext?.spaceId || null,
    identifiers: {
      isbn: normalizeIsbn(mergedTypeDetails.isbn || ''),
      eanUpc: upc || '',
      asin: ''
    }
  };
}

async function loadScopedMediaRecordById(mediaId, scopeContext = null) {
  const params = [mediaId];
  const scopeClause = appendScopeSql(params, scopeContext);
  const result = await pool.query(
    `SELECT *, cast_members AS cast
       FROM media
      WHERE id = $1${scopeClause}
      LIMIT 1`,
    params
  );
  return result.rows[0] || null;
}

router.post('/lookup-upc', validate(upcLookupSchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const { upc, mediaType } = req.body;

  const config = await loadScopedIntegrationConfig(scopeContext?.spaceId || null);
  const { barcodeProvider, barcodeApiUrl, barcodeQueryParam, barcodeApiKey, barcodeApiKeyHeader } = config;
  const directBookIsbn = normalizeIsbn(upc);

  if (directBookIsbn) {
    try {
      const directBookMatches = await searchBooksByIsbn(directBookIsbn, config, 5);
      return res.json({
        provider: 'books:isbn-direct',
        request: {
          provider: 'books:isbn-direct',
          isbn: directBookIsbn
        },
        matches: directBookMatches.length
          ? directBookMatches.map((book) => ({
            title: book?.title || '',
            normalizedTitle: book?.title || '',
            searchTitle: book?.title || '',
            description: book?.overview || null,
            image: book?.poster_path || null,
            upc: String(upc || '').trim() || null,
            mediaTypeGuess: 'book',
            year: book?.year || null,
            source: 'books:isbn-direct',
            typeDetails: {
              author: book?.type_details?.author || null,
              isbn: directBookIsbn,
              format: book?.type_details?.edition || null,
              series: null,
              season_number: null,
              publisher: book?.type_details?.publisher || null
            },
            book
          }))
          : []
      });
    } catch (error) {
      if ((error?.status || 500) >= 400 && (error?.status || 500) < 500) {
        return res.status(error.status || 400).json({
          error: error?.message || 'Book enrichment failed',
          detail: 'Direct ISBN lookup failed',
          stage: 'book_isbn_direct',
          request: {
            mediaType,
            isbn: directBookIsbn
          }
        });
      }
    }
  }

  if (!barcodeApiUrl) {
    return res.status(400).json({ error: 'Barcode API URL is not configured', provider: barcodeProvider });
  }

  const headers = {};
  if (barcodeApiKey) headers[barcodeApiKeyHeader] = barcodeApiKey;
  const barcodeRequest = {
    provider: barcodeProvider,
    url: barcodeApiUrl,
    params: { [barcodeQueryParam]: upc },
    headerNames: Object.keys(headers)
  };

  let barcodeResponse;
  try {
    barcodeResponse = await axios.get(barcodeApiUrl, {
      params: { [barcodeQueryParam]: upc },
      headers,
      timeout: 15000
    });
  } catch (error) {
    const detail = error?.response?.data?.message
      || error?.response?.data?.error
      || error?.response?.data?.detail
      || error?.message
      || 'Barcode lookup failed';
    return res.status(error?.response?.status || 400).json({
      error: detail,
      detail: 'Barcode provider request failed',
      stage: 'barcode_provider',
      request: barcodeRequest
    });
  }

  const barcodeMatches = normalizeBarcodeMatches(barcodeResponse.data);
  const enrichedMatches = [];

  for (const match of barcodeMatches.slice(0, 6)) {
    let book = null;
    let typeEnrichment = null;
    let tmdb = null;
    const effectiveMediaType = mediaType || match.mediaTypeGuess || null;

    if (effectiveMediaType === 'book') {
      try {
        const isbn = String(match?.typeDetails?.isbn || '').trim();
        const author = String(match?.typeDetails?.author || '').trim();
        const queryTitle = String(match?.searchTitle || match?.normalizedTitle || match?.title || '').trim();
        let bookResults = [];
        if (isbn) {
          bookResults = await searchBooksByIsbn(isbn, config, 5);
        }
        if (!bookResults.length && queryTitle) {
          bookResults = await searchBooksByTitle(queryTitle, config, 5, author);
        }
        book = bookResults[0] || null;
      } catch (error) {
        if ((error?.status || 500) >= 400 && (error?.status || 500) < 500) {
          return res.status(error.status || 400).json({
            error: error?.message || 'Book enrichment failed',
            detail: 'Book enrichment request failed',
            stage: 'book_enrichment',
            request: {
              mediaType: effectiveMediaType,
              queryTitle,
              isbn,
              author
            }
          });
        }
      }
    } else if (effectiveMediaType === 'audio') {
      try {
        const queryTitle = String(match?.searchTitle || match?.normalizedTitle || match?.title || '').trim();
        if (queryTitle) {
          const audioResults = await searchAudioByTitle(queryTitle, config, 5, String(match?.typeDetails?.author || '').trim());
          typeEnrichment = audioResults[0] || null;
        }
      } catch (error) {
        if ((error?.status || 500) >= 400 && (error?.status || 500) < 500) {
          const queryTitle = String(match?.searchTitle || match?.normalizedTitle || match?.title || '').trim();
          return res.status(error.status || 400).json({
            error: error?.message || 'Audio enrichment failed',
            detail: 'Audio enrichment request failed',
            stage: 'audio_enrichment',
            request: {
              mediaType: effectiveMediaType,
              queryTitle
            }
          });
        }
      }
    } else if (effectiveMediaType === 'game') {
      try {
        const queryTitle = String(match?.searchTitle || match?.normalizedTitle || match?.title || '').trim();
        if (queryTitle) {
          const gameResults = await searchGamesByTitle(queryTitle, config, 5);
          typeEnrichment = gameResults[0] || null;
        }
      } catch (error) {
        if ((error?.status || 500) >= 400 && (error?.status || 500) < 500) {
          const queryTitle = String(match?.searchTitle || match?.normalizedTitle || match?.title || '').trim();
          return res.status(error.status || 400).json({
            error: error?.message || 'Game enrichment failed',
            detail: 'Game enrichment request failed',
            stage: 'game_enrichment',
            request: {
              mediaType: effectiveMediaType,
              queryTitle
            }
          });
        }
      }
    } else if (effectiveMediaType === 'comic_book') {
      try {
        const queryTitle = String(match?.searchTitle || match?.normalizedTitle || match?.title || '').trim();
        if (queryTitle) {
          const comicResults = await searchComicsByTitle(queryTitle, config, 5);
          typeEnrichment = comicResults[0] || null;
        }
      } catch (error) {
        if ((error?.status || 500) >= 400 && (error?.status || 500) < 500) {
          const queryTitle = String(match?.searchTitle || match?.normalizedTitle || match?.title || '').trim();
          return res.status(error.status || 400).json({
            error: error?.message || 'Comic enrichment failed',
            detail: 'Comic enrichment request failed',
            stage: 'comic_enrichment',
            request: {
              mediaType: effectiveMediaType,
              queryTitle
            }
          });
        }
      }
    } else if (match.title) {
      try {
        const tmdbSearchType = effectiveMediaType === 'tv_series' || effectiveMediaType === 'tv_episode' || match.mediaTypeGuess === 'tv_series'
          ? 'tv'
          : 'movie';
        const queryTitle = String(match?.searchTitle || match?.normalizedTitle || match?.title || '').trim();
        const tmdbResults = await searchTmdbMovie(queryTitle, undefined, config, tmdbSearchType);
        tmdb = tmdbResults[0] || null;
      } catch (error) {
        if ((error?.status || 500) >= 400 && (error?.status || 500) < 500) {
          return res.status(error.status || 400).json({
            error: error?.message || 'TMDB enrichment failed',
            detail: 'TMDB enrichment request failed',
            stage: 'tmdb_enrichment',
            request: {
              mediaType: effectiveMediaType,
              tmdbType: effectiveMediaType === 'tv_series' || effectiveMediaType === 'tv_episode' || match.mediaTypeGuess === 'tv_series' ? 'tv' : 'movie',
              queryTitle: String(match?.searchTitle || match?.normalizedTitle || match?.title || '').trim()
            }
          });
        }
      }
    }
    enrichedMatches.push({ ...match, book, typeEnrichment, tmdb });
  }

  res.json({ provider: barcodeProvider, upc, matches: enrichedMatches });
}));

// ── Cover upload ──────────────────────────────────────────────────────────────

router.post('/upload-cover', memoryImageUpload.single('cover'), asyncHandler(async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded' });
  }
  const uploadFilename = sanitizeUploadFilename(req.file.originalname);
  const stored = await uploadBuffer(req.file.buffer, uploadFilename, req.file.mimetype);
  res.json({ path: stored.url, provider: stored.provider });
}));

async function resolveEditableMediaForUser({ req, mediaId, scopeContext }) {
  const unrestrictedParams = [mediaId];
  const unrestrictedScopeClause = appendScopeSql(unrestrictedParams, scopeContext);
  const unrestricted = await pool.query(
    `SELECT id, library_id, space_id, signed_by, signed_role, signed_on, signed_at, signed_proof_path
     FROM media
     WHERE id = $1${unrestrictedScopeClause}
     LIMIT 1`,
    unrestrictedParams
  );
  if (unrestricted.rows.length === 0) {
    return { status: 404, row: null };
  }

  const editableParams = [mediaId];
  let ownerClause = '';
  if (req.user.role !== 'admin') {
    editableParams.push(req.user.id);
    ownerClause = ` AND added_by = $${editableParams.length}`;
  }
  const editableScopeClause = appendScopeSql(editableParams, scopeContext);
  const editable = await pool.query(
    `SELECT id, library_id, space_id, signed_by, signed_role, signed_on, signed_at, signed_proof_path
     FROM media
     WHERE id = $1${ownerClause}${editableScopeClause}
     LIMIT 1`,
    editableParams
  );
  if (editable.rows.length === 0) {
    return { status: 403, row: null };
  }
  return { status: 200, row: editable.rows[0] };
}

router.get('/:id/signatures', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  if (!Number.isFinite(mediaId) || mediaId <= 0) {
    return res.status(400).json({ error: 'Invalid media id' });
  }
  const media = await loadScopedMediaItem(mediaId, scopeContext);
  if (!media) return res.status(404).json({ error: 'Media item not found' });
  res.json({ media_id: media.id, signatures: media.signatures || [] });
}));

router.post('/:id/signatures', validate(signatureRecordCreateSchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  if (!Number.isFinite(mediaId) || mediaId <= 0) {
    return res.status(400).json({ error: 'Invalid media id' });
  }
  const access = await resolveEditableMediaForUser({ req, mediaId, scopeContext });
  if (access.status === 404) return res.status(404).json({ error: 'Media item not found' });
  if (access.status === 403) return res.status(403).json({ error: 'Not authorized to edit this media item' });
  const signature = await createSignatureRecord(pool, {
    ownerType: 'media',
    ownerId: mediaId,
    libraryId: access.row.library_id || null,
    spaceId: access.row.space_id || null,
    createdBy: req.user.id,
    signature: req.body,
    isPrimary: req.body.is_primary === true
  });
  if (!signature) return res.status(400).json({ error: 'At least one signature detail is required' });
  const media = await syncMediaLegacyFieldsFromSignatures(mediaId);
  await logActivity(req, 'media.signature.create', 'media', mediaId, {
    signatureRecordId: signature.id,
    isPrimary: signature.is_primary === true
  });
  res.status(201).json({ media, signatures: media?.signatures || [], signature });
}));

router.patch('/:id/signatures/:signatureId', validate(signatureRecordUpdateSchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  const signatureId = Number(req.params.signatureId);
  if (!Number.isFinite(mediaId) || mediaId <= 0 || !Number.isFinite(signatureId) || signatureId <= 0) {
    return res.status(400).json({ error: 'Invalid media/signature id' });
  }
  const access = await resolveEditableMediaForUser({ req, mediaId, scopeContext });
  if (access.status === 404) return res.status(404).json({ error: 'Media item not found' });
  if (access.status === 403) return res.status(403).json({ error: 'Not authorized to edit this media item' });
  const signature = await updateSignatureRecord(pool, {
    ownerType: 'media',
    ownerId: mediaId,
    signatureId,
    libraryId: access.row.library_id || null,
    spaceId: access.row.space_id || null,
    signature: req.body,
    isPrimary: req.body.is_primary === true
  });
  if (!signature) return res.status(404).json({ error: 'Signature record not found' });
  const media = await syncMediaLegacyFieldsFromSignatures(mediaId);
  await logActivity(req, 'media.signature.update', 'media', mediaId, {
    signatureRecordId: signature.id,
    isPrimary: signature.is_primary === true
  });
  res.json({ media, signatures: media?.signatures || [], signature });
}));

router.post('/:id/signatures/:signatureId/proof', memoryImageUpload.single('proof'), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  const signatureId = Number(req.params.signatureId);
  if (!Number.isFinite(mediaId) || mediaId <= 0 || !Number.isFinite(signatureId) || signatureId <= 0) {
    return res.status(400).json({ error: 'Invalid media/signature id' });
  }
  if (!req.file) return res.status(400).json({ error: 'Proof image file is required' });
  const access = await resolveEditableMediaForUser({ req, mediaId, scopeContext });
  if (access.status === 404) return res.status(404).json({ error: 'Media item not found' });
  if (access.status === 403) return res.status(403).json({ error: 'Not authorized to edit this media item' });
  const currentSignatures = await loadSignatureRecordsForOwner(pool, { ownerType: 'media', ownerId: mediaId });
  const existingSignature = currentSignatures.find((signature) => Number(signature.id) === signatureId) || null;
  if (!existingSignature) return res.status(404).json({ error: 'Signature record not found' });
  const uploadFilename = sanitizeUploadFilename(req.file.originalname);
  const stored = await uploadBuffer(req.file.buffer, uploadFilename, req.file.mimetype);
  const proofMutation = await addSignatureProof(pool, {
    ownerType: 'media',
    ownerId: mediaId,
    signatureId,
    proofPath: stored.url,
    proofType: req.body.proof_type,
    label: req.body.label,
    notes: req.body.notes,
    provider: stored.provider,
    originalFilename: uploadFilename,
    mimeType: req.file.mimetype,
    createdBy: req.user.id
  });
  const signature = proofMutation?.signature || null;
  if (!signature) return res.status(404).json({ error: 'Signature record not found' });
  const media = await syncMediaLegacyFieldsFromSignatures(mediaId);
  await logActivity(req, existingSignature.proof_path ? 'media.signature.proof.add' : 'media.signature.proof.upload', 'media', mediaId, {
    signatureRecordId: signature.id,
    nextPath: stored.url,
    proofId: proofMutation?.proof?.id || null,
    provider: stored.provider
  });
  res.json({
    media,
    signatures: media?.signatures || [],
    signature,
    proof: proofMutation?.proof || null,
    proof_path: signature.proof_path || null,
    signed_proof_path: media?.signed_proof_path || null,
    provider: stored.provider
  });
}));

router.patch('/:id/signatures/:signatureId/proofs/:proofId', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  const signatureId = Number(req.params.signatureId);
  const proofId = Number(req.params.proofId);
  if (!Number.isFinite(mediaId) || mediaId <= 0 || !Number.isFinite(signatureId) || signatureId <= 0 || !Number.isFinite(proofId) || proofId <= 0) {
    return res.status(400).json({ error: 'Invalid media/signature/proof id' });
  }
  const access = await resolveEditableMediaForUser({ req, mediaId, scopeContext });
  if (access.status === 404) return res.status(404).json({ error: 'Media item not found' });
  if (access.status === 403) return res.status(403).json({ error: 'Not authorized to edit this media item' });
  const proofMutation = await updateSignatureProofMetadata(pool, {
    ownerType: 'media',
    ownerId: mediaId,
    signatureId,
    proofId,
    proofType: req.body.proof_type,
    label: req.body.label,
    notes: req.body.notes
  });
  if (!proofMutation?.signature) return res.status(404).json({ error: 'Signature proof not found' });
  const media = await syncMediaLegacyFieldsFromSignatures(mediaId);
  await logActivity(req, 'media.signature.proof.metadata.update', 'media', mediaId, {
    signatureRecordId: signatureId,
    proofId,
    proofType: proofMutation.proof?.proof_type || null
  });
  res.json({
    media,
    signatures: media?.signatures || [],
    signature: proofMutation.signature,
    proof: proofMutation.proof,
    proof_path: proofMutation.signature.proof_path || null,
    signed_proof_path: media?.signed_proof_path || null
  });
}));

router.delete('/:id/signatures/:signatureId/proofs/:proofId', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  const signatureId = Number(req.params.signatureId);
  const proofId = Number(req.params.proofId);
  if (!Number.isFinite(mediaId) || mediaId <= 0 || !Number.isFinite(signatureId) || signatureId <= 0 || !Number.isFinite(proofId) || proofId <= 0) {
    return res.status(400).json({ error: 'Invalid media/signature/proof id' });
  }
  const access = await resolveEditableMediaForUser({ req, mediaId, scopeContext });
  if (access.status === 404) return res.status(404).json({ error: 'Media item not found' });
  if (access.status === 403) return res.status(403).json({ error: 'Not authorized to edit this media item' });
  const proofMutation = await archiveSignatureProof(pool, {
    ownerType: 'media',
    ownerId: mediaId,
    signatureId,
    proofId
  });
  if (!proofMutation?.signature) return res.status(404).json({ error: 'Signature proof not found' });
  const media = await syncMediaLegacyFieldsFromSignatures(mediaId);
  await logActivity(req, 'media.signature.proof.remove', 'media', mediaId, {
    signatureRecordId: signatureId,
    proofId,
    previousPath: proofMutation.proof?.proof_path || null
  });
  res.json({
    media,
    signatures: media?.signatures || [],
    signature: proofMutation.signature,
    proof: proofMutation.proof,
    removed: true,
    proof_path: proofMutation.signature.proof_path || null,
    signed_proof_path: media?.signed_proof_path || null
  });
}));

router.delete('/:id/signatures/:signatureId/proof', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  const signatureId = Number(req.params.signatureId);
  if (!Number.isFinite(mediaId) || mediaId <= 0 || !Number.isFinite(signatureId) || signatureId <= 0) {
    return res.status(400).json({ error: 'Invalid media/signature id' });
  }
  const access = await resolveEditableMediaForUser({ req, mediaId, scopeContext });
  if (access.status === 404) return res.status(404).json({ error: 'Media item not found' });
  if (access.status === 403) return res.status(403).json({ error: 'Not authorized to edit this media item' });
  const currentSignatures = await loadSignatureRecordsForOwner(pool, { ownerType: 'media', ownerId: mediaId });
  const existingSignature = currentSignatures.find((signature) => Number(signature.id) === signatureId) || null;
  if (!existingSignature) return res.status(404).json({ error: 'Signature record not found' });
  if (!existingSignature.proof_path) {
    const media = await syncMediaLegacyFieldsFromSignatures(mediaId);
    return res.json({
      media,
      signatures: media?.signatures || [],
      signature: existingSignature,
      removed: false,
      proof_path: null,
      signed_proof_path: media?.signed_proof_path || null
    });
  }
  const primaryProof = (existingSignature.proofs || []).find((proof) => proof.proof_path === existingSignature.proof_path) || (existingSignature.proofs || [])[0] || null;
  const proofMutation = primaryProof ? await archiveSignatureProof(pool, {
    ownerType: 'media',
    ownerId: mediaId,
    signatureId,
    proofId: primaryProof.id
  }) : { signature: await updateSignatureProofPath(pool, { ownerType: 'media', ownerId: mediaId, signatureId, proofPath: null }), proof: null };
  const signature = proofMutation?.signature || null;
  if (!signature) return res.status(404).json({ error: 'Signature record not found' });
  const media = await syncMediaLegacyFieldsFromSignatures(mediaId);
  await logActivity(req, 'media.signature.proof.remove', 'media', mediaId, {
    signatureRecordId: signature.id,
    previousPath: existingSignature.proof_path || null
  });
  res.json({
    media,
    signatures: media?.signatures || [],
    signature,
    removed: true,
    proof_path: null,
    signed_proof_path: media?.signed_proof_path || null
  });
}));

router.post('/:id/signatures/:signatureId/primary', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  const signatureId = Number(req.params.signatureId);
  if (!Number.isFinite(mediaId) || mediaId <= 0 || !Number.isFinite(signatureId) || signatureId <= 0) {
    return res.status(400).json({ error: 'Invalid media/signature id' });
  }
  const access = await resolveEditableMediaForUser({ req, mediaId, scopeContext });
  if (access.status === 404) return res.status(404).json({ error: 'Media item not found' });
  if (access.status === 403) return res.status(403).json({ error: 'Not authorized to edit this media item' });
  const signature = await setPrimarySignatureRecord(pool, { ownerType: 'media', ownerId: mediaId, signatureId });
  if (!signature) return res.status(404).json({ error: 'Signature record not found' });
  const media = await syncMediaLegacyFieldsFromSignatures(mediaId);
  await logActivity(req, 'media.signature.primary', 'media', mediaId, { signatureRecordId: signature.id });
  res.json({ media, signatures: media?.signatures || [], signature });
}));

router.delete('/:id/signatures/:signatureId', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  const signatureId = Number(req.params.signatureId);
  if (!Number.isFinite(mediaId) || mediaId <= 0 || !Number.isFinite(signatureId) || signatureId <= 0) {
    return res.status(400).json({ error: 'Invalid media/signature id' });
  }
  const access = await resolveEditableMediaForUser({ req, mediaId, scopeContext });
  if (access.status === 404) return res.status(404).json({ error: 'Media item not found' });
  if (access.status === 403) return res.status(403).json({ error: 'Not authorized to edit this media item' });
  const signature = await archiveSignatureRecord(pool, { ownerType: 'media', ownerId: mediaId, signatureId });
  if (!signature) return res.status(404).json({ error: 'Signature record not found' });
  const media = await syncMediaLegacyFieldsFromSignatures(mediaId);
  await logActivity(req, 'media.signature.archive', 'media', mediaId, { signatureRecordId: signature.id });
  res.json({ media, signatures: media?.signatures || [], signature, archived: true });
}));

router.post('/:id/upload-signing-proof', memoryImageUpload.single('proof'), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  if (!Number.isFinite(mediaId) || mediaId <= 0) {
    return res.status(400).json({ error: 'Invalid media id' });
  }
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded' });
  }
  const access = await resolveEditableMediaForUser({ req, mediaId, scopeContext });
  if (access.status === 404) return res.status(404).json({ error: 'Media item not found' });
  if (access.status === 403) return res.status(403).json({ error: 'Not authorized to edit this media item' });

  const previousPath = access.row?.signed_proof_path || null;
  const uploadFilename = sanitizeUploadFilename(req.file.originalname);
  const stored = await uploadBuffer(req.file.buffer, uploadFilename, req.file.mimetype);
  const updated = await pool.query(
    `UPDATE media
     SET signed_proof_path = $1
     WHERE id = $2
     RETURNING id, library_id, space_id, signed_by, signed_role, signed_on, signed_at, signed_proof_path`,
    [stored.url, mediaId]
  );
  await syncMediaPrimarySignature(updated.rows[0], req.user.id);
  await logActivity(
    req,
    previousPath ? 'media.signing_proof.replace' : 'media.signing_proof.upload',
    'media',
    mediaId,
    { previousPath, nextPath: stored.url, provider: stored.provider }
  );
  res.json({
    id: updated.rows[0].id,
    signed_proof_path: updated.rows[0].signed_proof_path,
    provider: stored.provider
  });
}));

router.delete('/:id/signing-proof', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  if (!Number.isFinite(mediaId) || mediaId <= 0) {
    return res.status(400).json({ error: 'Invalid media id' });
  }

  const access = await resolveEditableMediaForUser({ req, mediaId, scopeContext });
  if (access.status === 404) return res.status(404).json({ error: 'Media item not found' });
  if (access.status === 403) return res.status(403).json({ error: 'Not authorized to edit this media item' });

  const previousPath = access.row?.signed_proof_path || null;
  if (!previousPath) {
    return res.json({ ok: true, removed: false });
  }
  const updated = await pool.query(
    `UPDATE media
     SET signed_proof_path = NULL
     WHERE id = $1
     RETURNING id, library_id, space_id, signed_by, signed_role, signed_on, signed_at, signed_proof_path`,
    [mediaId]
  );
  await syncMediaPrimarySignature(updated.rows[0], req.user.id);
  await logActivity(req, 'media.signing_proof.remove', 'media', mediaId, { previousPath });
  res.json({ ok: true, removed: true, signed_proof_path: null });
}));

async function importBarcodeMatchForRequest(req, {
  scopeContext = null,
  selectedMatch = {},
  barcode: barcodeInput = '',
  symbology = '',
  mediaType = null,
  importSource = 'barcode_scanner',
  activityAction = 'media.import_barcode',
  existingActivityAction = 'media.import_barcode.existing'
} = {}) {
  const barcode = normalizeBarcodeLookupCode(barcodeInput || selectedMatch.barcode || selectedMatch.upc || '');
  const mediaId = Number(selectedMatch.media_id || 0) || null;

  if (mediaId) {
    const existing = await loadScopedMediaRecordById(mediaId, scopeContext);
    if (!existing) {
      return {
        statusCode: 404,
        body: { error: 'Selected media match was not found in this library scope' }
      };
    }
    await logActivity(req, existingActivityAction, 'media', mediaId, {
      barcode: barcode || null,
      symbology: symbology || selectedMatch.symbology || null,
      mediaType: existing.media_type || null
    });
    return {
      statusCode: 200,
      body: {
        ok: true,
        status: 'existing',
        action: 'matched_existing',
        media_id: mediaId,
        media: normalizeMediaRecord(existing),
        barcode: barcode || null
      }
    };
  }

  const item = buildImportItemFromBarcodeMatch({
    match: selectedMatch,
    barcode,
    mediaType,
    scopeContext
  });
  if (!item.title) {
    return {
      statusCode: 400,
      body: { error: 'Selected barcode match does not include a title to import' }
    };
  }
  const config = await loadScopedIntegrationConfig(scopeContext?.spaceId || null);
  const enrichmentMode = resolveImportEnrichmentExecutionMode(req);
  const enrichmentResult = enrichmentMode === 'skip'
    ? {
        item,
        enrichmentStatus: 'not_attempted',
        lookupPath: 'skipped_by_test_mode',
        lookupStatus: 'skipped'
      }
    : await runImportEnrichmentPipeline(
      item,
      config,
      { providerCache: new Map(), tmdbCache: new Map() },
      item.identifiers || {}
    );
  const enrichedItem = enrichmentResult.item || item;

  const result = await upsertImportedMedia({
    userId: req.user.id,
    item: enrichedItem,
    importSource,
    scopeContext,
    identifiers: enrichedItem.identifiers || item.identifiers
  });
  if (!result?.mediaId || result.type === 'invalid') {
    return {
      statusCode: 400,
      body: {
        error: result?.detail || 'Barcode import did not create or update media',
        status: result?.type || 'invalid'
      }
    };
  }

  await upsertMediaMetadataEntry(result.mediaId, 'barcode_scanner_last_code', barcode || item.upc || '');
  await upsertMediaMetadataEntry(result.mediaId, 'barcode_scanner_last_symbology', symbology || selectedMatch.symbology || '');
  if (selectedMatch.source) {
    await upsertMediaMetadataEntry(result.mediaId, 'barcode_scanner_match_source', selectedMatch.source);
  }
  await upsertMediaMetadataEntry(result.mediaId, 'barcode_scanner_import_enrichment_status', enrichmentResult.enrichmentStatus || 'not_attempted');
  await upsertMediaMetadataEntry(result.mediaId, 'barcode_scanner_import_lookup_path', enrichmentResult.lookupPath || 'none');
  await upsertMediaMetadataEntry(result.mediaId, 'barcode_scanner_import_lookup_status', enrichmentResult.lookupStatus || 'none');
  const media = await loadScopedMediaRecordById(result.mediaId, scopeContext);
  await logActivity(req, activityAction, 'media', result.mediaId, {
    status: result.type,
    barcode: barcode || enrichedItem.upc || item.upc || null,
    symbology: symbology || selectedMatch.symbology || null,
    mediaType: enrichedItem.media_type || item.media_type || null,
    matchedBy: result.matchedBy || null,
    matchMode: result.matchMode || null,
    enrichmentStatus: enrichmentResult.enrichmentStatus || 'not_attempted',
    lookupPath: enrichmentResult.lookupPath || 'none',
    lookupStatus: enrichmentResult.lookupStatus || 'none'
  });

  return {
    statusCode: result.type === 'created' ? 201 : 200,
    body: {
      ok: true,
      status: result.type,
      action: result.type === 'created' ? 'created' : 'updated',
      media_id: result.mediaId,
      media: media ? normalizeMediaRecord(media) : null,
      barcode: barcode || enrichedItem.upc || item.upc || null,
      matched_by: result.matchedBy || null,
      match_mode: result.matchMode || null,
      enrichment_status: enrichmentResult.enrichmentStatus || 'not_attempted',
      lookup_path: enrichmentResult.lookupPath || 'none',
      lookup_status: enrichmentResult.lookupStatus || 'none'
    }
  };
}

router.post('/import-barcode', validate(barcodeImportSchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const selectedMatch = req.body.selectedMatch || req.body.match || {};
  const result = await importBarcodeMatchForRequest(req, {
    scopeContext,
    selectedMatch,
    barcode: req.body.barcode || selectedMatch.barcode || selectedMatch.upc || '',
    symbology: req.body.symbology || selectedMatch.symbology || '',
    mediaType: req.body.mediaType
  });
  res.status(result.statusCode).json(result.body);
}));

// ── CSV import ────────────────────────────────────────────────────────────────

function requireExactImportScope(scopeContext) {
  const spaceId = Number(scopeContext?.spaceId || 0);
  const libraryId = Number(scopeContext?.libraryId || 0);
  if (!Number.isInteger(spaceId) || spaceId <= 0 || !Number.isInteger(libraryId) || libraryId <= 0) {
    const error = new Error('Choose a library before staging an import');
    error.status = 400;
    throw error;
  }
  return { spaceId, libraryId };
}

function formatImportApplyRun(row, outcomes = []) {
  return {
    id: row.id,
    idempotencyKey: row.idempotency_key,
    mappingRevision: Number(row.mapping_revision),
    status: row.status,
    selectedCount: Number(row.selected_count),
    createdCount: Number(row.created_count),
    updatedCount: Number(row.updated_count),
    linkedCount: Number(row.linked_count),
    unchangedCount: Number(row.unchanged_count),
    failedCount: Number(row.failed_count),
    startedAt: row.started_at,
    completedAt: row.completed_at,
    outcomes: outcomes.map((outcome) => ({
      id: outcome.id,
      rowId: outcome.row_id,
      rowNumber: Number(outcome.row_number),
      selectedCandidateKey: outcome.selected_candidate_key,
      plannedAction: outcome.planned_action,
      outcome: outcome.outcome,
      mediaId: outcome.media_id ? Number(outcome.media_id) : null,
      errorCode: outcome.error_code,
      errorMessage: outcome.error_message,
      createdAt: outcome.created_at
    }))
  };
}

const IMPORT_STAGING_ROW_PAGE_SIZE = 25;
const IMPORT_STAGING_ROW_PAGE_MAX = 100;
const IMPORT_STAGING_ROW_FILTERS = new Set(['all', 'attention', 'ready', 'included', 'failed', 'applied']);

function importStagingRowQuery(query = {}) {
  return {
    page: Math.max(1, Number(query.page || 1) || 1),
    pageSize: Math.max(1, Math.min(IMPORT_STAGING_ROW_PAGE_MAX, Number(query.pageSize || IMPORT_STAGING_ROW_PAGE_SIZE) || IMPORT_STAGING_ROW_PAGE_SIZE)),
    filter: IMPORT_STAGING_ROW_FILTERS.has(String(query.filter || 'all')) ? String(query.filter || 'all') : 'all',
    search: String(query.q || '').trim().slice(0, 200)
  };
}

function importStagingRowPredicate(options, params) {
  const clauses = ['r.batch_id = $1'];
  if (options.filter === 'attention') clauses.push("r.status <> 'valid'");
  if (options.filter === 'ready') clauses.push("r.included = true AND r.status = 'valid' AND r.selected_candidate_key IS NOT NULL AND r.apply_status <> 'applied'");
  if (options.filter === 'included') clauses.push("r.included = true AND r.apply_status <> 'applied'");
  if (options.filter === 'failed') clauses.push("r.apply_status = 'failed'");
  if (options.filter === 'applied') clauses.push("r.apply_status = 'applied'");
  if (options.search) {
    params.push(`%${options.search}%`);
    const searchParam = `$${params.length}`;
    clauses.push(`(
      COALESCE(r.normalized_data->>'title', '') ILIKE ${searchParam}
      OR COALESCE(r.normalized_data->>'media_type', '') ILIKE ${searchParam}
      OR COALESCE(r.normalized_data->>'year', '') ILIKE ${searchParam}
      OR COALESCE(r.normalized_data->'identifiers'->>'isbn', '') ILIKE ${searchParam}
      OR COALESCE(r.normalized_data->'identifiers'->>'upc', '') ILIKE ${searchParam}
      OR COALESCE(r.normalized_data->'identifiers'->>'asin', '') ILIKE ${searchParam}
      OR r.source_data::text ILIKE ${searchParam}
    )`);
  }
  return clauses.join(' AND ');
}

async function loadImportStagingRowPage(client, batchId, query = {}) {
  const requested = importStagingRowQuery(query);
  const params = [batchId];
  const predicate = importStagingRowPredicate(requested, params);
  const totalRows = Number((await client.query(`SELECT count(*)::int AS count FROM import_staging_rows r WHERE ${predicate}`, params)).rows[0]?.count || 0);
  const pageCount = Math.max(1, Math.ceil(totalRows / requested.pageSize));
  const page = Math.min(requested.page, pageCount);
  const rowParams = [...params, requested.pageSize, (page - 1) * requested.pageSize];
  const rows = await client.query(
    `SELECT * FROM import_staging_rows r WHERE ${predicate} ORDER BY r.row_number LIMIT $${rowParams.length - 1} OFFSET $${rowParams.length}`,
    rowParams
  );
  const counts = (await client.query(`
    SELECT count(*)::int AS retained,
           count(*) FILTER (WHERE included)::int AS included,
           count(*) FILTER (WHERE status <> 'valid')::int AS attention,
           count(*) FILTER (
             WHERE included = true AND status = 'valid' AND selected_candidate_key IS NOT NULL AND apply_status <> 'applied'
           )::int AS ready,
           count(*) FILTER (WHERE apply_status = 'failed')::int AS failed,
           count(*) FILTER (WHERE apply_status = 'applied')::int AS applied
      FROM import_staging_rows
     WHERE batch_id = $1
  `, [batchId])).rows[0] || {};
  return {
    rows: rows.rows,
    counts: Object.fromEntries(Object.entries(counts).map(([key, value]) => [key, Number(value || 0)])),
    page: { page, pageSize: requested.pageSize, pageCount, totalRows, filter: requested.filter, query: requested.search }
  };
}

function stagedProposedValue(proposed, field) {
  if (['isbn', 'upc', 'asin'].includes(field)) return proposed?.identifiers?.[field] ?? null;
  if (['publisher', 'series', 'series_index', 'issue_number', 'volume', 'writer', 'artist', 'platform', 'developer', 'region'].includes(field)) {
    return proposed?.details?.[field] ?? null;
  }
  return proposed?.[field] ?? null;
}

function buildStagedNormalizationEvidence(batch, entry) {
  const mapping = batch.field_mapping || {};
  const source = entry.source_data || {};
  const mappedSources = new Set(Object.values(mapping).filter((value) => value && !String(value).startsWith('$inferred:')));
  const fields = Object.entries(mapping).map(([field, sourceField]) => {
    const inferred = String(sourceField || '').startsWith('$inferred:');
    const sourceValue = inferred ? null : source[sourceField];
    const normalizedValue = stagedProposedValue(entry.normalized_data, field);
    let method = inferred ? 'Inferred from source fields' : 'Mapped directly';
    if (field === 'media_type' && batch.source_preset === 'delicious') method = 'Normalized from Delicious Library item type';
    else if (field === 'year' && String(sourceValue ?? '') !== String(normalizedValue ?? '')) method = 'Year extracted from source value';
    else if (!inferred && String(sourceValue ?? '') !== String(normalizedValue ?? '')) method = 'Normalized from mapped source value';
    return { field, sourceField: inferred ? null : sourceField, sourceValue: sourceValue ?? null, normalizedValue, method };
  });
  return {
    fields,
    preservedSourceFields: Object.keys(source).filter((field) => !mappedSources.has(field))
  };
}

function formatImportStagingBatch(row, rows = undefined, applyRuns = undefined, rowPage = undefined) {
  const result = {
    id: row.id,
    preset: row.source_preset,
    filename: row.source_filename,
    contentType: row.source_content_type,
    byteSize: Number(row.source_byte_size || 0),
    encoding: row.detected_encoding,
    delimiter: row.detected_delimiter,
    headers: row.source_headers || [],
    mapping: row.field_mapping || {},
    mappingRevision: Number(row.mapping_revision || 1),
    targetLibrary: row.library_name ? { id: Number(row.library_id), name: row.library_name } : { id: Number(row.library_id) },
    status: row.status,
    rowCount: Number(row.row_count || 0),
    validRowCount: Number(row.valid_row_count || 0),
    invalidRowCount: Number(row.invalid_row_count || 0),
    appliedRowCount: Number(row.applied_row_count || 0),
    failedRowCount: Number(row.failed_row_count || 0),
    lastAppliedAt: row.last_applied_at,
    expiresAt: row.expires_at,
    cancelledAt: row.cancelled_at,
    expiredAt: row.expired_at,
    createdAt: row.created_at
  };
  if (rows) {
    result.rows = rows.map((entry) => ({
      id: entry.id,
      rowNumber: Number(entry.row_number),
      source: entry.source_data,
      proposed: entry.normalized_data,
      errors: entry.validation_errors || [],
      warnings: entry.validation_warnings || [],
      status: entry.status,
      included: Boolean(entry.included),
      rowRevision: Number(entry.row_revision || 1),
      selectedCandidateKey: entry.selected_candidate_key || null,
      match: entry.current_match || entry.match_snapshot || {},
      matchStale: Boolean(entry.match_stale),
      matchEvaluatedAt: entry.match_evaluated_at,
      normalization: buildStagedNormalizationEvidence(row, entry),
      reviewedAt: entry.reviewed_at,
      applyStatus: entry.apply_status || 'pending',
      applyAttemptCount: Number(entry.apply_attempt_count || 0),
      appliedMediaId: entry.applied_media_id ? Number(entry.applied_media_id) : null,
      appliedAt: entry.applied_at,
      lastApplyErrorCode: entry.last_apply_error_code,
      lastApplyErrorMessage: entry.last_apply_error_message
    }));
    result.includedRowCount = rowPage?.counts?.included ?? result.rows.filter((entry) => entry.included).length;
    result.readyRowCount = rowPage?.counts?.ready ?? result.rows.filter((entry) => entry.included && entry.status === 'valid' && entry.selectedCandidateKey && entry.applyStatus !== 'applied').length;
    result.staleRowCount = result.rows.filter((entry) => entry.matchStale).length;
    result.unresolvedRowCount = result.rows.filter((entry) => entry.included && !entry.selectedCandidateKey).length;
    if (rowPage) result.rowPage = rowPage.page;
  }
  if (applyRuns) result.applyRuns = applyRuns;
  return result;
}

async function evaluateImportStagingRows(client, scope, rows, { persist = false, reviewerId = null } = {}) {
  const evaluated = [];
  for (const row of rows) {
    if (row.apply_status === 'applied') {
      evaluated.push({ ...row, current_match: row.match_snapshot || {}, match_stale: false });
      continue;
    }
    const current = await buildStagedMatchSnapshot(client, scope, row.normalized_data);
    const stale = Boolean(row.match_snapshot_hash) && row.match_snapshot_hash !== current.planHash;
    if (persist) {
      const selected = row.selected_candidate_key && candidateKeys(current).has(row.selected_candidate_key)
        ? row.selected_candidate_key
        : null;
      const updated = await client.query(`
        UPDATE import_staging_rows
           SET match_snapshot = $2::jsonb, match_snapshot_hash = $3,
               match_evaluated_at = CURRENT_TIMESTAMP, selected_candidate_key = $4,
               reviewed_by = COALESCE($5, reviewed_by),
               reviewed_at = CASE WHEN $5 IS NULL THEN reviewed_at ELSE COALESCE(reviewed_at, CURRENT_TIMESTAMP) END
         WHERE id = $1
         RETURNING *
      `, [row.id, JSON.stringify(current), current.planHash, selected, reviewerId]);
      evaluated.push({ ...updated.rows[0], current_match: current, match_stale: false });
    } else {
      evaluated.push({ ...row, current_match: current, match_stale: stale });
    }
  }
  return evaluated;
}

async function loadImportApplyRuns(client, batchId, limit = 10) {
  const runs = await client.query(
    `
    SELECT * FROM import_staging_apply_runs
     WHERE batch_id=$1
     ORDER BY started_at DESC
     LIMIT $2`,
    [batchId, limit]
  );
  if (!runs.rowCount) return [];
  const outcomes = await client.query(
    `
    SELECT * FROM import_staging_apply_outcomes
     WHERE run_id=ANY($1::uuid[])
     ORDER BY created_at,row_number`,
    [runs.rows.map((row) => row.id)]
  );
  const byRun = new Map();
  for (const outcome of outcomes.rows) {
    byRun.set(outcome.run_id, [...(byRun.get(outcome.run_id) || []), outcome]);
  }
  return runs.rows.map((run) => formatImportApplyRun(run, byRun.get(run.id) || []));
}

function validateStagingMapping(headers, mapping) {
  const allowedFields = new Set(STAGED_IMPORT_FIELDS);
  const sourceHeaders = new Set(headers || []);
  const result = {};
  for (const [field, source] of Object.entries(mapping || {})) {
    if (!allowedFields.has(field)) throw new Error(`Unknown mapped field: ${field}`);
    if (source === null || source === '') continue;
    if (source === '$inferred:calibre' && field === 'media_type') result[field] = source;
    else if (source === '$inferred:delicious-platform' && field === 'platform') result[field] = source;
    else if (sourceHeaders.has(source)) result[field] = source;
    else throw new Error(`Mapped column is not present in this file: ${source}`);
  }
  return result;
}

async function expireImportStaging(client) {
  const expired = await client.query(`
    UPDATE import_staging_batches
       SET status = 'expired', expired_at = CURRENT_TIMESTAMP
     WHERE status = 'ready' AND expires_at <= CURRENT_TIMESTAMP
     RETURNING id
  `);
  if (expired.rowCount) {
    await client.query('DELETE FROM import_staging_rows WHERE batch_id = ANY($1::uuid[])', [expired.rows.map((row) => row.id)]);
  }
}

router.post('/import-staging', tempUpload.single('file'), asyncHandler(async (req, res) => {
  const scope = requireExactImportScope(resolveScopeContext(req));
  if (!req.file) return res.status(400).json({ error: 'CSV file is required (multipart field: file)' });
  const preset = String(req.body?.preset || '').trim().toLowerCase();
  let prepared;
  try {
    prepared = prepareStaging(req.file.buffer, preset);
  } catch (error) {
    return res.status(400).json({ error: error.message || 'CSV could not be staged' });
  }
  const digest = crypto.createHash('sha256').update(req.file.buffer).digest('hex');
  const batch = await withAuthorizedScopeTransaction(pool, scope, req.user.id, async (client) => {
    await expireImportStaging(client);
    const inserted = await client.query(`
      INSERT INTO import_staging_batches AS b
        (space_id, library_id, created_by, source_preset, source_filename, source_content_type,
         source_byte_size, source_sha256, detected_encoding, detected_delimiter, source_headers,
         field_mapping, row_count, valid_row_count, invalid_row_count)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13,$14,$15)
      RETURNING b.*
    `, [scope.spaceId, scope.libraryId, req.user.id, preset, safeFilename(req.file.originalname),
      String(req.file.mimetype || 'text/csv').slice(0, 120), req.file.size, digest, prepared.encoding,
      prepared.delimiter, JSON.stringify(prepared.headers), JSON.stringify(prepared.mapping), prepared.rows.length,
      prepared.validCount, prepared.invalidCount]);
    const rowPayload = prepared.rows.map((row) => ({
      row_number: row.rowNumber,
      source_data: row.sourceData,
      normalized_data: row.normalizedData,
      validation_errors: row.errors,
      validation_warnings: row.warnings,
      status: row.status
    }));
    if (rowPayload.length) {
      await client.query(`
        INSERT INTO import_staging_rows
          (batch_id, space_id, library_id, row_number, source_data, normalized_data,
           validation_errors, validation_warnings, status, included)
        SELECT $1, $2, $3, row_number, source_data, normalized_data,
               validation_errors, validation_warnings, status, false
          FROM jsonb_to_recordset($4::jsonb) AS x(
            row_number integer, source_data jsonb, normalized_data jsonb,
            validation_errors jsonb, validation_warnings jsonb, status varchar)
      `, [inserted.rows[0].id, scope.spaceId, scope.libraryId, JSON.stringify(rowPayload)]);
    }
    const stagedPage = await loadImportStagingRowPage(client, inserted.rows[0].id);
    const library = await client.query('SELECT name FROM libraries WHERE id = $1', [scope.libraryId]);
    return formatImportStagingBatch({ ...inserted.rows[0], library_name: library.rows[0]?.name }, stagedPage.rows, undefined, stagedPage);
  });
  await logActivity(req, 'media.import.staged', 'import_staging_batch', null, {
    batchId: batch.id, preset, rowCount: batch.rowCount, validRowCount: batch.validRowCount, invalidRowCount: batch.invalidRowCount
  });
  res.status(201).json({ ok: true, batch, originalUploadRetained: false, retentionDays: 14 });
}));

router.get('/import-staging', asyncHandler(async (req, res) => {
  const scope = requireExactImportScope(resolveScopeContext(req));
  const limit = Math.max(1, Math.min(50, Number.parseInt(req.query.limit, 10) || 20));
  const page = Math.max(1, Math.min(10000, Number.parseInt(req.query.page, 10) || 1));
  const readyOnly = req.query.status === 'ready';
  const query = String(req.query.q || '').trim().slice(0, 120);
  const rows = await withAuthorizedScopeTransaction(pool, scope, req.user.id, async (client) => {
    await expireImportStaging(client);
    const result = await client.query(
      `SELECT b.*, l.name AS library_name
         FROM import_staging_batches b JOIN libraries l ON l.id = b.library_id AND l.space_id = b.space_id
        WHERE b.space_id = $1 AND b.library_id = $2
          AND (NOT $3::boolean OR b.status = 'ready')
          AND ($4 = '' OR strpos(lower(b.source_filename), lower($4)) > 0)
        ORDER BY b.created_at DESC, b.id DESC LIMIT $5 OFFSET $6`,
      [scope.spaceId, scope.libraryId, readyOnly, query, limit + 1, (page - 1) * limit]
    );
    return result.rows;
  });
  res.json({
    batches: rows.slice(0, limit).map((row) => formatImportStagingBatch(row)),
    pagination: { page, hasMore: rows.length > limit }
  });
}));

router.get('/import-staging/:id', asyncHandler(async (req, res) => {
  const scope = requireExactImportScope(resolveScopeContext(req));
  const batch = await withAuthorizedScopeTransaction(pool, scope, req.user.id, async (client) => {
    await expireImportStaging(client);
    const found = await client.query(`SELECT b.*, l.name AS library_name
      FROM import_staging_batches b JOIN libraries l ON l.id = b.library_id AND l.space_id = b.space_id WHERE b.id = $1`, [req.params.id]);
    if (!found.rowCount) return null;
    const stagedPage = await loadImportStagingRowPage(client, req.params.id, req.query);
    const applyRuns = await loadImportApplyRuns(client, req.params.id);
    return formatImportStagingBatch(found.rows[0], stagedPage.rows, applyRuns, stagedPage);
  });
  if (!batch) return res.status(404).json({ error: 'Staged import not found' });
  res.json({ batch });
}));

router.get('/import-staging/:id/rows/:rowId', asyncHandler(async (req, res) => {
  const scope = requireExactImportScope(resolveScopeContext(req));
  const result = await withAuthorizedScopeTransaction(pool, scope, req.user.id, async (client) => {
    const batch = await client.query('SELECT * FROM import_staging_batches WHERE id = $1', [req.params.id]);
    if (!batch.rowCount) return null;
    const found = await client.query('SELECT * FROM import_staging_rows WHERE id = $1 AND batch_id = $2', [req.params.rowId, req.params.id]);
    if (!found.rowCount) return null;
    const row = found.rows[0];
    if (row.apply_status === 'applied' || batch.rows[0].status !== 'ready') return { batch: batch.rows[0], row };
    const currentMatch = await buildStagedMatchSnapshot(client, scope, row.normalized_data);
    return { batch: batch.rows[0], row: { ...row, current_match: currentMatch, match_stale: false } };
  });
  if (!result) return res.status(404).json({ error: 'Staged row not found' });
  res.json({ row: formatImportStagingBatch(result.batch, [result.row]).rows[0] });
}));

router.post('/import-staging/:id/rows/:rowId/enrichment-preview', asyncHandler(async (req, res) => {
  const scope = requireExactImportScope(resolveScopeContext(req));
  const expectedRowRevision = Number(req.body?.expectedRowRevision);
  const expectedMappingRevision = Number(req.body?.expectedMappingRevision);
  if (!Number.isInteger(expectedRowRevision) || !Number.isInteger(expectedMappingRevision)) {
    return res.status(400).json({ error: 'Expected row and mapping revisions are required' });
  }
  const validated = validateNormalized(req.body?.proposed);
  if (validated.errors.length) {
    return res.status(400).json({ error: validated.errors[0].message, findings: validated.errors });
  }
  const current = await withAuthorizedScopeTransaction(pool, scope, req.user.id, async (client) => {
    const batch = await client.query("SELECT id,mapping_revision,status FROM import_staging_batches WHERE id=$1", [req.params.id]);
    if (!batch.rowCount || batch.rows[0].status !== 'ready') return { missing: true };
    if (Number(batch.rows[0].mapping_revision) !== expectedMappingRevision) return { conflict: 'mapping' };
    const row = await client.query('SELECT id,row_revision,apply_status FROM import_staging_rows WHERE id=$1 AND batch_id=$2', [
      req.params.rowId,
      req.params.id
    ]);
    if (!row.rowCount) return { missing: true };
    if (row.rows[0].apply_status === 'applied') return { applied: true };
    if (Number(row.rows[0].row_revision) !== expectedRowRevision) return { conflict: 'row' };
    return { row: row.rows[0] };
  });
  if (current.missing) return res.status(404).json({ error: 'Ready staged row not found' });
  if (current.applied) return res.status(409).json({ error: 'Applied rows are immutable; review the import history instead' });
  if (current.conflict) return res.status(409).json({ error: `Staged ${current.conflict} revision changed; reload before enrichment` });

  const config = await loadScopedIntegrationConfig(scope.spaceId || null);
  const item = buildStagedImportItem(validated.normalizedData, scope);
  const identifiers = resolveImportIdentifiers(item, {
    isbn: validated.normalizedData.identifiers?.isbn,
    eanUpc: validated.normalizedData.identifiers?.upc,
    asin: validated.normalizedData.identifiers?.asin
  });
  const enrichmentResult = await runImportEnrichmentPipeline(
    item,
    config,
    { providerCache: new Map(), tmdbCache: new Map() },
    identifiers
  );
  const preview = buildStagedEnrichmentPreview({
    proposed: validated.normalizedData,
    enrichedItem: enrichmentResult.item,
    result: enrichmentResult,
    config
  });
  await logActivity(req, 'media.import.staged_enrichment_previewed', 'import_staging_row', null, {
    batchId: req.params.id,
    rowId: req.params.rowId,
    provider: preview.provider.id,
    status: preview.status,
    suggestionCount: preview.suggestions.length
  });
  res.json({ ok: true, preview });
}));

router.patch('/import-staging/:id/rows/:rowId', asyncHandler(async (req, res) => {
  const scope = requireExactImportScope(resolveScopeContext(req));
  const expectedRowRevision = Number(req.body?.expectedRowRevision);
  const expectedMappingRevision = Number(req.body?.expectedMappingRevision);
  if (!Number.isInteger(expectedRowRevision) || !Number.isInteger(expectedMappingRevision)) {
    return res.status(400).json({ error: 'Expected row and mapping revisions are required' });
  }
  const result = await withAuthorizedScopeTransaction(pool, scope, req.user.id, async (client) => {
    const batch = await client.query('SELECT * FROM import_staging_batches WHERE id = $1 AND status = \'ready\' FOR UPDATE', [req.params.id]);
    if (!batch.rowCount) return { missing: true };
    if (Number(batch.rows[0].mapping_revision) !== expectedMappingRevision) return { conflict: 'mapping' };
    const found = await client.query('SELECT * FROM import_staging_rows WHERE id = $1 AND batch_id = $2 FOR UPDATE', [req.params.rowId, req.params.id]);
    if (!found.rowCount) return { missing: true };
    if (found.rows[0].apply_status === 'applied') return { applied: true };
    if (Number(found.rows[0].row_revision) !== expectedRowRevision) return { conflict: 'row' };
    const validated = validateNormalized(req.body?.proposed || found.rows[0].normalized_data);
    const match = await buildStagedMatchSnapshot(client, scope, validated.normalizedData);
    const requestedSelection = req.body?.selectedCandidateKey === undefined
      ? found.rows[0].selected_candidate_key
      : (req.body.selectedCandidateKey || null);
    if (requestedSelection && !candidateKeys(match).has(requestedSelection)) return { invalidCandidate: true };
    const included = validated.status === 'valid' && req.body?.included !== false;
    const updated = await client.query(`
      UPDATE import_staging_rows
         SET normalized_data = $3::jsonb, validation_errors = $4::jsonb, validation_warnings = $5::jsonb,
             status = $6, included = $7, selected_candidate_key = $8,
             match_snapshot = $9::jsonb, match_snapshot_hash = $10, match_evaluated_at = CURRENT_TIMESTAMP,
             row_revision = row_revision + 1, reviewed_by = $11, reviewed_at = CURRENT_TIMESTAMP,
             apply_status = 'pending', last_apply_error_code = NULL, last_apply_error_message = NULL
       WHERE id = $1 AND batch_id = $2
       RETURNING *
    `, [req.params.rowId, req.params.id, JSON.stringify(validated.normalizedData), JSON.stringify(validated.errors),
      JSON.stringify(validated.warnings), validated.status, included, requestedSelection, JSON.stringify(match), match.planHash, req.user.id]);
    return { row: { ...updated.rows[0], current_match: match, match_stale: false }, mappingRevision: expectedMappingRevision };
  });
  if (result.missing) return res.status(404).json({ error: 'Ready staged row not found' });
  if (result.applied) return res.status(409).json({ error: 'Applied rows are immutable; review the import history instead' });
  if (result.conflict) return res.status(409).json({ error: `Staged ${result.conflict} revision changed; reload before saving` });
  if (result.invalidCandidate) return res.status(409).json({ error: 'Selected match is no longer a current candidate; refresh matching' });
  res.json({ ok: true, mappingRevision: result.mappingRevision, row: formatImportStagingBatch({ library_id: scope.libraryId }, [result.row]).rows[0] });
}));

router.patch('/import-staging/:id/mapping', asyncHandler(async (req, res) => {
  const scope = requireExactImportScope(resolveScopeContext(req));
  const expectedMappingRevision = Number(req.body?.expectedMappingRevision);
  if (!Number.isInteger(expectedMappingRevision)) return res.status(400).json({ error: 'Expected mapping revision is required' });
  const result = await withAuthorizedScopeTransaction(pool, scope, req.user.id, async (client) => {
    const found = await client.query(`SELECT b.*, l.name AS library_name
      FROM import_staging_batches b JOIN libraries l ON l.id = b.library_id AND l.space_id = b.space_id
      WHERE b.id = $1 AND b.status = 'ready' FOR UPDATE OF b`, [req.params.id]);
    if (!found.rowCount) return { missing: true };
    if (Number(found.rows[0].mapping_revision) !== expectedMappingRevision) return { conflict: true };
    if (Number(found.rows[0].applied_row_count || 0) > 0) return { locked: true };
    let mapping;
    try { mapping = validateStagingMapping(found.rows[0].source_headers, req.body?.mapping); }
    catch (error) { return { validationError: error.message }; }
    const rows = await client.query('SELECT * FROM import_staging_rows WHERE batch_id = $1 ORDER BY row_number FOR UPDATE', [req.params.id]);
    let validCount = 0;
    for (const row of rows.rows) {
      const normalized = normalizeRow(row.source_data, found.rows[0].source_preset, row.row_number, mapping);
      if (normalized.status === 'valid') validCount += 1;
      await client.query(`UPDATE import_staging_rows SET normalized_data=$2::jsonb, validation_errors=$3::jsonb,
        validation_warnings=$4::jsonb, status=$5, included=$6, selected_candidate_key=NULL,
        match_snapshot='{}'::jsonb, match_snapshot_hash=NULL, match_evaluated_at=NULL,
        row_revision=row_revision+1, reviewed_by=$7, reviewed_at=CURRENT_TIMESTAMP WHERE id=$1`,
      [row.id, JSON.stringify(normalized.normalizedData), JSON.stringify(normalized.errors), JSON.stringify(normalized.warnings),
        normalized.status, normalized.status === 'valid' && row.included, req.user.id]);
    }
    const updated = await client.query(`UPDATE import_staging_batches SET field_mapping=$2::jsonb,
      mapping_revision=mapping_revision+1, valid_row_count=$3, invalid_row_count=row_count-$3 WHERE id=$1 RETURNING *`,
    [req.params.id, JSON.stringify(mapping), validCount]);
    const refreshedPage = await loadImportStagingRowPage(client, req.params.id, req.query);
    return { batch: formatImportStagingBatch({ ...updated.rows[0], library_name: found.rows[0].library_name }, refreshedPage.rows, undefined, refreshedPage) };
  });
  if (result.missing) return res.status(404).json({ error: 'Ready staged import not found' });
  if (result.conflict) return res.status(409).json({ error: 'Staged mapping revision changed; reload before saving' });
  if (result.locked) return res.status(409).json({ error: 'Column mapping is locked after the first successful Apply' });
  if (result.validationError) return res.status(400).json({ error: result.validationError });
  res.json({ ok: true, batch: result.batch });
}));

router.post(
  '/import-staging/:id/refresh-matches',
  asyncHandler(async (req, res) => {
    const scope = requireExactImportScope(resolveScopeContext(req));
    const batch = await withAuthorizedScopeTransaction(pool, scope, req.user.id, async (client) => {
      const found = await client.query(
        `SELECT b.*, l.name AS library_name
      FROM import_staging_batches b JOIN libraries l ON l.id=b.library_id AND l.space_id=b.space_id
      WHERE b.id=$1 AND b.status='ready'`,
        [req.params.id]
      );
      if (!found.rowCount) return null;
      const rows = await client.query(
        `SELECT * FROM import_staging_rows
      WHERE batch_id=$1 AND apply_status<>'applied' ORDER BY row_number`,
        [req.params.id]
      );
      await evaluateImportStagingRows(client, scope, rows.rows, { persist: true, reviewerId: req.user.id });
      const currentPage = await loadImportStagingRowPage(client, req.params.id, req.query);
      return formatImportStagingBatch(found.rows[0], currentPage.rows, undefined, currentPage);
    });
    if (!batch) return res.status(404).json({ error: 'Ready staged import not found' });
    res.json({ ok: true, batch });
  })
);

async function recordStagedApplyFailure({ scope, actorId, batchId, runId, rowInput, rowNumber, selectedCandidateKey, error }) {
  const failure = safeApplyFailure(error);
  return withAuthorizedScopeTransaction(pool, scope, actorId, async (client) => {
    const existing = await client.query('SELECT * FROM import_staging_apply_outcomes WHERE run_id=$1 AND row_id=$2', [runId, rowInput.id]);
    if (existing.rowCount) return existing.rows[0];
    const row = await client.query('SELECT * FROM import_staging_rows WHERE id=$1 AND batch_id=$2 FOR UPDATE', [rowInput.id, batchId]);
    if (row.rows[0]?.apply_status === 'applied') {
      const unchanged = await client.query(
        `
        INSERT INTO import_staging_apply_outcomes
          (run_id,batch_id,row_id,space_id,library_id,row_number,selected_candidate_key,
           planned_action,outcome,media_id,review_snapshot_hash)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'unchanged',$9,$10)
        RETURNING *`,
        [runId, batchId, rowInput.id, scope.spaceId, scope.libraryId, row.rows[0].row_number, row.rows[0].selected_candidate_key, plannedActionFromKey(row.rows[0].selected_candidate_key), row.rows[0].applied_media_id, row.rows[0].match_snapshot_hash]
      );
      return unchanged.rows[0];
    }
    if (row.rowCount) {
      await client.query(
        `
        UPDATE import_staging_rows
           SET apply_status='failed',apply_attempt_count=apply_attempt_count+1,
               last_apply_error_code=$3,last_apply_error_message=$4
         WHERE id=$1 AND batch_id=$2`,
        [rowInput.id, batchId, failure.code, failure.message]
      );
    }
    const outcome = await client.query(
      `
      INSERT INTO import_staging_apply_outcomes
        (run_id,batch_id,row_id,space_id,library_id,row_number,selected_candidate_key,
         planned_action,outcome,error_code,error_message,review_snapshot_hash)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'failed',$9,$10,$11)
      RETURNING *`,
      [runId, batchId, row.rowCount ? rowInput.id : null, scope.spaceId, scope.libraryId, row.rows[0]?.row_number || rowNumber, row.rows[0]?.selected_candidate_key || selectedCandidateKey || null, plannedActionFromKey(row.rows[0]?.selected_candidate_key || selectedCandidateKey), failure.code, failure.message, row.rows[0]?.match_snapshot_hash || null]
    );
    return outcome.rows[0];
  });
}

router.post(
  '/import-staging/:id/apply',
  asyncHandler(async (req, res) => {
    const scope = requireExactImportScope(resolveScopeContext(req));
    const idempotencyKey = String(req.body?.idempotencyKey || '')
      .trim()
      .toLowerCase();
    const expectedMappingRevision = Number(req.body?.expectedMappingRevision);
    const requestedRows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(idempotencyKey)) {
      return res.status(400).json({ error: 'A valid Apply idempotency key is required' });
    }
    if (!Number.isInteger(expectedMappingRevision)) {
      return res.status(400).json({ error: 'Expected mapping revision is required' });
    }
    if (!requestedRows.length || requestedRows.length > 200) {
      return res.status(400).json({ error: 'Choose between 1 and 200 reviewed rows to Apply' });
    }
    const normalizedRows = requestedRows.map((row) => ({
      id: String(row?.id || ''),
      expectedRowRevision: Number(row?.expectedRowRevision)
    }));
    if (new Set(normalizedRows.map((row) => row.id)).size !== normalizedRows.length || normalizedRows.some((row) => !/^[0-9a-f-]{36}$/i.test(row.id) || !Number.isInteger(row.expectedRowRevision))) {
      return res.status(400).json({ error: 'Every selected row requires a unique id and expected revision' });
    }
    const requestHash = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          mappingRevision: expectedMappingRevision,
          rows: [...normalizedRows].sort((a, b) => a.id.localeCompare(b.id))
        })
      )
      .digest('hex');

    const start = await withAuthorizedScopeTransaction(pool, scope, req.user.id, async (client) => {
      const previous = await client.query('SELECT * FROM import_staging_apply_runs WHERE batch_id=$1 AND idempotency_key=$2', [req.params.id, idempotencyKey]);
      if (previous.rowCount) {
        if (previous.rows[0].request_hash !== requestHash) return { idempotencyConflict: true };
        const outcomes = await client.query('SELECT * FROM import_staging_apply_outcomes WHERE run_id=$1 ORDER BY row_number', [previous.rows[0].id]);
        if (previous.rows[0].status !== 'running') {
          return { replay: formatImportApplyRun(previous.rows[0], outcomes.rows) };
        }
      }
      const batch = await client.query("SELECT * FROM import_staging_batches WHERE id=$1 AND status='ready' FOR UPDATE", [req.params.id]);
      if (!batch.rowCount) return { missing: true };
      if (Number(batch.rows[0].mapping_revision) !== expectedMappingRevision) return { mappingConflict: true };
      const rows = await client.query('SELECT * FROM import_staging_rows WHERE batch_id=$1 AND id=ANY($2::uuid[]) ORDER BY row_number', [req.params.id, normalizedRows.map((row) => row.id)]);
      if (rows.rowCount !== normalizedRows.length) return { rowsMissing: true };
      const run =
        previous.rows[0] ||
        (
          await client.query(
            `
      INSERT INTO import_staging_apply_runs
        (batch_id,space_id,library_id,actor_user_id,idempotency_key,request_hash,mapping_revision,selected_count)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      RETURNING *`,
            [req.params.id, scope.spaceId, scope.libraryId, req.user.id, idempotencyKey, requestHash, expectedMappingRevision, normalizedRows.length]
          )
        ).rows[0];
      return { run, batch: batch.rows[0], rows: rows.rows };
    });
    if (start.idempotencyConflict) return res.status(409).json({ error: 'This idempotency key belongs to a different Apply request' });
    if (start.missing) return res.status(404).json({ error: 'Ready staged import not found' });
    if (start.mappingConflict) return res.status(409).json({ error: 'Staged mapping revision changed; reload before Apply' });
    if (start.rowsMissing) return res.status(409).json({ error: 'One or more selected rows are no longer available' });
    if (start.replay) return res.json({ ok: true, replayed: true, run: start.replay });

    const inputById = new Map(normalizedRows.map((row) => [row.id, row]));
    for (const initialRow of start.rows) {
      const rowInput = inputById.get(initialRow.id);
      try {
        const applied = await withAuthorizedScopeTransaction(pool, scope, req.user.id, async (client) => {
          const prior = await client.query('SELECT * FROM import_staging_apply_outcomes WHERE run_id=$1 AND row_id=$2', [start.run.id, rowInput.id]);
          if (prior.rowCount) return prior.rows[0];
          const batch = await client.query("SELECT * FROM import_staging_batches WHERE id=$1 AND status='ready' FOR UPDATE", [req.params.id]);
          if (!batch.rowCount || Number(batch.rows[0].mapping_revision) !== expectedMappingRevision) {
            throw Object.assign(new Error('The batch mapping changed before this row could Apply.'), { code: 'STALE_TARGET' });
          }
          const found = await client.query('SELECT * FROM import_staging_rows WHERE id=$1 AND batch_id=$2 FOR UPDATE', [rowInput.id, req.params.id]);
          const row = found.rows[0];
          if (!row) throw Object.assign(new Error('The staged row is no longer available.'), { code: 'STALE_TARGET' });
          if (row.apply_status === 'applied') {
            return (
              await client.query(
                `
            INSERT INTO import_staging_apply_outcomes
              (run_id,batch_id,row_id,space_id,library_id,row_number,selected_candidate_key,
               planned_action,outcome,media_id,review_snapshot_hash)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'unchanged',$9,$10)
            RETURNING *`,
                [start.run.id, req.params.id, row.id, scope.spaceId, scope.libraryId, row.row_number, row.selected_candidate_key, plannedActionFromKey(row.selected_candidate_key), row.applied_media_id, row.match_snapshot_hash]
              )
            ).rows[0];
          }
          if (Number(row.row_revision) !== rowInput.expectedRowRevision) {
            throw Object.assign(new Error('The row review changed before Apply.'), { code: 'STALE_TARGET' });
          }
          if (!row.included || row.status !== 'valid' || !row.selected_candidate_key) {
            throw Object.assign(new Error('The row is not ready to Apply.'), { code: 'TARGET_CONFLICT' });
          }
          const currentMatch = await buildStagedMatchSnapshot(client, scope, row.normalized_data);
          if (!row.match_snapshot_hash || row.match_snapshot_hash !== currentMatch.planHash) {
            throw Object.assign(new Error('The row match evidence is stale.'), { code: 'STALE_TARGET' });
          }
          const selected = findSelectedCandidate(currentMatch, row.selected_candidate_key);
          if (!selected) throw Object.assign(new Error('The selected target is no longer available.'), { code: 'STALE_TARGET' });
          const item = buildStagedImportItem(row.normalized_data, scope);
          const imported = await upsertImportedMedia({
            userId: req.user.id,
            item,
            importSource: `csv_${start.batch.source_preset}`,
            scopeContext: scope,
            identifiers: {
              isbn: row.normalized_data?.identifiers?.isbn,
              eanUpc: row.normalized_data?.identifiers?.upc,
              asin: row.normalized_data?.identifiers?.asin
            },
            client,
            preferredMediaId: selected.mediaId,
            preferredMatchedBy: `staged_${selected.targetKind}`,
            forceCreate: selected.targetKind === 'create'
          });
          if (!imported?.mediaId) throw new Error('The canonical record was not created or linked.');
          await ensureStagedNativeTargets(client, {
            scope,
            actorUserId: req.user.id,
            batchId: req.params.id,
            rowId: row.id,
            mediaId: imported.mediaId,
            normalized: row.normalized_data,
            selected
          });
          const outcomeName = selected.targetKind === 'create'
            ? (imported.type === 'created' ? 'created' : 'unchanged')
            : (imported.type === 'updated' ? 'updated' : 'linked');
          await client.query(
            `
          UPDATE import_staging_rows
             SET apply_status='applied',apply_attempt_count=apply_attempt_count+1,
                 applied_media_id=$3,applied_by=$4,applied_at=CURRENT_TIMESTAMP,
                 last_apply_error_code=NULL,last_apply_error_message=NULL
           WHERE id=$1 AND batch_id=$2`,
            [row.id, req.params.id, imported.mediaId, req.user.id]
          );
          return (
            await client.query(
              `
          INSERT INTO import_staging_apply_outcomes
            (run_id,batch_id,row_id,space_id,library_id,row_number,selected_candidate_key,
             planned_action,outcome,media_id,review_snapshot_hash)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
          RETURNING *`,
              [start.run.id, req.params.id, row.id, scope.spaceId, scope.libraryId, row.row_number, row.selected_candidate_key, selected.plannedAction, outcomeName, imported.mediaId, row.match_snapshot_hash]
            )
          ).rows[0];
        });
        if (!applied) throw new Error('The row Apply outcome was not recorded.');
      } catch (error) {
        await recordStagedApplyFailure({
          scope,
          actorId: req.user.id,
          batchId: req.params.id,
          runId: start.run.id,
          rowInput,
          rowNumber: initialRow.row_number,
          selectedCandidateKey: initialRow.selected_candidate_key,
          error
        });
      }
    }

    const completed = await withAuthorizedScopeTransaction(pool, scope, req.user.id, async (client) => {
      const counts = await client.query(
        `
      SELECT outcome,count(*)::int AS count
        FROM import_staging_apply_outcomes WHERE run_id=$1 GROUP BY outcome`,
        [start.run.id]
      );
      const byOutcome = Object.fromEntries(counts.rows.map((row) => [row.outcome, Number(row.count)]));
      const failed = byOutcome.failed || 0;
      const run =
        (
          await client.query(
            `
      UPDATE import_staging_apply_runs SET
        status=$2,created_count=$3,updated_count=$4,linked_count=$5,
        unchanged_count=$6,failed_count=$7,completed_at=CURRENT_TIMESTAMP
      WHERE id=$1 AND status='running' RETURNING *`,
            [start.run.id, failed ? 'completed_with_failures' : 'completed', byOutcome.created || 0, byOutcome.updated || 0, byOutcome.linked || 0, byOutcome.unchanged || 0, failed]
          )
        ).rows[0] || (await client.query('SELECT * FROM import_staging_apply_runs WHERE id=$1', [start.run.id])).rows[0];
      const rowCounts = (
        await client.query(
          `
      SELECT count(*) FILTER (WHERE apply_status='applied')::int AS applied,
             count(*) FILTER (WHERE apply_status='failed')::int AS failed,
             count(*) FILTER (WHERE apply_status<>'applied')::int AS remaining
        FROM import_staging_rows WHERE batch_id=$1`,
          [req.params.id]
        )
      ).rows[0];
      await client.query(
        `
      UPDATE import_staging_batches SET
        applied_row_count=$2,failed_row_count=$3,last_applied_at=CURRENT_TIMESTAMP,
        status=CASE WHEN $4=0 THEN 'completed' ELSE 'ready' END
      WHERE id=$1`,
        [req.params.id, rowCounts.applied, rowCounts.failed, rowCounts.remaining]
      );
      const outcomes = await client.query('SELECT * FROM import_staging_apply_outcomes WHERE run_id=$1 ORDER BY row_number', [start.run.id]);
      return formatImportApplyRun(run, outcomes.rows);
    });
    await logActivity(req, 'media.import.staging.applied', 'import_staging_batch', null, {
      batchId: req.params.id,
      runId: completed.id,
      selected: completed.selectedCount,
      created: completed.createdCount,
      updated: completed.updatedCount,
      linked: completed.linkedCount,
      unchanged: completed.unchangedCount,
      failed: completed.failedCount
    });
    res.status(completed.failedCount ? 207 : 200).json({ ok: completed.failedCount === 0, replayed: false, run: completed });
  })
);


router.delete('/import-staging/:id', asyncHandler(async (req, res) => {
  const scope = requireExactImportScope(resolveScopeContext(req));
  const batch = await withAuthorizedScopeTransaction(pool, scope, req.user.id, async (client) => {
    const updated = await client.query(`
      UPDATE import_staging_batches
         SET status = 'cancelled', cancelled_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND status = 'ready'
       RETURNING *
    `, [req.params.id]);
    if (!updated.rowCount) return null;
    await client.query('DELETE FROM import_staging_rows WHERE batch_id = $1', [req.params.id]);
    return formatImportStagingBatch(updated.rows[0]);
  });
  if (!batch) return res.status(404).json({ error: 'Ready staged import not found' });
  await logActivity(req, 'media.import.staging.cancelled', 'import_staging_batch', null, { batchId: batch.id });
  res.json({ ok: true, batch });
}));

router.get('/import/template-csv', asyncHandler(async (req, res) => {
  const template = buildImportCsvTemplate(req.query?.template || 'mixed');
  if (!template) return res.status(400).json({ error: 'Unknown CollectZ CSV template' });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${template.filename}"`);
  res.send(template.csv);
}));

router.post('/import-csv', tempUpload.single('file'), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const valuationMode = resolveValuationExecutionMode(req);
  if (!req.file) {
    return res.status(400).json({ error: 'CSV file is required (multipart field: file)' });
  }
  const text = Buffer.isBuffer(req.file.buffer) ? req.file.buffer.toString('utf8') : '';

  let parsed;
  try {
    parsed = parseCsvText(text);
  } catch (error) {
    return res.status(400).json({ error: `Invalid CSV format: ${error.message}` });
  }
  const { headers, rows } = parsed;
  if (headers.length === 0) {
    return res.status(400).json({ error: 'CSV is empty' });
  }
  const canonical = headers.map((h) => String(h).trim().toLowerCase());
  if (!canonical.includes('title')) {
    return res.status(400).json({ error: 'CSV must include a title column' });
  }
  const asyncMode = shouldQueueImportByDefault(req);
  const auditReq = {
    user: req.user,
    headers: req.headers,
    ip: req.ip,
    socket: req.socket
  };

  if (asyncMode) {
    const importJob = bindInlineImportJob(req, scopeContext, 'media_import', 'csv_generic');
    const job = await importJob.enqueue({
      compatibilityScope: jobScopePayload(scopeContext),
      progress: {
        total: rows.length,
        processed: 0,
        created: 0,
        updated: 0,
        skipped: 0,
        errorCount: 0
      }
    });
    recordImportJobEvent('csv_generic', 'queued');

    setImmediate(async () => {
      try {
        await importJob.start(job.id);
        const result = await runGenericCsvImport({
          rows,
          userId: req.user.id,
          scopeContext,
          onProgress: async (progress) => importJob.reportProgress(job.id, progress),
          reviewContext: { jobId: job.id, provider: 'csv_generic', auditReq }
        });
        const valuationRefresh = await queueImportedValuationRefresh({
          mediaIds: result.createdMediaIds,
          userId: req.user.id,
          scopeContext,
          mode: valuationMode,
          auditReq,
          importSource: 'csv_generic'
        });
        await importJob.succeed(job.id, {
          progress: {
            total: result.rows,
            processed: result.rows,
            created: result.summary.created,
            updated: result.summary.updated,
            skipped: result.summary.skipped_invalid,
            errorCount: result.summary.errors.length
          },
          summary: {
            rows: result.rows,
            created: result.summary.created,
            updated: result.summary.updated,
            skipped_invalid: result.summary.skipped_invalid,
            errorCount: result.summary.errors.length,
            matchModes: result.summary.matchModes,
            enrichment: result.summary.enrichment,
            diagnosticsFlagged: result.summary.diagnosticsFlagged,
            normalizationReviewCandidates: result.summary.normalizationReviewCandidates || 0,
            normalizationReviewRows: result.summary.normalizationReviewRows || 0,
            valuationRefresh,
            collectionsDetected: result.summary.collectionsDetected || 0,
            collectionsCreated: result.summary.collectionsCreated || 0,
            collectionItemsSeeded: result.summary.collectionItemsSeeded || 0,
            auditRows: result.auditRows
          }
        });
        recordImportJobEvent('csv_generic', 'succeeded');
        recordImportEnrichmentSummaryMetrics('csv_generic', result.summary.enrichment);
        await logActivity(auditReq, 'media.import.csv', 'media', null, {
          rows: result.rows,
          created: result.summary.created,
          updated: result.summary.updated,
          skipped_invalid: result.summary.skipped_invalid,
          errorCount: result.summary.errors.length,
          matchModes: result.summary.matchModes,
          enrichment: result.summary.enrichment,
          diagnosticsFlagged: result.summary.diagnosticsFlagged,
          normalizationReviewCandidates: result.summary.normalizationReviewCandidates || 0,
          normalizationReviewRows: result.summary.normalizationReviewRows || 0,
          valuationRefresh,
          collectionsDetected: result.summary.collectionsDetected || 0,
          collectionsCreated: result.summary.collectionsCreated || 0,
          collectionItemsSeeded: result.summary.collectionItemsSeeded || 0,
          jobId: job.id
        });
      } catch (error) {
        recordImportJobEvent('csv_generic', 'failed');
        await importJob.fail(job.id, error.message || 'CSV import failed');
        await logActivity(auditReq, 'media.import.csv.failed', 'media', null, {
          detail: error.message || 'CSV import failed',
          jobId: job.id
        });
      }
    });

    return res.status(202).json(buildQueuedJobResponse(job, 'csv_generic'));
  }

  const result = await runGenericCsvImport({
    rows,
    userId: req.user.id,
    scopeContext,
    reviewContext: { provider: 'csv_generic', auditReq: req }
  });
  const valuationRefresh = await queueImportedValuationRefresh({
    mediaIds: result.createdMediaIds,
    userId: req.user.id,
    scopeContext,
    mode: valuationMode,
    auditReq: req,
    importSource: 'csv_generic'
  });
  recordImportJobEvent('csv_generic', 'succeeded');
  recordImportEnrichmentSummaryMetrics('csv_generic', result.summary.enrichment);
  await logActivity(req, 'media.import.csv', 'media', null, {
    rows: result.rows,
    created: result.summary.created,
    updated: result.summary.updated,
    skipped_invalid: result.summary.skipped_invalid,
    errorCount: result.summary.errors.length,
    matchModes: result.summary.matchModes,
    enrichment: result.summary.enrichment,
    diagnosticsFlagged: result.summary.diagnosticsFlagged,
    normalizationReviewCandidates: result.summary.normalizationReviewCandidates || 0,
    normalizationReviewRows: result.summary.normalizationReviewRows || 0,
    valuationRefresh,
    collectionsDetected: result.summary.collectionsDetected || 0,
    collectionsCreated: result.summary.collectionsCreated || 0,
    collectionItemsSeeded: result.summary.collectionItemsSeeded || 0
  });
  res.json({ ok: true, rows: result.rows, summary: result.summary, auditRows: result.auditRows, valuationRefresh });
}));

router.post('/import-csv/calibre', tempUpload.single('file'), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const valuationMode = resolveValuationExecutionMode(req);
  if (!req.file) {
    return res.status(400).json({ error: 'Calibre CSV file is required (multipart field: file)' });
  }
  const text = Buffer.isBuffer(req.file.buffer) ? req.file.buffer.toString('utf8') : '';

  let parsed;
  try {
    parsed = parseCsvText(text);
  } catch (error) {
    return res.status(400).json({ error: `Invalid CSV format: ${error.message}` });
  }
  const { rows } = parsed;
  const mappedRows = normalizeCalibreRows(rows);
  const asyncMode = shouldQueueImportByDefault(req);
  const auditReq = {
    user: req.user,
    headers: req.headers,
    ip: req.ip,
    socket: req.socket
  };

  if (asyncMode) {
    const importJob = bindInlineImportJob(req, scopeContext, 'media_import', 'csv_calibre');
    const job = await importJob.enqueue({
      compatibilityScope: jobScopePayload(scopeContext),
      progress: {
        total: mappedRows.length,
        processed: 0,
        created: 0,
        updated: 0,
        skipped: 0,
        errorCount: 0
      }
    });

    setImmediate(async () => {
      try {
        await importJob.start(job.id);
        const result = await runGenericCsvImport({
          rows: mappedRows,
          userId: req.user.id,
          scopeContext,
          onProgress: async (progress) => importJob.reportProgress(job.id, progress),
          importSource: 'csv_calibre',
          reviewContext: { jobId: job.id, provider: 'csv_calibre', auditReq }
        });
        const valuationRefresh = await queueImportedValuationRefresh({
          mediaIds: result.createdMediaIds,
          userId: req.user.id,
          scopeContext,
          mode: valuationMode,
          auditReq,
          importSource: 'csv_calibre'
        });
        await importJob.succeed(job.id, {
          progress: {
            total: result.rows,
            processed: result.rows,
            created: result.summary.created,
            updated: result.summary.updated,
            skipped: result.summary.skipped_invalid,
            errorCount: result.summary.errors.length
          },
          summary: {
            rows: result.rows,
            created: result.summary.created,
            updated: result.summary.updated,
            skipped_invalid: result.summary.skipped_invalid,
            errorCount: result.summary.errors.length,
            matchModes: result.summary.matchModes,
            enrichment: result.summary.enrichment,
            diagnosticsFlagged: result.summary.diagnosticsFlagged,
            normalizationReviewCandidates: result.summary.normalizationReviewCandidates || 0,
            normalizationReviewRows: result.summary.normalizationReviewRows || 0,
            valuationRefresh,
            collectionsDetected: result.summary.collectionsDetected || 0,
            collectionsCreated: result.summary.collectionsCreated || 0,
            collectionItemsSeeded: result.summary.collectionItemsSeeded || 0,
            auditRows: result.auditRows
          }
        });
        recordImportJobEvent('csv_calibre', 'succeeded');
        recordImportEnrichmentSummaryMetrics('csv_calibre', result.summary.enrichment);
        await logActivity(auditReq, 'media.import.calibre', 'media', null, {
          rows: result.rows,
          created: result.summary.created,
          updated: result.summary.updated,
          skipped_invalid: result.summary.skipped_invalid,
          errorCount: result.summary.errors.length,
          matchModes: result.summary.matchModes,
          enrichment: result.summary.enrichment,
          diagnosticsFlagged: result.summary.diagnosticsFlagged,
          normalizationReviewCandidates: result.summary.normalizationReviewCandidates || 0,
          normalizationReviewRows: result.summary.normalizationReviewRows || 0,
          valuationRefresh,
          collectionsDetected: result.summary.collectionsDetected || 0,
          collectionsCreated: result.summary.collectionsCreated || 0,
          collectionItemsSeeded: result.summary.collectionItemsSeeded || 0,
          jobId: job.id
        });
      } catch (error) {
        recordImportJobEvent('csv_calibre', 'failed');
        await importJob.fail(job.id, error.message || 'Calibre import failed');
        await logActivity(auditReq, 'media.import.calibre.failed', 'media', null, {
          detail: error.message || 'Calibre import failed',
          jobId: job.id
        });
      }
    });

    recordImportJobEvent('csv_calibre', 'queued');
    return res.status(202).json(buildQueuedJobResponse(job, 'csv_calibre'));
  }

  const result = await runGenericCsvImport({
    rows: mappedRows,
    userId: req.user.id,
    scopeContext,
    importSource: 'csv_calibre',
    reviewContext: { provider: 'csv_calibre', auditReq: req }
  });
  const valuationRefresh = await queueImportedValuationRefresh({
    mediaIds: result.createdMediaIds,
    userId: req.user.id,
    scopeContext,
    mode: valuationMode,
    auditReq: req,
    importSource: 'csv_calibre'
  });
  recordImportJobEvent('csv_calibre', 'succeeded');
  recordImportEnrichmentSummaryMetrics('csv_calibre', result.summary.enrichment);
  await logActivity(req, 'media.import.calibre', 'media', null, {
    rows: result.rows,
    created: result.summary.created,
    updated: result.summary.updated,
    skipped_invalid: result.summary.skipped_invalid,
    errorCount: result.summary.errors.length,
    matchModes: result.summary.matchModes,
    enrichment: result.summary.enrichment,
    diagnosticsFlagged: result.summary.diagnosticsFlagged,
    normalizationReviewCandidates: result.summary.normalizationReviewCandidates || 0,
    normalizationReviewRows: result.summary.normalizationReviewRows || 0,
    valuationRefresh,
    collectionsDetected: result.summary.collectionsDetected || 0,
    collectionsCreated: result.summary.collectionsCreated || 0,
    collectionItemsSeeded: result.summary.collectionItemsSeeded || 0
  });
  res.json({ ok: true, rows: result.rows, summary: result.summary, auditRows: result.auditRows, valuationRefresh });
}));

function bookOrbitJobProgress() {
  return { total: 0, processed: 0, created: 0, updated: 0, skipped: 0, errorCount: 0 };
}

async function performBookOrbitImport({
  actor,
  scopeContext,
  connectionId,
  maxPages: requestedMaxPages = null,
  valuationMode = 'live',
  jobId = null,
  onProgress = null,
  auditReq = null
}) {
  const spaceId = Number(scopeContext?.spaceId || 0);
  const libraryId = Number(scopeContext?.libraryId || 0);
  if (!Number.isInteger(spaceId) || spaceId <= 0 || !Number.isInteger(libraryId) || libraryId <= 0) {
    const error = new Error('BookOrbit import requires an explicit workspace and library');
    error.code = 'BOOKORBIT_CONFIGURATION_INVALID';
    throw error;
  }
  const runtime = await bookOrbitConnections.loadRuntime({
    spaceId,
    actorId: actor.id,
    connectionId,
    providerType: 'bookorbit'
  });
  const endpointUrl = buildBookOrbitEndpoint(runtime.connection.endpointUrl, runtime.settings.catalogPath);
  const parsedMaxPages = Number(requestedMaxPages);
  const maxPages = Number.isInteger(parsedMaxPages) && parsedMaxPages > 0
    ? Math.min(parsedMaxPages, runtime.settings.maxPages)
    : runtime.settings.maxPages;
  const fetched = await fetchBookOrbitOpdsItems({
    endpointUrl,
    username: runtime.credentials.username,
    password: runtime.credentials.password,
    timeoutMs: runtime.settings.timeoutMs
  }, { maxPages });
  const native = await enrichBookOrbitRowsWithNativeMetadata(fetched.rows, {
    baseUrl: runtime.connection.endpointUrl,
    connectionId: runtime.connection.id,
    apiKey: runtime.credentials.apiKey,
    timeoutMs: runtime.settings.timeoutMs
  });
  const importRows = prepareBookOrbitImportRows(native.rows);
  const identitySession = await bookOrbitImportIdentity.open({
    spaceId,
    libraryId,
    actorId: actor.id,
    connectionId: runtime.connection.id,
    sourceUrl: endpointUrl,
    observationBatchId: jobId || crypto.randomUUID()
  });
  const effectiveAuditReq = auditReq || { user: actor, headers: {}, ip: 'system', socket: null };
  const result = await runGenericCsvImport({
    rows: importRows,
    userId: actor.id,
    scopeContext,
    onProgress,
    importSource: 'bookorbit',
    reviewContext: { jobId, provider: 'bookorbit', auditReq: effectiveAuditReq },
    enrichmentMode: 'skip',
    authoritativeIdentitySession: identitySession
  });
  const valuationRefresh = await queueImportedValuationRefresh({
    mediaIds: result.createdMediaIds,
    userId: actor.id,
    scopeContext,
    mode: valuationMode,
    auditReq: effectiveAuditReq,
    importSource: 'bookorbit'
  });
  const skippedCount = result.summary.skipped_invalid + result.summary.skipped_collection;
  const duplicateTitleReviewRows = result.auditRows.filter((row) =>
    Array.isArray(row?.review_reasons)
    && row.review_reasons.some((reason) => String(reason).startsWith('BookOrbit exposes '))).length;
  const typeTransitionReviewRows = result.auditRows.filter((row) => row?.audit_outcome === 'type_transition_review').length;
  const seriesRows = importRows.filter((row) => row?.media_type === 'comic_book' && row?.type_details?.series).length;
  const orderedSeriesRows = importRows.filter((row) => row?.media_type === 'comic_book' && row?.type_details?.series_index).length;
  const summary = {
    rows: result.rows,
    created: result.summary.created,
    updated: result.summary.updated,
    skipped_invalid: result.summary.skipped_invalid,
    skipped_collection: result.summary.skipped_collection,
    errorCount: result.summary.errors.length,
    matchModes: result.summary.matchModes,
    enrichment: result.summary.enrichment,
    diagnosticsFlagged: result.summary.diagnosticsFlagged,
    completedWithErrors: result.summary.errors.length > 0,
    completedWithSkips: skippedCount > 0,
    skippedCount,
    duplicateTitleReviewRows,
    typeTransitionReviewRows,
    valuationRefresh,
    connectionId: runtime.connection.id,
    pagesFetched: fetched.pagesFetched,
    publications: fetched.rows.length,
    comicSeriesRows: seriesRows,
    comicSeriesOrderedRows: orderedSeriesRows,
    nativeMetadata: {
      configured: native.configured,
      attempted: native.attempted,
      enriched: native.enriched,
      fallback: native.fallback,
      providerIdentifierRows: native.providerIdentifierRows,
      metadataSourceRows: native.metadataSourceRows,
      membershipRows: native.membershipRows,
      coverRows: native.coverRows,
      editionRelationshipRows: native.editionRelationshipRows
    },
    auditRows: result.auditRows.slice(0, 250)
  };
  recordImportJobEvent('bookorbit', 'succeeded');
  recordImportEnrichmentSummaryMetrics('bookorbit', result.summary.enrichment);
  await logActivity(effectiveAuditReq, 'media.import.bookorbit', 'media', null, {
    connectionId: runtime.connection.id,
    rows: result.rows,
    created: result.summary.created,
    updated: result.summary.updated,
    skipped_invalid: result.summary.skipped_invalid,
    typeTransitionReviewRows,
    errorCount: result.summary.errors.length,
    pagesFetched: fetched.pagesFetched,
    nativeMetadataConfigured: native.configured,
    nativeMetadataAttempted: native.attempted,
    nativeMetadataEnriched: native.enriched,
    nativeMetadataFallback: native.fallback,
    nativeProviderIdentifierRows: native.providerIdentifierRows,
    nativeMembershipRows: native.membershipRows,
    nativeCoverRows: native.coverRows,
    nativeEditionRelationshipRows: native.editionRelationshipRows,
    jobId
  });
  return { runtime, fetched, result, valuationRefresh, summary };
}

function bookOrbitIdempotencyKey({ reason, targetId, intervalMinutes = 360 } = {}) {
  if (reason !== 'scheduled') return `bookorbit-sync:request:${crypto.randomUUID()}`;
  const cadenceMs = Math.max(60, Number(intervalMinutes || 360)) * 60 * 1000;
  return `bookorbit-sync:scheduled:${targetId}:${Math.floor(Date.now() / cadenceMs)}`;
}

async function enqueueBookOrbitDurableJob({
  actorId,
  scopeContext,
  connectionId,
  maxPages = null,
  valuationMode = 'live',
  reason = 'manual',
  targetId = null,
  intervalMinutes = 360
}) {
  return durableRequestStore.enqueue({
    jobType: 'bookorbit_sync',
    provider: 'bookorbit',
    actorId,
    createdBy: actorId,
    spaceId: scopeContext.spaceId,
    libraryId: scopeContext.libraryId,
    providerConnectionId: connectionId,
    maxAttempts: 3,
    idempotencyKey: bookOrbitIdempotencyKey({ reason, targetId, intervalMinutes }),
    targetRef: { maxPages: Number(maxPages) || null, valuationMode, reason, targetId },
    progress: bookOrbitJobProgress()
  });
}

async function enqueueScheduledBookOrbitTarget({ actorId, spaceId, target, at = new Date() }) {
  return providerSyncTargets.enqueueDue({
    spaceId,
    actorId,
    targetId: target.id,
    providerType: 'bookorbit',
    at,
    buildJob: (lockedTarget) => ({
      jobType: 'bookorbit_sync',
      maxAttempts: 3,
      idempotencyKey: bookOrbitIdempotencyKey({
        reason: 'scheduled',
        targetId: lockedTarget.id,
        intervalMinutes: lockedTarget.intervalMinutes
      }),
      targetRef: {
        maxPages: null,
        valuationMode: 'live',
        reason: 'scheduled',
        targetId: lockedTarget.id
      },
      progress: bookOrbitJobProgress()
    })
  });
}

async function executeBookOrbitDurableJob(job, context) {
  const actor = await loadPlexReconciliationJobActor(job);
  if (!actor) {
    const error = new Error('BookOrbit synchronization has no workspace automation actor');
    error.code = 'BOOKORBIT_CONFIGURATION_INVALID';
    throw error;
  }
  const target = job.targetRef || {};
  const auditReq = { user: actor, headers: {}, ip: 'system', socket: null };
  try {
    const completed = await performBookOrbitImport({
      actor,
      scopeContext: { spaceId: job.spaceId, libraryId: job.libraryId },
      connectionId: job.providerConnectionId,
      maxPages: target.maxPages,
      valuationMode: target.valuationMode || 'live',
      jobId: job.id,
      onProgress: context.reportProgress,
      auditReq
    });
    return { summary: completed.summary };
  } catch (error) {
    recordImportJobEvent('bookorbit', 'failed');
    await logActivity(auditReq, 'media.import.bookorbit.failed', 'sync_jobs', job.id, {
      connectionId: job.providerConnectionId,
      detail: error.message || 'BookOrbit synchronization failed'
    });
    throw error;
  }
}

function startBookOrbitDurableWorker() {
  if (bookOrbitDurableWorker) return bookOrbitDurableWorker;
  bookOrbitDurableWorker = createDurableJobWorker({
    store: durableWorkerStore,
    workerId: `bookorbit:${process.pid}:${crypto.randomUUID()}`,
    jobTypes: ['bookorbit_sync'],
    leaseSeconds: 300,
    pollIntervalMs: 1000,
    classifyError: (error) => new Set([
      'BOOKORBIT_CONFIGURATION_INVALID',
      'PROVIDER_CONNECTION_NOT_FOUND',
      'PROVIDER_CONNECTION_INACTIVE',
      'PROVIDER_CONNECTION_INCOMPLETE'
    ]).has(error?.code) ? 'failed' : 'retry',
    execute: executeBookOrbitDurableJob
  });
  bookOrbitDurableWorker.start({ initialDelayMs: 250 });
  return bookOrbitDurableWorker;
}

const bookOrbitSyncSchedulerState = {
  running: false,
  lastStartedAt: null,
  lastFinishedAt: null,
  lastTargetCount: 0,
  lastJobsQueued: 0,
  lastJobsReused: 0,
  lastError: null
};

async function runBookOrbitSyncSchedulerOnce({ reason = 'scheduled', spaceId: requestedSpaceId = null } = {}) {
  const normalizedSpaceId = Number(requestedSpaceId || 0) || null;
  const spaces = await pool.query(
    `SELECT id FROM spaces WHERE ($1::int IS NULL OR id = $1) ORDER BY id`,
    [normalizedSpaceId]
  );
  const summary = { reason, targetCount: 0, jobsQueued: 0, jobsReused: 0, errors: 0 };
  for (const row of spaces.rows) {
    const spaceId = Number(row.id);
    const actor = await findSpaceAutomationUser(spaceId);
    if (!actor) continue;
    const targets = await providerSyncTargets.listDue({
      spaceId,
      actorId: actor.id,
      providerType: 'bookorbit'
    });
    for (const target of targets) {
      summary.targetCount += 1;
      try {
        const enqueueResult = await enqueueScheduledBookOrbitTarget({
          actorId: actor.id,
          spaceId,
          target
        });
        if (enqueueResult.status === 'enqueued') summary.jobsQueued += 1;
        if (enqueueResult.status === 'reused') summary.jobsReused += 1;
      } catch (error) {
        summary.errors += 1;
        logError('BookOrbit scheduled sync enqueue failed', error);
      }
    }
  }
  return summary;
}

function startBookOrbitSyncScheduler() {
  const runSweep = async () => {
    if (bookOrbitSyncSchedulerState.running) return;
    bookOrbitSyncSchedulerState.running = true;
    bookOrbitSyncSchedulerState.lastStartedAt = new Date().toISOString();
    bookOrbitSyncSchedulerState.lastError = null;
    try {
      const summary = await runBookOrbitSyncSchedulerOnce();
      bookOrbitSyncSchedulerState.lastTargetCount = summary.targetCount;
      bookOrbitSyncSchedulerState.lastJobsQueued = summary.jobsQueued;
      bookOrbitSyncSchedulerState.lastJobsReused = summary.jobsReused;
      if (summary.errors > 0) bookOrbitSyncSchedulerState.lastError = `${summary.errors} target enqueue(s) failed`;
    } catch (error) {
      bookOrbitSyncSchedulerState.lastError = error.message || 'BookOrbit scheduled sync failed';
      logError('BookOrbit scheduled sync failed', error);
    } finally {
      bookOrbitSyncSchedulerState.running = false;
      bookOrbitSyncSchedulerState.lastFinishedAt = new Date().toISOString();
    }
  };
  const timer = setInterval(runSweep, 5 * 60 * 1000);
  timer.unref();
  setTimeout(runSweep, 5000).unref();
  return timer;
}

router.post('/import-bookorbit', requireSessionAuth, asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const valuationMode = resolveValuationExecutionMode(req);
  const connectionId = String(req.body?.connectionId || req.query?.connectionId || '').trim();
  if (!connectionId) return res.status(400).json({ error: 'BookOrbit connection id is required' });
  const requestedMaxPages = Number(req.body?.maxPages ?? req.query?.maxPages);
  if (shouldQueueImportByDefault(req)) {
    const connection = await bookOrbitConnections.get({
      spaceId: scopeContext.spaceId,
      actorId: req.user.id,
      connectionId
    });
    if (!connection || connection.providerType !== 'bookorbit') return res.status(404).json({ error: 'BookOrbit connection not found' });
    const job = await enqueueBookOrbitDurableJob({
      actorId: req.user.id,
      scopeContext,
      connectionId,
      maxPages: requestedMaxPages,
      valuationMode,
      reason: 'manual'
    });
    recordImportJobEvent('bookorbit', 'queued');
    return res.status(202).json(buildQueuedJobResponse(job, 'bookorbit'));
  }

  const completed = await performBookOrbitImport({
    actor: req.user,
    scopeContext,
    connectionId,
    maxPages: requestedMaxPages,
    valuationMode,
    auditReq: req
  });
  const { runtime, fetched, result, valuationRefresh, summary } = completed;
  return res.json({
    ok: true,
    connectionId: runtime.connection.id,
    rows: result.rows,
    summary: {
      ...result.summary,
      completedWithErrors: summary.completedWithErrors,
      completedWithSkips: summary.completedWithSkips,
      skippedCount: summary.skippedCount,
      duplicateTitleReviewRows: summary.duplicateTitleReviewRows,
      typeTransitionReviewRows: summary.typeTransitionReviewRows,
      pagesFetched: fetched.pagesFetched,
      publications: fetched.rows.length,
      nativeMetadata: summary.nativeMetadata
    },
    auditRows: result.auditRows,
    valuationRefresh
  });
}));

router.post('/import-cwa', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const valuationMode = resolveValuationExecutionMode(req);
  const config = await loadScopedIntegrationConfig(scopeContext?.spaceId || null);
  const maxPagesRaw = Number(req.body?.maxPages ?? req.query?.maxPages);
  const maxPages = Number.isFinite(maxPagesRaw) ? Math.max(1, Math.min(100, maxPagesRaw)) : undefined;
  const asyncMode = shouldQueueImportByDefault(req);
  const auditReq = {
    user: req.user,
    headers: req.headers,
    ip: req.ip,
    socket: req.socket
  };

  const runImport = async ({ onProgress = null, reviewContext = null } = {}) => {
    const spaceId = Number(scopeContext?.spaceId || 0);
    if (!Number.isInteger(spaceId) || spaceId <= 0) {
      const error = new Error('CWA import requires an explicit workspace');
      error.code = 'workspace_scope_required';
      error.status = 400;
      throw error;
    }
    const identitySession = await cwaImportIdentity.open({
      spaceId,
      libraryId: Number(scopeContext?.libraryId || 0) || null,
      actorId: req.user.id,
      endpointUrl: config.cwaOpdsUrl
    });
    const fetched = await fetchCwaOpdsItems(config, { maxPages });
    const result = await runGenericCsvImport({
      rows: fetched.rows,
      userId: req.user.id,
      scopeContext,
      onProgress,
      importSource: 'cwa_opds',
      reviewContext,
      authoritativeIdentitySession: identitySession
    });
    const valuationRefresh = await queueImportedValuationRefresh({
      mediaIds: result.createdMediaIds,
      userId: req.user.id,
      scopeContext,
      mode: valuationMode,
      auditReq: reviewContext?.auditReq || req,
      importSource: 'cwa_opds'
    });
    return { fetched, result, valuationRefresh };
  };

  if (asyncMode) {
    const importJob = bindInlineImportJob(req, scopeContext, 'media_import', 'cwa_opds');
    const job = await importJob.enqueue({
      compatibilityScope: jobScopePayload(scopeContext),
      progress: {
        total: 0,
        processed: 0,
        created: 0,
        updated: 0,
        skipped: 0,
        errorCount: 0
      }
    });
    recordImportJobEvent('cwa_opds', 'queued');

    setImmediate(async () => {
      try {
        await importJob.start(job.id);
        const { fetched, result, valuationRefresh } = await runImport({
          onProgress: async (progress) => importJob.reportProgress(job.id, progress),
          reviewContext: { jobId: job.id, provider: 'cwa_opds', auditReq }
        });
        await importJob.succeed(job.id, {
          progress: {
            total: result.rows,
            processed: result.rows,
            created: result.summary.created,
            updated: result.summary.updated,
            skipped: result.summary.skipped_invalid + result.summary.skipped_collection,
            errorCount: result.summary.errors.length
          },
          summary: {
            rows: result.rows,
            created: result.summary.created,
            updated: result.summary.updated,
            skipped_invalid: result.summary.skipped_invalid,
            skipped_collection: result.summary.skipped_collection,
            errorCount: result.summary.errors.length,
            matchModes: result.summary.matchModes,
            enrichment: result.summary.enrichment,
            diagnosticsFlagged: result.summary.diagnosticsFlagged,
            normalizationReviewCandidates: result.summary.normalizationReviewCandidates || 0,
            normalizationReviewRows: result.summary.normalizationReviewRows || 0,
            valuationRefresh,
            pagesFetched: fetched.pagesFetched,
            endpoint: fetched.endpoint,
            hasMore: Boolean(fetched.hasMore),
            subsectionDiscovered: fetched.subsectionDiscovered || 0,
            navigationEntriesSkipped: fetched.navigationEntriesSkipped || 0,
            auditRows: result.auditRows
          }
        });
        recordImportJobEvent('cwa_opds', 'succeeded');
        recordImportEnrichmentSummaryMetrics('cwa_opds', result.summary.enrichment);
        await logActivity(auditReq, 'media.import.cwa', 'media', null, {
          rows: result.rows,
          created: result.summary.created,
          updated: result.summary.updated,
          skipped_invalid: result.summary.skipped_invalid,
          skipped_collection: result.summary.skipped_collection,
          errorCount: result.summary.errors.length,
          matchModes: result.summary.matchModes,
          enrichment: result.summary.enrichment,
          diagnosticsFlagged: result.summary.diagnosticsFlagged,
          normalizationReviewCandidates: result.summary.normalizationReviewCandidates || 0,
          normalizationReviewRows: result.summary.normalizationReviewRows || 0,
          valuationRefresh,
          pagesFetched: fetched.pagesFetched,
          endpoint: fetched.endpoint,
          hasMore: Boolean(fetched.hasMore),
          subsectionDiscovered: fetched.subsectionDiscovered || 0,
          navigationEntriesSkipped: fetched.navigationEntriesSkipped || 0,
          jobId: job.id
        });
      } catch (error) {
        recordImportJobEvent('cwa_opds', 'failed');
        await importJob.fail(job.id, error.message || 'CWA OPDS import failed');
        await logActivity(auditReq, 'media.import.cwa.failed', 'media', null, {
          detail: error.message || 'CWA OPDS import failed',
          jobId: job.id
        });
      }
    });

    return res.status(202).json(buildQueuedJobResponse(job, 'cwa_opds'));
  }

  const { fetched, result, valuationRefresh } = await runImport({
    reviewContext: { provider: 'cwa_opds', auditReq: req }
  });
  recordImportJobEvent('cwa_opds', 'succeeded');
  recordImportEnrichmentSummaryMetrics('cwa_opds', result.summary.enrichment);
  await logActivity(req, 'media.import.cwa', 'media', null, {
    rows: result.rows,
    created: result.summary.created,
    updated: result.summary.updated,
    skipped_invalid: result.summary.skipped_invalid,
    skipped_collection: result.summary.skipped_collection,
    errorCount: result.summary.errors.length,
    matchModes: result.summary.matchModes,
    enrichment: result.summary.enrichment,
    diagnosticsFlagged: result.summary.diagnosticsFlagged,
    normalizationReviewCandidates: result.summary.normalizationReviewCandidates || 0,
    normalizationReviewRows: result.summary.normalizationReviewRows || 0,
    valuationRefresh,
    pagesFetched: fetched.pagesFetched,
    endpoint: fetched.endpoint,
    hasMore: Boolean(fetched.hasMore),
    subsectionDiscovered: fetched.subsectionDiscovered || 0,
    navigationEntriesSkipped: fetched.navigationEntriesSkipped || 0
  });
  res.json({
    ok: true,
    rows: result.rows,
    summary: {
      ...result.summary,
      pagesFetched: fetched.pagesFetched,
      endpoint: fetched.endpoint,
      hasMore: Boolean(fetched.hasMore),
      subsectionDiscovered: fetched.subsectionDiscovered || 0,
      navigationEntriesSkipped: fetched.navigationEntriesSkipped || 0
    },
    auditRows: result.auditRows,
    valuationRefresh
  });
}));

router.post('/import-kavita', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const valuationMode = resolveValuationExecutionMode(req);
  const enrichmentMode = resolveImportEnrichmentExecutionMode(req);
  if (!await canManageWorkspaceIntegration(req, scopeContext?.spaceId || null)) {
    return res.status(403).json({ error: 'Kavita import requires workspace admin access' });
  }
  const config = await loadWorkspaceKavitaIntegrationConfig(scopeContext?.spaceId || null);
  if (!config.kavitaBaseUrl || !config.kavitaApiKey) {
    return res.status(400).json({ error: 'Kavita is not configured for the active workspace' });
  }
  const maxPagesRaw = Number(req.body?.maxPages ?? req.query?.maxPages);
  const pageSizeRaw = Number(req.body?.pageSize ?? req.query?.pageSize);
  const maxPages = Number.isFinite(maxPagesRaw) ? Math.max(1, Math.min(100, maxPagesRaw)) : undefined;
  const pageSize = Number.isFinite(pageSizeRaw) ? Math.max(1, Math.min(500, pageSizeRaw)) : undefined;
  const parseKavitaImportBoolean = (value) => {
    if (value === true) return true;
    if (value === false || value === null || value === undefined) return false;
    return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
  };
  const includeChapterFanout = [
    req.body?.chapterFanout,
    req.body?.includeChapterFanout,
    req.body?.fanoutChapters,
    req.body?.fanOutChapters,
    req.body?.includeChapterIssues,
    req.query?.chapterFanout,
    req.query?.includeChapterFanout,
    req.query?.fanoutChapters,
    req.query?.fanOutChapters,
    req.query?.includeChapterIssues
  ].some(parseKavitaImportBoolean);
  const asyncMode = shouldQueueImportByDefault(req);
  const auditReq = {
    user: req.user,
    headers: req.headers,
    ip: req.ip,
    socket: req.socket
  };

  const runImport = async ({ onProgress = null, reviewContext = null, observationBatchId = null } = {}) => {
    const fetched = await fetchKavitaImportItems(config, { maxPages, pageSize, includeChapterFanout });
    const identitySession = await kavitaImportIdentity.open({
      spaceId: Number(scopeContext?.spaceId || 0),
      libraryId: Number(scopeContext?.libraryId || 0) || null,
      actorId: req.user.id,
      endpointUrl: config.kavitaBaseUrl,
      observationBatchId
    });
    const result = await runGenericCsvImport({
      rows: fetched.rows,
      userId: req.user.id,
      scopeContext,
      onProgress,
      importSource: 'kavita',
      reviewContext,
      enrichmentMode,
      authoritativeIdentitySession: identitySession
    });
    const valuationRefresh = await queueImportedValuationRefresh({
      mediaIds: result.createdMediaIds,
      userId: req.user.id,
      scopeContext,
      mode: valuationMode,
      auditReq: reviewContext?.auditReq || req,
      importSource: 'kavita'
    });
    return { fetched, result, valuationRefresh };
  };

  if (asyncMode) {
    const importJob = bindInlineImportJob(req, scopeContext, 'media_import', 'kavita');
    const job = await importJob.enqueue({
      compatibilityScope: jobScopePayload(scopeContext),
      progress: {
        total: 0,
        processed: 0,
        created: 0,
        updated: 0,
        skipped: 0,
        errorCount: 0
      }
    });
    recordImportJobEvent('kavita', 'queued');

    setImmediate(async () => {
      try {
        await importJob.start(job.id);
        const { fetched, result, valuationRefresh } = await runImport({
          onProgress: async (progress) => importJob.reportProgress(job.id, progress),
          reviewContext: { jobId: job.id, provider: 'kavita', auditReq },
          observationBatchId: `kavita-job:${job.id}`
        });
        await importJob.succeed(job.id, {
          progress: {
            total: result.rows,
            processed: result.rows,
            created: result.summary.created,
            updated: result.summary.updated,
            skipped: result.summary.skipped_invalid + result.summary.skipped_collection,
            errorCount: result.summary.errors.length
          },
          summary: {
            rows: result.rows,
            created: result.summary.created,
            updated: result.summary.updated,
            skipped_invalid: result.summary.skipped_invalid,
            skipped_collection: result.summary.skipped_collection,
            errorCount: result.summary.errors.length,
            matchModes: result.summary.matchModes,
            enrichment: result.summary.enrichment,
            diagnosticsFlagged: result.summary.diagnosticsFlagged,
            normalizationReviewCandidates: result.summary.normalizationReviewCandidates || 0,
            normalizationReviewRows: result.summary.normalizationReviewRows || 0,
            valuationRefresh,
            pagesFetched: fetched.pagesFetched,
            pageSize: fetched.pageSize,
            libraryCount: fetched.libraryCount,
            volumeDetailsAttempted: fetched.volumeDetailsAttempted,
            volumeDetailsFetched: fetched.volumeDetailsFetched,
            volumeDetailsUnavailable: fetched.volumeDetailsUnavailable,
            volumeDetailsSkipped: fetched.volumeDetailsSkipped,
            chapterFanoutEnabled: Boolean(fetched.chapterFanoutEnabled),
            chapterFanoutRows: fetched.chapterFanoutRows || 0,
            chapterFanoutSkippedBooks: fetched.chapterFanoutSkippedBooks || 0,
            chapterFanoutSkippedSpecials: fetched.chapterFanoutSkippedSpecials || 0,
            chapterFanoutSkippedMissingIds: fetched.chapterFanoutSkippedMissingIds || 0,
            chapterFanoutSkippedSparseMetadata: fetched.chapterFanoutSkippedSparseMetadata || 0,
            hasMore: Boolean(fetched.hasMore),
            auditRows: result.auditRows
          }
        });
        recordImportJobEvent('kavita', 'succeeded');
        recordImportEnrichmentSummaryMetrics('kavita', result.summary.enrichment);
        await logActivity(auditReq, 'media.import.kavita', 'media', null, {
          rows: result.rows,
          created: result.summary.created,
          updated: result.summary.updated,
          skipped_invalid: result.summary.skipped_invalid,
          skipped_collection: result.summary.skipped_collection,
          errorCount: result.summary.errors.length,
          matchModes: result.summary.matchModes,
          enrichment: result.summary.enrichment,
          diagnosticsFlagged: result.summary.diagnosticsFlagged,
          normalizationReviewCandidates: result.summary.normalizationReviewCandidates || 0,
          normalizationReviewRows: result.summary.normalizationReviewRows || 0,
          valuationRefresh,
          pagesFetched: fetched.pagesFetched,
          pageSize: fetched.pageSize,
          libraryCount: fetched.libraryCount,
          volumeDetailsAttempted: fetched.volumeDetailsAttempted,
          volumeDetailsFetched: fetched.volumeDetailsFetched,
          volumeDetailsUnavailable: fetched.volumeDetailsUnavailable,
          volumeDetailsSkipped: fetched.volumeDetailsSkipped,
          chapterFanoutEnabled: Boolean(fetched.chapterFanoutEnabled),
          chapterFanoutRows: fetched.chapterFanoutRows || 0,
          chapterFanoutSkippedBooks: fetched.chapterFanoutSkippedBooks || 0,
          chapterFanoutSkippedSpecials: fetched.chapterFanoutSkippedSpecials || 0,
          chapterFanoutSkippedMissingIds: fetched.chapterFanoutSkippedMissingIds || 0,
          chapterFanoutSkippedSparseMetadata: fetched.chapterFanoutSkippedSparseMetadata || 0,
          hasMore: Boolean(fetched.hasMore),
          jobId: job.id
        });
      } catch (error) {
        recordImportJobEvent('kavita', 'failed');
        await importJob.fail(job.id, error.message || 'Kavita import failed');
        await logActivity(auditReq, 'media.import.kavita.failed', 'media', null, {
          detail: error.message || 'Kavita import failed',
          jobId: job.id
        });
      }
    });

    return res.status(202).json(buildQueuedJobResponse(job, 'kavita'));
  }

  const { fetched, result, valuationRefresh } = await runImport({
    reviewContext: { provider: 'kavita', auditReq: req }
  });
  recordImportJobEvent('kavita', 'succeeded');
  recordImportEnrichmentSummaryMetrics('kavita', result.summary.enrichment);
  await logActivity(req, 'media.import.kavita', 'media', null, {
    rows: result.rows,
    created: result.summary.created,
    updated: result.summary.updated,
    skipped_invalid: result.summary.skipped_invalid,
    skipped_collection: result.summary.skipped_collection,
    errorCount: result.summary.errors.length,
    matchModes: result.summary.matchModes,
    enrichment: result.summary.enrichment,
    diagnosticsFlagged: result.summary.diagnosticsFlagged,
    normalizationReviewCandidates: result.summary.normalizationReviewCandidates || 0,
    normalizationReviewRows: result.summary.normalizationReviewRows || 0,
    valuationRefresh,
    pagesFetched: fetched.pagesFetched,
    pageSize: fetched.pageSize,
    libraryCount: fetched.libraryCount,
    volumeDetailsAttempted: fetched.volumeDetailsAttempted,
    volumeDetailsFetched: fetched.volumeDetailsFetched,
    volumeDetailsUnavailable: fetched.volumeDetailsUnavailable,
    volumeDetailsSkipped: fetched.volumeDetailsSkipped,
    chapterFanoutEnabled: Boolean(fetched.chapterFanoutEnabled),
    chapterFanoutRows: fetched.chapterFanoutRows || 0,
    chapterFanoutSkippedBooks: fetched.chapterFanoutSkippedBooks || 0,
    chapterFanoutSkippedSpecials: fetched.chapterFanoutSkippedSpecials || 0,
    chapterFanoutSkippedMissingIds: fetched.chapterFanoutSkippedMissingIds || 0,
    chapterFanoutSkippedSparseMetadata: fetched.chapterFanoutSkippedSparseMetadata || 0,
    hasMore: Boolean(fetched.hasMore)
  });
  res.json({
    ok: true,
    rows: result.rows,
    summary: {
      ...result.summary,
      pagesFetched: fetched.pagesFetched,
      pageSize: fetched.pageSize,
      libraryCount: fetched.libraryCount,
      volumeDetailsAttempted: fetched.volumeDetailsAttempted,
      volumeDetailsFetched: fetched.volumeDetailsFetched,
      volumeDetailsUnavailable: fetched.volumeDetailsUnavailable,
      volumeDetailsSkipped: fetched.volumeDetailsSkipped,
      chapterFanoutEnabled: Boolean(fetched.chapterFanoutEnabled),
      chapterFanoutRows: fetched.chapterFanoutRows || 0,
      chapterFanoutSkippedBooks: fetched.chapterFanoutSkippedBooks || 0,
      chapterFanoutSkippedSpecials: fetched.chapterFanoutSkippedSpecials || 0,
      chapterFanoutSkippedMissingIds: fetched.chapterFanoutSkippedMissingIds || 0,
      chapterFanoutSkippedSparseMetadata: fetched.chapterFanoutSkippedSparseMetadata || 0,
      hasMore: Boolean(fetched.hasMore)
    },
    auditRows: result.auditRows,
    valuationRefresh
  });
}));

router.post('/import-csv/delicious', tempUpload.single('file'), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const valuationMode = resolveValuationExecutionMode(req);
  if (!req.file) {
    return res.status(400).json({ error: 'Delicious CSV file is required (multipart field: file)' });
  }
  const text = Buffer.isBuffer(req.file.buffer) ? req.file.buffer.toString('utf8') : '';

  let parsed;
  try {
    parsed = parseCsvText(text);
  } catch (error) {
    return res.status(400).json({ error: `Invalid CSV format: ${error.message}` });
  }
  const { rows } = parsed;
  const asyncMode = shouldQueueImportByDefault(req);
  const auditReq = {
    user: req.user,
    headers: req.headers,
    ip: req.ip,
    socket: req.socket
  };

  if (asyncMode) {
    const importJob = bindInlineImportJob(req, scopeContext, 'media_import', 'csv_delicious');
    const job = await importJob.enqueue({
      compatibilityScope: jobScopePayload(scopeContext),
      progress: {
        total: rows.length,
        processed: 0,
        created: 0,
        updated: 0,
        skipped: 0,
        errorCount: 0
      }
    });

    setImmediate(async () => {
      try {
        await importJob.start(job.id);
        const result = await runDeliciousCsvImport({
          rows,
          userId: req.user.id,
          scopeContext,
          onProgress: async (progress) => importJob.reportProgress(job.id, progress),
          reviewContext: { jobId: job.id, provider: 'csv_delicious', auditReq }
        });
        const valuationRefresh = await queueImportedValuationRefresh({
          mediaIds: result.createdMediaIds,
          userId: req.user.id,
          scopeContext,
          mode: valuationMode,
          auditReq,
          importSource: 'csv_delicious'
        });
        await importJob.succeed(job.id, {
          progress: {
            total: result.rows,
            processed: result.rows,
            created: result.summary.created,
            updated: result.summary.updated,
            skipped: result.summary.skipped_invalid + result.summary.skipped_non_movie,
            errorCount: result.summary.errors.length
          },
          summary: {
            rows: result.rows,
            created: result.summary.created,
            updated: result.summary.updated,
            skipped_non_movie: result.summary.skipped_non_movie,
            skipped_invalid: result.summary.skipped_invalid,
            errorCount: result.summary.errors.length,
            matchModes: result.summary.matchModes,
            enrichment: result.summary.enrichment,
            diagnosticsFlagged: result.summary.diagnosticsFlagged,
            valuationRefresh,
            collectionsDetected: result.summary.collectionsDetected || 0,
            collectionsCreated: result.summary.collectionsCreated || 0,
            collectionItemsSeeded: result.summary.collectionItemsSeeded || 0,
            auditRows: result.auditRows
          }
        });
        recordImportJobEvent('csv_delicious', 'succeeded');
        recordImportEnrichmentSummaryMetrics('csv_delicious', result.summary.enrichment);
        await logActivity(auditReq, 'media.import.csv.delicious', 'media', null, {
          rows: result.rows,
          created: result.summary.created,
          updated: result.summary.updated,
          skipped_non_movie: result.summary.skipped_non_movie,
          skipped_invalid: result.summary.skipped_invalid,
          errorCount: result.summary.errors.length,
          matchModes: result.summary.matchModes,
          enrichment: result.summary.enrichment,
          diagnosticsFlagged: result.summary.diagnosticsFlagged,
          valuationRefresh,
          collectionsDetected: result.summary.collectionsDetected || 0,
          collectionsCreated: result.summary.collectionsCreated || 0,
          collectionItemsSeeded: result.summary.collectionItemsSeeded || 0,
          jobId: job.id
        });
      } catch (error) {
        recordImportJobEvent('csv_delicious', 'failed');
        await importJob.fail(job.id, error.message || 'Delicious CSV import failed');
        await logActivity(auditReq, 'media.import.csv.delicious.failed', 'media', null, {
          detail: error.message || 'Delicious CSV import failed',
          jobId: job.id
        });
      }
    });

    recordImportJobEvent('csv_delicious', 'queued');
    return res.status(202).json(buildQueuedJobResponse(job, 'csv_delicious'));
  }

  const result = await runDeliciousCsvImport({
    rows,
    userId: req.user.id,
    scopeContext,
    reviewContext: { provider: 'csv_delicious', auditReq: req }
  });
  const valuationRefresh = await queueImportedValuationRefresh({
    mediaIds: result.createdMediaIds,
    userId: req.user.id,
    scopeContext,
    mode: valuationMode,
    auditReq: req,
    importSource: 'csv_delicious'
  });
  recordImportJobEvent('csv_delicious', 'succeeded');
  recordImportEnrichmentSummaryMetrics('csv_delicious', result.summary.enrichment);
  await logActivity(req, 'media.import.csv.delicious', 'media', null, {
    rows: result.rows,
    created: result.summary.created,
    updated: result.summary.updated,
    skipped_non_movie: result.summary.skipped_non_movie,
    skipped_invalid: result.summary.skipped_invalid,
    errorCount: result.summary.errors.length,
    matchModes: result.summary.matchModes,
    enrichment: result.summary.enrichment,
    diagnosticsFlagged: result.summary.diagnosticsFlagged,
    valuationRefresh,
    collectionsDetected: result.summary.collectionsDetected || 0,
    collectionsCreated: result.summary.collectionsCreated || 0,
    collectionItemsSeeded: result.summary.collectionItemsSeeded || 0
  });
  res.json({ ok: true, rows: result.rows, summary: result.summary, auditRows: result.auditRows, valuationRefresh });
}));

// ── Plex import (admin only) ─────────────────────────────────────────────────

router.post('/import-plex', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const valuationMode = resolveValuationExecutionMode(req);
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can import from Plex' });
  }
  const ensuredScope = scopeContext?.libraryId
    ? { spaceId: scopeContext?.spaceId || null, libraryId: scopeContext.libraryId }
    : await ensureUserDefaultScope(req.user.id);
  const ensuredLibraryId = ensuredScope.libraryId;
  const effectiveScopeContext = {
    ...scopeContext,
    spaceId: scopeContext?.spaceId ?? ensuredScope.spaceId ?? null,
    libraryId: ensuredLibraryId || null
  };
  if (!effectiveScopeContext.libraryId) {
    return res.status(400).json({ error: 'Active library is required before Plex import' });
  }

  const sectionIds = Array.isArray(req.body?.sectionIds) ? req.body.sectionIds : [];
  const config = await loadScopedIntegrationConfig(effectiveScopeContext.spaceId || null);
  if (!config.plexApiUrl) {
    return res.status(400).json({ error: 'Plex API URL is not configured' });
  }
  if (!config.plexApiKey) {
    return res.status(400).json({ error: 'Plex API key is not configured' });
  }
  const asyncMode = shouldQueueImportByDefault(req);
  const auditReq = {
    user: req.user,
    headers: req.headers,
    ip: req.ip,
    socket: req.socket
  };

  if (asyncMode) {
    const importJob = bindInlineImportJob(req, effectiveScopeContext, 'media_import', 'plex');
    const job = await importJob.enqueue({
      compatibilityScope: jobScopePayload(effectiveScopeContext, sectionIds),
      progress: {
        total: 0,
        processed: 0,
        created: 0,
        updated: 0,
        skipped: 0,
        errorCount: 0
      }
    });

    setImmediate(async () => {
      try {
        await importJob.start(job.id);
        const result = await runPlexImport({
          req: auditReq,
          config,
          sectionIds,
          scopeContext: effectiveScopeContext,
          onProgress: async (progress) => {
            await importJob.reportProgress(job.id, progress);
          }
        });
        const valuationRefresh = await queueImportedValuationRefresh({
          mediaIds: result.createdMediaIds,
          userId: req.user.id,
          scopeContext: effectiveScopeContext,
          mode: valuationMode,
          auditReq,
          importSource: 'plex'
        });

        await importJob.succeed(job.id, {
          summary: {
            imported: result.imported,
            created: result.summary.created,
            updated: result.summary.updated,
            skipped: result.summary.skipped,
            errorCount: result.summary.errors.length,
            tmdbPosterEnriched: result.tmdbPosterEnriched,
            tmdbPosterLookupMisses: result.tmdbPosterLookupMisses,
            tmdbPosterLookupNoMatch: result.tmdbPosterLookupNoMatch,
            tmdbPosterLookupNoImage: result.tmdbPosterLookupNoImage,
            variantsCreated: result.variantsCreated,
            variantsUpdated: result.variantsUpdated,
            seasonsCreated: result.seasonsCreated,
            seasonsUpdated: result.seasonsUpdated,
            audioTitlesRepaired: result.audioTitlesRepaired,
            valuationRefresh,
            enrichmentErrors: result.summary.enrichmentErrors || [],
            enrichmentMisses: result.summary.enrichmentMisses || [],
            tmdbPosterLookupMissSamples: result.summary.tmdbPosterLookupMissSamples || [],
            errorsSample: (result.summary.errors || []).slice(0, 50)
          },
          progress: {
            total: result.imported,
            processed: result.imported,
            created: result.summary.created,
            updated: result.summary.updated,
            skipped: result.summary.skipped,
            errorCount: result.summary.errors.length
          }
        });
        recordImportJobEvent('plex', 'succeeded');
        recordPlexEnrichmentMetrics(result);

        await logActivity(auditReq, 'media.import.plex', 'media', null, scopedActivityDetails(effectiveScopeContext, {
          sectionIds,
          imported: result.imported,
          created: result.summary.created,
          updated: result.summary.updated,
          skipped: result.summary.skipped,
          errorCount: result.summary.errors.length,
          tmdbPosterEnriched: result.tmdbPosterEnriched,
          tmdbPosterLookupMisses: result.tmdbPosterLookupMisses,
          tmdbPosterLookupNoMatch: result.tmdbPosterLookupNoMatch,
          tmdbPosterLookupNoImage: result.tmdbPosterLookupNoImage,
          variantsCreated: result.variantsCreated,
          variantsUpdated: result.variantsUpdated,
          seasonsCreated: result.seasonsCreated,
          seasonsUpdated: result.seasonsUpdated,
          audioTitlesRepaired: result.audioTitlesRepaired,
          valuationRefresh,
          enrichmentErrorCount: (result.summary.enrichmentErrors || []).length,
          enrichmentMissCount: (result.summary.enrichmentMisses || []).length,
          jobId: job.id
        }));
      } catch (error) {
        logError('Plex async import failed', error);
        recordImportJobEvent('plex', 'failed');
        await importJob.fail(job.id, error.message || 'Plex import failed');
        await logActivity(auditReq, 'media.import.plex.failed', 'media', null, scopedActivityDetails(effectiveScopeContext, {
          sectionIds,
          detail: error.message || 'Plex import failed',
          jobId: job.id
        }));
      }
    });

    return res.status(202).json(buildQueuedJobResponse(job, 'plex'));
  }

  try {
    const result = await runPlexImport({
      req,
      config,
      sectionIds,
      scopeContext: effectiveScopeContext
    });
    const valuationRefresh = await queueImportedValuationRefresh({
      mediaIds: result.createdMediaIds,
      userId: req.user.id,
      scopeContext: effectiveScopeContext,
      mode: valuationMode,
      auditReq: req,
      importSource: 'plex'
    });

    await logActivity(req, 'media.import.plex', 'media', null, scopedActivityDetails(effectiveScopeContext, {
      sectionIds,
      imported: result.imported,
      created: result.summary.created,
      updated: result.summary.updated,
      skipped: result.summary.skipped,
      errorCount: result.summary.errors.length,
      tmdbPosterEnriched: result.tmdbPosterEnriched,
      tmdbPosterLookupMisses: result.tmdbPosterLookupMisses,
      variantsCreated: result.variantsCreated,
      variantsUpdated: result.variantsUpdated,
      seasonsCreated: result.seasonsCreated,
      seasonsUpdated: result.seasonsUpdated,
      audioTitlesRepaired: result.audioTitlesRepaired,
      valuationRefresh,
      enrichmentErrorCount: (result.summary.enrichmentErrors || []).length
    }));
    recordImportJobEvent('plex', 'succeeded');
    recordPlexEnrichmentMetrics(result);

    return res.json({ ok: true, ...result, valuationRefresh });
  } catch (error) {
    logError('Plex import fetch failed', error);
    recordImportJobEvent('plex', 'failed');
    await logActivity(req, 'media.import.plex.failed', 'media', null, scopedActivityDetails(effectiveScopeContext, {
      sectionIds,
      detail: error.message || 'Plex import failed'
    }));
    return res.status(502).json({ error: error.message || 'Plex import failed' });
  }
}));

router.post('/plex-reconciliation-preview', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can preview Plex reconciliation' });
  }
  const ensuredScope = scopeContext?.libraryId
    ? { spaceId: scopeContext?.spaceId || null, libraryId: scopeContext.libraryId }
    : await ensureUserDefaultScope(req.user.id);
  const effectiveScopeContext = {
    ...scopeContext,
    spaceId: scopeContext?.spaceId ?? ensuredScope.spaceId ?? null,
    libraryId: ensuredScope.libraryId || null
  };
  if (!effectiveScopeContext.libraryId) {
    return res.status(400).json({ error: 'Active library is required before Plex reconciliation preview' });
  }

  const sectionIds = Array.isArray(req.body?.sectionIds) ? req.body.sectionIds : [];
  const limit = parsePlexReconciliationLimit(req.body?.limit ?? req.query?.limit);
  const config = await loadPlexWebhookImportConfig(effectiveScopeContext);
  if (!config.plexApiUrl) {
    return res.status(400).json({ error: 'Plex API URL is not configured' });
  }
  if (!config.plexApiKey) {
    return res.status(400).json({ error: 'Plex API key is not configured' });
  }

  try {
    const preview = await buildPlexFullLibraryReconciliationPreview({
      config,
      sectionIds,
      scopeContext: effectiveScopeContext,
      limit
    });
    await logActivity(req, 'media.plex.reconciliation.preview', 'media', null, {
      sectionIds: preview.sectionIds,
      scanned: preview.summary.scanned,
      alreadyLinked: preview.summary.alreadyLinked,
      wouldUpdate: preview.summary.wouldUpdate,
      wouldCreate: preview.summary.wouldCreate,
      conflict: preview.summary.conflict,
      limited: preview.limited
    });
    return res.json({ ok: true, ...preview });
  } catch (error) {
    logError('Plex reconciliation preview failed', error);
    await logActivity(req, 'media.plex.reconciliation.preview.failed', 'media', null, {
      sectionIds,
      detail: error.message || 'Plex reconciliation preview failed'
    });
    return res.status(502).json({ error: error.message || 'Plex reconciliation preview failed' });
  }
}));

router.post('/plex-reconciliation-preview/run', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can run Plex reconciliation preview jobs' });
  }
  const ensuredScope = scopeContext?.libraryId
    ? { spaceId: scopeContext?.spaceId || null, libraryId: scopeContext.libraryId }
    : await ensureUserDefaultScope(req.user.id);
  const effectiveScopeContext = {
    ...scopeContext,
    spaceId: scopeContext?.spaceId ?? ensuredScope.spaceId ?? null,
    libraryId: ensuredScope.libraryId || null
  };
  if (!effectiveScopeContext.libraryId) {
    return res.status(400).json({ error: 'Active library is required before Plex reconciliation preview jobs' });
  }

  const sectionIds = Array.isArray(req.body?.sectionIds) ? req.body.sectionIds : [];
  const limit = parsePlexReconciliationLimit(req.body?.limit ?? req.query?.limit);
  const config = await loadPlexWebhookImportConfig(effectiveScopeContext);
  if (!config.plexApiUrl) {
    return res.status(400).json({ error: 'Plex API URL is not configured' });
  }
  if (!config.plexApiKey) {
    return res.status(400).json({ error: 'Plex API key is not configured' });
  }

  const requestedSections = [...new Set((sectionIds.length > 0 ? sectionIds : config.plexLibrarySections || []).map(String).filter(Boolean))];
  const job = await plexReconciliationPreviewRequestStore.enqueue({
    actorId: req.user.id,
    jobType: 'plex_reconciliation_preview',
    provider: 'plex',
    spaceId: effectiveScopeContext.spaceId,
    libraryId: effectiveScopeContext.libraryId,
    targetRef: {
      sectionIds: requestedSections,
      limit
    },
    progress: {
      total: 0,
      processed: 0,
      alreadyLinked: 0,
      wouldUpdate: 0,
      wouldCreate: 0,
      conflict: 0,
      errorCount: 0
    }
  });
  const worker = startPlexReconciliationPreviewDurableWorker();
  setImmediate(() => worker.runOnce({ jobId: job.id }).catch((error) => {
    logError('Unhandled Plex reconciliation preview job failure', error);
  }));

  return res.status(202).json({
    ...buildQueuedJobResponse(job, 'plex'),
    processingMode: 'full_library_reconciliation_preview',
    readOnly: true,
    plexWriteback: false,
    importMutation: false
  });
}));

router.post('/plex-reconciliation-sync/run', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can run Plex reconciliation sync jobs' });
  }
  const ensuredScope = scopeContext?.libraryId
    ? { spaceId: scopeContext?.spaceId || null, libraryId: scopeContext.libraryId }
    : await ensureUserDefaultScope(req.user.id);
  const effectiveScopeContext = {
    ...scopeContext,
    spaceId: scopeContext?.spaceId ?? ensuredScope.spaceId ?? null,
    libraryId: ensuredScope.libraryId || null
  };
  if (!effectiveScopeContext.libraryId) {
    return res.status(400).json({ error: 'Active library is required before Plex reconciliation sync jobs' });
  }

  const sectionIds = Array.isArray(req.body?.sectionIds) ? req.body.sectionIds : [];
  const limit = parsePlexReconciliationLimit(req.body?.limit ?? req.query?.limit);
  const config = await loadPlexWebhookImportConfig(effectiveScopeContext);
  if (!config.plexApiUrl) {
    return res.status(400).json({ error: 'Plex API URL is not configured' });
  }
  if (!config.plexApiKey) {
    return res.status(400).json({ error: 'Plex API key is not configured' });
  }

  const requestedSections = [...new Set((sectionIds.length > 0 ? sectionIds : config.plexLibrarySections || []).map(String).filter(Boolean))];
  const job = await enqueuePlexReconciliationDurableJob({
    userId: req.user.id,
    scopeContext: effectiveScopeContext,
    sectionIds: requestedSections,
    limit,
    reason: 'manual'
  });

  return res.status(202).json({
    ...buildQueuedJobResponse(job, 'plex'),
    processingMode: 'full_library_reconciliation_sync',
    readOnly: false,
    plexWriteback: false,
    importMutation: true
  });
}));

router.get('/plex-reconciliation-conflicts', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can review Plex reconciliation conflicts' });
  }
  const ensuredScope = scopeContext?.libraryId
    ? { spaceId: scopeContext?.spaceId || null, libraryId: scopeContext.libraryId }
    : await ensureUserDefaultScope(req.user.id);
  const effectiveScopeContext = {
    ...scopeContext,
    spaceId: scopeContext?.spaceId ?? ensuredScope.spaceId ?? null,
    libraryId: ensuredScope.libraryId || null
  };
  if (!effectiveScopeContext.libraryId) {
    return res.status(400).json({ error: 'Active library is required before Plex conflict review' });
  }

  const status = String(req.query?.status || 'open').trim().toLowerCase();
  const normalizedStatus = status === 'resolved' ? 'resolved' : 'open';
  const matchedBy = String(req.query?.matchedBy || req.query?.match || 'all').trim();
  const normalizedMatchedBy = matchedBy && matchedBy !== 'all' ? matchedBy.slice(0, 120) : 'all';
  const limitRaw = Number(req.query?.limit);
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(100, Math.floor(limitRaw))) : 50;
  const filtersResult = await pool.query(
    `SELECT COALESCE(matched_by, 'unknown') AS matched_by, COUNT(*)::int AS count
       FROM plex_reconciliation_reviews
      WHERE provider = 'plex'
        AND library_id = $1
        AND status = $2
      GROUP BY COALESCE(matched_by, 'unknown')
      ORDER BY COUNT(*) DESC, COALESCE(matched_by, 'unknown') ASC`,
    [effectiveScopeContext.libraryId, normalizedStatus]
  );
  const totalCount = filtersResult.rows.reduce((sum, row) => sum + Number(row.count || 0), 0);
  const params = [effectiveScopeContext.libraryId, normalizedStatus];
  let matchedByClause = '';
  if (normalizedMatchedBy !== 'all') {
    params.push(normalizedMatchedBy);
    matchedByClause = ` AND COALESCE(matched_by, 'unknown') = $${params.length}`;
  }
  params.push(limit);
  const result = await pool.query(
    `SELECT id, provider, source_key, status, resolution, reason, matched_by,
            item_snapshot, existing_snapshot, job_id, existing_media_id, resolved_media_id,
            library_id, space_id, notes, created_at, updated_at, resolved_at
       FROM plex_reconciliation_reviews
      WHERE provider = 'plex'
        AND library_id = $1
        AND status = $2
        ${matchedByClause}
      ORDER BY updated_at DESC, created_at DESC
      LIMIT $${params.length}`,
    params
  );
  res.json({
    ok: true,
    provider: 'plex',
    processingMode: 'plex_reconciliation_conflict_review',
    status: normalizedStatus,
    matchedBy: normalizedMatchedBy,
    count: result.rows.length,
    totalCount,
    matchFilters: filtersResult.rows.map((row) => ({
      value: row.matched_by || 'unknown',
      count: Number(row.count || 0)
    })),
    reviews: result.rows.map(formatPlexReconciliationReview)
  });
}));

router.post('/plex-reconciliation-conflicts/:id/resolve', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can resolve Plex reconciliation conflicts' });
  }
  const ensuredScope = scopeContext?.libraryId
    ? { spaceId: scopeContext?.spaceId || null, libraryId: scopeContext.libraryId }
    : await ensureUserDefaultScope(req.user.id);
  const effectiveScopeContext = {
    ...scopeContext,
    spaceId: scopeContext?.spaceId ?? ensuredScope.spaceId ?? null,
    libraryId: ensuredScope.libraryId || null
  };
  if (!effectiveScopeContext.libraryId) {
    return res.status(400).json({ error: 'Active library is required before Plex conflict resolution' });
  }

  const reviewId = Number(req.params.id);
  if (!Number.isFinite(reviewId) || reviewId <= 0) {
    return res.status(400).json({ error: 'Invalid Plex conflict review id' });
  }
  const action = String(req.body?.action || '').trim().toLowerCase();
  if (!['create_separate', 'dismiss', 'attach_existing'].includes(action)) {
    return res.status(400).json({ error: 'action must be create_separate, attach_existing, or dismiss' });
  }
  const notes = String(req.body?.notes || '').trim().slice(0, 1000) || null;
  const reviewResult = await pool.query(
    `SELECT id, provider, source_key, status, resolution, reason, matched_by,
            item_snapshot, existing_snapshot, source_item_snapshot, job_id, existing_media_id,
            resolved_media_id, library_id, space_id, notes, created_at, updated_at, resolved_at
       FROM plex_reconciliation_reviews
      WHERE id = $1
        AND provider = 'plex'
        AND library_id = $2
      LIMIT 1`,
    [reviewId, effectiveScopeContext.libraryId]
  );
  const review = reviewResult.rows[0] || null;
  if (!review) {
    return res.status(404).json({ error: 'Plex conflict review row not found' });
  }
  if (review.status === 'resolved') {
    return res.status(409).json({ error: 'Plex conflict review row is already resolved' });
  }

  let resolvedMediaId = null;
  let importResult = null;
  if (action === 'create_separate') {
    const sourceItem = review.source_item_snapshot || null;
    if (!sourceItem) {
      return res.status(400).json({ error: 'This Plex conflict does not have enough source data to create a separate row' });
    }
    const config = await loadPlexWebhookImportConfig(effectiveScopeContext);
    importResult = await runPlexImport({
      req,
      config,
      sectionIds: sourceItem.sectionId ? [String(sourceItem.sectionId)] : [],
      scopeContext: effectiveScopeContext,
      itemsOverride: [sourceItem]
    });
    resolvedMediaId = Number(importResult?.createdMediaIds?.[0] || 0) || null;
    if (!resolvedMediaId) {
      const sourceKey = String(review.source_key || '');
      const itemKey = sourceKey.startsWith('plex_item_key:') ? sourceKey.slice('plex_item_key:'.length) : null;
      if (itemKey) {
        const lookup = await pool.query(
          `SELECT media_id FROM media_metadata
            WHERE "key" = 'plex_item_key'
              AND "value" = $1
            ORDER BY media_id DESC
            LIMIT 1`,
          [itemKey]
        );
        resolvedMediaId = Number(lookup.rows[0]?.media_id || 0) || null;
      }
    }
  } else if (action === 'attach_existing') {
    const target = await attachPlexIdentityToExistingMedia({
      review,
      targetMediaId: req.body?.targetMediaId || review.existing_media_id,
      scopeContext: effectiveScopeContext
    });
    resolvedMediaId = Number(target.id);
  }

  const updated = await pool.query(
    `UPDATE plex_reconciliation_reviews
        SET status = 'resolved',
            resolution = $1,
            resolved_media_id = $2,
            resolved_by = $3,
            resolved_at = NOW(),
            notes = $4
      WHERE id = $5
      RETURNING id, provider, source_key, status, resolution, reason, matched_by,
                item_snapshot, existing_snapshot, job_id, existing_media_id, resolved_media_id,
                library_id, space_id, notes, created_at, updated_at, resolved_at`,
    [action, resolvedMediaId, req.user.id, notes, reviewId]
  );
  await logActivity(req, 'media.plex.reconciliation.conflict_resolved', 'plex_reconciliation_reviews', reviewId, {
    action,
    resolvedMediaId,
    existingMediaId: review.existing_media_id || null,
    plexWriteback: false,
    importMutation: action === 'create_separate' || action === 'attach_existing'
  });
  res.json({
    ok: true,
    provider: 'plex',
    processingMode: 'plex_reconciliation_conflict_resolution',
    plexWriteback: false,
    importMutation: action === 'create_separate' || action === 'attach_existing',
    review: formatPlexReconciliationReview(updated.rows[0]),
    importSummary: importResult?.summary || null
  });
}));

router.get('/plex-reconciliation-sync/scheduler', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can inspect Plex reconciliation sync automation' });
  }
  const runtimeConfig = await getEffectivePlexReconciliationSyncRuntimeConfig();
  res.json({
    ok: true,
    processingMode: 'scheduled_full_library_reconciliation_sync',
    runtime: runtimeConfig,
    state: { ...plexReconciliationSyncState }
  });
}));

router.post('/plex-reconciliation-sync/scheduler/run', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can run Plex reconciliation sync automation' });
  }
  const runtimeConfig = await getEffectivePlexReconciliationSyncRuntimeConfig();
  const summary = await runPlexReconciliationSyncSchedulerOnce({
    reason: 'admin_requested',
    limit: req.body?.limit ?? runtimeConfig.limit
  });
  res.json({
    ok: true,
    provider: 'plex',
    processingMode: 'scheduled_full_library_reconciliation_sync',
    readOnly: false,
    plexWriteback: false,
    importMutation: true,
    summary
  });
}));

router.post('/process-plex-webhook-import-hints', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can process Plex webhook import hints' });
  }

  const valuationMode = resolveValuationExecutionMode(req);
  const result = await processPlexWebhookImportHintJob({
    jobId: req.body?.jobId,
    ratingKey: req.body?.ratingKey,
    actorUser: req.user,
    auditReq: req,
    valuationMode
  });
  if (!result.processed) {
    return res.status(404).json({ error: 'No queued Plex webhook import hint job found' });
  }
  return res.status(result.ok ? 200 : 502).json({
    ok: Boolean(result.ok),
    processed: true,
    provider: 'plex',
    processingMode: 'single_rating_key_import',
    ratingKey: result.ratingKey || null,
    job: formatSyncJob(result.job, { includeFullSummary: true }),
    result: result.result || null,
    error: result.error || null
  });
}));

router.post('/apply-plex-watch-state', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can apply Plex watched-state readback' });
  }

  const scopeContext = resolveScopeContext(req);
  const ensuredScope = scopeContext?.libraryId
    ? { spaceId: scopeContext?.spaceId || null, libraryId: scopeContext.libraryId }
    : await ensureUserDefaultScope(req.user.id);
  const effectiveScopeContext = {
    ...scopeContext,
    spaceId: scopeContext?.spaceId ?? ensuredScope.spaceId ?? null,
    libraryId: ensuredScope.libraryId || null
  };
  if (!effectiveScopeContext.libraryId) {
    return res.status(400).json({ error: 'Active library is required before Plex watched-state apply' });
  }

  const ratingKeys = Array.isArray(req.body?.ratingKeys) ? req.body.ratingKeys : [];
  const leafRatingKeys = Array.isArray(req.body?.leafRatingKeys) ? req.body.leafRatingKeys : [];
  const sectionIds = Array.isArray(req.body?.sectionIds) ? req.body.sectionIds : [];
  if (ratingKeys.length === 0 && leafRatingKeys.length === 0 && sectionIds.length === 0) {
    return res.status(400).json({ error: 'Provide ratingKeys, leafRatingKeys, or sectionIds for Plex watched-state apply' });
  }

  const config = await loadPlexWebhookImportConfig(effectiveScopeContext);
  if (!config.plexApiUrl || !config.plexApiKey) {
    return res.status(400).json({ error: 'Plex API URL and key are required before watched-state apply' });
  }

  try {
    const snapshot = await fetchPlexWatchStateSnapshot(config, { ratingKeys, leafRatingKeys, sectionIds });
    const summary = await applyPlexWatchStateEntries({
      entries: snapshot.entries,
      scopeContext: effectiveScopeContext
    });
    await logActivity(req, 'media.plex.watch_state.apply', 'media', null, {
      ratingKeyCount: ratingKeys.length,
      leafRatingKeyCount: leafRatingKeys.length,
      sectionIdCount: sectionIds.length,
      readEntries: summary.readEntries,
      mediaMatched: summary.mediaMatched,
      mediaMetadataUpdated: summary.mediaMetadataUpdated,
      seasonsCreated: summary.seasonsCreated,
      seasonsUpdated: summary.seasonsUpdated,
      skippedNoMatch: summary.skippedNoMatch,
      skippedNoSeason: summary.skippedNoSeason,
      skippedUnsupported: summary.skippedUnsupported
    });
    return res.json({
      ok: true,
      provider: 'plex',
      processingMode: 'watch_state_apply',
      readOnlyPlex: true,
      plexWriteback: false,
      readbacks: snapshot.readbacks,
      summary
    });
  } catch (error) {
    logError('Plex watched-state apply failed', error);
    await logActivity(req, 'media.plex.watch_state.apply.failed', 'media', null, {
      ratingKeyCount: ratingKeys.length,
      leafRatingKeyCount: leafRatingKeys.length,
      sectionIdCount: sectionIds.length,
      detail: error.message || 'Plex watched-state apply failed'
    });
    return res.status(502).json({ error: error.message || 'Plex watched-state apply failed' });
  }
}));

router.post('/write-plex-watch-state', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can write watched state back to Plex' });
  }

  const scopeContext = resolveScopeContext(req);
  const ensuredScope = scopeContext?.libraryId
    ? { spaceId: scopeContext?.spaceId || null, libraryId: scopeContext.libraryId }
    : await ensureUserDefaultScope(req.user.id);
  const effectiveScopeContext = {
    ...scopeContext,
    spaceId: scopeContext?.spaceId ?? ensuredScope.spaceId ?? null,
    libraryId: ensuredScope.libraryId || null
  };
  if (!effectiveScopeContext.libraryId) {
    return res.status(400).json({ error: 'Active library is required before Plex watched-state writeback' });
  }

  const config = await loadPlexWebhookImportConfig(effectiveScopeContext);
  if (!config?.plexWritebackSettings?.watchStateEnabled) {
    return res.status(403).json({ error: 'Plex watched-state writeback is disabled in integration settings' });
  }

  const mediaId = req.body?.mediaId;
  const ratingKey = req.body?.ratingKey;
  const seasonNumber = req.body?.seasonNumber;
  const action = String(req.body?.action || '').trim().toLowerCase();
  if (!mediaId && !ratingKey) {
    return res.status(400).json({ error: 'Provide mediaId or ratingKey for Plex watched-state writeback' });
  }

  try {
    const result = await writePlexWatchStateForMedia({
      mediaId,
      ratingKey,
      action,
      seasonNumber,
      scopeContext: effectiveScopeContext
    });
    await logActivity(req, 'media.plex.watch_state.writeback', 'media', result.media.id, {
      mediaId: result.media.id,
      action: result.action,
      watched: result.watched,
      ratingKey: result.ratingKey,
      seasonNumber: result.episodeWriteback?.seasonNumber || null,
      episodeCount: result.episodeWriteback?.episodeCount || null,
      method: result.writeback.request.method,
      path: result.writeback.request.path
    });
    return res.json({
      ok: true,
      provider: 'plex',
      processingMode: 'watch_state_writeback',
      readOnlyPlex: false,
      plexWriteback: true,
      media: result.media,
      action: result.action,
      watched: result.watched,
      ratingKey: result.ratingKey,
      episodeWriteback: result.episodeWriteback || null,
      request: result.writeback.request
    });
  } catch (error) {
    logError('Plex watched-state writeback failed', error);
    await logActivity(req, 'media.plex.watch_state.writeback.failed', 'media', null, {
      mediaId: mediaId || null,
      ratingKey: ratingKey || null,
      action,
      detail: error.message || 'Plex watched-state writeback failed'
    });
    return res.status(error.status || 502).json({ error: error.message || 'Plex watched-state writeback failed' });
  }
}));

router.post('/write-plex-rating', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can write ratings back to Plex' });
  }

  const scopeContext = resolveScopeContext(req);
  const ensuredScope = scopeContext?.libraryId
    ? { spaceId: scopeContext?.spaceId || null, libraryId: scopeContext.libraryId }
    : await ensureUserDefaultScope(req.user.id);
  const effectiveScopeContext = {
    ...scopeContext,
    spaceId: scopeContext?.spaceId ?? ensuredScope.spaceId ?? null,
    libraryId: ensuredScope.libraryId || null
  };
  if (!effectiveScopeContext.libraryId) {
    return res.status(400).json({ error: 'Active library is required before Plex rating writeback' });
  }

  const config = await loadPlexWebhookImportConfig(effectiveScopeContext);
  if (!config?.plexWritebackSettings?.ratingEnabled) {
    return res.status(403).json({ error: 'Plex rating writeback is disabled in integration settings' });
  }

  const mediaId = req.body?.mediaId;
  const ratingKey = req.body?.ratingKey;
  const rating = req.body?.rating;
  if (!mediaId && !ratingKey) {
    return res.status(400).json({ error: 'Provide mediaId or ratingKey for Plex rating writeback' });
  }

  try {
    const result = await writePlexRatingForMedia({
      mediaId,
      ratingKey,
      rating,
      scopeContext: effectiveScopeContext
    });
    await logActivity(req, 'media.plex.rating.writeback', 'media', result.media.id, {
      mediaId: result.media.id,
      rating: result.rating,
      ratingKey: result.ratingKey,
      method: result.writeback.request.method,
      path: result.writeback.request.path
    });
    return res.json({
      ok: true,
      provider: 'plex',
      processingMode: 'rating_writeback',
      readOnlyPlex: false,
      plexWriteback: true,
      media: result.media,
      rating: result.rating,
      ratingKey: result.ratingKey,
      request: result.writeback.request
    });
  } catch (error) {
    logError('Plex rating writeback failed', error);
    await logActivity(req, 'media.plex.rating.writeback.failed', 'media', null, {
      mediaId: mediaId || null,
      ratingKey: ratingKey || null,
      rating: rating ?? null,
      detail: error.message || 'Plex rating writeback failed'
    });
    return res.status(error.status || 502).json({ error: error.message || 'Plex rating writeback failed' });
  }
}));

router.post('/apply-plex-ratings', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can apply Plex rating readback' });
  }

  const scopeContext = resolveScopeContext(req);
  const ensuredScope = scopeContext?.libraryId
    ? { spaceId: scopeContext?.spaceId || null, libraryId: scopeContext.libraryId }
    : await ensureUserDefaultScope(req.user.id);
  const effectiveScopeContext = {
    ...scopeContext,
    spaceId: scopeContext?.spaceId ?? ensuredScope.spaceId ?? null,
    libraryId: ensuredScope.libraryId || null
  };
  if (!effectiveScopeContext.libraryId) {
    return res.status(400).json({ error: 'Active library is required before Plex rating apply' });
  }

  const ratingKeys = Array.isArray(req.body?.ratingKeys) ? req.body.ratingKeys : [];
  const sectionIds = Array.isArray(req.body?.sectionIds) ? req.body.sectionIds : [];
  if (ratingKeys.length === 0 && sectionIds.length === 0) {
    return res.status(400).json({ error: 'Provide ratingKeys or sectionIds for Plex rating apply' });
  }

  const config = await loadPlexWebhookImportConfig(effectiveScopeContext);
  if (!config.plexApiUrl || !config.plexApiKey) {
    return res.status(400).json({ error: 'Plex API URL and key are required before rating apply' });
  }

  try {
    const snapshot = await fetchPlexRatingSnapshot(config, { ratingKeys, sectionIds });
    const summary = await applyPlexRatingEntries({
      entries: snapshot.entries,
      scopeContext: effectiveScopeContext
    });
    await logActivity(req, 'media.plex.rating.apply', 'media', null, {
      ratingKeyCount: ratingKeys.length,
      sectionIdCount: sectionIds.length,
      readEntries: summary.readEntries,
      mediaMatched: summary.mediaMatched,
      ratingsUpdated: summary.ratingsUpdated,
      skippedNoRating: summary.skippedNoRating,
      skippedNoMatch: summary.skippedNoMatch,
      skippedUnsupported: summary.skippedUnsupported
    });
    return res.json({
      ok: true,
      provider: 'plex',
      processingMode: 'rating_apply',
      readOnlyPlex: true,
      plexWriteback: false,
      readbacks: snapshot.readbacks,
      summary
    });
  } catch (error) {
    logError('Plex rating apply failed', error);
    await logActivity(req, 'media.plex.rating.apply.failed', 'media', null, {
      ratingKeyCount: ratingKeys.length,
      sectionIdCount: sectionIds.length,
      detail: error.message || 'Plex rating apply failed'
    });
    return res.status(502).json({ error: error.message || 'Plex rating apply failed' });
  }
}));

router.get('/plex-watch-state/refresh-scheduler', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can inspect Plex watched-state refresh automation' });
  }
  const runtimeConfig = await getEffectivePlexWatchStateRefreshRuntimeConfig();
  res.json({
    ok: true,
    processingMode: 'scheduled_watch_state_refresh',
    runtime: runtimeConfig,
    state: { ...plexWatchStateRefreshState }
  });
}));

router.post('/plex-watch-state/refresh-scheduler/run', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can run Plex watched-state refresh automation' });
  }
  const summary = await runPlexWatchStateRefreshOnce({
    reason: 'admin_requested',
    maxItems: req.body?.maxItems
  });
  res.json({
    ok: true,
    provider: 'plex',
    processingMode: 'scheduled_watch_state_refresh',
    readOnlyPlex: true,
    plexWriteback: false,
    summary
  });
}));

router.get('/plex-webhook-import-hints/auto-processor', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can inspect Plex webhook import automation' });
  }
  const runtimeConfig = getPlexWebhookImportAutoProcessorRuntimeConfig();
  res.json({
    ok: true,
    processingMode: 'auto_webhook_event_processing',
    runtime: runtimeConfig,
    state: { ...plexWebhookImportAutoProcessorState }
  });
}));

router.post('/plex-webhook-import-hints/auto-processor/run', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can run Plex webhook import automation' });
  }
  const summary = await runPlexWebhookImportHintAutoProcessorOnce({
    reason: 'admin_requested',
    batchSize: req.body?.batchSize
  });
  res.json({
    ok: true,
    processingMode: 'auto_webhook_event_processing',
    summary
  });
}));

router.post('/import-comics', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const valuationMode = resolveValuationExecutionMode(req);
  const useAsync = shouldQueueImportByDefault(req);
  if (!await canManageWorkspaceIntegration(req, scopeContext?.spaceId || null)) {
    return res.status(403).json({ error: 'Metron collection import requires workspace admin access' });
  }
  const config = await loadScopedIntegrationConfig(scopeContext?.spaceId || null);
  if (String(config.comicsProvider || '').toLowerCase() !== 'metron') {
    return res.status(400).json({ error: 'Comics provider must be set to Metron for collection import' });
  }
  if (!config.comicsApiUrl) {
    return res.status(400).json({ error: 'Metron API URL is not configured' });
  }
  if (!config.comicsApiKey) {
    return res.status(400).json({ error: 'Metron password/token is not configured' });
  }

  if (useAsync) {
    const importJob = bindInlineImportJob(req, scopeContext, 'import', 'metron');
    const job = await importJob.enqueue({
      compatibilityScope: jobScopePayload(scopeContext),
      progress: { total: 0, processed: 0, created: 0, updated: 0, skipped: 0, errorCount: 0 }
    });
    recordImportJobEvent('metron', 'queued');

    process.nextTick(async () => {
      const auditReq = { ...req, user: req.user };
      try {
        await importJob.start(job.id);
        const result = await runMetronImport({
          req: auditReq,
          config,
          scopeContext,
          onProgress: async (progress) => importJob.reportProgress(job.id, progress)
        });
        const valuationRefresh = await queueImportedValuationRefresh({
          mediaIds: result.createdMediaIds,
          userId: req.user.id,
          scopeContext,
          mode: valuationMode,
          auditReq,
          importSource: 'metron'
        });
        await importJob.succeed(job.id, {
          summary: {
            imported: result.imported,
            totalAvailable: result.totalAvailable || result.imported,
            skipped_existing: result.summary.skipped_existing || 0,
            created: result.summary.created,
            updated: result.summary.updated,
            valuationRefresh,
            skipped: result.summary.skipped,
            errorCount: result.summary.errors.length,
            collectionEndpoint: result.collectionEndpoint
          },
          progress: {
            total: result.totalAvailable || result.imported,
            processed: result.totalAvailable || result.imported,
            created: result.summary.created,
            updated: result.summary.updated,
            skipped: (result.summary.skipped || 0) + (result.summary.skipped_existing || 0),
            errorCount: result.summary.errors.length
          }
        });
        recordImportJobEvent('metron', 'succeeded');
        await logActivity(auditReq, 'media.import.metron', 'media', null, {
          imported: result.imported,
          totalAvailable: result.totalAvailable || result.imported,
          skipped_existing: result.summary.skipped_existing || 0,
          created: result.summary.created,
          updated: result.summary.updated,
          valuationRefresh,
          skipped: result.summary.skipped,
          errorCount: result.summary.errors.length,
          collectionEndpoint: result.collectionEndpoint,
          jobId: job.id
        });
      } catch (error) {
        logError('Metron import failed', error);
        recordImportJobEvent('metron', 'failed');
        await importJob.fail(job.id, error.message || 'Metron import failed');
        await logActivity(auditReq, 'media.import.metron.failed', 'media', null, {
          detail: error.message || 'Metron import failed',
          jobId: job.id
        });
      }
    });

    return res.status(202).json(buildQueuedJobResponse(job, 'metron'));
  }

  try {
    const result = await runMetronImport({ req, config, scopeContext });
    const valuationRefresh = await queueImportedValuationRefresh({
      mediaIds: result.createdMediaIds,
      userId: req.user.id,
      scopeContext,
      mode: valuationMode,
      auditReq: req,
      importSource: 'metron'
    });
    await logActivity(req, 'media.import.metron', 'media', null, {
      imported: result.imported,
      totalAvailable: result.totalAvailable || result.imported,
      skipped_existing: result.summary.skipped_existing || 0,
      created: result.summary.created,
      updated: result.summary.updated,
      valuationRefresh,
      skipped: result.summary.skipped,
      errorCount: result.summary.errors.length,
      collectionEndpoint: result.collectionEndpoint
    });
    recordImportJobEvent('metron', 'succeeded');
    return res.json({ ok: true, ...result, valuationRefresh });
  } catch (error) {
    logError('Metron import failed', error);
    recordImportJobEvent('metron', 'failed');
    await logActivity(req, 'media.import.metron.failed', 'media', null, {
      detail: error.message || 'Metron import failed'
    });
    return res.status(502).json({ error: error.message || 'Metron import failed' });
  }
}));

router.get('/sync-jobs', asyncHandler(async (req, res) => {
  const limitRaw = Number(req.query?.limit);
  const limit = Number.isSafeInteger(limitRaw) ? Math.max(1, Math.min(200, limitRaw)) : 50;
  const requestedCreator = Number(req.query?.created_by);
  const createdBy = Number.isSafeInteger(requestedCreator) && requestedCreator > 0
    ? requestedCreator
    : null;
  const reader = bindSyncJobReader(req);
  const jobs = await reader.list({ limit, createdBy });
  res.json(jobs.map((job) => formatSyncJob(job)));
}));

router.get('/sync-jobs/:id', asyncHandler(async (req, res) => {
  const jobId = Number(req.params.id);
  if (!Number.isSafeInteger(jobId) || jobId <= 0) {
    return res.status(400).json({ error: 'Invalid job id' });
  }
  const reader = bindSyncJobReader(req);
  const job = await reader.get({ jobId });
  if (!job) {
    return res.status(404).json({ error: 'Job not found' });
  }
  res.json(formatSyncJob(job));
}));

router.get('/sync-jobs/:id/result', asyncHandler(async (req, res) => {
  const jobId = Number(req.params.id);
  if (!Number.isSafeInteger(jobId) || jobId <= 0) {
    return res.status(400).json({ error: 'Invalid job id' });
  }
  const reader = bindSyncJobReader(req);
  const job = await reader.get({ jobId });
  if (!job) {
    return res.status(404).json({ error: 'Job not found' });
  }
  res.json(formatSyncJob(job, { includeFullSummary: true }));
}));

router.get('/collections', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const pageRaw = Number(req.query?.page);
  const page = Number.isFinite(pageRaw) ? Math.max(1, pageRaw) : 1;
  const limitRaw = Number(req.query?.limit);
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(200, limitRaw)) : 50;
  const search = String(req.query?.search || '').trim();
  const mediaType = req.query?.media_type ? normalizeMediaType(req.query.media_type, '') : '';

  const params = [];
  let where = 'WHERE 1=1';
  if (search) {
    params.push(`%${search}%`);
    where += ` AND (c.name ILIKE $${params.length} OR COALESCE(c.source_title, '') ILIKE $${params.length})`;
  }
  if (mediaType) {
    params.push(mediaType);
    where += ` AND COALESCE(c.media_type, '') = $${params.length}`;
  }
  const scopeClause = appendScopeSql(params, scopeContext, {
    spaceColumn: 'c.space_id',
    libraryColumn: 'c.library_id'
  });
  const whereWithScope = `${where} ${scopeClause}`;
  const offset = (page - 1) * limit;

  const count = await pool.query(
    `SELECT COUNT(*)::int AS total
     FROM collections c
     ${whereWithScope}`,
    params
  );
  params.push(limit);
  params.push(offset);
  const rows = await pool.query(
    `SELECT
       c.id, c.name, c.media_type, c.source_title, c.import_source, c.expected_item_count,
       c.library_id, c.space_id, c.created_by, c.created_at, c.updated_at,
       rep.poster_path,
       COALESCE(fmt.has_digital, false) AS has_digital,
       COUNT(ci.id)::int AS item_count,
       COUNT(ci.id) FILTER (WHERE ci.media_id IS NOT NULL)::int AS linked_item_count
     FROM collections c
     LEFT JOIN collection_items ci ON ci.collection_id = c.id
     LEFT JOIN LATERAL (
       SELECT m.poster_path
       FROM collection_items ci_rep
       JOIN media m ON m.id = ci_rep.media_id
       WHERE ci_rep.collection_id = c.id AND m.library_id = c.library_id AND m.space_id = c.space_id
         AND COALESCE(m.poster_path, '') <> ''
       ORDER BY COALESCE(ci_rep.position, 999999), ci_rep.id
       LIMIT 1
     ) rep ON TRUE
     LEFT JOIN LATERAL (
       SELECT BOOL_OR(COALESCE(m.format, '') ILIKE '%digital%') AS has_digital
       FROM collection_items ci_fmt
       LEFT JOIN media m ON m.id = ci_fmt.media_id
       WHERE ci_fmt.collection_id = c.id AND m.library_id = c.library_id AND m.space_id = c.space_id
     ) fmt ON TRUE
     ${whereWithScope}
     GROUP BY c.id, rep.poster_path, fmt.has_digital
     ORDER BY c.created_at DESC
     LIMIT $${params.length - 1}
     OFFSET $${params.length}`,
    params
  );
  const total = count.rows[0]?.total || 0;
  res.json({
    items: rows.rows,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit))
    }
  });
}));

router.get('/collections/:id', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const collectionId = Number(req.params.id);
  if (!Number.isFinite(collectionId) || collectionId <= 0) {
    return res.status(400).json({ error: 'Invalid collection id' });
  }
  const params = [collectionId];
  const scopeClause = appendScopeSql(params, scopeContext, {
    spaceColumn: 'c.space_id',
    libraryColumn: 'c.library_id'
  });
  const collection = await pool.query(
    `SELECT
       c.id, c.name, c.media_type, c.source_title, c.import_source, c.expected_item_count, c.metadata,
       c.library_id, c.space_id, c.created_by, c.created_at, c.updated_at
     FROM collections c
     WHERE c.id = $1
     ${scopeClause}
     LIMIT 1`,
    params
  );
  if (!collection.rows[0]) {
    return res.status(404).json({ error: 'Collection not found' });
  }

  const items = await pool.query(
    `SELECT
       ci.id, ci.collection_id, ci.media_id, ci.contained_title, ci.position, ci.confidence_score,
       ci.resolution_status, ci.source_payload, ci.created_at, ci.updated_at,
       m.title AS media_title, m.media_type AS media_type, m.poster_path AS media_poster_path, m.year AS media_year
     FROM collection_items ci
     LEFT JOIN media m ON m.id = ci.media_id AND m.library_id = $2 AND m.space_id = $3
     WHERE ci.collection_id = $1
     ORDER BY COALESCE(ci.position, 999999), ci.id ASC`,
    [collectionId, collection.rows[0].library_id, collection.rows[0].space_id]
  );

  res.json({
    collection: collection.rows[0],
    items: items.rows
  });
}));

router.patch('/collections/:id', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const collectionId = Number(req.params.id);
  if (!Number.isFinite(collectionId) || collectionId <= 0) {
    return res.status(400).json({ error: 'Invalid collection id' });
  }
  const allowed = ['name', 'expected_item_count', 'source_title', 'metadata'];
  const fields = Object.fromEntries(Object.entries(req.body || {}).filter(([k]) => allowed.includes(k)));
  if (!Object.keys(fields).length) {
    return res.status(400).json({ error: 'No valid collection fields provided' });
  }
  const updates = [];
  const values = [];
  for (const [key, value] of Object.entries(fields)) {
    if (key === 'metadata') {
      values.push(value && typeof value === 'object' ? JSON.stringify(value) : null);
      updates.push(`${key} = $${values.length}::jsonb`);
      continue;
    }
    if (key === 'expected_item_count') {
      const parsed = Number(value);
      values.push(Number.isFinite(parsed) && parsed > 0 ? parsed : null);
      updates.push(`${key} = $${values.length}::int`);
      continue;
    }
    values.push(value ? String(value).trim() : null);
    updates.push(`${key} = $${values.length}::text`);
  }
  values.push(collectionId);
  let scopeClause = '';
  if (scopeContext?.spaceId !== null && scopeContext?.spaceId !== undefined) {
    values.push(Number(scopeContext.spaceId));
    scopeClause += ` AND space_id = $${values.length}::int`;
  }
  if (scopeContext?.libraryId !== null && scopeContext?.libraryId !== undefined) {
    values.push(Number(scopeContext.libraryId));
    scopeClause += ` AND library_id = $${values.length}::int`;
  }
  const result = await pool.query(
    `UPDATE collections
     SET ${updates.join(', ')}
     WHERE id = $${updates.length + 1}::int
     ${scopeClause}
     RETURNING *`,
    values
  );
  if (!result.rows[0]) {
    return res.status(404).json({ error: 'Collection not found' });
  }
  await logActivity(req, 'media.collection.update', 'collection', collectionId, {
    fields: Object.keys(fields)
  });
  res.json(result.rows[0]);
}));

router.post('/collections/:id/items', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const collectionId = Number(req.params.id);
  if (!Number.isFinite(collectionId) || collectionId <= 0) {
    return res.status(400).json({ error: 'Invalid collection id' });
  }
  const collectionParams = [collectionId];
  const scopeClause = appendScopeSql(collectionParams, scopeContext, {
    spaceColumn: 'space_id',
    libraryColumn: 'library_id'
  });
  const collection = await pool.query(
    `SELECT id, media_type, library_id, space_id FROM collections WHERE id = $1 ${scopeClause} LIMIT 1`,
    collectionParams
  );
  if (!collection.rows[0]) {
    return res.status(404).json({ error: 'Collection not found' });
  }
  const collectionRow = collection.rows[0];

  const containedTitle = req.body?.contained_title ? String(req.body.contained_title).trim() : null;
  const mediaId = Number(req.body?.media_id);
  const position = Number(req.body?.position);
  const year = Number(req.body?.year);
  if (!containedTitle && !Number.isFinite(mediaId)) {
    return res.status(400).json({ error: 'contained_title or media_id is required' });
  }

  const effectiveScope = {
    libraryId: collectionRow.library_id ?? scopeContext.libraryId ?? null,
    spaceId: collectionRow.space_id ?? scopeContext.spaceId ?? null
  };
  const expectedMediaType = normalizeMediaType(collectionRow.media_type || 'movie', 'movie');
  const normalizedYear = Number.isFinite(year) && year > 1800 ? Math.round(year) : null;
  let resolvedMediaId = Number.isFinite(mediaId) ? mediaId : null;
  let matchedBy = null;
  let matchMode = null;
  let confidenceScore = null;
  let enrichmentStatus = 'not_attempted';

  if (resolvedMediaId) {
    const mediaParams = [resolvedMediaId, expectedMediaType];
    const mediaScopeClause = appendScopeSql(mediaParams, effectiveScope);
    const mediaCheck = await pool.query(
      `SELECT id
       FROM media
       WHERE id = $1
         AND COALESCE(media_type, 'movie') = $2
         ${mediaScopeClause}
       LIMIT 1`,
      mediaParams
    );
    if (!mediaCheck.rows[0]) {
      return res.status(404).json({ error: 'Provided media_id not found in this collection scope/type' });
    }
    matchedBy = 'manual_media_id';
    matchMode = 'matched_by_identifier';
    confidenceScore = 100;
  } else if (containedTitle) {
    const existingParams = [
      containedTitle,
      expectedMediaType,
      normalizedYear,
      effectiveScope.libraryId || null,
      effectiveScope.spaceId || null
    ];
    const existingByTitle = await pool.query(
      `SELECT id
       FROM media
       WHERE LOWER(TRIM(title)) = LOWER(TRIM($1))
         AND COALESCE(media_type, 'movie') = $2
         AND ($3::int IS NULL OR year = $3::int)
         AND COALESCE(library_id, 0) = COALESCE($4, 0)
         AND COALESCE(space_id, 0) = COALESCE($5, 0)
       ORDER BY created_at DESC
       LIMIT 1`,
      existingParams
    );
    if (existingByTitle.rows[0]?.id) {
      resolvedMediaId = Number(existingByTitle.rows[0].id);
      matchedBy = 'collection_exact_title_same_type';
      matchMode = 'fallback_title_only';
      confidenceScore = normalizedYear ? 95 : 90;
    } else {
      const config = await loadScopedIntegrationConfig(effectiveScope.spaceId || null);
      const enrichmentResult = await runImportEnrichmentPipeline(
        {
          title: containedTitle,
          media_type: expectedMediaType,
          year: normalizedYear,
          format: 'Digital',
          library_id: effectiveScope.libraryId,
          space_id: effectiveScope.spaceId
        },
        config,
        { tmdbCache: new Map(), providerCache: new Map() },
        {}
      );
      enrichmentStatus = enrichmentResult.enrichmentStatus;
      const upsertResult = await upsertImportedMedia({
        userId: req.user.id,
        item: {
          ...enrichmentResult.item,
          library_id: effectiveScope.libraryId,
          space_id: effectiveScope.spaceId
        },
        importSource: 'collection_manual',
        scopeContext: effectiveScope
      });
      if (upsertResult?.mediaId) {
        resolvedMediaId = Number(upsertResult.mediaId);
        matchedBy = upsertResult.matchedBy || 'collection_provider_upsert';
        matchMode = upsertResult.matchMode || 'fallback_title_only';
        confidenceScore = deriveImportConfidenceScore({
          matchMode,
          matchedBy,
          enrichmentStatus
        });
      }
    }
  }

  const itemId = await addCollectionItem({
    collectionId,
    mediaId: resolvedMediaId || null,
    containedTitle: containedTitle || null,
    position: Number.isFinite(position) ? position : null,
    confidenceScore: Number.isFinite(confidenceScore) ? confidenceScore : null,
    sourcePayload: {
      source: 'manual_edit',
      matched_by: matchedBy,
      match_mode: matchMode,
      enrichment_status: enrichmentStatus,
      requested_year: normalizedYear
    }
  });
  const item = await pool.query(
    `SELECT * FROM collection_items WHERE id = $1 LIMIT 1`,
    [itemId]
  );
  await logActivity(req, 'media.collection.item.add', 'collection', collectionId, {
    itemId: item.rows[0]?.id || null,
    media_id: resolvedMediaId || null,
    contained_title: containedTitle || null,
    matched_by: matchedBy,
    match_mode: matchMode,
    confidence_score: Number.isFinite(confidenceScore) ? confidenceScore : null,
    enrichment_status: enrichmentStatus
  });
  res.status(201).json({
    ...item.rows[0],
    resolved_media_id: resolvedMediaId || null,
    matched_by: matchedBy,
    match_mode: matchMode,
    confidence_score: Number.isFinite(confidenceScore) ? confidenceScore : null,
    enrichment_status: enrichmentStatus
  });
}));

router.patch('/collections/:id/items/:itemId', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const collectionId = Number(req.params.id);
  const itemId = Number(req.params.itemId);
  if (!Number.isFinite(collectionId) || collectionId <= 0 || !Number.isFinite(itemId) || itemId <= 0) {
    return res.status(400).json({ error: 'Invalid collection item id' });
  }
  const allowed = ['contained_title', 'position', 'media_id', 'resolution_status'];
  const fields = Object.fromEntries(Object.entries(req.body || {}).filter(([k]) => allowed.includes(k)));
  if (!Object.keys(fields).length) {
    return res.status(400).json({ error: 'No valid collection item fields provided' });
  }
  const collectionParams = [collectionId];
  const scopeClause = appendScopeSql(collectionParams, scopeContext, {
    spaceColumn: 'space_id',
    libraryColumn: 'library_id'
  });
  const collection = await pool.query(
    `SELECT id FROM collections WHERE id = $1 ${scopeClause} LIMIT 1`,
    collectionParams
  );
  if (!collection.rows[0]) {
    return res.status(404).json({ error: 'Collection not found' });
  }

  const updates = [];
  const values = [];
  for (const [key, value] of Object.entries(fields)) {
    if (key === 'position' || key === 'media_id') {
      const parsed = Number(value);
      values.push(Number.isFinite(parsed) && parsed > 0 ? parsed : null);
      updates.push(`${key} = $${values.length}`);
      continue;
    }
    if (key === 'resolution_status') {
      const normalized = ['pending', 'resolved', 'skipped'].includes(String(value || '').toLowerCase())
        ? String(value).toLowerCase()
        : 'pending';
      values.push(normalized);
      updates.push(`${key} = $${values.length}`);
      continue;
    }
    values.push(value ? String(value).trim() : null);
    updates.push(`${key} = $${values.length}`);
  }
  values.push(collectionId);
  values.push(itemId);
  const result = await pool.query(
    `UPDATE collection_items
     SET ${updates.join(', ')}
     WHERE collection_id = $${values.length - 1}
       AND id = $${values.length}
     RETURNING *`,
    values
  );
  if (!result.rows[0]) {
    return res.status(404).json({ error: 'Collection item not found' });
  }
  await logActivity(req, 'media.collection.item.update', 'collection', collectionId, {
    itemId,
    fields: Object.keys(fields)
  });
  res.json(result.rows[0]);
}));

router.delete('/collections/:id/items/:itemId', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const collectionId = Number(req.params.id);
  const itemId = Number(req.params.itemId);
  if (!Number.isFinite(collectionId) || collectionId <= 0 || !Number.isFinite(itemId) || itemId <= 0) {
    return res.status(400).json({ error: 'Invalid collection item id' });
  }
  const collectionParams = [collectionId];
  const scopeClause = appendScopeSql(collectionParams, scopeContext, {
    spaceColumn: 'space_id',
    libraryColumn: 'library_id'
  });
  const collection = await pool.query(
    `SELECT id FROM collections WHERE id = $1 ${scopeClause} LIMIT 1`,
    collectionParams
  );
  if (!collection.rows[0]) {
    return res.status(404).json({ error: 'Collection not found' });
  }

  const deleted = await pool.query(
    `DELETE FROM collection_items
     WHERE collection_id = $1
       AND id = $2
     RETURNING id`,
    [collectionId, itemId]
  );
  if (!deleted.rows[0]) {
    return res.status(404).json({ error: 'Collection item not found' });
  }
  await logActivity(req, 'media.collection.item.delete', 'collection', collectionId, {
    itemId
  });
  res.json({ ok: true });
}));

router.post('/:id/convert-to-collection', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  if (!Number.isFinite(mediaId) || mediaId <= 0) {
    return res.status(400).json({ error: 'Invalid media id' });
  }

  const mediaParams = [mediaId];
  const mediaScopeClause = appendScopeSql(mediaParams, scopeContext);
  const mediaResult = await pool.query(
    `SELECT *
     FROM media
     WHERE id = $1
     ${mediaScopeClause}
     LIMIT 1`,
    mediaParams
  );
  const media = mediaResult.rows[0];
  if (!media) {
    return res.status(404).json({ error: 'Media not found' });
  }
  const normalizedMediaType = normalizeMediaType(media.media_type || 'movie', 'movie');
  if (!['movie', 'game'].includes(normalizedMediaType)) {
    return res.status(400).json({ error: 'Only movie and game titles can be converted to collections' });
  }

  const existingCollectionItem = await pool.query(
    `SELECT ci.id, ci.collection_id
     FROM collection_items ci
     JOIN collections c ON c.id = ci.collection_id
     WHERE ci.media_id = $1
       AND COALESCE(c.media_type, 'movie') = $2
       AND COALESCE(c.library_id, 0) = COALESCE($3, 0)
       AND COALESCE(c.space_id, 0) = COALESCE($4, 0)
     ORDER BY ci.id DESC
     LIMIT 1`,
    [mediaId, normalizedMediaType, media.library_id || null, media.space_id || null]
  );
  if (existingCollectionItem.rows[0]) {
    return res.status(409).json({ error: 'Title is already linked to a collection' });
  }

  const collectionName = String(media.title || '').trim() || `Collection ${mediaId}`;
  const metadata = {
    converted_from_media_id: mediaId,
    converted_from_title: media.title || null,
    converted_at: new Date().toISOString(),
    converted_by: req.user.id
  };
  const createdCollection = await pool.query(
    `INSERT INTO collections (
       name, media_type, source_title, import_source, expected_item_count, metadata, library_id, space_id, created_by
     ) VALUES (
       $1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9
     )
     RETURNING id, name, media_type, source_title, library_id, space_id`,
    [
      collectionName,
      normalizedMediaType,
      media.title || null,
      'manual_convert',
      1,
      JSON.stringify(metadata),
      media.library_id || scopeContext.libraryId || null,
      media.space_id || scopeContext.spaceId || null,
      req.user.id
    ]
  );
  const collection = createdCollection.rows[0];

  const mediaSnapshot = {
    title: media.title || null,
    media_type: normalizedMediaType,
    original_title: media.original_title || null,
    release_date: media.release_date || null,
    year: media.year || null,
    format: derivePrimaryFormat(normalizedMediaType, media.owned_formats, media.format) || 'Digital',
    owned_formats: sortOwnedFormats(normalizedMediaType, media.owned_formats || []),
    genre: media.genre || null,
    director: media.director || null,
    cast_members: media.cast_members || null,
    rating: media.rating || null,
    user_rating: media.user_rating || null,
    tmdb_id: media.tmdb_id || null,
    tmdb_media_type: media.tmdb_media_type || null,
    tmdb_url: media.tmdb_url || null,
    poster_path: media.poster_path || null,
    backdrop_path: media.backdrop_path || null,
    overview: media.overview || null,
    trailer_url: media.trailer_url || null,
    runtime: media.runtime || null,
    upc: media.upc || null,
    signed_by: media.signed_by || null,
    signed_role: media.signed_role || null,
    signed_on: media.signed_on || null,
    signed_at: media.signed_at || null,
    signed_proof_path: media.signed_proof_path || null,
    location: media.location || null,
    notes: media.notes || null,
    type_details: media.type_details || null
  };

  await addCollectionItem({
    collectionId: collection.id,
    mediaId: null,
    containedTitle: media.title || null,
    position: 1,
    confidenceScore: 100,
    sourcePayload: {
      source: 'manual_convert',
      converted_from_media_id: mediaId,
      media_snapshot: mediaSnapshot
    }
  });

  const deleteParams = [mediaId];
  const deleteScopeClause = appendScopeSql(deleteParams, scopeContext);
  await pool.query(`DELETE FROM media WHERE id = $1${deleteScopeClause}`, deleteParams);

  await logActivity(req, 'media.convert_to_collection', 'media', mediaId, {
    collection_id: collection.id,
    media_type: normalizedMediaType,
    title: media.title || null
  });

  res.json({
    ok: true,
    collection_id: collection.id,
    collection_name: collection.name,
    media_type: collection.media_type
  });
}));

router.post('/collections/:id/convert-to-individual', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const collectionId = Number(req.params.id);
  if (!Number.isFinite(collectionId) || collectionId <= 0) {
    return res.status(400).json({ error: 'Invalid collection id' });
  }
  const params = [collectionId];
  const scopeClause = appendScopeSql(params, scopeContext, {
    spaceColumn: 'space_id',
    libraryColumn: 'library_id'
  });
  const collection = await pool.query(
    `SELECT id, name, media_type, library_id, space_id
     FROM collections
     WHERE id = $1
     ${scopeClause}
     LIMIT 1`,
    params
  );
  if (!collection.rows[0]) {
    return res.status(404).json({ error: 'Collection not found' });
  }
  const items = await pool.query(
    `SELECT id, media_id, contained_title, source_payload, position
     FROM collection_items
     WHERE collection_id = $1
     ORDER BY COALESCE(position, 999999), id`,
    [collectionId]
  );

  let createdTitles = 0;
  for (const item of items.rows) {
    if (item.media_id) continue;
    const payload = item.source_payload && typeof item.source_payload === 'object'
      ? item.source_payload
      : {};
    const snapshot = payload.media_snapshot && typeof payload.media_snapshot === 'object'
      ? payload.media_snapshot
      : null;
    const restoredType = normalizeMediaType(snapshot?.media_type || collection.rows[0].media_type || 'movie', 'movie');
    const restoredOwnedFormatState = buildOwnedFormatsPayload(restoredType, snapshot?.owned_formats, snapshot?.format);
    const insert = await pool.query(
      `INSERT INTO media (
         title, media_type, original_title, release_date, year, format, owned_formats, genre, director, cast_members,
         rating, user_rating, tmdb_id, tmdb_media_type, tmdb_url, poster_path, backdrop_path, overview,
         trailer_url, runtime, upc, signed_by, signed_role, signed_on, signed_at, signed_proof_path, location, notes,
         type_details, library_id, space_id, added_by, import_source
       ) VALUES (
         $1,$2,$3,$4,$5,$6,$7::text[],$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29::jsonb,$30,$31,$32,$33
       )
       RETURNING id, genre, director, cast_members AS cast`,
      [
        (snapshot?.title || item.contained_title || collection.rows[0].name || '').trim() || `Title ${collectionId}`,
        restoredType,
        snapshot?.original_title || null,
        snapshot?.release_date || null,
        snapshot?.year || null,
        restoredOwnedFormatState.format || 'Digital',
        restoredOwnedFormatState.ownedFormats,
        snapshot?.genre || null,
        snapshot?.director || null,
        snapshot?.cast_members || null,
        snapshot?.rating || null,
        snapshot?.user_rating || null,
        snapshot?.tmdb_id || null,
        snapshot?.tmdb_media_type || null,
        snapshot?.tmdb_url || null,
        snapshot?.poster_path || null,
        snapshot?.backdrop_path || null,
        snapshot?.overview || null,
        snapshot?.trailer_url || null,
        snapshot?.runtime || null,
        snapshot?.upc || null,
        snapshot?.signed_by || null,
        snapshot?.signed_role || null,
        snapshot?.signed_on || null,
        snapshot?.signed_at || null,
        snapshot?.signed_proof_path || null,
        snapshot?.location || null,
        snapshot?.notes || null,
        snapshot?.type_details ? JSON.stringify(snapshot.type_details) : null,
        collection.rows[0].library_id ?? scopeContext.libraryId ?? null,
        collection.rows[0].space_id ?? scopeContext.spaceId ?? null,
        req.user.id,
        'manual_convert'
      ]
    );
    const created = insert.rows[0];
    if (created?.id) {
      createdTitles += 1;
      await syncNormalizedMetadataForMedia({
        mediaId: created.id,
        genre: created.genre,
        director: created.director,
        cast: created.cast
      });
    }
  }
  await pool.query(`DELETE FROM collection_items WHERE collection_id = $1`, [collectionId]);
  await pool.query(`DELETE FROM collections WHERE id = $1`, [collectionId]);
  await logActivity(req, 'media.collection.convert_to_individual', 'collection', collectionId, {
    itemCount: items.rows.length,
    createdTitles,
    name: collection.rows[0].name || null
  });
  res.json({ ok: true, removed_items: items.rows.length, created_titles: createdTitles });
}));

// ── Create ────────────────────────────────────────────────────────────────────

router.post('/', validate(mediaCreateSchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const {
    title, media_type, original_title, release_date, year, format, owned_formats, genre, director, rating,
    cast,
    user_rating, tmdb_id, tmdb_media_type, tmdb_url, poster_path, backdrop_path, overview,
    trailer_url, runtime, upc, signed_by, signed_role, signed_on, signed_at, signed_proof_path, location, notes, import_source,
    season_number, episode_number, episode_title, network, type_details, library_id
    , space_id
  } = req.body;
  const normalizedMediaType = normalizeMediaType(media_type || 'movie', 'movie');
  const normalizedTypeDetailsResult = normalizeTypeDetails(normalizedMediaType, type_details, { strict: true });
  if ((normalizedTypeDetailsResult.invalidKeys || []).length > 0) {
    return res.status(400).json({
      error: `Invalid type_details key(s) for ${normalizedMediaType}: ${normalizedTypeDetailsResult.invalidKeys.join(', ')}`
    });
  }
  if ((normalizedTypeDetailsResult.errors || []).length > 0) {
    return res.status(400).json({
      error: `Invalid type_details values for ${normalizedMediaType}`,
      details: normalizedTypeDetailsResult.errors
    });
  }
  const normalizedTypeDetails = normalizedTypeDetailsResult.value;
  const ownedFormatState = buildOwnedFormatsPayload(normalizedMediaType, owned_formats, format);
  const ownedFormatsValidationError = validateOwnedFormatsForType(normalizedMediaType, ownedFormatState.ownedFormats);
  if (ownedFormatsValidationError) {
    return res.status(400).json({ error: ownedFormatsValidationError });
  }
  const fieldValidationError = validateTypeSpecificFields(normalizedMediaType, req.body);
  if (fieldValidationError) {
    return res.status(400).json({ error: fieldValidationError });
  }

  const result = await pool.query(
    `INSERT INTO media (
       title, media_type, original_title, release_date, year, format, owned_formats, genre, director, cast_members, rating,
       user_rating, tmdb_id, tmdb_media_type, tmdb_url, poster_path, backdrop_path, overview,
       trailer_url, runtime, upc, signed_by, signed_role, signed_on, signed_at, signed_proof_path, location, notes, season_number, episode_number, episode_title, network,
       type_details, library_id, space_id, added_by, import_source
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7::text[],$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33::jsonb,$34,$35,$36,$37
     ) RETURNING *, cast_members AS cast`,
    [
      title, normalizedMediaType, original_title || null, release_date || null, year || null, ownedFormatState.format || null,
      ownedFormatState.ownedFormats, genre || null, director || null, cast || null, rating || null, user_rating || null,
      tmdb_id || null, tmdb_media_type || null, tmdb_url || null, poster_path || null, backdrop_path || null,
      overview || null, trailer_url || null, runtime || null, upc || null, signed_by || null,
      signed_role || null, signed_on || null, signed_at || null, signed_proof_path || null, location || null, notes || null,
      season_number || null, episode_number || null, episode_title || null, network || null,
      normalizedTypeDetails ? JSON.stringify(normalizedTypeDetails) : null,
      library_id || scopeContext.libraryId || null,
      space_id || scopeContext.spaceId || null,
      req.user.id, import_source || 'manual'
    ]
  );
  const created = normalizeMediaRecord(result.rows[0]);
  await syncMediaPrimarySignature(created, req.user.id);
  const createdWithSignatures = await attachSignaturesToMediaRecord(created);
  await syncNormalizedMetadataForMedia({
    mediaId: created.id,
    genre: created.genre,
    director: created.director,
    cast: created.cast || created.cast_members
  });
  await logActivity(req, 'media.create', 'media', created.id, {
    title: created.title || null,
    mediaType: created.media_type || null,
    libraryId: created.library_id || null,
    spaceId: created.space_id || scopeContext.spaceId || null
  });
  await maybePushComicToMetron({ req, mediaRow: created });
  res.status(201).json(createdWithSignatures);
}));

// ── Update ─────────────────────────────────────────────────────────────────────
// Ownership enforcement: users may only edit their own media; admins are unrestricted.

router.patch('/:id', validate(mediaUpdateSchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const { id } = req.params;

  const ALLOWED_FIELDS = [
    'title', 'media_type', 'original_title', 'release_date', 'year', 'format', 'owned_formats', 'genre', 'director', 'cast',
    'rating', 'user_rating', 'tmdb_id', 'tmdb_media_type', 'tmdb_url', 'poster_path', 'backdrop_path',
    'overview', 'trailer_url', 'runtime', 'upc', 'signed_by', 'signed_role', 'signed_on', 'signed_at', 'signed_proof_path', 'location', 'notes', 'season_number',
    'episode_number', 'episode_title', 'network', 'type_details', 'library_id', 'space_id'
  ];

  let fields = Object.fromEntries(
    Object.entries(req.body).filter(([key]) => ALLOWED_FIELDS.includes(key))
  );
  if (Object.prototype.hasOwnProperty.call(fields, 'cast')) {
    fields.cast_members = fields.cast;
    delete fields.cast;
  }
  if (Object.keys(fields).length === 0) {
    return res.status(400).json({ error: 'No valid fields provided for update' });
  }

  const touchesTypeSpecific = ['season_number', 'episode_number', 'episode_title', 'network']
    .some((key) => Object.prototype.hasOwnProperty.call(fields, key));
  const touchesFormatState = ['media_type', 'format', 'owned_formats']
    .some((key) => Object.prototype.hasOwnProperty.call(fields, key));
  let effectiveMediaType = null;
  let currentFormatState = null;
  if (fields.media_type) {
    effectiveMediaType = normalizeMediaType(fields.media_type, 'movie');
    fields.media_type = effectiveMediaType;
  }
  if (touchesTypeSpecific || Object.prototype.hasOwnProperty.call(fields, 'type_details') || touchesFormatState) {
    const mediaTypeParams = [id];
    const mediaTypeScopeClause = appendScopeSql(mediaTypeParams, scopeContext);
    const currentTypeResult = await pool.query(
      `SELECT media_type, format, owned_formats FROM media WHERE id = $1${mediaTypeScopeClause} LIMIT 1`,
      mediaTypeParams
    );
    currentFormatState = currentTypeResult.rows[0] || null;
    effectiveMediaType = effectiveMediaType || normalizeMediaType(currentFormatState?.media_type || 'movie', 'movie');
  }
  fields = stripIncompatibleTypeSpecificFields(effectiveMediaType || 'movie', fields);
  const fieldValidationError = validateTypeSpecificFields(effectiveMediaType || 'movie', fields);
  if (fieldValidationError) {
    return res.status(400).json({ error: fieldValidationError });
  }
  if (touchesFormatState) {
    const nextOwnedFormatsInput = Object.prototype.hasOwnProperty.call(fields, 'owned_formats')
      ? fields.owned_formats
      : currentFormatState?.owned_formats;
    const nextFormatFallback = Object.prototype.hasOwnProperty.call(fields, 'owned_formats')
      ? fields.format
      : (Object.prototype.hasOwnProperty.call(fields, 'format') ? fields.format : currentFormatState?.format);
    const ownedFormatState = buildOwnedFormatsPayload(
      effectiveMediaType || 'movie',
      nextOwnedFormatsInput,
      nextFormatFallback
    );
    const ownedFormatsValidationError = validateOwnedFormatsForType(effectiveMediaType || 'movie', ownedFormatState.ownedFormats);
    if (ownedFormatsValidationError) {
      return res.status(400).json({ error: ownedFormatsValidationError });
    }
    fields.owned_formats = ownedFormatState.ownedFormats;
    fields.format = ownedFormatState.format;
  }
  if (Object.prototype.hasOwnProperty.call(fields, 'type_details')) {
    const detailType = effectiveMediaType || 'movie';
    const normalizedTypeDetailsResult = normalizeTypeDetails(detailType, fields.type_details, { strict: true });
    if ((normalizedTypeDetailsResult.invalidKeys || []).length > 0) {
      return res.status(400).json({
        error: `Invalid type_details key(s) for ${detailType}: ${normalizedTypeDetailsResult.invalidKeys.join(', ')}`
      });
    }
    if ((normalizedTypeDetailsResult.errors || []).length > 0) {
      return res.status(400).json({
        error: `Invalid type_details values for ${detailType}`,
        details: normalizedTypeDetailsResult.errors
      });
    }
    fields.type_details = normalizedTypeDetailsResult.value;
  }

  const keys = Object.keys(fields);
  if (keys.length === 0) {
    return res.status(400).json({ error: 'No valid fields provided for update' });
  }
  const normalizedValues = keys.map((key) => fields[key]);

  const setClause = keys.map((key, i) => `${key} = $${i + 1}`).join(', ');
  const updateParams = [...normalizedValues, id];
  let ownerClause = '';
  if (req.user.role !== 'admin') {
    updateParams.push(req.user.id);
    ownerClause = ` AND added_by = $${updateParams.length}`;
  }
  const updateScopeClause = appendScopeSql(updateParams, scopeContext);
  const result = await pool.query(
    `UPDATE media
     SET ${setClause}
     WHERE id = $${keys.length + 1}${ownerClause}${updateScopeClause}
     RETURNING *, cast_members AS cast`,
    updateParams
  );
  if (result.rows.length === 0) {
    const existsParams = [id];
    const existsScopeClause = appendScopeSql(existsParams, scopeContext);
    const exists = await pool.query(`SELECT id FROM media WHERE id = $1${existsScopeClause}`, existsParams);
    if (exists.rows.length === 0) {
      return res.status(404).json({ error: 'Media item not found' });
    }
    return res.status(403).json({ error: 'You do not have permission to edit this item' });
  }
  const updated = normalizeMediaRecord(result.rows[0]);
  if (['signed_by', 'signed_role', 'signed_on', 'signed_at', 'signed_proof_path', 'library_id', 'space_id'].some((key) => keys.includes(key))) {
    await syncMediaPrimarySignature(updated, req.user.id);
  }
  const updatedWithSignatures = await attachSignaturesToMediaRecord(updated);
  await syncNormalizedMetadataForMedia({
    mediaId: updated.id,
    genre: updated.genre,
    director: updated.director,
    cast: updated.cast || updated.cast_members
  });
  await logActivity(req, 'media.update', 'media', updated.id, {
    title: updated.title || null,
    mediaType: updated.media_type || null,
    libraryId: updated.library_id || null,
    spaceId: updated.space_id || scopeContext.spaceId || null,
    fields: keys
  });
  res.json(updatedWithSignatures);
}));

// ── Delete ────────────────────────────────────────────────────────────────────
// Ownership enforcement: users may only delete their own media; admins are unrestricted.

router.post('/bulk-delete', validate(mediaBulkDeleteSchema), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const requestedIds = [...new Set((req.body.ids || []).map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0))];
  if (requestedIds.length === 0) {
    return res.status(400).json({ error: 'At least one media id is required' });
  }

  const existingParams = [requestedIds];
  const existingScopeClause = appendScopeSql(existingParams, scopeContext);
  const existing = await pool.query(
    `SELECT id, added_by, title, media_type, library_id, space_id
     FROM media
     WHERE id = ANY($1::int[])${existingScopeClause}`,
    existingParams
  );
  const existingById = new Map(existing.rows.map((row) => [Number(row.id), row]));
  const skipped = [];
  const allowedRows = [];

  for (const id of requestedIds) {
    const row = existingById.get(id);
    if (!row) {
      skipped.push({ id, reason: 'not_found' });
      continue;
    }
    if (req.user.role !== 'admin' && Number(row.added_by) !== Number(req.user.id)) {
      skipped.push({ id, reason: 'forbidden' });
      continue;
    }
    allowedRows.push(row);
  }

  const allowedIds = allowedRows.map((row) => Number(row.id));
  let deletedRows = [];
  if (allowedIds.length > 0) {
    const deleteParams = [allowedIds];
    let ownerClause = '';
    if (req.user.role !== 'admin') {
      deleteParams.push(req.user.id);
      ownerClause = ` AND added_by = $${deleteParams.length}`;
    }
    const deleteScopeClause = appendScopeSql(deleteParams, scopeContext);
    const deleted = await withAuthorizedScopeTransaction(
      pool,
      { spaceId: scopeContext.spaceId, libraryId: scopeContext.libraryId || null },
      req.user.id,
      (client) => client.query(
        `DELETE FROM media
         WHERE id = ANY($1::int[])${ownerClause}${deleteScopeClause}
         RETURNING id`,
        deleteParams
      )
    );
    deletedRows = deleted.rows || [];
  }

  const deletedIds = deletedRows.map((row) => Number(row.id));
  const deletedSet = new Set(deletedIds);
  const failed = allowedIds
    .filter((id) => !deletedSet.has(id))
    .map((id) => ({ id, reason: 'delete_failed' }));

  await logActivity(req, 'media.bulk_delete', 'media', null, {
    requestedCount: requestedIds.length,
    deletedCount: deletedIds.length,
    skippedCount: skipped.length,
    failedCount: failed.length,
    deletedIds,
    skipped,
    failed,
    libraryId: scopeContext.libraryId || null,
    spaceId: scopeContext.spaceId || null
  });

  res.json({
    ok: failed.length === 0 && skipped.length === 0,
    requested_count: requestedIds.length,
    deleted_count: deletedIds.length,
    skipped_count: skipped.length,
    failed_count: failed.length,
    deleted_ids: deletedIds,
    skipped,
    failed
  });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const { id } = req.params;
  const result = await withAuthorizedScopeTransaction(
    pool,
    { spaceId: scopeContext.spaceId, libraryId: scopeContext.libraryId || null },
    req.user.id,
    async (client) => {
      const existingParams = [id];
      const existingScopeClause = appendScopeSql(existingParams, scopeContext);
      const existing = await client.query(
        `SELECT id, added_by, title, media_type, library_id, space_id
         FROM media
         WHERE id = $1${existingScopeClause}`,
        existingParams
      );
      const row = existing.rows[0];
      if (!row) return { status: 404 };
      if (req.user.role !== 'admin' && Number(row.added_by) !== Number(req.user.id)) {
        return { status: 403 };
      }
      const deleteParams = [id];
      const deleteScopeClause = appendScopeSql(deleteParams, scopeContext);
      await client.query(`DELETE FROM media WHERE id = $1${deleteScopeClause}`, deleteParams);
      return { status: 200, row };
    }
  );
  if (result.status === 404) {
    return res.status(404).json({ error: 'Media item not found' });
  }
  if (result.status === 403) {
    return res.status(403).json({ error: 'You do not have permission to delete this item' });
  }
  await logActivity(req, 'media.delete', 'media', Number(id), {
    title: result.row.title || null,
    mediaType: result.row.media_type || null,
    libraryId: result.row.library_id || null,
    spaceId: result.row.space_id || scopeContext.spaceId || null
  });
  res.json({ message: 'Media deleted' });
}));

router.startPlexWebhookImportHintAutoProcessor = startPlexWebhookImportHintAutoProcessor;
router.getPlexWebhookImportAutoProcessorRuntimeConfig = getPlexWebhookImportAutoProcessorRuntimeConfig;
router.runPlexWebhookImportHintAutoProcessorOnce = runPlexWebhookImportHintAutoProcessorOnce;
router.get('/:id/editions', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const mediaId = Number(req.params.id);
  if (!Number.isInteger(mediaId) || mediaId <= 0) {
    return res.status(400).json({ error: 'Invalid media id' });
  }
  const readback = await withAuthorizedScopeTransaction(
    pool,
    { spaceId: scopeContext.spaceId, libraryId: scopeContext.libraryId || null },
    req.user.id,
    async (client) => {
      const media = await loadScopedMediaItem(mediaId, scopeContext, client);
      if (!media) return null;
      const editions = await listReviewedEditions(client, {
        mediaId,
        spaceId: Number(media.space_id),
        libraryId: Number(media.library_id)
      });
      const userState = await client.query(
        `SELECT s.watch_state, s.watched_at, s.source_provider
           FROM collection_works w
           JOIN collection_work_user_states s
             ON s.work_id = w.id AND s.space_id = w.space_id AND s.library_id = w.library_id
          WHERE w.media_id = $1 AND w.space_id = $2 AND w.library_id = $3 AND s.user_id = $4
          LIMIT 1`,
        [mediaId, media.space_id, media.library_id, req.user.id]
      );
      return { editions, user_state: userState.rows[0] || null };
    }
  );
  if (!readback) return res.status(404).json({ error: 'Media item not found' });
  return res.json(readback);
}));

router.startPlexWatchStateRefreshScheduler = startPlexWatchStateRefreshScheduler;
router.getPlexWatchStateRefreshRuntimeConfig = getPlexWatchStateRefreshRuntimeConfig;
router.getEffectivePlexWatchStateRefreshRuntimeConfig = getEffectivePlexWatchStateRefreshRuntimeConfig;
router.runPlexWatchStateRefreshOnce = runPlexWatchStateRefreshOnce;
router.startPlexReconciliationSyncScheduler = startPlexReconciliationSyncScheduler;
router.startPlexReconciliationPreviewDurableWorker = startPlexReconciliationPreviewDurableWorker;
router.startBookOrbitDurableWorker = startBookOrbitDurableWorker;
router.startValuationRefreshDurableWorker = startValuationRefreshDurableWorker;
router.startBookOrbitSyncScheduler = startBookOrbitSyncScheduler;
router.runBookOrbitSyncSchedulerOnce = runBookOrbitSyncSchedulerOnce;
router.enqueueScheduledBookOrbitTarget = enqueueScheduledBookOrbitTarget;
router.getBookOrbitSyncSchedulerState = () => ({ ...bookOrbitSyncSchedulerState });
router.startPlexReconciliationDurableWorker = startPlexReconciliationDurableWorker;
router.runPlexReconciliationDurableWorkerOnce = async () => {
  const worker = startPlexReconciliationDurableWorker();
  return worker.runOnce();
};
router.getPlexReconciliationDurableWorkerState = () => (
  plexReconciliationDurableWorker?.getState() || null
);
router.getPlexReconciliationSyncRuntimeConfig = getPlexReconciliationSyncRuntimeConfig;
router.getEffectivePlexReconciliationSyncRuntimeConfig = getEffectivePlexReconciliationSyncRuntimeConfig;
router.runPlexReconciliationSyncSchedulerOnce = runPlexReconciliationSyncSchedulerOnce;
router.importBarcodeMatchForRequest = importBarcodeMatchForRequest;
router.queueImportedValuationRefreshForRequest = queueImportedValuationRefreshForRequest;
router.lookupScannerBarcodeCandidates = async function lookupScannerBarcodeCandidates({
  barcode,
  symbology = '',
  mediaType = null,
  limit = 10,
  scopeContext = null
} = {}) {
  const code = normalizeBarcodeLookupCode(barcode);
  const safeLimit = Math.max(1, Math.min(25, Number(limit || 10)));
  const config = await loadScopedIntegrationConfig(scopeContext?.spaceId || null);
  const catalogMatches = await lookupCatalogMediaByBarcode({
    barcode: code,
    mediaType,
    scopeContext,
    limit: safeLimit,
    symbology
  });

  let providerMatches = [];
  let provider = config.barcodeProvider || 'barcode';
  let providerRequest = null;
  let providerError = null;
  try {
    const providerResult = await lookupProviderMatchesForBarcode({
      barcode: code,
      mediaType,
      config,
      limit: Math.max(1, safeLimit - catalogMatches.length),
      symbology
    });
    provider = providerResult.provider || provider;
    providerRequest = providerResult.request || null;
    providerMatches = providerResult.matches || [];
  } catch (error) {
    providerError = error?.response?.data?.message
      || error?.response?.data?.error
      || error?.response?.data?.detail
      || error?.message
      || 'Barcode provider lookup failed';
  }

  const matches = [...catalogMatches, ...providerMatches].slice(0, safeLimit);
  return {
    ok: true,
    authenticated: true,
    provider,
    barcode: code,
    symbology: symbology || null,
    count: matches.length,
    matches,
    catalog_count: catalogMatches.length,
    provider_count: providerMatches.length,
    provider_error: providerError,
    request: providerRequest
  };
};

function isConsolidationMediaId(value) {
  return Number.isInteger(value) && value >= 1 && value <= 2147483647;
}

async function resolveConsolidationScope(req, mediaId, mediaTypes = WORK_CONSOLIDATION_TYPES) {
  const scope = resolveScopeContext(req);
  if (!scope.spaceId) return null;
  return withAuthorizedScopeTransaction(pool, scope, req.user.id, async (db) => {
    const record = await loadScopedMediaItem(mediaId, scope, db);
    return record?.library_id && mediaTypes.includes(record.media_type)
      ? { spaceId: Number(record.space_id), libraryId: Number(record.library_id), mediaType: record.media_type }
      : null;
  });
}

router.get('/:id/consolidation', requireSessionAuth, requireRole('admin', 'support_admin'), asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const candidate = req.query.candidate_id === undefined ? null : Number(req.query.candidate_id);
  if (!isConsolidationMediaId(id) || (candidate !== null && (!isConsolidationMediaId(candidate) || candidate === id))) {
    return res.status(400).json({ error: 'Choose two different records to compare.' });
  }
  const anchor = await resolveConsolidationScope(req, id);
  if (!anchor) return res.status(404).json({ error: 'Record not found in the active library.' });
  const payload = await withAuthorizedScopeTransaction(pool, anchor, req.user.id, async (db) => {
    if (candidate === null) {
      const current = await loadScopedMediaItem(id, anchor, db);
      if (current?.media_type !== anchor.mediaType) return null;
      return {
        record: summarizeConsolidationRecord(current),
        candidates: await findLibraryDuplicateCandidates(db, current),
        ...await listLibrarySuggestionDecisions(db, anchor, id, current.media_type),
        ...await listWorkConsolidations(db, anchor, current)
      };
    }
    const [survivorRow, comparisonRow] = await loadWorkPair(db, anchor, id, candidate, true);
    if (!survivorRow || !comparisonRow) return null;
    const review = await reviewWorkConsolidation(db, anchor, survivorRow, comparisonRow, true);
    const leftCounts = await loadManualMergeDependentSummary(id, db);
    const rightCounts = await loadManualMergeDependentSummary(candidate, db);
    const survivor = await readConsolidationSide(db, survivorRow, leftCounts, req.user.id);
    const comparison = await readConsolidationSide(db, comparisonRow, rightCounts, req.user.id);
    return {
      survivor: { ...survivor, editions: undefined },
      comparison: { ...comparison, editions: undefined },
      plan: {
        ...buildDistinctEditionsPlan(survivor, comparison),
        blockers: review.blockers,
        fingerprint: review.fingerprint,
        legacy_adoption: review.legacyAdoption,
        metadata_choices: review.metadataChoices,
        relationship_review: review.relationshipReview
      }
    };
  });

  if (!payload) return res.status(404).json({ error: 'Record not found in the active library.' });
  return res.json(payload);
}));

router.post('/:id/consolidation/suggestion', requireSessionAuth, requireRole('admin', 'support_admin'), asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const { compared_id: comparedId, decision, feedback_id: feedbackId, reason } = req.body || {};
  if (!isConsolidationMediaId(id) || !isConsolidationMediaId(comparedId) || id === comparedId ||
      !['reject', 'defer', 'restore'].includes(decision) ||
      !isConsolidationReason(reason) ||
      (decision === 'restore' && !isConsolidationMediaId(feedbackId))) {
    return res.status(400).json({ error: 'Choose two different records and a valid suggestion decision.' });
  }
  const anchor = await resolveConsolidationScope(req, id);
  if (!anchor) return res.status(404).json({ error: 'Record not found in the active library.' });
  const result = await withAuthorizedScopeTransaction(pool, anchor, req.user.id, async (db) => {
    const [canonical, duplicate] = await loadWorkPair(db, anchor, id, comparedId, true);
    if (!canonical || !duplicate) return null;
    if (decision === 'restore') {
      const restored = await restoreScopedMergeRecommendationFeedback({
        feedbackId, suggestionPair: [id, comparedId], scopeContext: anchor, db
      });
      if (!restored) return null;
      const { pairLowId, pairHighId } = buildRecommendationPairKey(id, comparedId);
      const { rows: [remaining] } = await db.query(
        `SELECT outcome FROM media_merge_recommendation_feedback
          WHERE space_id=$1 AND library_id=$2 AND pair_low_media_id=$3 AND pair_high_media_id=$4`,
        [anchor.spaceId, anchor.libraryId, pairLowId, pairHighId]
      );
      return { ...restored, remaining_outcome: remaining?.outcome ?? null };
    }
    if (decision === 'defer') {
      const { pairLowId, pairHighId } = buildRecommendationPairKey(id, comparedId);
      const { rowCount } = await db.query(
        `SELECT id FROM media_merge_recommendation_feedback
          WHERE space_id=$1 AND library_id=$2 AND pair_low_media_id=$3 AND pair_high_media_id=$4 AND outcome='rejected'`,
        [anchor.spaceId, anchor.libraryId, pairLowId, pairHighId]
      );
      if (rowCount) return { conflict: true };
    }
    return recordManualMergeRecommendationFeedback({
      canonicalMediaId: id,
      duplicateMediaId: comparedId,
      outcome: decision === 'reject' ? 'rejected' : 'deferred',
      scopeContext: anchor,
      userId: req.user.id,
      reason: reason?.trim() || null,
      preview: { canonical, duplicate },
      db
    });
  });
  if (!result) return res.status(404).json({ error: 'Record pair or saved suggestion not found in the active library.' });
  if (result.conflict) return res.status(409).json({ error: 'This pair was already marked as not duplicates.' });
  await logActivity(req, `media.merge_recommendation.${decision}`, 'media', id, {
    canonical_id: id, duplicate_id: comparedId, pair_key: result.pair_key, media_type: anchor.mediaType,
    ...(decision === 'restore' && { restored_outcome: result.outcome })
  });
  return res.json({ decision, ...(decision === 'restore' && { remaining_outcome: result.remaining_outcome }) });
}));

function isConsolidationReason(value) {
  return value == null || (typeof value === 'string' && value.length <= 1000);
}

async function mutateWorkConsolidation(req, res, action) {
  const id = Number(req.params.id);
  const comparedId = req.body?.compared_id;
  const adoptLegacy = req.body?.adopt_legacy_edition;
  const { use_compared_fields: useComparedFields = [] } = req.body || {};
  const reason = req.body?.reason;
  const proof = action === 'apply' ? req.body?.fingerprint : req.body?.operation_id;
  const proofPattern = action === 'apply' ? /^[0-9a-f]{64}$/ : /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  if (!isConsolidationMediaId(id) || !isConsolidationMediaId(comparedId) || id === comparedId ||
      typeof proof !== 'string' || !proofPattern.test(proof) || !isConsolidationReason(reason) ||
      (action === 'apply' && (
        (adoptLegacy !== undefined && typeof adoptLegacy !== 'boolean') ||
        !Array.isArray(useComparedFields) || new Set(useComparedFields).size !== useComparedFields.length ||
        useComparedFields.some((key) => !WORK_METADATA_FIELDS.includes(key))
      ))) {
    return res.status(400).json({ error: 'A valid Work consolidation preview or history entry is required.' });
  }
  const anchor = await resolveConsolidationScope(req, id);
  if (!anchor) return res.status(404).json({ error: 'Record not found in the active library.' });
  let result;
  try {
    result = await withAuthorizedScopeTransaction(pool, anchor, req.user.id,
      (db) => action === 'apply'
        ? applyWorkConsolidation(db, anchor, req.user.id, id, comparedId, proof, adoptLegacy === true, reason?.trim() || null, useComparedFields)
        : undoWorkConsolidation(db, anchor, req.user.id, id, comparedId, proof, reason?.trim() || null));
  } catch (error) {
    if (error.status === 409 || error.status === 404) {
      return res.status(error.status).json({ error: error.message });
    }
    if (['23503', '23505', '23514', '40P01', '40001', 'CANONICAL_FIELD_CONTROL_CONFLICT'].includes(error.code)) {
      return res.status(409).json({ error: 'A linked record conflicts or changed. Review the Work again before retrying.' });
    }
    throw error;
  }
  await logActivity(req, `media.work_consolidation_${action}`, 'media', id, {
    compared_id: comparedId, operation_id: result.id, edition_count: result.edition_count
  });
  return res.json(result);
}

router.post('/:id/consolidation/apply', requireSessionAuth, requireRole('admin', 'support_admin'), requireRecentReauthentication,
  asyncHandler((req, res) => mutateWorkConsolidation(req, res, 'apply')));
router.post('/:id/consolidation/undo', requireSessionAuth, requireRole('admin', 'support_admin'), requireRecentReauthentication,
  asyncHandler((req, res) => mutateWorkConsolidation(req, res, 'undo')));


const editionUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

async function handleEditionConsolidation(req, res, action) {
  const id = Number(req.params.id);
  const input = action === 'preview' ? req.query : req.body || {};
  const { survivor_id: survivorId, compared_id: comparedId, operation_id: operationId, fingerprint, reason } = input;
  const hasPair = survivorId !== undefined || comparedId !== undefined;
  const uuid = (value) => typeof value === 'string' && editionUuid.test(value);
  const validPair = uuid(survivorId) && uuid(comparedId) && survivorId !== comparedId;
  if (!isConsolidationMediaId(id) ||
      (action === 'preview' && hasPair && !validPair) ||
      (action === 'apply' && (!validPair || input.confirmed_same_release !== true ||
        typeof fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(fingerprint))) ||
      (action === 'undo' && !uuid(operationId)) || (action !== 'preview' && !isConsolidationReason(reason))) {
    return res.status(400).json({ error: 'Choose two different Editions and confirm the preview, or choose an operation to undo.' });
  }
  const anchor = await resolveConsolidationScope(req, id, EDITION_CONSOLIDATION_TYPES);
  if (!anchor) return res.status(404).json({ error: 'Record not found in the active library.' });
  const pair = hasPair ? { survivorId, comparedId } : null;
  try {
    const result = await withAuthorizedScopeTransaction(pool, anchor, req.user.id, async (db) => {
      if (action === 'preview') {
        const response = await getEditionConsolidation(db, anchor, id, pair);
        return pair ? { review: response.review } : response;
      }
      if (action === 'apply') return applyEditionConsolidation(db, anchor, req.user.id, id, pair, fingerprint, reason?.trim() || null);
      return undoEditionConsolidation(db, anchor, req.user.id, id, operationId, reason?.trim() || null);
    });
    if (action !== 'preview') {
      await logActivity(req, `media.edition_consolidation_${action}`, 'media', id, {
        operation_id: result.id, survivor_id: result.survivor_id, compared_id: result.compared_id
      });
    }
    return res.json(result);
  } catch (error) {
    if (error.status === 404 || error.status === 409) return res.status(error.status).json({ error: error.message });
    if (['23503', '23505', '23514', '40P01', '40001'].includes(error.code)) {
      return res.status(409).json({ error: 'An Edition or linked record changed. Review the Editions again before retrying.' });
    }
    throw error;
  }
}

router.get('/:id/edition-consolidation', requireSessionAuth, requireRole('admin', 'support_admin'),
  asyncHandler((req, res) => handleEditionConsolidation(req, res, 'preview')));
router.post('/:id/edition-consolidation/apply', requireSessionAuth, requireRole('admin', 'support_admin'), requireRecentReauthentication,
  asyncHandler((req, res) => handleEditionConsolidation(req, res, 'apply')));
router.post('/:id/edition-consolidation/undo', requireSessionAuth, requireRole('admin', 'support_admin'), requireRecentReauthentication,
  asyncHandler((req, res) => handleEditionConsolidation(req, res, 'undo')));

function parseLibraryProviderSearch(search) {
  const match = /^(?:(bookorbit|bluray|blu-ray(?:\.com)?):\s*)?(\d+)$/i.exec(search);
  if (!match) return null;
  const provider = match[1]?.toLowerCase();
  return { id: match[2], provider: provider ? (provider === 'bookorbit' ? provider : 'bluray') : null };
}

router.get('/search/libraries', requireSessionAuth, asyncHandler(async (req, res) => {
  if (extractScopeHints(req).hasHints) return res.status(403).json({ error: 'Scope access denied' });
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
  if (search.length < 2 || search.length > 160) {
    return res.status(400).json({ error: 'Search must be between 2 and 160 characters.' });
  }
  const { scope = 'accessible', include = 'media' } = req.query;
  if (!['current', 'accessible'].includes(scope) || !['media', 'collection'].includes(include)) {
    return res.status(400).json({ error: 'Invalid library search scope or collection type.' });
  }

  const { spaceId, libraryId } = resolveScopeContext(req);
  res.set('Cache-Control', 'no-store');
  if (!spaceId || !libraryId) return res.json({ active_library_id: null, items: [], pagination: { hasMore: false } });
  const limit = 12;
  const supportWorkspace = Number(req.user.supportSpaceId) === Number(spaceId);
  const staff = ['admin', 'support_admin'].includes(req.user.role);
  const onlyCurrentLibrary = scope === 'current' || (staff && !supportWorkspace);
  const providerSearch = scope === 'current' ? parseLibraryProviderSearch(search) : null;
  const [collectiblesEnabled, eventsEnabled] = include === 'collection' && !providerSearch?.provider
    ? await Promise.all([
      isFeatureEnabledForSpace(spaceId, 'collectibles_enabled', false),
      isFeatureEnabledForSpace(spaceId, 'events_enabled', false)
    ])
    : [false, false];
  const params = [
    spaceId, req.user.id, staff && supportWorkspace, onlyCurrentLibrary ? libraryId : null, limit + 1,
    collectiblesEnabled, eventsEnabled, `%${search}%`
  ];
  const searchSql = appendMediaSearchSql(params, search);
  // Identity tables require the scope broker. Keep numeric provider search confined to the active library.
  const providerMatchesSql = providerSearch
    ? `SELECT emi.media_id, 'bookorbit' AS provider
         FROM external_media_identities emi
         JOIN provider_connections pc ON pc.id = emi.provider_connection_id AND pc.space_id = emi.space_id
         JOIN media m ON m.id = emi.media_id AND m.space_id = emi.space_id
        WHERE emi.space_id = $1 AND m.library_id = $4 AND pc.provider_type = 'bookorbit'
          AND emi.identity_kind = 'book' AND emi.active
          AND emi.external_id_normalized = 'urn:bookorbit:book:' || $11::text
          AND ($12::text IS NULL OR $12 = 'bookorbit')
       UNION ALL
       SELECT w.media_id, 'bluray'
         FROM collection_object_identifiers i
         JOIN collection_editions e ON e.id = i.edition_id AND e.space_id = i.space_id AND e.library_id = i.library_id
         JOIN collection_works w ON w.id = e.work_id AND w.space_id = e.space_id AND w.library_id = e.library_id
        WHERE i.space_id = $1 AND i.library_id = $4 AND i.target_kind = 'edition'
          AND i.identifier_scheme = 'bluray.product' AND i.identifier_value_normalized = $11
          AND ($12::text IS NULL OR $12 = 'bluray')`
    : 'SELECT NULL::integer AS media_id, NULL::text AS provider WHERE FALSE';
  if (providerSearch) params.push(providerSearch.id, providerSearch.provider);
  const query = (db) => db.query(
    `WITH provider_matches AS (
       SELECT media_id, array_agg(DISTINCT provider ORDER BY provider) AS provider_id_matches
       FROM (${providerMatchesSql}) hits
       GROUP BY media_id
     ), accessible_libraries AS (
       SELECT l.id, l.space_id, l.name
       FROM libraries l
       JOIN spaces s ON s.id = l.space_id
       WHERE l.space_id = $1
         AND l.archived_at IS NULL
         AND s.archived_at IS NULL
         AND ($4::integer IS NULL OR l.id = $4)
         AND ($3::boolean OR EXISTS (
           SELECT 1
           FROM library_memberships lm
           JOIN space_memberships sm ON sm.user_id = lm.user_id AND sm.space_id = l.space_id
           WHERE lm.library_id = l.id AND lm.user_id = $2 AND sm.suspended_at IS NULL
         ))
     ), matches AS (
       SELECT media.id, media.title, media.media_type, media.year, l.id AS library_id, l.name AS library_name,
              'media' AS entity_type, pm.provider_id_matches
       FROM media
       JOIN accessible_libraries l ON l.id = media.library_id AND l.space_id = media.space_id
       LEFT JOIN provider_matches pm ON pm.media_id = media.id
       WHERE pm.media_id IS NOT NULL
          OR ((${providerSearch ? '$12::text IS NULL' : 'TRUE'}) ${searchSql})
       UNION ALL
       SELECT COALESCE(a.source_collectible_id, a.id), a.title, NULL, NULL, l.id, l.name, 'art', NULL
       FROM art_items a
       JOIN accessible_libraries l ON l.id = a.library_id AND l.space_id = a.space_id
       WHERE $6::boolean AND a.archived_at IS NULL
         AND (a.title ILIKE $8 OR a.artist ILIKE $8 OR a.series ILIKE $8 OR a.vendor ILIKE $8)
       UNION ALL
       SELECT c.id, c.title, NULL, NULL, l.id, l.name, 'collectible', NULL
       FROM collectibles c
       JOIN accessible_libraries l ON l.id = c.library_id AND l.space_id = c.space_id
       WHERE $6::boolean AND c.archived_at IS NULL
         AND COALESCE(c.subtype, c.item_type, 'collectible') <> 'art'
         AND (c.title ILIKE $8 OR c.series ILIKE $8 OR c.franchise ILIKE $8 OR c.vendor ILIKE $8)
       UNION ALL
       SELECT e.id, e.title, NULL, EXTRACT(YEAR FROM e.date_start)::integer, l.id, l.name, 'event', NULL
       FROM events e
       JOIN accessible_libraries l ON l.id = e.library_id AND l.space_id = e.space_id
       WHERE $7::boolean AND e.archived_at IS NULL
         AND (e.title ILIKE $8 OR e.location ILIKE $8 OR e.host ILIKE $8)
     )
     SELECT * FROM matches
     ORDER BY (provider_id_matches IS NOT NULL) DESC, lower(title), lower(library_name), entity_type, id
     LIMIT $5`,
    params
  );
  const { rows } = providerSearch
    ? await withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, req.user.id, query)
    : await query(pool);
  res.json({
    active_library_id: libraryId,
    items: rows.slice(0, limit),
    pagination: { hasMore: rows.length > limit }
  });
}));

function comicIdentityReviewContext(req, res, next) {
  const { spaceId, libraryId } = resolveScopeContext(req);
  if (!spaceId || !libraryId || extractScopeHints(req).hasHints) {
    return res.status(403).json({ error: 'An active library without scope overrides is required.' });
  }
  req.comicIdentityReview = { scope: { spaceId, libraryId }, actorId: req.user.id };
  res.set('Cache-Control', 'no-store');
  return next();
}

const comicIdentityReview = [requireSessionAuth, requireRole('admin'), comicIdentityReviewContext];

router.get('/bookorbit-comic-links', ...comicIdentityReview, asyncHandler(async (req, res) => {
  const query = bookOrbitComicLinkListSchema.safeParse(req.query);
  if (!query.success) return res.status(400).json({ error: 'Invalid BookOrbit connection or search options.' });
  return res.json(await bookOrbitComicLinks.list({ ...query.data, ...req.comicIdentityReview }));
}));

router.post('/bookorbit-comic-links/compare', ...comicIdentityReview, validate(bookOrbitComicLinkCompareSchema),
  asyncHandler(async (req, res) => {
    return res.json(await bookOrbitComicLinks.review({ ...req.body, ...req.comicIdentityReview }));
  })
);

router.post('/bookorbit-comic-links/confirm', ...comicIdentityReview, validate(bookOrbitComicLinkConfirmSchema),
  asyncHandler(async (req, res) => {
    const { fingerprint, ...pair } = req.body;
    return res.status(201).json(await bookOrbitComicLinks.review({ ...pair, ...req.comicIdentityReview }, fingerprint));
  })
);

router.get('/comicvine-identity-review', ...comicIdentityReview, asyncHandler(async (req, res) => {
  return res.json(await comicVineIdentityReview.list(req.comicIdentityReview));
}));

router.post('/comicvine-identity-review/confirm', ...comicIdentityReview, validate(comicVineIdentityConfirmSchema),
  asyncHandler(async (req, res) => {
    const config = await loadWorkspaceComicsIntegrationConfig(req.comicIdentityReview.scope.spaceId);
    return res.json(await comicVineIdentityReview.confirm({ ...req.body, ...req.comicIdentityReview }, config));
  })
);

module.exports = router;
