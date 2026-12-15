'use strict';

const express = require('express');
const pool = require('../db/pool');
const { asyncHandler } = require('../middleware/errors');
const { authenticateToken } = require('../middleware/auth');
const { enforceScopeAccess } = require('../middleware/scopeAccess');
const { createRequireWorkspaceContentManageForMutation } = require('../middleware/workspacePermission');
const { resolveScopeContext } = require('../db/scopeContext');
const { withAuthorizedScopeTransaction } = require('../db/scopeBroker');
const { logActivity } = require('../services/audit');
const { optionalNonNegativeInt, deriveCaptureBatchReviewStatus } = require('../services/captureBatchProgress');
const captureItemsRouter = require('./captureItems');
const { collectionStatusPolicy } = require('../services/bluRayCollectionStatus');
const { findReviewedBluRayEditions } = require('../services/workEditionOwnedCopy');

const router = express.Router();
const requireWorkspaceContentManageForMutation = createRequireWorkspaceContentManageForMutation({ pool });
const BATCH_STATUSES = new Set(['collecting', 'paused', 'ready']);
const PROVIDER = 'blu-ray.com';

router.use('/capture-batches', authenticateToken);
router.use('/capture-batches', enforceScopeAccess({ allowedHintRoles: ['admin'] }));
router.use('/capture-batches', requireWorkspaceContentManageForMutation);

function clean(value, max = 500) {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return text ? text.slice(0, max) : null;
}

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function positiveInt(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ''));
}

function isEnrichedItem(value) {
  return clean(value?.enrichment_status, 40) === 'enriched';
}

function isEnrichedSourceContext(value) {
  return clean(object(value).enrichment_status, 40) === 'enriched';
}

function boundedEvidence(value, depth = 0) {
  if (depth > 3) return null;
  if (typeof value === 'string') return clean(value, 4000);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (Array.isArray(value))
    return value
      .slice(0, 20)
      .map((entry) => boundedEvidence(entry, depth + 1))
      .filter((entry) => entry !== null);
  if (!value || typeof value !== 'object') return null;
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, 30)
      .map(([key, entry]) => [clean(key, 80), boundedEvidence(entry, depth + 1)])
      .filter(([key, entry]) => key && entry !== null)
  );
}

function itemIdentifiers(item, productId) {
  const supplied = object(item.identifiers);
  const identifiers = { bluray_product_id: productId };
  for (const key of [
    'bluray_content_id',
    'bluray_category_id',
    'bluray_global_parent_id',
    'bluray_global_product_id',
    'imdb_id',
    'asin',
    'upc',
    'ean'
  ]) {
    const value = clean(supplied[key], 255);
    if (value) identifiers[key] = value;
  }
  return identifiers;
}

function shapeBatch(row) {
  const enrichedItemCount = optionalNonNegativeInt(row.enriched_item_count) || 0;
  const enrichmentFailedItemCount = optionalNonNegativeInt(row.enrichment_failed_item_count) || 0;
  return {
    id: row.id,
    client_batch_id: row.client_batch_id,
    source_provider: row.source_provider,
    source_collection_key: row.source_collection_key,
    source_url: row.source_url,
    status: row.status,
    review_status: deriveCaptureBatchReviewStatus(row.status, enrichmentFailedItemCount),
    current_page: row.current_page,
    total_pages: row.total_pages,
    expected_item_count: row.expected_item_count,
    received_item_count: row.received_item_count,
    applied_item_count: row.applied_item_count,
    failed_item_count: row.failed_item_count,
    enriched_item_count: enrichedItemCount,
    enrichment_failed_item_count: enrichmentFailedItemCount,
    pause_reason: row.pause_reason,
    pause_detail: row.pause_detail,
    library_id: row.library_id,
    space_id: row.space_id,
    started_at: row.started_at,
    completed_at: row.completed_at,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

function shapeItem(row, match) {
  const decision = object(row.review_decision);
  const batchReview = object(decision.batch_review);
  const current = match || batchReview;
  const selection = reviewedTarget(batchReview, current);
  return {
    id: row.id,
    item_key: row.capture_batch_item_key,
    position: row.capture_batch_position,
    title: row.title,
    source_status: row.capture_batch_source_status,
    source_context: object(row.source_context),
    status: row.status,
    linked_media_id: row.linked_media_id,
    classification: current.classification || 'needs_review',
    decision: batchReview.decision || 'pending',
    selected_media_id: selection.valid ? selection.mediaId : current.selected_media_id ?? null,
    existing_edition_id: current.existing_edition_id ?? null,
    existing_edition_label: current.existing_edition_label ?? null,
    existing_owned_copy_count: current.existing_owned_copy_count ?? 0,
    additional_copy_edition_id: batchReview.additional_copy_edition_id || null,
    match_changed: Boolean(match && batchReview.decision === 'include' && !selection.valid),
    candidates: Array.isArray(current.candidates) ? current.candidates : [],
    reason: current.reason || null,
    apply_status: batchReview.apply_status || null,
    apply_error: batchReview.apply_error || null,
    disposition: current.disposition || collectionStatusPolicy(row.capture_batch_source_status).disposition,
    planned_outcome: current.planned_outcome || collectionStatusPolicy(row.capture_batch_source_status).outcome,
    updated_at: row.updated_at
  };
}

async function scopedQuery(req, scope, text, values) {
  return withAuthorizedScopeTransaction(pool, { spaceId: scope.spaceId, libraryId: scope.libraryId }, req.user.id, (client) =>
    client.query(text, values)
  );
}

async function findBatch(req, id, scope) {
  const result = await scopedQuery(
    req,
    scope,
    `SELECT * FROM capture_batches WHERE id = $1 AND space_id = $2 AND library_id = $3 LIMIT 1`,
    [id, scope.spaceId, scope.libraryId]
  );
  return result.rows[0] || null;
}

function classifyItem(item, edition, candidates = []) {
  const productId = clean(item.product_id ?? item.bluray_product_id, 255);
  const title = clean(item.title, 500);
  const policy = collectionStatusPolicy(item.status);
  const policyFields = { disposition: policy.disposition, planned_outcome: policy.outcome };
  if (policy.automaticSkip) {
    return { ...policyFields, classification: 'excluded_source_state', decision: 'skip', reason: policy.outcome };
  }
  if (policy.reviewOnly) {
    return { ...policyFields, classification: 'needs_status_mapping', decision: 'pending', reason: policy.outcome };
  }
  if (!isEnrichedItem(item)) {
    return {
      ...policyFields,
      classification: 'needs_review',
      decision: 'skip',
      reason: 'Edition detail enrichment must complete before this row can be reviewed for import.'
    };
  }
  if (!productId) {
    return { ...policyFields, classification: 'missing_identity', decision: 'pending', reason: 'The provider product ID is missing.' };
  }

  if (edition) {
    return {
      classification: 'exact_edition',
      ...policyFields,
      decision: 'pending',
      selected_media_id: edition.media_id,
      existing_edition_id: edition.visible_edition_id,
      existing_edition_label: edition.edition_label,
      existing_owned_copy_count: edition.owned_copy_count,
      candidates: [{ media_id: edition.media_id, title: edition.title, year: edition.year }],
      planned_outcome: policy.disposition === 'owned' && edition.owned_copy_count > 0
        ? 'Keep the existing copies and record the source details.'
        : policy.outcome,
      reason: 'Matched the Blu-ray.com product ID to an existing Edition.'
    };
  }

  if (!title) return { ...policyFields, classification: 'missing_identity', decision: 'pending', reason: 'The collection row has no title.' };
  if (candidates.length === 1) {
    return {
      classification: 'existing_work',
      ...policyFields,
      decision: 'pending',
      selected_media_id: candidates[0].media_id,
      candidates: candidates,
      reason: 'One existing movie matches this title and year; confirm Include after reviewing its evidence.'
    };
  }
  if (candidates.length > 1) {
    return {
      classification: 'needs_choice',
      ...policyFields,
      decision: 'pending',
      candidates: candidates,
      reason: 'More than one existing movie matches.'
    };
  }
  return {
    classification: 'new_work',
    ...policyFields,
    decision: 'pending',
    candidates: [],
    reason: 'No existing movie matches; review will create it only after you confirm Include.'
  };
}

function capturedMatchInput(row) {
  const source = object(row.source_context);
  return {
    title: row.title,
    status: row.capture_batch_source_status,
    enrichment_status: source.enrichment_status,
    product_id: source.identifiers?.bluray_product_id,
    year: Object.hasOwn(source, 'match_year') ? source.match_year : source.page_metadata?.release_details?.year
  };
}

async function loadBatchMatches(req, scope, inputs) {
  const keys = inputs.flatMap((item, index) => {
    const productId = clean(item.product_id ?? item.bluray_product_id, 255);
    const year = positiveInt(item.year);
    return productId && isEnrichedItem(item) && collectionStatusPolicy(item.status).importable
      ? [{ index, product_id: productId, title: clean(item.title, 500), year: year <= 2147483647 ? year : null }]
      : [];
  });
  if (!keys.length) return inputs.map((item) => classifyItem(item));
  return withAuthorizedScopeTransaction(pool, scope, req.user.id, async (db) => {
    const editions = await findReviewedBluRayEditions(db, scope, [...new Set(keys.map((key) => key.product_id))]);
    const byProduct = new Map(editions.map((edition) => [edition.source_item_id, edition]));
    const search = keys.filter(({ product_id, title }) => title && !byProduct.has(product_id));
    const candidates = new Map();
    if (search.length) {
      const { rows } = await db.query(
        `SELECT input.index, movie.*
           FROM jsonb_to_recordset($3::jsonb) AS input(index int, title text, year int)
           CROSS JOIN LATERAL (
             SELECT m.id AS media_id, m.title, m.year, m.owned_formats
               FROM media m
              WHERE m.space_id=$1 AND m.library_id=$2 AND m.media_type='movie'
                AND lower(regexp_replace(btrim(m.title), '[[:space:]]+', ' ', 'g')) = lower(input.title)
                AND (input.year IS NULL OR m.year = input.year)
              ORDER BY m.updated_at DESC, m.id DESC LIMIT 5
           ) movie`,
        [scope.spaceId, scope.libraryId, JSON.stringify(search)]
      );
      for (const { index, ...movie } of rows) {
        const group = candidates.get(index) || [];
        group.push(movie);
        candidates.set(index, group);
      }
    }
    return inputs.map((item, index) => classifyItem(item,
      byProduct.get(clean(item.product_id ?? item.bluray_product_id, 255)), candidates.get(index)));
  });
}

function reviewedTarget(saved, current) {
  const selected = saved.selected_media_id;
  switch (current.classification) {
    case 'exact_edition':
      // Exact matches follow the provider product when its Work or visible Edition changes.
      return { valid: saved.classification === 'exact_edition', mediaId: current.selected_media_id };
    case 'existing_work':
    case 'needs_choice':
      return { valid: !['new_work', 'exact_edition'].includes(saved.classification)
        && Boolean(current.candidates?.some(({ media_id }) => media_id === selected)), mediaId: selected ?? null };
    case 'new_work':
      return { valid: saved.classification === 'new_work', mediaId: null };
    default:
      return { valid: false, mediaId: null };
  }
}

function sourceContextForItem(batch, item, productId) {
  const url = clean(item.url, 2000);
  const metadata = object(item.page_metadata);
  const mediaFormat = clean(metadata.media_format ?? item.format ?? item.media_format, 100);
  const year = positiveInt(item.year);
  const releaseDetails = object(metadata.release_details);
  const enrichmentStatus = ['enriched', 'failed', 'list_only'].includes(clean(item.enrichment_status, 40))
    ? clean(item.enrichment_status, 40)
    : 'list_only';
  const ownershipBasis = ['row_status', 'collection_page'].includes(clean(item.ownership_basis, 40))
    ? clean(item.ownership_basis, 40)
    : null;
  return {
    source: 'browser_extension',
    client_source: 'browser-extension',
    contract: 'collectz.bluray_collection_item.v1',
    extension_version: clean(item.extension_version, 40),
    adapter: 'bluray',
    url,
    canonical_url: url,
    page_title: clean(item.title, 500),
    detected_object_type: 'movie',
    identifiers: itemIdentifiers(item, productId),
    enrichment_status: enrichmentStatus,
    enrichment_error: clean(item.enrichment_error, 80),
    ownership_basis: ownershipBasis,
    page_metadata: {
      source_site: PROVIDER,
      bluray_product_id: productId,
      release_title: clean(metadata.release_title ?? item.release_title ?? item.title, 500),
      media_format: mediaFormat,
      edition: clean(metadata.edition, 500),
      country: clean(metadata.country, 120),
      collection_status: clean(item.status, 40),
      collection_page: positiveInt(item.page),
      ownership_basis: ownershipBasis,
      enrichment_status: enrichmentStatus,
      release_details: {
        studio: clean(releaseDetails.studio, 500),
        year: clean(releaseDetails.year, 20) || (year ? String(year) : null),
        runtime: clean(releaseDetails.runtime, 100),
        rating: clean(releaseDetails.rating, 100),
        release_date: clean(releaseDetails.release_date, 100)
      },
      specs: boundedEvidence(metadata.specs),
      ratings: boundedEvidence(metadata.ratings),
      pricing: boundedEvidence(metadata.pricing),
      cover_image_url: clean(metadata.cover_image_url, 2000),
      buy_url: clean(metadata.buy_url, 2000),
      imdb_url: clean(metadata.imdb_url, 2000),
      rotten_tomatoes_url: clean(metadata.rotten_tomatoes_url, 2000),
      trailer_url: clean(metadata.trailer_url, 2000)
    },
    match_year: year,
    captured_at: clean(item.captured_at, 50) || new Date().toISOString(),
    collection_batch_id: batch.id
  };
}

router.post(
  '/capture-batches',
  asyncHandler(async (req, res) => {
    const scope = resolveScopeContext(req);
    const clientBatchId = clean(req.body?.client_batch_id, 255);
    if (!clientBatchId) return res.status(400).json({ error: 'client_batch_id is required.' });
    const sourceUrl = clean(req.body?.source_url, 2000);
    const result = await scopedQuery(
      req,
      scope,
      `INSERT INTO capture_batches
       (space_id, library_id, client_batch_id, source_provider, source_collection_key, source_url, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (space_id, library_id, client_batch_id) DO UPDATE SET
       source_url = COALESCE(EXCLUDED.source_url, capture_batches.source_url), updated_at = CURRENT_TIMESTAMP
     RETURNING *, (xmax = 0) AS inserted`,
      [scope.spaceId, scope.libraryId, clientBatchId, PROVIDER, clean(req.body?.source_collection_key, 255), sourceUrl, req.user.id]
    );
    const batch = shapeBatch(result.rows[0]);
    await logActivity(req, 'capture_batch.create', 'capture_batch', null, {
      batchId: batch.id,
      spaceId: scope.spaceId,
      libraryId: scope.libraryId
    });
    return res.status(result.rows[0].inserted ? 201 : 200).json({ batch });
  })
);

router.get(
  '/capture-batches',
  asyncHandler(async (req, res) => {
    const scope = resolveScopeContext(req);
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const page = Math.min(10000, Math.max(1, Number.parseInt(req.query.page, 10) || 1));
    const query = clean(req.query.q, 120) || '';
    const includeCompleted = String(req.query.status || 'active') === 'all';
    const result = await scopedQuery(
      req,
      scope,
      `SELECT b.*, COALESCE(e.enriched_item_count, 0)::int AS enriched_item_count,
              COALESCE(e.enrichment_failed_item_count, 0)::int AS enrichment_failed_item_count
         FROM capture_batches b
         LEFT JOIN LATERAL (
           SELECT COUNT(*) FILTER (WHERE ci.source_context->>'enrichment_status' = 'enriched') AS enriched_item_count,
                  COUNT(*) FILTER (WHERE ci.source_context->>'enrichment_status' = 'failed') AS enrichment_failed_item_count
             FROM capture_items ci
            WHERE ci.capture_batch_id = b.id
              AND ci.space_id = b.space_id
              AND ci.library_id = b.library_id
         ) e ON true
        WHERE b.space_id = $1 AND b.library_id = $2
          AND ($3::boolean OR b.status NOT IN ('completed', 'discarded'))
          AND ($6 = '' OR strpos(lower(COALESCE(b.source_collection_key, '')), lower($6)) > 0
            OR strpos(lower(b.source_provider), lower($6)) > 0 OR b.id::text = $6)
        ORDER BY b.updated_at DESC, b.id DESC LIMIT $4 OFFSET $5`,
      [scope.spaceId, scope.libraryId, includeCompleted, limit + 1, (page - 1) * limit, query]
    );
    return res.json({
      batches: result.rows.slice(0, limit).map(shapeBatch),
      pagination: { page, hasMore: result.rows.length > limit }
    });
  })
);

router.get(
  '/capture-batches/:id',
  asyncHandler(async (req, res) => {
    const scope = resolveScopeContext(req);
    if (!isUuid(req.params.id)) return res.status(404).json({ error: 'Capture batch not found.' });
    const batch = await findBatch(req, req.params.id, scope);
    if (!batch) return res.status(404).json({ error: 'Capture batch not found.' });
    const items = await scopedQuery(
      req,
      scope,
      `SELECT * FROM capture_items
      WHERE capture_batch_id = $1 AND space_id = $2 AND library_id = $3
      ORDER BY capture_batch_position, id`,
      [batch.id, scope.spaceId, scope.libraryId]
    );
    const pending = items.rows.filter((row) => row.status !== 'converted');
    const matches = await loadBatchMatches(req, scope, pending.map(capturedMatchInput));
    const matchById = new Map(pending.map(({ id }, index) => [id, matches[index]]));
    const shaped = items.rows.map((row) => shapeItem(row, matchById.get(row.id)));
    const enrichedItemCount = shaped.filter((item) => item.source_context.enrichment_status === 'enriched').length;
    const enrichmentFailedItemCount = shaped.filter((item) => item.source_context.enrichment_status === 'failed').length;
    const counts = shaped.reduce((result, item) => {
      result[item.decision] = (result[item.decision] || 0) + 1;
      result[item.classification] = (result[item.classification] || 0) + 1;
      return result;
    }, {});
    return res.json({
      batch: shapeBatch({
        ...batch,
        enriched_item_count: enrichedItemCount,
        enrichment_failed_item_count: enrichmentFailedItemCount
      }),
      items: shaped,
      review_counts: counts
    });
  })
);

router.post(
  '/capture-batches/:id/items',
  asyncHandler(async (req, res) => {
    const scope = resolveScopeContext(req);
    if (!isUuid(req.params.id)) return res.status(404).json({ error: 'Capture batch not found.' });
    const batch = await findBatch(req, req.params.id, scope);
    if (!batch) return res.status(404).json({ error: 'Capture batch not found.' });
    if (!['collecting', 'paused', 'ready'].includes(batch.status))
      return res.status(409).json({ error: 'This batch no longer accepts collection pages.' });
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    if (!items.length || items.length > 50) return res.status(400).json({ error: 'Submit between 1 and 50 collection items.' });

    const classifications = await loadBatchMatches(req, scope, items.map(object));
    const saved = [];
    for (let index = 0; index < items.length; index += 1) {
      const item = object(items[index]);
      const productId = clean(item.product_id ?? item.bluray_product_id, 255);
      const itemKey = clean(item.item_key ?? productId, 255);
      if (!itemKey) return res.status(400).json({ error: `Item ${index + 1} needs item_key or product_id.` });
      const classification = classifications[index];
      classification.decision_source = 'automatic';
      const sourceContext = sourceContextForItem(batch, item, productId);
      sourceContext.client_capture_id = `bluray-batch:${batch.id}:${itemKey}`;
      const reviewDecision = { batch_review: classification };
      const pageNumber = positiveInt(item.page) || positiveInt(req.body?.page) || 1;
      const position = (pageNumber - 1) * 50 + (positiveInt(item.position) || index + 1);
      const result = await scopedQuery(
        req,
        scope,
        `INSERT INTO capture_items
         (title, capture_type, status, object_type, notes, source_context, review_decision,
          library_id, space_id, created_by, capture_batch_id, capture_batch_item_key,
          capture_batch_position, capture_batch_source_status)
       VALUES ($1, 'manual_note', 'new', 'movie', $2, $3::jsonb, $4::jsonb,
               $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (capture_batch_id, capture_batch_item_key) WHERE capture_batch_id IS NOT NULL DO UPDATE SET
         title = COALESCE(EXCLUDED.title, capture_items.title),
         source_context = EXCLUDED.source_context,
         capture_batch_position = EXCLUDED.capture_batch_position,
         capture_batch_source_status = EXCLUDED.capture_batch_source_status,
         review_decision = CASE
           WHEN capture_items.status = 'converted'
             OR capture_items.review_decision->'batch_review'->>'decision_source' = 'reviewer'
             THEN capture_items.review_decision
           ELSE EXCLUDED.review_decision
         END,
         updated_at = CURRENT_TIMESTAMP
       RETURNING *`,
        [
          clean(item.title, 500),
          'Authenticated Blu-ray collection capture',
          JSON.stringify(sourceContext),
          JSON.stringify(reviewDecision),
          scope.libraryId,
          scope.spaceId,
          req.user.id,
          batch.id,
          itemKey,
          position,
          clean(item.status, 40)
        ]
      );
      saved.push(shapeItem(result.rows[0]));
    }
    const currentPage = positiveInt(req.body?.page) || batch.current_page;
    const totalPages = positiveInt(req.body?.total_pages);
    const expectedCount = optionalNonNegativeInt(req.body?.expected_item_count);
    const updated = await scopedQuery(
      req,
      scope,
      `UPDATE capture_batches SET
       current_page = GREATEST(current_page, $2),
       total_pages = COALESCE($3, total_pages),
       expected_item_count = COALESCE($4, expected_item_count),
       received_item_count = (SELECT COUNT(*) FROM capture_items WHERE capture_batch_id = $1),
       updated_at = CURRENT_TIMESTAMP
     WHERE id = $1 RETURNING *`,
      [batch.id, currentPage || 0, totalPages, expectedCount]
    );
    return res.status(201).json({ batch: shapeBatch(updated.rows[0]), items: saved });
  })
);

router.patch(
  '/capture-batches/:id/progress',
  asyncHandler(async (req, res) => {
    const scope = resolveScopeContext(req);
    if (!isUuid(req.params.id)) return res.status(404).json({ error: 'Capture batch not found.' });
    const status = clean(req.body?.status, 32);
    if (!BATCH_STATUSES.has(status)) return res.status(400).json({ error: 'Progress status must be collecting, paused, or ready.' });
    const result = await scopedQuery(
      req,
      scope,
      `UPDATE capture_batches SET status = $1,
       current_page = COALESCE($2, current_page), total_pages = COALESCE($3, total_pages),
       expected_item_count = COALESCE($4, expected_item_count), pause_reason = $5, pause_detail = $6,
       updated_at = CURRENT_TIMESTAMP
     WHERE id = $7 AND space_id = $8 AND library_id = $9
     RETURNING *`,
      [
        status,
        optionalNonNegativeInt(req.body?.current_page),
        positiveInt(req.body?.total_pages),
        optionalNonNegativeInt(req.body?.expected_item_count),
        status === 'paused' ? clean(req.body?.pause_reason, 80) : null,
        status === 'paused' ? clean(req.body?.pause_detail, 500) : null,
        req.params.id,
        scope.spaceId,
        scope.libraryId
      ]
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Capture batch not found.' });
    return res.json({ batch: shapeBatch(result.rows[0]) });
  })
);

router.patch(
  '/capture-batches/:id/items/:itemId',
  asyncHandler(async (req, res) => {
    const scope = resolveScopeContext(req);
    const itemId = positiveInt(req.params.itemId);
    if (!isUuid(req.params.id) || !itemId) return res.status(404).json({ error: 'Batch review item not found.' });
    const decision = clean(req.body?.decision, 20);
    if (!['include', 'skip'].includes(decision)) return res.status(400).json({ error: 'Decision must be include or skip.' });
    const current = await scopedQuery(
      req,
      scope,
      `SELECT * FROM capture_items WHERE id = $1 AND capture_batch_id = $2 AND space_id = $3 AND library_id = $4`,
      [itemId, req.params.id, scope.spaceId, scope.libraryId]
    );
    if (!current.rowCount) return res.status(404).json({ error: 'Batch review item not found.' });
    const statusPolicy = collectionStatusPolicy(current.rows[0].capture_batch_source_status);
    if (decision === 'include' && !statusPolicy.importable) {
      return res.status(409).json({ error: 'This collection status needs an explicit mapping before it can be included.' });
    }
    if (decision === 'include' && !isEnrichedSourceContext(current.rows[0].source_context)) {
      return res.status(409).json({ error: 'Edition detail enrichment must complete before this row can be included.' });
    }
    const row = current.rows[0];
    if (row.status === 'converted') return res.status(409).json({ error: 'This Edition has already been applied.' });
    const [match] = await loadBatchMatches(req, scope, [capturedMatchInput(row)]);
    const additionalCopyEditionId = req.body?.additional_copy_edition_id;
    if (additionalCopyEditionId !== undefined) {
      if (typeof additionalCopyEditionId !== 'string' || !isUuid(additionalCopyEditionId) ||
          decision !== 'include' || statusPolicy.disposition !== 'owned') {
        return res.status(400).json({ error: 'Confirm the exact Blu-ray Edition to add a copy.' });
      }
      if (match.existing_edition_id !== additionalCopyEditionId || !match.existing_owned_copy_count) {
        return res.status(409).json({ error: 'The Blu-ray Edition changed. Refresh the review before confirming an additional copy.' });
      }
    }
    const review = object(row.review_decision);
    const previous = object(review.batch_review);
    const requestedMediaId = positiveInt(req.body?.selected_media_id);
    const selection = reviewedTarget(previous, match);
    const selectedMediaId = requestedMediaId ?? (selection.valid ? selection.mediaId : match.selected_media_id) ?? null;
    if (decision === 'include' && !['exact_edition', 'existing_work', 'needs_choice', 'new_work'].includes(match.classification)) {
      return res.status(409).json({ error: 'Resolve the Edition evidence before including this item.' });
    }
    if (decision === 'include' && (
      (match.classification === 'needs_choice' && !selectedMediaId) ||
      (selectedMediaId && !match.candidates?.some(({ media_id }) => media_id === selectedMediaId))
    )) {
      return res.status(409).json({ error: 'Choose a current movie match for this Edition.' });
    }
    const batchReview = {
      ...match,
      decision,
      selected_media_id: selectedMediaId,
      decision_source: 'reviewer',
      apply_status: null,
      apply_error: null,
      additional_copy_edition_id: additionalCopyEditionId ?? null
    };
    const result = await scopedQuery(
      req,
      scope,
      `UPDATE capture_items SET review_decision = $1::jsonb, updated_at = CURRENT_TIMESTAMP WHERE id = $2 AND status <> 'converted' RETURNING *`,
      [JSON.stringify({ ...review, batch_review: batchReview }), itemId]
    );
    if (!result.rowCount) return res.status(409).json({ error: 'This Edition has already been applied.' });
    return res.json({ item: shapeItem(result.rows[0]) });
  })
);

function responseRecorder() {
  const record = { statusCode: 200, body: null };
  return {
    record,
    status(code) {
      record.statusCode = code;
      return this;
    },
    json(body) {
      record.body = body;
      return body;
    }
  };
}

router.post(
  '/capture-batches/:id/apply',
  asyncHandler(async (req, res) => {
    const scope = resolveScopeContext(req);
    if (!isUuid(req.params.id)) return res.status(404).json({ error: 'Capture batch not found.' });
    const batch = await findBatch(req, req.params.id, scope);
    if (!batch) return res.status(404).json({ error: 'Capture batch not found.' });
    if (!['ready', 'completed_with_errors'].includes(batch.status))
      return res.status(409).json({ error: 'Wait for collection traversal to finish before applying included editions.' });
    const pending = await scopedQuery(
      req,
      scope,
      `SELECT * FROM capture_items
      WHERE capture_batch_id = $1 AND space_id = $2 AND library_id = $3 AND status <> 'converted'
        AND review_decision->'batch_review'->>'decision' = 'include'
      ORDER BY capture_batch_position, id`,
      [batch.id, scope.spaceId, scope.libraryId]
    );
    if (!pending.rowCount)
      return res
        .status(409)
        .json({ error: 'No reviewed editions are included. Review edition evidence and choose Include before applying.' });
    const currentMatches = await loadBatchMatches(req, scope, pending.rows.map(capturedMatchInput));
    await scopedQuery(req, scope, `UPDATE capture_batches SET status = 'applying', updated_at = CURRENT_TIMESTAMP WHERE id = $1`, [
      batch.id
    ]);
    const results = [];
    for (const [index, row] of pending.rows.entries()) {
      const batchReview = object(object(row.review_decision).batch_review);
      const sourceContext = object(row.source_context);
      const mappingProductId = clean(object(sourceContext.identifiers).bluray_product_id, 255);
      const selection = reviewedTarget(batchReview, currentMatches[index]);
      const selectedMediaId = selection.mediaId;
      const match = selectedMediaId
        ? {
            id: `batch-media-${selectedMediaId}`,
            source: 'capture_review',
            match_type: 'capture_review',
            media_id: selectedMediaId,
            title: row.title,
            media_type: 'movie'
          }
        : { id: `batch-new-${row.id}`, source: 'capture_review', match_type: 'capture_review', title: row.title, media_type: 'movie' };
      const recorder = responseRecorder();
      const batchReq = Object.create(req);
      batchReq.params = { id: String(row.id) };
      batchReq.applyingCaptureBatch = true;
      batchReq.body = { match, media_type: 'movie', additional_copy_edition_id: batchReview.additional_copy_edition_id || undefined };
      try {
        if (!selection.valid) {
          throw new Error('The library match changed. Review this Edition and choose Include again.');
        }
        await captureItemsRouter.importCaptureItemForRequest(batchReq, recorder, row.id);
        if (recorder.record.statusCode >= 400 || !recorder.record.body?.ok)
          throw new Error(recorder.record.body?.error || 'Import failed.');
        results.push({ item_id: row.id, ok: true, media_id: recorder.record.body.import?.media_id || null, product_id: mappingProductId });
      } catch (error) {
        const review = object(row.review_decision);
        review.batch_review = { ...batchReview, apply_status: 'failed', apply_error: clean(error.message, 500) };
        await scopedQuery(
          req,
          scope,
          `UPDATE capture_items SET review_decision = $1::jsonb, updated_at = CURRENT_TIMESTAMP WHERE id = $2 AND status <> 'converted'`,
          [JSON.stringify(review), row.id]
        );
        results.push({ item_id: row.id, ok: false, error: clean(error.message, 500), product_id: mappingProductId });
      }
    }
    const outcomeCounts = await scopedQuery(
      req,
      scope,
      `SELECT COUNT(*) FILTER (WHERE status = 'converted')::int AS applied_count,
              COUNT(*) FILTER (
                WHERE status <> 'converted'
                  AND review_decision->'batch_review'->>'decision' IS DISTINCT FROM 'skip'
              )::int AS remaining_review_count,
              COUNT(*) FILTER (WHERE source_context->>'enrichment_status' = 'failed')::int AS enrichment_failed_count
         FROM capture_items
        WHERE capture_batch_id = $1`,
      [batch.id]
    );
    const failedCount = results.filter((entry) => !entry.ok).length;
    const counts = outcomeCounts.rows[0];
    const finalStatus = failedCount
      ? 'completed_with_errors'
      : counts.remaining_review_count > 0 || counts.enrichment_failed_count > 0
        ? 'ready'
        : 'completed';
    const updated = await scopedQuery(
      req,
      scope,
      `UPDATE capture_batches SET status = $2::varchar, applied_item_count = $3, failed_item_count = $4,
       completed_at = CASE WHEN $2::text IN ('completed', 'completed_with_errors') THEN CURRENT_TIMESTAMP ELSE NULL END,
       updated_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING *`,
      [batch.id, finalStatus, counts.applied_count, failedCount]
    );
    await logActivity(req, 'capture_batch.apply', 'capture_batch', null, {
      batchId: batch.id,
      applied: counts.applied_count,
      failed: failedCount,
      remainingReview: counts.remaining_review_count,
      enrichmentFailed: counts.enrichment_failed_count,
      spaceId: scope.spaceId,
      libraryId: scope.libraryId
    });
    return res.status(failedCount ? 207 : 200).json({ ok: failedCount === 0, batch: shapeBatch(updated.rows[0]), results });
  })
);

module.exports = router;
