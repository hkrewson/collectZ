const express = require('express');
const multer = require('multer');
const pool = require('../db/pool');
const { asyncHandler } = require('../middleware/errors');
const { authenticateToken } = require('../middleware/auth');
const { enforceScopeAccess } = require('../middleware/scopeAccess');
const { createRequireWorkspaceContentManageForMutation } = require('../middleware/workspacePermission');
const { resolveScopeContext, appendScopeSql } = require('../db/scopeContext');
const { withAuthorizedScopeTransaction } = require('../db/scopeBroker');
const { logActivity } = require('../services/audit');
const { uploadBuffer, readLocalUploadBuffer } = require('../services/storage');
const { buildCaptureOcrCandidates } = require('../services/captureOcr');
const { extractTextFromImageBuffer } = require('../services/captureImageOcr');
const { loadWorkspaceOcrIntegrationConfig } = require('../services/integrations');
const { buildBrowserCaptureMapping, applyBrowserCaptureMapping } = require('../services/browserCaptureMapping');
const { findReviewedBluRayEdition, readAppliedBluRayCapture, upsertReviewedBluRayEdition } = require('../services/workEditionOwnedCopy');
const mediaRouter = require('./media');

const router = express.Router();
const requireWorkspaceContentManageForMutation = createRequireWorkspaceContentManageForMutation({ pool });

router.use('/capture-items', authenticateToken);
router.use('/capture-items', enforceScopeAccess({ allowedHintRoles: ['admin'] }));
router.use('/capture-items', requireWorkspaceContentManageForMutation);

const SINGLE_FILE_UPLOAD_LIMITS = {
  fileSize: 10 * 1024 * 1024,
  files: 1,
  fields: 20,
  fieldNameSize: 100,
  fieldSize: 64 * 1024,
  parts: 25,
  headerPairs: 100
};
const memoryUpload = multer({ storage: multer.memoryStorage(), limits: SINGLE_FILE_UPLOAD_LIMITS });
const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif']);
const CAPTURE_TYPES = new Set(['barcode', 'photo', 'ocr_text', 'manual_note']);
const STATUSES = new Set(['new', 'reviewed', 'converted', 'discarded']);
const OBJECT_TYPES = new Set(['movie', 'tv_series', 'book', 'comic_book', 'audio', 'game', 'art', 'collectible', 'event_item', 'other']);
const MEDIA_LIBRARY_OBJECT_TYPES = new Set(['movie', 'tv_series', 'book', 'comic_book', 'audio', 'game']);
const REVIEW_FILTERS = new Set(['all', 'needs_choice', 'no_match', 'ready', 'missing_details', 'problems']);
const SOURCE_FILTERS = new Set(['all', 'scanner', 'web']);

function trimString(value) {
  return String(value || '').trim();
}

function nullableString(value) {
  const trimmed = trimString(value);
  return trimmed || null;
}

function normalizeCaptureType(value, fallback = 'manual_note') {
  const type = trimString(value).toLowerCase();
  return CAPTURE_TYPES.has(type) ? type : fallback;
}

function normalizeStatus(value, fallback = 'new') {
  const status = trimString(value).toLowerCase();
  return STATUSES.has(status) ? status : fallback;
}

function normalizeObjectType(value, fallback = 'other') {
  const type = trimString(value).toLowerCase();
  if (type === 'tv') return 'tv_series';
  if (type === 'comic') return 'comic_book';
  return OBJECT_TYPES.has(type) ? type : fallback;
}

function jsonObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value === 'string' && value.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch (_) {
      return {};
    }
  }
  return {};
}

function extractClientCaptureId(body = {}, sourceContext = {}) {
  return nullableString(
    body.client_capture_id
    ?? body.clientCaptureId
    ?? sourceContext.client_capture_id
    ?? sourceContext.clientCaptureId
  );
}

function extractClientSource(body = {}, sourceContext = {}) {
  return nullableString(
    body.client_source
    ?? body.clientSource
    ?? sourceContext.client_source
    ?? sourceContext.clientSource
  );
}

function mergeClientCaptureContext(body = {}, sourceContext = {}) {
  const next = { ...jsonObject(sourceContext) };
  const clientCaptureId = extractClientCaptureId(body, next);
  const clientSource = extractClientSource(body, next);
  if (clientCaptureId) next.client_capture_id = clientCaptureId;
  if (clientSource) next.client_source = clientSource;
  return next;
}

function arrayCount(value) {
  return Array.isArray(value) ? value.length : 0;
}

function hasOpenReplayConflict(reviewDecision = {}) {
  const conflicts = Array.isArray(reviewDecision.capture_replay_conflicts) ? reviewDecision.capture_replay_conflicts : [];
  return conflicts.some((conflict) => conflict?.status === 'needs_review' && arrayCount(conflict.fields) > 0);
}

function lookupMatchCount(reviewDecision = {}) {
  const lookupStatus = jsonObject(reviewDecision.capture_lookup_status);
  const explicitCount = Number(lookupStatus.match_count);
  return Number.isFinite(explicitCount) ? explicitCount : arrayCount(reviewDecision.capture_lookup_matches);
}

function hasMissingCaptureDetails(row = {}) {
  if (!nullableString(row.title)) return true;
  if (
    ['barcode', 'ocr_text'].includes(row.capture_type)
    && !nullableString(row.barcode)
    && !nullableString(row.ocr_text)
  ) {
    return true;
  }
  if (row.capture_type === 'photo' && !nullableString(row.image_path)) return true;
  return false;
}

function buildCaptureReviewReasons(row = {}, reviewDecision = {}) {
  if (['converted', 'discarded'].includes(row.status)) return [];

  const reasons = [];
  const lookupStatus = jsonObject(reviewDecision.capture_lookup_status);
  const providerError = nullableString(lookupStatus.provider_error);
  const matchCount = lookupMatchCount(reviewDecision);
  const lookupMatches = arrayCount(reviewDecision.capture_lookup_matches);
  const ocrCandidates = arrayCount(reviewDecision.ocr_candidates);
  const hasLookupStatus = Object.keys(lookupStatus).length > 0;

  if (hasOpenReplayConflict(reviewDecision)) {
    reasons.push({ id: 'replay_conflict', label: 'Replay conflict', severity: 'warning' });
  }
  if (providerError) {
    reasons.push({ id: 'lookup_problem', label: 'Lookup problem', severity: 'warning' });
  }
  if (lookupMatches > 1 || ocrCandidates > 1) {
    reasons.push({ id: 'needs_choice', label: 'Needs choice', severity: 'attention' });
  }
  if (hasLookupStatus && matchCount === 0 && !providerError) {
    reasons.push({ id: 'no_match', label: 'No match', severity: 'attention' });
  }
  if (lookupMatches === 1) {
    reasons.push({ id: 'ready_to_add', label: 'Ready to add', severity: 'ok' });
  }
  if (hasMissingCaptureDetails(row)) {
    reasons.push({ id: 'missing_details', label: 'Missing details', severity: 'muted' });
  }

  return reasons;
}

function shapeCaptureItem(row) {
  const sourceContext = jsonObject(row.source_context);
  const reviewDecision = jsonObject(row.review_decision);
  const importMapping = buildBrowserCaptureMapping(sourceContext);
  return {
    id: row.id,
    title: row.title,
    capture_type: row.capture_type,
    status: row.status,
    object_type: row.object_type,
    barcode: row.barcode,
    symbology: row.symbology,
    ocr_text: row.ocr_text,
    notes: row.notes,
    image_path: row.image_path,
    source_context: sourceContext,
    client_capture_id: sourceContext.client_capture_id || null,
    client_source: sourceContext.client_source || null,
    review_decision: reviewDecision,
    review_reasons: buildCaptureReviewReasons(row, reviewDecision),
    import_mapping: importMapping.available ? importMapping : null,
    linked_media_id: row.linked_media_id,
    wanted_item_id: row.wanted_item_id,
    library_id: row.library_id,
    space_id: row.space_id,
    created_by: row.created_by,
    reviewed_at: row.reviewed_at,
    converted_at: row.converted_at,
    discarded_at: row.discarded_at,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

function normalizeReviewFilter(value) {
  const filter = trimString(value).toLowerCase();
  return REVIEW_FILTERS.has(filter) ? filter : 'all';
}

function normalizeSourceFilter(value) {
  const filter = trimString(value).toLowerCase();
  return SOURCE_FILTERS.has(filter) ? filter : 'all';
}

function scannerSourceSql() {
  return `(
    LOWER(COALESCE(source_context->>'client_source', '')) LIKE '%scanner%'
    OR LOWER(COALESCE(source_context->>'source', '')) LIKE '%scanner%'
  )`;
}

function webSourceSql() {
  return `(
    LOWER(COALESCE(source_context->>'client_source', '')) LIKE '%web%'
    OR LOWER(COALESCE(source_context->>'client_source', '')) LIKE '%browser%'
    OR LOWER(COALESCE(source_context->>'source', '')) IN ('web_capture_inbox', 'web_capture_editor', 'capture_upload', 'playwright')
  )`;
}

function sourceFilterCondition(filter) {
  if (filter === 'scanner') return scannerSourceSql();
  if (filter === 'web') return webSourceSql();
  return 'TRUE';
}

function reviewArrayLength(path) {
  return `jsonb_array_length(COALESCE(review_decision->'${path}', '[]'::jsonb))`;
}

function hasActiveReplayConflictSql() {
  return `EXISTS (
    SELECT 1
      FROM jsonb_array_elements(COALESCE(review_decision->'capture_replay_conflicts', '[]'::jsonb)) AS conflict
     WHERE conflict->>'status' = 'needs_review'
       AND ${reviewArrayLength('fields').replace(/review_decision/g, 'conflict')} > 0
  )`;
}

function captureLookupMatchCountSql() {
  return reviewArrayLength('capture_lookup_matches');
}

function ocrCandidateCountSql() {
  return reviewArrayLength('ocr_candidates');
}

function captureLookupCountStatusSql() {
  return `COALESCE(NULLIF(review_decision->'capture_lookup_status'->>'match_count', '')::int, ${captureLookupMatchCountSql()})`;
}

function captureLookupProviderErrorSql() {
  return `NULLIF(review_decision->'capture_lookup_status'->>'provider_error', '') IS NOT NULL`;
}

function captureReviewFilterCondition(filter) {
  const lookupMatches = captureLookupMatchCountSql();
  const ocrCandidates = ocrCandidateCountSql();
  const lookupCount = captureLookupCountStatusSql();
  const providerError = captureLookupProviderErrorSql();
  const replayConflict = hasActiveReplayConflictSql();
  const activeStatus = "status NOT IN ('converted', 'discarded')";
  const hasLookupStatus = "review_decision ? 'capture_lookup_status'";
  const missingText = `(
    ${activeStatus}
    AND (
      NULLIF(title, '') IS NULL
      OR (
        capture_type IN ('barcode', 'ocr_text')
        AND NULLIF(barcode, '') IS NULL
        AND NULLIF(ocr_text, '') IS NULL
      )
      OR (
        capture_type = 'photo'
        AND NULLIF(image_path, '') IS NULL
      )
    )
  )`;

  if (filter === 'needs_choice') {
    return `(${activeStatus} AND (${lookupMatches} > 1 OR ${ocrCandidates} > 1 OR ${replayConflict}))`;
  }
  if (filter === 'no_match') {
    return `(${activeStatus} AND ${hasLookupStatus} AND ${lookupCount} = 0 AND NOT (${providerError}))`;
  }
  if (filter === 'ready') {
    return `(${activeStatus} AND ${lookupMatches} = 1)`;
  }
  if (filter === 'missing_details') {
    return missingText;
  }
  if (filter === 'problems') {
    return `(${activeStatus} AND (${providerError} OR ${replayConflict}))`;
  }
  return 'TRUE';
}

function valuesFromBody(body, current = {}) {
  const next = { ...current };
  const has = (field) => Object.prototype.hasOwnProperty.call(body || {}, field);

  if (has('title')) next.title = nullableString(body.title);
  if (has('capture_type')) next.capture_type = normalizeCaptureType(body.capture_type, current.capture_type || 'manual_note');
  if (has('status')) next.status = normalizeStatus(body.status, current.status || 'new');
  if (has('object_type') || has('media_type')) next.object_type = normalizeObjectType(body.object_type ?? body.media_type, current.object_type || 'other');
  if (has('barcode') || has('upc') || has('isbn')) next.barcode = nullableString(body.barcode ?? body.upc ?? body.isbn);
  if (has('symbology')) next.symbology = nullableString(body.symbology);
  if (has('ocr_text')) next.ocr_text = nullableString(body.ocr_text);
  if (has('notes')) next.notes = nullableString(body.notes);
  if (has('image_path')) next.image_path = nullableString(body.image_path);
  if (has('source_context')) next.source_context = jsonObject(body.source_context);
  if (has('review_decision')) next.review_decision = jsonObject(body.review_decision);
  next.source_context = mergeClientCaptureContext(body, next.source_context || {});

  return next;
}

function mergeReviewDecision(current = {}, patch = {}) {
  return {
    ...jsonObject(current),
    ...jsonObject(patch)
  };
}

function findStoredOcrCandidate(reviewDecision = {}, candidateId = '') {
  const candidates = Array.isArray(reviewDecision?.ocr_candidates) ? reviewDecision.ocr_candidates : [];
  return candidates.find((candidate) => String(candidate?.id || '') === String(candidateId || '')) || null;
}

function findStoredLookupMatch(reviewDecision = {}, matchId = '') {
  const matches = Array.isArray(reviewDecision?.capture_lookup_matches) ? reviewDecision.capture_lookup_matches : [];
  return matches.find((match) => String(match?.id || '') === String(matchId || '')) || null;
}

function sanitizeLookupMatches(matches = []) {
  return (Array.isArray(matches) ? matches : []).slice(0, 10).map((match) => ({
    id: match.id || null,
    source: match.source || null,
    match_type: match.match_type || null,
    media_id: match.media_id ?? null,
    title: match.title || match.normalizedTitle || match.searchTitle || '',
    normalizedTitle: match.normalizedTitle || match.title || '',
    searchTitle: match.searchTitle || match.normalizedTitle || match.title || '',
    description: match.description || null,
    image: match.image || null,
    upc: match.upc || match.barcode || null,
    barcode: match.barcode || match.upc || null,
    symbology: match.symbology || null,
    mediaTypeGuess: match.mediaTypeGuess || match.media_type || null,
    media_type: match.media_type || match.mediaTypeGuess || null,
    year: match.year || null,
    already_imported: Boolean(match.already_imported),
    provider_candidate_index: match.provider_candidate_index ?? null,
    typeDetails: match.typeDetails || match.type_details || {},
    type_details: match.type_details || match.typeDetails || {}
  }));
}

function compareReplayField(field, currentValue, incomingValue) {
  const normalizedCurrent = nullableString(currentValue);
  const normalizedIncoming = nullableString(incomingValue);
  if (!normalizedIncoming || !normalizedCurrent || normalizedIncoming === normalizedCurrent) return null;
  return { field, existing: normalizedCurrent, incoming: normalizedIncoming };
}

function buildReplayConflicts(current, item) {
  return [
    compareReplayField('title', current.title, item.title),
    compareReplayField('capture_type', current.capture_type, item.capture_type),
    compareReplayField('object_type', current.object_type, item.object_type),
    compareReplayField('barcode', current.barcode, item.barcode),
    compareReplayField('symbology', current.symbology, item.symbology),
    compareReplayField('ocr_text', current.ocr_text, item.ocr_text),
    compareReplayField('image_path', current.image_path, item.image_path)
  ].filter(Boolean);
}

function mergeReplayConflictReview(currentReviewDecision = {}, conflicts = [], item = {}) {
  const current = jsonObject(currentReviewDecision);
  if (!conflicts.length) {
    return {
      ...current,
      capture_replay_last_status: 'matched'
    };
  }
  const previous = Array.isArray(current.capture_replay_conflicts) ? current.capture_replay_conflicts : [];
  const replayRecord = {
    status: 'needs_review',
    received_at: new Date().toISOString(),
    fields: conflicts,
    incoming: {
      title: item.title ?? null,
      capture_type: item.capture_type ?? null,
      object_type: item.object_type ?? null,
      barcode: item.barcode ?? null,
      symbology: item.symbology ?? null,
      ocr_text: item.ocr_text ?? null,
      image_path: item.image_path ?? null
    }
  };
  return {
    ...current,
    capture_replay_last_status: 'needs_review',
    capture_replay_conflict_count: previous.length + 1,
    capture_replay_conflicts: [...previous.slice(-4), replayRecord]
  };
}

function getLatestOpenReplayConflict(reviewDecision = {}) {
  const conflicts = Array.isArray(reviewDecision?.capture_replay_conflicts) ? reviewDecision.capture_replay_conflicts : [];
  for (let index = conflicts.length - 1; index >= 0; index -= 1) {
    const conflict = conflicts[index];
    if (conflict?.status === 'needs_review' && Array.isArray(conflict.fields) && conflict.fields.length) {
      return { conflict, index, conflicts };
    }
  }
  return { conflict: null, index: -1, conflicts };
}

function resolveReplayConflictReview(currentReviewDecision = {}, action = 'keep_existing') {
  const current = jsonObject(currentReviewDecision);
  const { conflict, index, conflicts } = getLatestOpenReplayConflict(current);
  if (!conflict) return { reviewDecision: current, conflict: null, appliedFields: [] };

  const resolvedAt = new Date().toISOString();
  const nextConflicts = conflicts.slice();
  nextConflicts[index] = {
    ...conflict,
    status: action === 'apply_incoming' ? 'applied_incoming' : 'kept_existing',
    resolved_at: resolvedAt,
    resolution: action
  };

  return {
    reviewDecision: {
      ...current,
      capture_replay_last_status: 'resolved',
      capture_replay_last_resolution: action,
      capture_replay_resolved_at: resolvedAt,
      capture_replay_conflicts: nextConflicts
    },
    conflict,
    appliedFields: action === 'apply_incoming' ? conflict.fields : []
  };
}

function applyReplayFieldValue(field, value, currentValue) {
  switch (field) {
    case 'title':
      return nullableString(value) ?? currentValue ?? null;
    case 'capture_type':
      return normalizeCaptureType(value, currentValue || 'manual_note');
    case 'object_type':
      return normalizeObjectType(value, currentValue || 'other');
    case 'barcode':
    case 'symbology':
    case 'ocr_text':
    case 'image_path':
      return nullableString(value);
    default:
      return currentValue ?? null;
  }
}

function buildScopedWhere(params, scopeContext, id = null) {
  let where = 'WHERE 1=1';
  if (id !== null && id !== undefined) {
    params.push(id);
    where += ` AND id = $${params.length}`;
  }
  where += appendScopeSql(params, scopeContext);
  return where;
}

async function fetchCaptureItem(id, scopeContext) {
  const params = [];
  const where = buildScopedWhere(params, scopeContext, id);
  const result = await pool.query(`SELECT * FROM capture_items ${where} LIMIT 1`, params);
  return result.rows[0] || null;
}

async function fetchCaptureItemByClientCaptureId(clientCaptureId, scopeContext) {
  const normalized = nullableString(clientCaptureId);
  if (!normalized) return null;
  const params = [normalized];
  let where = "WHERE source_context->>'client_capture_id' = $1";
  where += appendScopeSql(params, scopeContext);
  const result = await pool.query(
    `SELECT *
       FROM capture_items
      ${where}
      ORDER BY updated_at DESC, id DESC
      LIMIT 1`,
    params
  );
  return result.rows[0] || null;
}

async function updateCaptureItemFromRetry(existing, item, scopeContext, req, action = 'capture.idempotent_replay') {
  const current = shapeCaptureItem(existing);
  const replayConflicts = buildReplayConflicts(current, item);
  const sourceContext = {
    ...current.source_context,
    ...mergeClientCaptureContext(req.body || {}, item.source_context || {}),
    idempotent_replayed_at: new Date().toISOString(),
    ...(replayConflicts.length ? { idempotent_replay_status: 'needs_review' } : { idempotent_replay_status: 'matched' })
  };
  const reviewDecision = mergeReplayConflictReview(
    {
      ...current.review_decision,
      ...jsonObject(item.review_decision)
    },
    replayConflicts,
    item
  );
  const shouldApplyIncoming = replayConflicts.length === 0;

  const result = await pool.query(
    `UPDATE capture_items
        SET title = CASE WHEN $13::boolean THEN COALESCE($1, title) ELSE title END,
            capture_type = CASE WHEN $13::boolean THEN COALESCE($2, capture_type) ELSE capture_type END,
            status = CASE
              WHEN status IN ('converted', 'discarded') THEN status
              WHEN $13::boolean THEN COALESCE($3, status)
              ELSE status
            END,
            object_type = CASE WHEN $13::boolean THEN COALESCE($4, object_type) ELSE object_type END,
            barcode = CASE WHEN $13::boolean THEN COALESCE($5, barcode) ELSE barcode END,
            symbology = CASE WHEN $13::boolean THEN COALESCE($6, symbology) ELSE symbology END,
            ocr_text = CASE WHEN $13::boolean THEN COALESCE($7, ocr_text) ELSE ocr_text END,
            notes = COALESCE($8, notes),
            image_path = CASE WHEN $13::boolean THEN COALESCE($9, image_path) ELSE image_path END,
            source_context = $10::jsonb,
            review_decision = $11::jsonb,
            updated_at = CURRENT_TIMESTAMP
      WHERE id = $12
      RETURNING *`,
    [
      item.title ?? null,
      item.capture_type || null,
      item.status || null,
      item.object_type || null,
      item.barcode ?? null,
      item.symbology ?? null,
      item.ocr_text ?? null,
      item.notes ?? null,
      item.image_path ?? null,
      JSON.stringify(sourceContext),
      JSON.stringify(reviewDecision),
      current.id,
      shouldApplyIncoming
    ]
  );

  const updated = shapeCaptureItem(result.rows[0]);
  await logActivity(req, action, 'capture_item', updated.id, {
    title: updated.title,
    captureType: updated.capture_type,
    clientCaptureId: updated.client_capture_id,
    replayConflictCount: replayConflicts.length,
    status: updated.status,
    spaceId: scopeContext.spaceId,
    libraryId: scopeContext.libraryId
  });
  return { item: updated, conflicts: replayConflicts };
}

router.get('/capture-items', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const params = [];
  let where = 'WHERE capture_batch_id IS NULL';

  const status = trimString(req.query.status).toLowerCase();
  if (status && status !== 'all' && STATUSES.has(status)) {
    params.push(status);
    where += ` AND status = $${params.length}`;
  } else if (status === '' || status === 'active') {
    params.push(['new', 'reviewed']);
    where += ` AND status = ANY($${params.length})`;
  }

  const captureType = normalizeCaptureType(req.query.capture_type, null);
  if (captureType) {
    params.push(captureType);
    where += ` AND capture_type = $${params.length}`;
  }

  const sourceFilter = normalizeSourceFilter(req.query.source_filter);
  if (sourceFilter !== 'all') {
    where += ` AND ${sourceFilterCondition(sourceFilter)}`;
  }

  const search = trimString(req.query.search);
  if (search) {
    params.push(`%${search.toLowerCase()}%`);
    where += ` AND (
      LOWER(COALESCE(title, '')) LIKE $${params.length}
      OR LOWER(COALESCE(barcode, '')) LIKE $${params.length}
      OR LOWER(COALESCE(ocr_text, '')) LIKE $${params.length}
      OR LOWER(COALESCE(notes, '')) LIKE $${params.length}
    )`;
  }

  where += appendScopeSql(params, scopeContext);
  const baseWhere = where;

  const reviewFilter = normalizeReviewFilter(req.query.review_filter);
  if (reviewFilter !== 'all') {
    where += ` AND ${captureReviewFilterCondition(reviewFilter)}`;
  }

  const limit = Math.min(100, Math.max(1, Number(req.query.limit || 50)));
  const page = Math.max(1, Number(req.query.page || 1));
  const offset = (page - 1) * limit;

  const totalResult = await pool.query(`SELECT COUNT(*)::int AS total FROM capture_items ${where}`, params);
  const countResult = await pool.query(
    `SELECT
        COUNT(*)::int AS all_count,
        COUNT(*) FILTER (WHERE ${captureReviewFilterCondition('needs_choice')})::int AS needs_choice,
        COUNT(*) FILTER (WHERE ${captureReviewFilterCondition('no_match')})::int AS no_match,
        COUNT(*) FILTER (WHERE ${captureReviewFilterCondition('ready')})::int AS ready,
        COUNT(*) FILTER (WHERE ${captureReviewFilterCondition('missing_details')})::int AS missing_details,
        COUNT(*) FILTER (WHERE ${captureReviewFilterCondition('problems')})::int AS problems,
        COUNT(*) FILTER (WHERE ${scannerSourceSql()})::int AS scanner,
        COUNT(*) FILTER (WHERE ${webSourceSql()})::int AS web
       FROM capture_items
      ${baseWhere}`,
    params
  );
  const listParams = params.slice();
  listParams.push(limit, offset);
  const result = await pool.query(
    `SELECT *
       FROM capture_items
      ${where}
      ORDER BY
        CASE status WHEN 'new' THEN 0 WHEN 'reviewed' THEN 1 WHEN 'converted' THEN 2 ELSE 3 END,
        updated_at DESC,
        id DESC
      LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams
  );

  const reviewCounts = countResult.rows[0] || {};

  res.json({
    items: result.rows.map(shapeCaptureItem),
    review_filter: reviewFilter,
    review_counts: {
      all: reviewCounts.all_count || 0,
      needs_choice: reviewCounts.needs_choice || 0,
      no_match: reviewCounts.no_match || 0,
      ready: reviewCounts.ready || 0,
      missing_details: reviewCounts.missing_details || 0,
      problems: reviewCounts.problems || 0
    },
    source_filter: sourceFilter,
    source_counts: {
      scanner: reviewCounts.scanner || 0,
      web: reviewCounts.web || 0
    },
    pagination: {
      page,
      limit,
      total: totalResult.rows[0]?.total || 0,
      total_pages: Math.max(1, Math.ceil((totalResult.rows[0]?.total || 0) / limit))
    }
  });
}));

router.post('/capture-items', asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  const item = valuesFromBody(req.body || {});
  const hasUsefulCapture = Boolean(item.title || item.barcode || item.ocr_text || item.notes || item.image_path);
  if (!hasUsefulCapture) {
    return res.status(400).json({ error: 'Capture needs a title, barcode, OCR text, note, or image path.' });
  }

  const clientCaptureId = extractClientCaptureId(req.body || {}, item.source_context || {});
  const existing = await fetchCaptureItemByClientCaptureId(clientCaptureId, scopeContext);
  if (existing) {
    const retryResult = await updateCaptureItemFromRetry(existing, item, scopeContext, req);
    return res.json({
      item: retryResult.item,
      idempotent: true,
      idempotency: {
        replayed: true,
        client_capture_id: retryResult.item.client_capture_id,
        conflict_count: retryResult.conflicts.length,
        status: retryResult.conflicts.length ? 'needs_review' : 'matched'
      },
      replay_conflicts: retryResult.conflicts
    });
  }

  const result = await pool.query(
    `INSERT INTO capture_items (
       title, capture_type, status, object_type, barcode, symbology, ocr_text, notes, image_path,
       source_context, review_decision, library_id, space_id, created_by
     )
     VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8, $9,
       $10::jsonb, $11::jsonb, $12, $13, $14
     )
     RETURNING *`,
    [
      item.title ?? null,
      item.capture_type || 'manual_note',
      item.status || 'new',
      item.object_type || 'other',
      item.barcode ?? null,
      item.symbology ?? null,
      item.ocr_text ?? null,
      item.notes ?? null,
      item.image_path ?? null,
      JSON.stringify(item.source_context || {}),
      JSON.stringify(item.review_decision || {}),
      scopeContext.libraryId,
      scopeContext.spaceId,
      req.user?.id || null
    ]
  );

  const created = shapeCaptureItem(result.rows[0]);
  await logActivity(req, 'capture.create', 'capture_item', created.id, {
    title: created.title,
    captureType: created.capture_type,
    status: created.status,
    barcode: created.barcode,
    spaceId: created.space_id,
    libraryId: created.library_id
  });
  return res.status(201).json({ item: created });
}));

router.post('/capture-items/upload-image', memoryUpload.single('image'), asyncHandler(async (req, res) => {
  const scopeContext = resolveScopeContext(req);
  if (!req.file) return res.status(400).json({ error: 'Image file is required.' });

  const mimeType = String(req.file.mimetype || '').toLowerCase();
  if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) {
    return res.status(400).json({ error: 'Unsupported image type. Use JPEG, PNG, WEBP, or GIF.' });
  }

  const bodyItem = valuesFromBody(req.body || {});
  const preUploadSourceContext = mergeClientCaptureContext(req.body || {}, bodyItem.source_context || {});
  const clientCaptureId = extractClientCaptureId(req.body || {}, preUploadSourceContext);
  const existing = await fetchCaptureItemByClientCaptureId(clientCaptureId, scopeContext);
  if (existing) {
    const current = shapeCaptureItem(existing);
    if (current.image_path) {
      const retryResult = await updateCaptureItemFromRetry(
        existing,
        {
          ...bodyItem,
          title: bodyItem.title || nullableString(req.body?.name) || nullableString(req.file.originalname),
          capture_type: 'photo',
          source_context: preUploadSourceContext
        },
        scopeContext,
        req,
        'capture.image.idempotent_replay'
      );
      return res.json({
        item: retryResult.item,
        upload: {
          image_path: retryResult.item.image_path,
          provider: retryResult.item.source_context?.upload_provider || current.source_context?.upload_provider || 'existing'
        },
        idempotent: true,
        idempotency: {
          replayed: true,
          client_capture_id: retryResult.item.client_capture_id,
          conflict_count: retryResult.conflicts.length,
          status: retryResult.conflicts.length ? 'needs_review' : 'matched'
        },
        replay_conflicts: retryResult.conflicts
      });
    }
  }

  const stored = await uploadBuffer(req.file.buffer, req.file.originalname, req.file.mimetype);
  const sourceContext = {
    source: 'capture_upload',
    upload_provider: stored.provider,
    original_filename: nullableString(req.file.originalname),
    mime_type: req.file.mimetype || null,
    size_bytes: req.file.size || null,
    ...mergeClientCaptureContext(req.body || {}, bodyItem.source_context || {})
  };
  const title = bodyItem.title || nullableString(req.body?.name) || nullableString(req.file.originalname) || 'Photo capture';
  if (existing) {
    const retryResult = await updateCaptureItemFromRetry(
      existing,
      {
        ...bodyItem,
        title,
        capture_type: 'photo',
        image_path: stored.url,
        source_context: sourceContext
      },
      scopeContext,
      req,
      'capture.image.idempotent_replay'
    );
    return res.json({
      item: retryResult.item,
      upload: { image_path: stored.url, provider: stored.provider },
      idempotent: true,
      idempotency: {
        replayed: true,
        client_capture_id: retryResult.item.client_capture_id,
        conflict_count: retryResult.conflicts.length,
        status: retryResult.conflicts.length ? 'needs_review' : 'matched'
      },
      replay_conflicts: retryResult.conflicts
    });
  }

  const result = await pool.query(
    `INSERT INTO capture_items (
       title, capture_type, status, object_type, barcode, symbology, ocr_text, notes, image_path,
       source_context, review_decision, library_id, space_id, created_by
     )
     VALUES (
       $1, 'photo', $2, $3, $4, $5, $6, $7, $8,
       $9::jsonb, $10::jsonb, $11, $12, $13
     )
     RETURNING *`,
    [
      title,
      bodyItem.status || 'new',
      bodyItem.object_type || 'other',
      bodyItem.barcode ?? null,
      bodyItem.symbology ?? null,
      bodyItem.ocr_text ?? null,
      bodyItem.notes ?? null,
      stored.url,
      JSON.stringify(sourceContext),
      JSON.stringify(bodyItem.review_decision || {}),
      scopeContext.libraryId,
      scopeContext.spaceId,
      req.user?.id || null
    ]
  );

  const created = shapeCaptureItem(result.rows[0]);
  await logActivity(req, 'capture.image.upload', 'capture_item', created.id, {
    title: created.title,
    captureType: created.capture_type,
    imagePath: created.image_path,
    provider: stored.provider,
    spaceId: created.space_id,
    libraryId: created.library_id
  });
  return res.status(201).json({ item: created, upload: { image_path: stored.url, provider: stored.provider } });
}));

router.post('/capture-items/:id/ocr-text', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Capture item not found.' });

  const scopeContext = resolveScopeContext(req);
  const current = await fetchCaptureItem(id, scopeContext);
  if (!current) return res.status(404).json({ error: 'Capture item not found.' });

  const ocrText = nullableString(req.body?.ocr_text ?? req.body?.text);
  if (!ocrText) return res.status(400).json({ error: 'OCR text is required.' });

  const extracted = buildCaptureOcrCandidates(ocrText);
  const shapedCurrent = shapeCaptureItem(current);
  const sourceContext = mergeReviewDecision(shapedCurrent.source_context, {
    ocr_source: nullableString(req.body?.source) || 'client',
    ocr_updated_at: new Date().toISOString()
  });
  const reviewDecision = mergeReviewDecision(shapedCurrent.review_decision, {
    ocr_candidates: extracted.candidates,
    ocr_candidate_summary: {
      isbn: extracted.isbnCandidates.length,
      upc: extracted.upcCandidates.length,
      asin: extracted.asinCandidates.length
    }
  });

  const result = await pool.query(
    `UPDATE capture_items
        SET ocr_text = $1,
            capture_type = CASE WHEN capture_type = 'manual_note' THEN 'ocr_text' ELSE capture_type END,
            source_context = $2::jsonb,
            review_decision = $3::jsonb,
            updated_at = CURRENT_TIMESTAMP
      WHERE id = $4
      RETURNING *`,
    [
      extracted.rawText || ocrText,
      JSON.stringify(sourceContext),
      JSON.stringify(reviewDecision),
      id
    ]
  );

  const updated = shapeCaptureItem(result.rows[0]);
  await logActivity(req, 'capture.ocr.extract', 'capture_item', updated.id, {
    title: updated.title,
    captureType: updated.capture_type,
    candidateCount: extracted.candidates.length,
    spaceId: updated.space_id,
    libraryId: updated.library_id
  });
  return res.json({ item: updated, candidates: extracted.candidates, parsed: extracted });
}));

router.post('/capture-items/:id/ocr-image', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Capture item not found.' });

  const scopeContext = resolveScopeContext(req);
  const current = await fetchCaptureItem(id, scopeContext);
  if (!current) return res.status(404).json({ error: 'Capture item not found.' });

  const shapedCurrent = shapeCaptureItem(current);
  if (!shapedCurrent.image_path) return res.status(400).json({ error: 'Capture needs an uploaded image before backend OCR can run.' });

  const imageBuffer = await readLocalUploadBuffer(shapedCurrent.image_path);
  if (!imageBuffer) {
    return res.status(400).json({ error: 'Backend OCR currently supports images stored by the local upload provider.' });
  }

  const config = await loadWorkspaceOcrIntegrationConfig(current.space_id || scopeContext.spaceId);
  const ocrResult = await extractTextFromImageBuffer(imageBuffer, {
    filename: shapedCurrent.source_context?.original_filename || `capture-${id}`,
    mimeType: shapedCurrent.source_context?.mime_type || 'application/octet-stream',
    config
  });
  const extracted = buildCaptureOcrCandidates(ocrResult.text || '');
  const sourceContext = mergeReviewDecision(shapedCurrent.source_context, {
    ocr_source: 'backend_image',
    ocr_image_provider: ocrResult.provider,
    ocr_image_processed_at: new Date().toISOString()
  });
  const reviewDecision = mergeReviewDecision(shapedCurrent.review_decision, {
    ocr_candidates: extracted.candidates,
    ocr_candidate_summary: {
      isbn: extracted.isbnCandidates.length,
      upc: extracted.upcCandidates.length,
      asin: extracted.asinCandidates.length
    },
    ocr_image_status: {
      provider: ocrResult.provider,
      text_length: String(ocrResult.text || '').length,
      candidate_count: extracted.candidates.length,
      processed_at: sourceContext.ocr_image_processed_at
    }
  });

  const result = await pool.query(
    `UPDATE capture_items
        SET ocr_text = $1,
            capture_type = CASE WHEN capture_type = 'manual_note' THEN 'photo' ELSE capture_type END,
            source_context = $2::jsonb,
            review_decision = $3::jsonb,
            updated_at = CURRENT_TIMESTAMP
      WHERE id = $4
      RETURNING *`,
    [
      extracted.rawText || ocrResult.text || null,
      JSON.stringify(sourceContext),
      JSON.stringify(reviewDecision),
      id
    ]
  );

  const updated = shapeCaptureItem(result.rows[0]);
  await logActivity(req, 'capture.ocr.image_extract', 'capture_item', updated.id, {
    title: updated.title,
    captureType: updated.capture_type,
    provider: ocrResult.provider,
    textLength: String(ocrResult.text || '').length,
    candidateCount: extracted.candidates.length,
    spaceId: updated.space_id,
    libraryId: updated.library_id
  });
  return res.json({
    item: updated,
    candidates: extracted.candidates,
    parsed: extracted,
    ocr: {
      provider: ocrResult.provider,
      text_length: String(ocrResult.text || '').length
    }
  });
}));

router.post('/capture-items/:id/apply-ocr-candidate', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Capture item not found.' });

  const scopeContext = resolveScopeContext(req);
  const current = await fetchCaptureItem(id, scopeContext);
  if (!current) return res.status(404).json({ error: 'Capture item not found.' });

  const shapedCurrent = shapeCaptureItem(current);
  const candidateId = nullableString(req.body?.candidate_id);
  const candidate = candidateId
    ? findStoredOcrCandidate(shapedCurrent.review_decision, candidateId)
    : jsonObject(req.body?.candidate);
  if (!candidate?.barcode) return res.status(400).json({ error: 'OCR candidate is required.' });

  const reviewDecision = mergeReviewDecision(shapedCurrent.review_decision, {
    selected_ocr_candidate: candidate,
    selected_ocr_candidate_at: new Date().toISOString()
  });
  const objectType = normalizeObjectType(candidate.media_type || candidate.mediaTypeGuess, shapedCurrent.object_type || 'other');

  const result = await pool.query(
    `UPDATE capture_items
        SET barcode = $1,
            symbology = $2,
            object_type = $3,
            review_decision = $4::jsonb,
            updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
      RETURNING *`,
    [
      nullableString(candidate.barcode || candidate.value),
      nullableString(candidate.symbology),
      objectType,
      JSON.stringify(reviewDecision),
      id
    ]
  );

  const updated = shapeCaptureItem(result.rows[0]);
  await logActivity(req, 'capture.ocr.apply_candidate', 'capture_item', updated.id, {
    title: updated.title,
    captureType: updated.capture_type,
    candidateId: candidate.id || null,
    barcode: updated.barcode,
    symbology: updated.symbology,
    spaceId: updated.space_id,
    libraryId: updated.library_id
  });
  return res.json({ item: updated, candidate });
}));

router.post('/capture-items/:id/lookup-matches', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Capture item not found.' });

  const scopeContext = resolveScopeContext(req);
  const current = await fetchCaptureItem(id, scopeContext);
  if (!current) return res.status(404).json({ error: 'Capture item not found.' });

  const shapedCurrent = shapeCaptureItem(current);
  const barcode = nullableString(req.body?.barcode) || shapedCurrent.barcode;
  if (!barcode) return res.status(400).json({ error: 'Capture needs a barcode or applied OCR candidate before match lookup.' });
  if (typeof mediaRouter.lookupScannerBarcodeCandidates !== 'function') {
    return res.status(409).json({ error: 'Barcode lookup is not available in this runtime.' });
  }

  const limit = Math.max(1, Math.min(10, Number(req.body?.limit || 6)));
  const lookup = await mediaRouter.lookupScannerBarcodeCandidates({
    barcode,
    symbology: nullableString(req.body?.symbology) || shapedCurrent.symbology || '',
    mediaType: nullableString(req.body?.media_type) || shapedCurrent.object_type || null,
    limit,
    scopeContext
  });
  const matches = sanitizeLookupMatches(lookup.matches || []);
  const lookedUpAt = new Date().toISOString();
  const reviewDecision = mergeReviewDecision(shapedCurrent.review_decision, {
    capture_lookup_matches: matches,
    capture_lookup_status: {
      barcode: lookup.barcode || barcode,
      symbology: lookup.symbology || shapedCurrent.symbology || null,
      provider: lookup.provider || null,
      provider_error: lookup.provider_error || null,
      catalog_count: lookup.catalog_count || 0,
      provider_count: lookup.provider_count || 0,
      match_count: matches.length,
      looked_up_at: lookedUpAt
    }
  });
  const sourceContext = mergeReviewDecision(shapedCurrent.source_context, {
    capture_lookup_source: 'backend',
    capture_lookup_last_at: lookedUpAt
  });

  const result = await pool.query(
    `UPDATE capture_items
        SET review_decision = $1::jsonb,
            source_context = $2::jsonb,
            updated_at = CURRENT_TIMESTAMP
      WHERE id = $3
      RETURNING *`,
    [
      JSON.stringify(reviewDecision),
      JSON.stringify(sourceContext),
      id
    ]
  );

  const updated = shapeCaptureItem(result.rows[0]);
  await logActivity(req, 'capture.lookup_matches', 'capture_item', updated.id, {
    title: updated.title,
    captureType: updated.capture_type,
    barcode: lookup.barcode || barcode,
    matchCount: matches.length,
    catalogCount: lookup.catalog_count || 0,
    providerCount: lookup.provider_count || 0,
    provider: lookup.provider || null,
    providerError: lookup.provider_error || null,
    spaceId: updated.space_id,
    libraryId: updated.library_id
  });
  return res.json({
    item: updated,
    matches,
    lookup: {
      provider: lookup.provider || null,
      barcode: lookup.barcode || barcode,
      symbology: lookup.symbology || shapedCurrent.symbology || null,
      count: matches.length,
      catalog_count: lookup.catalog_count || 0,
      provider_count: lookup.provider_count || 0,
      provider_error: lookup.provider_error || null
    }
  });
}));

async function replayAppliedBluRayCapture(req, res, current, captureMapping) {
  const scope = { spaceId: current.space_id, libraryId: current.library_id };
  const productId = captureMapping.variant?.source_item_key;
  const replay = productId ? await withAuthorizedScopeTransaction(pool, scope, req.user.id,
    (db) => readAppliedBluRayCapture(db, scope, current.id, productId)) : null;
  if (!replay) {
    return res.status(409).json({ error: 'The applied Blu-ray capture no longer has a matching Work, Edition and Owned Copy in this library. Review its links before retrying.' });
  }

  const item = shapeCaptureItem(replay.capture);
  const mediaId = item.linked_media_id;
  const valuationRefresh = { queued: false, count: 0, jobId: null, provider: null, reason: 'already_applied' };
  const ownership = {
    applied: true,
    work: { id: replay.work_id, created: false },
    edition: {
      id: replay.edition_id, created: false, provider: 'blu-ray.com', provider_item_id: productId,
      ...(replay.visible_edition_id !== replay.edition_id && { visible_edition_id: replay.visible_edition_id })
    },
    owned_copy: replay.copy_id ? { id: replay.copy_id, created: false, status: replay.ownership_status } : null,
    ...(!replay.copy_id && { reused_existing_copy: true }),
    observation: { id: replay.observation_id, created: false }
  };
  return res.json({
    ok: true,
    item,
    import: {
      ok: true, status: 'existing', action: 'matched_existing', media_id: mediaId,
      media: { id: mediaId, public_id: replay.public_id, title: replay.title, media_type: replay.media_type },
      matched_by: 'capture_receipt', match_mode: 'exact',
      barcode: item.barcode || captureMapping.import_hints?.upc || null
    },
    match: {
      ...jsonObject(item.review_decision.selected_capture_lookup_match),
      title: replay.title, media_id: mediaId, media_type: replay.media_type
    },
    mapping: {
      applied: [], skipped: ['capture_already_applied'], variant_id: replay.variant_id,
      ownership, collection_disposition: 'owned', wanted_item: null, watched_state: null
    },
    valuation_refresh: valuationRefresh
  });
}

async function queueBluRayCaptureValuation(req, scopeContext, mediaId) {
  const unavailable = { queued: false, count: 0, jobId: null, provider: null };
  if (typeof mediaRouter.queueImportedValuationRefreshForRequest !== 'function') return unavailable;
  try {
    return await mediaRouter.queueImportedValuationRefreshForRequest(req, {
      mediaIds: [mediaId], scopeContext, importSource: 'blu-ray.com_review'
    });
  } catch (error) {
    console.error('Blu-ray reviewed import valuation enqueue failed:', error.message);
    return { ...unavailable, reason: 'enqueue_failed' };
  }
}

async function recordKnownBluRayEdition(db, media, receipt, captureMapping, actorUserId, confirmedEditionId) {
  const ownership = await upsertReviewedBluRayEdition({
    db, media, mapping: captureMapping, captureItemId: receipt.id, actorUserId,
    createOwnedCopy: true, confirmAdditionalCopy: Boolean(confirmedEditionId)
  });
  const variant = (await db.query(
    "SELECT id FROM media_variants WHERE media_id=$1 AND source='blu-ray.com' AND source_item_key=$2",
    [media.id, captureMapping.variant.source_item_key]
  )).rows[0];
  return {
    applied: [ownership.owned_copy ? 'work_edition_owned_copy' : 'work_edition'],
    skipped: ownership.reused_existing_copy ? ['existing_edition_copy_preserved'] : [],
    variant_id: variant?.id || null,
    ownership,
    collection_disposition: 'owned', wanted_item: null, watched_state: null
  };
}

async function applyKnownOwnedBluRayCapture(req, res, current, captureMapping, confirmedEditionId) {
  const scope = { spaceId: current.space_id, libraryId: current.library_id };
  const productId = captureMapping.variant.source_item_key;
  const result = await withAuthorizedScopeTransaction(pool, scope, req.user.id, async (db) => {
    const known = await findReviewedBluRayEdition(db, scope, productId);
    if (!known) return confirmedEditionId ? { error: 'Review the current Blu-ray Edition before confirming an additional copy.' } : null;
    // Work operations take the movie lock before moving capture and Edition links.
    const media = (await db.query(
      'SELECT * FROM media WHERE id=$1 AND space_id=$2 AND library_id=$3 FOR UPDATE',
      [known.media_id, scope.spaceId, scope.libraryId]
    )).rows[0];
    const live = await findReviewedBluRayEdition(db, scope, productId);
    if (!media || live?.edition_id !== known.edition_id || live.media_id !== media.id) {
      return { error: 'The Blu-ray Edition moved to another Work. Refresh the review and retry.' };
    }
    if (confirmedEditionId && (confirmedEditionId !== live.visible_edition_id || live.owned_copy_count === 0)) {
      return { error: 'The Blu-ray Edition changed. Review it before confirming an additional copy.' };
    }
    const receipt = (await db.query(
      'SELECT * FROM capture_items WHERE id=$1 AND space_id=$2 AND library_id=$3 FOR UPDATE',
      [current.id, scope.spaceId, scope.libraryId]
    )).rows[0];
    const receiptMapping = buildBrowserCaptureMapping(receipt?.source_context);
    if (!receipt || receiptMapping.variant?.source_item_key !== productId || receiptMapping.collection_disposition !== 'owned') {
      return { error: 'The capture changed. Refresh the review and retry.' };
    }
    if (receipt.status === 'converted') return { replay: receipt };
    const batchReview = jsonObject(receipt.review_decision?.batch_review);
    if (req.applyingCaptureBatch && (batchReview.decision !== 'include' ||
        (batchReview.additional_copy_edition_id || undefined) !== confirmedEditionId)) {
      return { error: 'The batch decision changed. Apply the latest review to continue.' };
    }
    const mapping = live.owned_copy_count === 0
      ? await applyBrowserCaptureMapping({
        db, mediaId: media.id, scopeContext: scope, mapping: receiptMapping,
        captureItemId: receipt.id, actorUserId: req.user.id
      })
      : await recordKnownBluRayEdition(db, media, receipt, receiptMapping, req.user.id, confirmedEditionId);
    const match = { id: `bluray:${productId}`, title: media.title, media_id: media.id, media_type: 'movie' };
    const importResult = {
      ok: true, status: 'existing', action: 'matched_existing', media_id: media.id,
      matched_by: 'bluray_product_id', match_mode: 'exact',
      media: { id: media.id, public_id: media.public_id, title: media.title, media_type: 'movie' }
    };
    const valuationRefresh = { queued: false, count: 0, jobId: null, provider: null, reason: 'known_edition' };
    const importedAt = new Date().toISOString();
    const decision = mergeReviewDecision(receipt.review_decision, {
      ...(req.applyingCaptureBatch && {
        batch_review: {
          ...batchReview, selected_media_id: media.id,
          existing_edition_id: live.visible_edition_id, existing_owned_copy_count: live.owned_copy_count,
          apply_status: null, apply_error: null
        }
      }),
      selected_capture_lookup_match: match, capture_import_result: { ...importResult, imported_at: importedAt },
      capture_metadata_mapping: { ...mapping, provider: 'blu-ray.com', valuation_refresh: valuationRefresh, mapped_at: importedAt },
      capture_import_mode: 'known_bluray_edition', converted_to: 'media'
    });
    const sourceContext = mergeReviewDecision(receipt.source_context, {
      capture_import_source: 'known_bluray_edition', capture_imported_at: importedAt
    });
    const { rows: [updated] } = await db.query(
      `UPDATE capture_items SET status='converted', linked_media_id=$1, object_type='movie',
              converted_at=COALESCE(converted_at, CURRENT_TIMESTAMP), updated_at=CURRENT_TIMESTAMP,
              review_decision=$2::jsonb, source_context=$3::jsonb
        WHERE id=$4 RETURNING *`, [media.id, JSON.stringify(decision), JSON.stringify(sourceContext), receipt.id]
    );
    return { item: shapeCaptureItem(updated), import: importResult, match, mapping, valuation_refresh: valuationRefresh, firstCopy: live.owned_copy_count === 0 };
  });
  if (!result) return null;
  if (result.error) return res.status(409).json({ error: result.error });
  if (result.replay) return replayAppliedBluRayCapture(req, res, result.replay, captureMapping);
  const { firstCopy, ...response } = result;
  if (firstCopy) {
    response.valuation_refresh = await queueBluRayCaptureValuation(req, scope, result.import.media_id);
    await withAuthorizedScopeTransaction(pool, scope, req.user.id, (db) => db.query(
      `UPDATE capture_items SET review_decision = jsonb_set(review_decision, '{capture_metadata_mapping,valuation_refresh}', $1::jsonb)
        WHERE id = $2 AND space_id = $3 AND library_id = $4`,
      [JSON.stringify(response.valuation_refresh), current.id, scope.spaceId, scope.libraryId]
    ));
    response.item.review_decision.capture_metadata_mapping.valuation_refresh = response.valuation_refresh;
  }
  await logActivity(req, 'capture.import_review', 'capture_item', current.id, {
    mediaId: result.import.media_id, editionId: result.mapping.ownership.edition.id,
    ownedCopyId: result.mapping.ownership.owned_copy?.id || null
  });
  return res.json({ ok: true, ...response });
}

async function importCaptureItemForRequest(req, res, captureItemId = null) {
  const id = captureItemId === null ? Number(req.params.id) : Number(captureItemId);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Capture item not found.' });

  const scopeContext = resolveScopeContext(req);
  const current = await fetchCaptureItem(id, scopeContext);
  if (!current) return res.status(404).json({ error: 'Capture item not found.' });

  const shapedCurrent = shapeCaptureItem(current);
  const captureMapping = buildBrowserCaptureMapping(shapedCurrent.source_context);
  const priorMapping = shapedCurrent.review_decision.capture_metadata_mapping;
  const recordedOwnedBluRay = priorMapping?.provider === 'blu-ray.com' && Boolean(priorMapping.ownership?.owned_copy?.id);
  const mappedOwnedBluRay = captureMapping.provider === 'blu-ray.com' && captureMapping.collection_disposition === 'owned'
    && Boolean(captureMapping.variant?.source_item_key);
  if (current.status === 'converted' && shapedCurrent.review_decision.converted_to !== 'wishlist' && (recordedOwnedBluRay || mappedOwnedBluRay)) {
    return replayAppliedBluRayCapture(req, res, current, captureMapping);
  }
  const confirmedEditionId = req.body?.additional_copy_edition_id;
  if (confirmedEditionId !== undefined && (typeof confirmedEditionId !== 'string' ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(confirmedEditionId) || !mappedOwnedBluRay)) {
    return res.status(400).json({ error: 'Confirm the exact Blu-ray Edition to add a copy.' });
  }
  if (mappedOwnedBluRay && current.space_id && current.library_id) {
    const exact = await applyKnownOwnedBluRayCapture(req, res, current, captureMapping, confirmedEditionId);
    if (exact) return exact;
  } else if (confirmedEditionId) {
    return res.status(409).json({ error: 'Review the current Blu-ray Edition before confirming an additional copy.' });
  }
  const matchId = nullableString(req.body?.match_id);
  const storedMatch = matchId ? findStoredLookupMatch(shapedCurrent.review_decision, matchId) : null;
  const providedMatch = jsonObject(req.body?.match || req.body?.selectedMatch);
  const directReviewMatch = !storedMatch
    && providedMatch.source === 'capture_review'
    && providedMatch.match_type === 'capture_review';
  if (directReviewMatch && !shapedCurrent.title) {
    return res.status(400).json({ error: 'Capture needs a title before it can be imported.' });
  }
  const requestedMediaType = normalizeObjectType(
    req.body?.media_type || providedMatch.media_type || providedMatch.mediaTypeGuess,
    ''
  );
  if (directReviewMatch && !MEDIA_LIBRARY_OBJECT_TYPES.has(requestedMediaType)) {
    return res.status(400).json({ error: 'Choose a supported library type before importing this capture.' });
  }
  const createsOwnedCopy = !captureMapping.available || captureMapping.collection_disposition === 'owned';
  const selectedMatch = directReviewMatch
    ? {
        ...providedMatch,
        title: shapedCurrent.title,
        normalizedTitle: shapedCurrent.title,
        searchTitle: shapedCurrent.title,
        mediaTypeGuess: requestedMediaType,
        media_type: requestedMediaType,
        year: captureMapping.import_hints?.year || providedMatch.year || null,
        image: captureMapping.import_hints?.poster_path || providedMatch.image || null,
        upc: captureMapping.import_hints?.upc || shapedCurrent.barcode || providedMatch.upc || null,
        format: createsOwnedCopy ? (captureMapping.import_hints?.format || providedMatch.format || null) : null,
        owned_formats: createsOwnedCopy ? (captureMapping.import_hints?.owned_formats || providedMatch.owned_formats || null) : [],
        typeDetails: {
          ...jsonObject(providedMatch.typeDetails || providedMatch.type_details),
          ...(createsOwnedCopy ? jsonObject(captureMapping.import_hints?.type_details) : {})
        },
        typeEnrichment: {
          year: captureMapping.import_hints?.year || null,
          runtime: captureMapping.import_hints?.runtime || null,
          format: createsOwnedCopy ? (captureMapping.import_hints?.format || null) : null,
          owned_formats: createsOwnedCopy ? (captureMapping.import_hints?.owned_formats || null) : [],
          poster_path: captureMapping.import_hints?.poster_path || null,
          trailer_url: captureMapping.import_hints?.trailer_url || null,
          type_details: createsOwnedCopy ? jsonObject(captureMapping.import_hints?.type_details) : {}
        }
      }
    : (storedMatch || providedMatch);
  if (!selectedMatch?.media_id && !selectedMatch?.title) {
    return res.status(400).json({ error: 'Select a stored lookup match or provide a match with a title.' });
  }
  if (matchId && !storedMatch) {
    return res.status(404).json({ error: 'Stored lookup match not found for this capture.' });
  }
  if (typeof mediaRouter.importBarcodeMatchForRequest !== 'function') {
    return res.status(409).json({ error: 'Barcode import is not available in this runtime.' });
  }

  const barcode = nullableString(req.body?.barcode)
    || selectedMatch.barcode
    || selectedMatch.upc
    || shapedCurrent.barcode
    || '';
  const importResult = await mediaRouter.importBarcodeMatchForRequest(req, {
    scopeContext,
    selectedMatch,
    barcode,
    symbology: nullableString(req.body?.symbology) || selectedMatch.symbology || shapedCurrent.symbology || '',
    mediaType: directReviewMatch
      ? requestedMediaType
      : (nullableString(req.body?.media_type) || selectedMatch.media_type || selectedMatch.mediaTypeGuess || shapedCurrent.object_type || null),
    importSource: directReviewMatch ? 'capture_review' : 'capture_lookup',
    activityAction: directReviewMatch ? 'media.import_capture_review' : 'media.import_capture_lookup',
    existingActivityAction: directReviewMatch ? 'media.import_capture_review.existing' : 'media.import_capture_lookup.existing'
  });
  if (!importResult?.body?.ok || !importResult.body.media_id) {
    return res.status(importResult?.statusCode || 400).json(importResult?.body || { error: 'Capture match import failed.' });
  }

  const metadataMappingResult = captureMapping.available
    ? await withAuthorizedScopeTransaction(
      pool,
      { spaceId: scopeContext.spaceId, libraryId: scopeContext.libraryId || null },
      req.user.id,
      (client) => applyBrowserCaptureMapping({
        db: client,
        mediaId: importResult.body.media_id,
        scopeContext,
        mapping: captureMapping,
        captureItemId: id,
        actorUserId: req.user.id
      })
    )
    : { applied: [], skipped: [], variant_id: null, ownership: null };

  const valuationRefresh = metadataMappingResult.ownership?.owned_copy?.id
    ? await queueBluRayCaptureValuation(req, scopeContext, importResult.body.media_id)
    : { queued: false, count: 0, jobId: null, provider: null };

  const importedAt = new Date().toISOString();
  const importedObjectType = normalizeObjectType(
    importResult.body.media?.media_type
      || req.body?.media_type
      || selectedMatch.media_type
      || selectedMatch.mediaTypeGuess,
    shapedCurrent.object_type || 'other'
  );
  const reviewDecision = mergeReviewDecision(shapedCurrent.review_decision, {
    selected_capture_lookup_match: selectedMatch,
    selected_capture_lookup_match_at: importedAt,
    capture_import_result: {
      status: importResult.body.status || null,
      action: importResult.body.action || null,
      media_id: importResult.body.media_id,
      matched_by: importResult.body.matched_by || null,
      match_mode: importResult.body.match_mode || null,
      enrichment_status: importResult.body.enrichment_status || null,
      lookup_path: importResult.body.lookup_path || null,
      lookup_status: importResult.body.lookup_status || null,
      imported_at: importedAt
    },
    capture_metadata_mapping: {
      provider: captureMapping.provider || null,
      applied: metadataMappingResult.applied,
      skipped: metadataMappingResult.skipped,
      variant_id: metadataMappingResult.variant_id,
      ownership: metadataMappingResult.ownership,
      collection_disposition: metadataMappingResult.collection_disposition,
      wanted_item: metadataMappingResult.wanted_item,
      watched_state: metadataMappingResult.watched_state,
      valuation_refresh: valuationRefresh,
      mapped_at: importedAt
    },
    capture_import_mode: directReviewMatch ? 'review_title' : 'lookup_match',
    converted_to: 'media'
  });
  const sourceContext = mergeReviewDecision(shapedCurrent.source_context, {
    capture_import_source: directReviewMatch ? 'review_title' : 'lookup_match',
    capture_imported_at: importedAt
  });

  const result = await pool.query(
    `UPDATE capture_items
        SET status = 'converted',
            linked_media_id = $1,
            object_type = $2,
            converted_at = COALESCE(converted_at, CURRENT_TIMESTAMP),
            review_decision = $3::jsonb,
            source_context = $4::jsonb,
            updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
      RETURNING *`,
    [
      importResult.body.media_id,
      importedObjectType,
      JSON.stringify(reviewDecision),
      JSON.stringify(sourceContext),
      id
    ]
  );

  const updated = shapeCaptureItem(result.rows[0]);
  await logActivity(req, directReviewMatch ? 'capture.import_review' : 'capture.import_match', 'capture_item', updated.id, {
    title: updated.title,
    captureType: updated.capture_type,
    mediaId: importResult.body.media_id,
    importStatus: importResult.body.status || null,
    matchId: selectedMatch.id || null,
    barcode: importResult.body.barcode || barcode || null,
    mappingApplied: metadataMappingResult.applied,
    mappingSkipped: metadataMappingResult.skipped,
    variantId: metadataMappingResult.variant_id,
    workId: metadataMappingResult.ownership?.work?.id || null,
    editionId: metadataMappingResult.ownership?.edition?.id || null,
    ownedCopyId: metadataMappingResult.ownership?.owned_copy?.id || null,
    collectionDisposition: metadataMappingResult.collection_disposition || null,
    wantedItemId: metadataMappingResult.wanted_item?.id || null,
    watchedStateId: metadataMappingResult.watched_state?.id || null,
    valuationRefreshQueued: Boolean(valuationRefresh.queued),
    valuationRefreshJobId: valuationRefresh.jobId || null,
    valuationRefreshProvider: valuationRefresh.provider || null,
    spaceId: updated.space_id,
    libraryId: updated.library_id
  });
  return res.status(importResult.statusCode || 200).json({
    ok: true,
    item: updated,
    import: importResult.body,
    match: selectedMatch,
    mapping: metadataMappingResult,
    valuation_refresh: valuationRefresh
  });
}

router.post('/capture-items/:id/import-match', asyncHandler(async (req, res) => {
  return importCaptureItemForRequest(req, res);
}));

router.post('/capture-items/:id/resolve-replay-conflict', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Capture item not found.' });

  const action = trimString(req.body?.action || 'keep_existing').toLowerCase();
  if (!['keep_existing', 'apply_incoming'].includes(action)) {
    return res.status(400).json({ error: 'Use action keep_existing or apply_incoming.' });
  }

  const scopeContext = resolveScopeContext(req);
  const current = await fetchCaptureItem(id, scopeContext);
  if (!current) return res.status(404).json({ error: 'Capture item not found.' });

  const shapedCurrent = shapeCaptureItem(current);
  const { reviewDecision, conflict, appliedFields } = resolveReplayConflictReview(shapedCurrent.review_decision, action);
  if (!conflict) return res.status(409).json({ error: 'No replay conflict needs review for this capture.' });

  const nextValues = {
    title: shapedCurrent.title,
    capture_type: shapedCurrent.capture_type,
    object_type: shapedCurrent.object_type,
    barcode: shapedCurrent.barcode,
    symbology: shapedCurrent.symbology,
    ocr_text: shapedCurrent.ocr_text,
    image_path: shapedCurrent.image_path
  };
  appliedFields.forEach((fieldConflict) => {
    if (!fieldConflict?.field) return;
    nextValues[fieldConflict.field] = applyReplayFieldValue(
      fieldConflict.field,
      fieldConflict.incoming,
      nextValues[fieldConflict.field]
    );
  });

  const sourceContext = {
    ...shapedCurrent.source_context,
    idempotent_replay_status: 'resolved',
    idempotent_replay_resolution: action,
    idempotent_replay_resolved_at: reviewDecision.capture_replay_resolved_at
  };

  const result = await pool.query(
    `UPDATE capture_items
        SET title = $1,
            capture_type = $2,
            object_type = $3,
            barcode = $4,
            symbology = $5,
            ocr_text = $6,
            image_path = $7,
            source_context = $8::jsonb,
            review_decision = $9::jsonb,
            updated_at = CURRENT_TIMESTAMP
      WHERE id = $10
      RETURNING *`,
    [
      nextValues.title,
      nextValues.capture_type,
      nextValues.object_type,
      nextValues.barcode,
      nextValues.symbology,
      nextValues.ocr_text,
      nextValues.image_path,
      JSON.stringify(sourceContext),
      JSON.stringify(reviewDecision),
      id
    ]
  );

  const updated = shapeCaptureItem(result.rows[0]);
  await logActivity(req, 'capture.replay_conflict.resolve', 'capture_item', updated.id, {
    title: updated.title,
    captureType: updated.capture_type,
    action,
    appliedFieldCount: appliedFields.length,
    spaceId: updated.space_id,
    libraryId: updated.library_id
  });
  return res.json({
    item: updated,
    resolution: {
      action,
      applied_fields: appliedFields.map((fieldConflict) => fieldConflict.field).filter(Boolean)
    }
  });
}));

router.patch('/capture-items/:id', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Capture item not found.' });

  const scopeContext = resolveScopeContext(req);
  const current = await fetchCaptureItem(id, scopeContext);
  if (!current) return res.status(404).json({ error: 'Capture item not found.' });

  const next = valuesFromBody(req.body || {}, shapeCaptureItem(current));
  const result = await pool.query(
    `UPDATE capture_items
        SET title = $1,
            capture_type = $2,
            status = $3,
            object_type = $4,
            barcode = $5,
            symbology = $6,
            ocr_text = $7,
            notes = $8,
            image_path = $9,
            source_context = $10::jsonb,
            review_decision = $11::jsonb,
            reviewed_at = CASE WHEN $3 = 'reviewed' THEN COALESCE(reviewed_at, CURRENT_TIMESTAMP) ELSE reviewed_at END,
            discarded_at = CASE WHEN $3 = 'discarded' THEN COALESCE(discarded_at, CURRENT_TIMESTAMP) ELSE discarded_at END
      WHERE id = $12
      RETURNING *`,
    [
      next.title ?? null,
      next.capture_type,
      next.status,
      next.object_type,
      next.barcode,
      next.symbology,
      next.ocr_text,
      next.notes,
      next.image_path,
      JSON.stringify(next.source_context || {}),
      JSON.stringify(next.review_decision || {}),
      id
    ]
  );

  const updated = shapeCaptureItem(result.rows[0]);
  await logActivity(req, 'capture.update', 'capture_item', updated.id, {
    title: updated.title,
    captureType: updated.capture_type,
    status: updated.status,
    spaceId: updated.space_id,
    libraryId: updated.library_id
  });
  return res.json({ item: updated });
}));

router.post('/capture-items/:id/convert-wishlist', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Capture item not found.' });

  const scopeContext = resolveScopeContext(req);
  const capture = await fetchCaptureItem(id, scopeContext);
  if (!capture) return res.status(404).json({ error: 'Capture item not found.' });

  const shaped = shapeCaptureItem(capture);
  const title = nullableString(req.body?.title) || shaped.title || shaped.barcode || 'Captured item';
  const identifiers = {
    ...(shaped.barcode ? { barcode: shaped.barcode } : {}),
    ...(shaped.symbology ? { symbology: shaped.symbology } : {})
  };
  const sourceContext = {
    source: 'capture',
    capture_item_id: shaped.id,
    capture_type: shaped.capture_type,
    ...(shaped.source_context || {})
  };

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const wantedResult = await client.query(
      `INSERT INTO wanted_items (
         title, object_type, status, priority, notes, identifiers, source_context,
         provider, provider_key, library_id, space_id, created_by
       )
       VALUES ($1, $2, 'wanted', 'normal', $3, $4::jsonb, $5::jsonb, 'capture', $6, $7, $8, $9)
       RETURNING *`,
      [
        title,
        shaped.object_type || 'other',
        [shaped.notes, shaped.ocr_text ? `OCR: ${shaped.ocr_text}` : null].filter(Boolean).join('\n') || null,
        JSON.stringify(identifiers),
        JSON.stringify(sourceContext),
        `capture:${shaped.id}`,
        shaped.library_id,
        shaped.space_id,
        req.user?.id || null
      ]
    );
    const captureResult = await client.query(
      `UPDATE capture_items
          SET status = 'converted',
              wanted_item_id = $1,
              converted_at = COALESCE(converted_at, CURRENT_TIMESTAMP),
              review_decision = jsonb_set(COALESCE(review_decision, '{}'::jsonb), '{converted_to}', to_jsonb('wishlist'::text), true)
        WHERE id = $2
        RETURNING *`,
      [wantedResult.rows[0].id, shaped.id]
    );
    await client.query('COMMIT');

    const item = shapeCaptureItem(captureResult.rows[0]);
    await logActivity(req, 'capture.convert_wishlist', 'capture_item', item.id, {
      title,
      captureType: item.capture_type,
      wantedItemId: wantedResult.rows[0].id,
      spaceId: item.space_id,
      libraryId: item.library_id
    });
    return res.status(201).json({ ok: true, item, wanted_item: wantedResult.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

router.delete('/capture-items/:id', asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Capture item not found.' });

  const scopeContext = resolveScopeContext(req);
  const deleted = await withAuthorizedScopeTransaction(
    pool,
    { spaceId: scopeContext.spaceId, libraryId: scopeContext.libraryId || null },
    req.user.id,
    async (client) => {
      const params = [];
      const where = buildScopedWhere(params, scopeContext, id);
      const result = await client.query(
        `DELETE FROM capture_items ${where} RETURNING id, title, capture_type, space_id, library_id`,
        params
      );
      return result.rows[0] || null;
    }
  );
  if (!deleted) return res.status(404).json({ error: 'Capture item not found.' });

  await logActivity(req, 'capture.delete', 'capture_item', deleted.id, {
    title: deleted.title,
    captureType: deleted.capture_type,
    spaceId: deleted.space_id,
    libraryId: deleted.library_id
  });
  return res.json({ ok: true, id: deleted.id });
}));

router.importCaptureItemForRequest = importCaptureItemForRequest;
router.shapeCaptureItem = shapeCaptureItem;

module.exports = router;
