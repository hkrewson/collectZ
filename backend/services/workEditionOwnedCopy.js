'use strict';

const crypto = require('crypto');

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
}

function fingerprint(value) {
  return crypto.createHash('sha256').update(JSON.stringify(stableValue(value))).digest('hex');
}

function cleanString(value, maxLength = 255) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, maxLength) : null;
}

function safeFormats(value) {
  return [...new Set((Array.isArray(value) ? value : [])
    .map((entry) => cleanString(entry, 40)?.toLowerCase())
    .filter(Boolean))].sort();
}

function safeHttpUrl(value) {
  const text = cleanString(value, 2000);
  if (!text) return null;
  try {
    const parsed = new URL(text);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function boundedFactMap(value, { allowedKeys = null, maxEntries = 20, maxValueLength = 2000 } = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const allowed = allowedKeys ? new Set(allowedKeys) : null;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !allowed || allowed.has(key))
    .slice(0, maxEntries)
    .flatMap(([key, entry]) => {
      const safeKey = cleanString(key, 100);
      const safeValue = cleanString(entry, maxValueLength);
      return safeKey && safeValue ? [[safeKey, safeValue]] : [];
    }));
}

const REVIEWED_IDENTIFIER_POLICIES = Object.freeze([
  { source: 'imdb_id', scheme: 'imdb.title', target: 'work', strength: 'exclusive' },
  { source: 'bluray_product_id', scheme: 'bluray.product', target: 'edition', strength: 'exclusive' },
  { source: 'bluray_content_id', scheme: 'bluray.content', target: 'edition', strength: 'corroborating' },
  { source: 'bluray_global_product_id', scheme: 'bluray.global_product', target: 'edition', strength: 'grouping' },
  { source: 'bluray_global_parent_id', scheme: 'bluray.global_parent', target: 'edition', strength: 'grouping' },
  { source: 'upc', scheme: 'gs1.upc', target: 'edition', strength: 'corroborating' },
  { source: 'ean', scheme: 'gs1.ean', target: 'edition', strength: 'corroborating' },
  { source: 'asin', scheme: 'amazon.asin', target: 'edition', strength: 'corroborating' }
]);

function normalizeIdentifierValue(scheme, value) {
  const raw = cleanString(value, 500);
  if (!raw) return null;
  if (scheme === 'gs1.upc' || scheme === 'gs1.ean') {
    const digits = raw.replace(/[^0-9]/g, '');
    return digits || null;
  }
  return raw.toLowerCase();
}

function buildReviewedObjectIdentifiers({ mapping, sourceItemId }) {
  const identifiers = mapping?.identifiers || {};
  const capturedIdentifiers = mapping?.variant?.raw_json?.identifiers || {};
  const values = {
    ...identifiers,
    bluray_product_id: sourceItemId || identifiers.bluray_product_id,
    upc: mapping?.import_hints?.upc || capturedIdentifiers.upc,
    ean: capturedIdentifiers.ean
  };
  return REVIEWED_IDENTIFIER_POLICIES.flatMap((policy) => {
    const raw = cleanString(values[policy.source], 500);
    const normalized = normalizeIdentifierValue(policy.scheme, raw);
    return raw && normalized ? [{
      scheme: policy.scheme,
      target: policy.target,
      strength: policy.strength,
      raw,
      normalized
    }] : [];
  });
}

function buildEditionFacts(mapping) {
  const variant = mapping?.variant || {};
  const identifiers = mapping?.identifiers || {};
  const hints = mapping?.import_hints || {};
  const raw = variant.raw_json && typeof variant.raw_json === 'object' ? variant.raw_json : {};
  const pageMetadata = raw.page_metadata && typeof raw.page_metadata === 'object' ? raw.page_metadata : {};
  const releaseDetails = pageMetadata.release_details && typeof pageMetadata.release_details === 'object'
    ? pageMetadata.release_details
    : {};
  const technicalSpecs = boundedFactMap(pageMetadata.specs, {
    allowedKeys: ['video', 'audio', 'subtitles', 'discs', 'digital', 'packaging', 'playback']
  });
  const providerRatings = boundedFactMap(pageMetadata.ratings, { maxEntries: 20, maxValueLength: 500 });
  return {
    edition_name: cleanString(variant.edition || hints.type_details?.edition),
    release_title: cleanString(pageMetadata.release_title, 500),
    release_date: cleanString(raw.physical_release_date, 10),
    format_label: cleanString(variant.container || hints.format, 100),
    owned_formats: safeFormats(hints.owned_formats),
    country: cleanString(pageMetadata.country, 120),
    studio_label: cleanString(releaseDetails.studio, 500),
    content_rating: cleanString(releaseDetails.rating, 100),
    cover_url: safeHttpUrl(pageMetadata.cover_image_url || hints.poster_path),
    source_url: safeHttpUrl(raw.canonical_url || raw.url || hints.type_details?.provider_external_url),
    runtime_minutes: Number.isInteger(Number(variant.runtime_minutes)) ? Number(variant.runtime_minutes) : null,
    resolution: cleanString(variant.resolution, 50),
    video_codec: cleanString(variant.video_codec, 50),
    audio_codec: cleanString(variant.audio_codec, 50),
    technical_facts: technicalSpecs,
    provider_ratings: providerRatings,
    identifiers: {
      asin: cleanString(identifiers.asin),
      bluray_content_id: cleanString(identifiers.bluray_content_id),
      bluray_global_parent_id: cleanString(identifiers.bluray_global_parent_id),
      bluray_global_product_id: cleanString(identifiers.bluray_global_product_id),
      imdb_id: cleanString(identifiers.imdb_id),
      upc: cleanString(hints.upc || variant.raw_json?.identifiers?.upc),
      ean: cleanString(variant.raw_json?.identifiers?.ean)
    },
    valuation: mapping?.valuation ? {
      amount: Number(mapping.valuation.used_amount),
      currency: cleanString(mapping.valuation.currency, 10),
      display: cleanString(mapping.valuation.display, 100),
      seller: cleanString(mapping.valuation.seller, 120),
      condition: cleanString(mapping.valuation.condition, 40) || 'used',
      price_type: cleanString(mapping.valuation.price_type, 40) || 'asking_price'
    } : null
  };
}

async function upsertReviewedObjectIdentifiers({
  db,
  spaceId,
  libraryId,
  workId,
  editionId,
  sourceProvider,
  sourceObservationId,
  actorUserId,
  reviewedAt,
  identifiers
}) {
  const applied = [];
  for (const identifier of identifiers) {
    const workTarget = identifier.target === 'work' ? workId : null;
    const editionTarget = identifier.target === 'edition' ? editionId : null;
    const inserted = await db.query(
      `INSERT INTO collection_object_identifiers (
         space_id, library_id, target_kind, work_id, edition_id,
         identifier_scheme, identifier_value_raw, identifier_value_normalized,
         resolution_strength, source_provider, source_observation_id,
         first_seen_at, last_seen_at, created_by, updated_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,$13,$13)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [
        spaceId, libraryId, identifier.target, workTarget, editionTarget,
        identifier.scheme, identifier.raw, identifier.normalized,
        identifier.strength, sourceProvider, sourceObservationId,
        reviewedAt, actorUserId
      ]
    );
    let row = inserted.rows[0];
    let created = inserted.rowCount === 1;
    if (!row) {
      const existing = await db.query(
        `SELECT id FROM collection_object_identifiers
          WHERE space_id = $1 AND library_id = $2
            AND target_kind = $3
            AND (($3 = 'work' AND work_id = $4) OR ($3 = 'edition' AND edition_id = $5))
            AND identifier_scheme = $6 AND identifier_value_normalized = $7
          LIMIT 1`,
        [spaceId, libraryId, identifier.target, workTarget, editionTarget, identifier.scheme, identifier.normalized]
      );
      row = existing.rows[0];
      if (!row) {
        const error = new Error(
          `The reviewed ${identifier.scheme} identifier is already attached to a different ${identifier.target} and needs review.`
        );
        error.status = 409;
        throw error;
      }
      await db.query(
        `UPDATE collection_object_identifiers
            SET identifier_value_raw = $2,
                resolution_strength = $3,
                source_provider = $4,
                source_observation_id = $5,
                last_seen_at = GREATEST(last_seen_at, $6::timestamptz),
                updated_by = $7
          WHERE id = $1`,
        [row.id, identifier.raw, identifier.strength, sourceProvider, sourceObservationId, reviewedAt, actorUserId]
      );
      created = false;
    }
    applied.push({
      id: row.id,
      scheme: identifier.scheme,
      target: identifier.target,
      strength: identifier.strength,
      created
    });
  }
  return applied;
}

async function upsertReviewedBluRayEdition({
  db,
  media,
  mapping,
  captureItemId,
  actorUserId,
  createOwnedCopy = false,
  confirmAdditionalCopy = false,
  reviewedAt = new Date().toISOString()
}) {
  const spaceId = Number(media?.space_id);
  const libraryId = Number(media?.library_id);
  const mediaId = Number(media?.id);
  const captureId = Number(captureItemId);
  const actorId = Number(actorUserId);
  const sourceProvider = cleanString(mapping?.provider, 80);
  const sourceItemId = cleanString(mapping?.variant?.source_item_key);
  if (![spaceId, libraryId, mediaId, captureId, actorId].every((value) => Number.isInteger(value) && value > 0)) {
    throw new Error('Reviewed Blu-ray edition requires an exact media, capture, library, workspace, and actor.');
  }
  if (media.media_type !== 'movie' || sourceProvider !== 'blu-ray.com' || !sourceItemId) {
    return { applied: false, reason: 'unsupported_edition_mapping' };
  }

  const existingWork = await db.query(
    `SELECT id FROM collection_works
      WHERE space_id = $1 AND library_id = $2 AND media_id = $3
      LIMIT 1`,
    [spaceId, libraryId, mediaId]
  );
  const workResult = existingWork.rows[0]
    ? existingWork
    : await db.query(
      `INSERT INTO collection_works (space_id, library_id, media_id, work_kind, created_by)
       VALUES ($1, $2, $3, 'movie', $4)
       ON CONFLICT (space_id, library_id, media_id) DO UPDATE
         SET work_kind = EXCLUDED.work_kind
       RETURNING id`,
      [spaceId, libraryId, mediaId, actorId]
    );
  const workId = workResult.rows[0]?.id;

  const facts = buildEditionFacts(mapping);
  const existingEdition = await db.query(
    `SELECT id, work_id FROM collection_editions
      WHERE space_id = $1 AND library_id = $2
        AND source_provider = $3 AND source_item_id = $4
      LIMIT 1`,
    [spaceId, libraryId, sourceProvider, sourceItemId]
  );
  if (existingEdition.rows[0] && existingEdition.rows[0].work_id !== workId) {
    const error = new Error('This Blu-ray edition is already attached to a different Work and needs review.');
    error.status = 409;
    throw error;
  }
  const editionResult = await db.query(
    `INSERT INTO collection_editions (
       space_id, library_id, work_id, source_provider, source_item_id,
       edition_name, release_title, release_date, format_label, owned_formats,
       country, studio_label, content_rating, cover_url, source_url, technical_facts,
       reviewed_at, reviewed_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::text[],$11,$12,$13,$14,$15,$16::jsonb,$17,$18)
     ON CONFLICT (space_id, library_id, source_provider, source_item_id) DO UPDATE SET
       edition_name = EXCLUDED.edition_name,
       release_title = EXCLUDED.release_title,
       release_date = EXCLUDED.release_date,
       format_label = EXCLUDED.format_label,
       owned_formats = EXCLUDED.owned_formats,
       country = EXCLUDED.country,
       studio_label = EXCLUDED.studio_label,
       content_rating = EXCLUDED.content_rating,
       cover_url = EXCLUDED.cover_url,
       source_url = EXCLUDED.source_url,
       technical_facts = EXCLUDED.technical_facts,
       reviewed_at = EXCLUDED.reviewed_at,
       reviewed_by = EXCLUDED.reviewed_by,
       updated_at = CURRENT_TIMESTAMP
     WHERE collection_editions.work_id = EXCLUDED.work_id
     RETURNING id`,
    [
      spaceId, libraryId, workId, sourceProvider, sourceItemId,
      facts.edition_name, facts.release_title, facts.release_date, facts.format_label, facts.owned_formats,
      facts.country, facts.studio_label, facts.content_rating, facts.cover_url, facts.source_url,
      JSON.stringify({
        runtime_minutes: facts.runtime_minutes,
        resolution: facts.resolution,
        video_codec: facts.video_codec,
        audio_codec: facts.audio_codec,
        ...facts.technical_facts
      }),
      reviewedAt, actorId
    ]
  );
  const editionId = editionResult.rows[0]?.id;
  if (!editionId) throw new Error('The reviewed Blu-ray edition could not be attached to this Work.');

  let ownedCopy = null;
  let reusedExistingCopy = false;
  let visibleEditionId = editionId;
  if (createOwnedCopy) {
    // The Edition upsert holds the provider Edition lock through this copy check.
    const { rows: [existing] } = await db.query(
      `SELECT visible.edition_id, ${EDITION_COPY_COUNT} AS count FROM collection_edition_membership visible
        WHERE visible.source_id = $1 AND visible.space_id = $2 AND visible.library_id = $3`,
      [editionId, spaceId, libraryId]
    );
    visibleEditionId = existing.edition_id;
    reusedExistingCopy = existing.count > 0 && !confirmAdditionalCopy;
  }
  if (createOwnedCopy && !reusedExistingCopy) {
    const copyKey = `capture:${captureId}`;
    const existingCopy = await db.query(
      `SELECT id, edition_id FROM owned_copies
        WHERE space_id = $1 AND library_id = $2
          AND source_kind = 'capture_item' AND source_item_key = $3
        LIMIT 1`,
      [spaceId, libraryId, copyKey]
    );
    if (existingCopy.rows[0] && existingCopy.rows[0].edition_id !== editionId) {
      const error = new Error('This capture already created an Owned Copy for a different Edition.');
      error.status = 409;
      throw error;
    }
    const copyResult = await db.query(
      `INSERT INTO owned_copies (
         space_id, library_id, edition_id, ownership_status,
         source_kind, source_item_key, created_by
       ) VALUES ($1,$2,$3,'owned','capture_item',$4,$5)
       ON CONFLICT (space_id, library_id, source_kind, source_item_key) DO UPDATE SET
         ownership_status = 'owned',
         updated_at = CURRENT_TIMESTAMP
       WHERE owned_copies.edition_id = EXCLUDED.edition_id
       RETURNING id`,
      [spaceId, libraryId, editionId, copyKey, actorId]
    );
    const copyId = copyResult.rows[0]?.id;
    if (!copyId) throw new Error('The reviewed capture could not create its Owned Copy.');
    ownedCopy = { id: copyId, created: existingCopy.rowCount === 0, status: 'owned' };
  }

  const contentHash = fingerprint(facts);
  const idempotencyKey = fingerprint({ capture_id: captureId, content_hash: contentHash, source_item_id: sourceItemId });
  const observationResult = await db.query(
    `INSERT INTO edition_source_observations (
       space_id, library_id, edition_id, capture_item_id,
       source_provider, source_item_id, idempotency_key, content_hash,
       normalized_facts, source_observed_at, actor_user_id
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11)
     ON CONFLICT (space_id, library_id, edition_id, idempotency_key) DO NOTHING
     RETURNING id`,
    [
      spaceId, libraryId, editionId, captureId, sourceProvider, sourceItemId,
      idempotencyKey, contentHash, JSON.stringify(facts),
      mapping?.variant?.raw_json?.captured_at || null, actorId
    ]
  );
  let observationId = observationResult.rows[0]?.id;
  if (!observationId) {
    const existingObservation = await db.query(
      `SELECT id FROM edition_source_observations
        WHERE space_id = $1 AND library_id = $2
          AND edition_id = $3 AND idempotency_key = $4
        LIMIT 1`,
      [spaceId, libraryId, editionId, idempotencyKey]
    );
    observationId = existingObservation.rows[0]?.id;
  }

  const objectIdentifiers = await upsertReviewedObjectIdentifiers({
    db,
    spaceId,
    libraryId,
    workId,
    editionId,
    sourceProvider,
    sourceObservationId: observationId,
    actorUserId: actorId,
    reviewedAt,
    identifiers: buildReviewedObjectIdentifiers({ mapping, sourceItemId })
  });

  return {
    applied: true,
    work: { id: workId, created: existingWork.rowCount === 0 },
    edition: {
      id: editionId, created: existingEdition.rowCount === 0, provider: sourceProvider, provider_item_id: sourceItemId,
      ...(visibleEditionId !== editionId && { visible_edition_id: visibleEditionId })
    },
    owned_copy: ownedCopy,
    ...(reusedExistingCopy ? { reused_existing_copy: true } : {}),
    observation: { id: observationId, created: observationResult.rowCount === 1 },
    identifiers: objectIdentifiers
  };
}

const EDITION_COPY_COUNT = `(SELECT count(*)::int
  FROM collection_edition_membership member
  JOIN owned_copies copy ON copy.edition_id = member.source_id
    AND copy.space_id = member.space_id AND copy.library_id = member.library_id
  WHERE member.edition_id = visible.edition_id AND member.space_id = visible.space_id
    AND member.library_id = visible.library_id)`;

async function findReviewedBluRayEditions(db, scope, productIds) {
  const { rows } = await db.query(
    `WITH matches AS (
       SELECT e.source_item_id, e.id AS edition_id, visible.edition_id AS visible_edition_id, w.media_id, m.title, m.year,
              COALESCE(current_edition.edition_name, current_edition.release_title, current_edition.format_label) AS edition_label
         FROM collection_editions e
         JOIN collection_edition_membership visible ON visible.source_id = e.id
           AND visible.space_id = e.space_id AND visible.library_id = e.library_id
         JOIN collection_editions current_edition ON current_edition.id = visible.edition_id
           AND current_edition.space_id = visible.space_id AND current_edition.library_id = visible.library_id
         JOIN collection_works w ON w.id = e.work_id AND w.space_id = e.space_id AND w.library_id = e.library_id
         JOIN media m ON m.id = w.media_id AND m.space_id = w.space_id AND m.library_id = w.library_id
        WHERE e.space_id = $1 AND e.library_id = $2
          AND e.source_provider = 'blu-ray.com' AND e.source_item_id = ANY($3::text[]) AND m.media_type = 'movie'
     ), copy_counts AS (
       SELECT member.edition_id, count(*)::int AS owned_copy_count
         FROM collection_edition_membership member
         JOIN owned_copies copy ON copy.edition_id = member.source_id
           AND copy.space_id = member.space_id AND copy.library_id = member.library_id
        WHERE member.space_id = $1 AND member.library_id = $2
          AND member.edition_id IN (SELECT visible_edition_id FROM matches)
        GROUP BY member.edition_id
     )
     SELECT matches.*, COALESCE(copy_counts.owned_copy_count, 0) AS owned_copy_count
       FROM matches LEFT JOIN copy_counts ON copy_counts.edition_id = matches.visible_edition_id`,
    [scope.spaceId, scope.libraryId, productIds]
  );
  return rows;
}

async function findReviewedBluRayEdition(db, scope, productId) {
  const [edition] = await findReviewedBluRayEditions(db, scope, [productId]);
  return edition || null;
}

async function readAppliedBluRayCapture(db, scope, captureId, productId) {
  // Resolve from database links in one snapshot. Consolidation can move the capture,
  // Work graph and compatibility variant while historical request payloads retain old IDs.
  const { rows } = await db.query(
    `SELECT to_jsonb(c) AS capture, m.public_id, m.title, m.media_type,
            w.id AS work_id, e.id AS edition_id, visible.edition_id AS visible_edition_id, copy.id AS copy_id,
            copy.ownership_status, evidence.id AS observation_id, v.id AS variant_id
       FROM capture_items c
       JOIN media m ON m.id = c.linked_media_id AND m.space_id = c.space_id AND m.library_id = c.library_id
       JOIN collection_works w ON w.media_id = m.id AND w.space_id = c.space_id AND w.library_id = c.library_id
       JOIN collection_editions e ON e.work_id = w.id AND e.space_id = c.space_id AND e.library_id = c.library_id
       JOIN collection_edition_membership visible ON visible.source_id = e.id
         AND visible.space_id = e.space_id AND visible.library_id = e.library_id AND visible.work_id = e.work_id
       LEFT JOIN owned_copies copy ON copy.edition_id = e.id AND copy.space_id = c.space_id AND copy.library_id = c.library_id
         AND copy.source_kind = 'capture_item' AND copy.source_item_key = 'capture:' || c.id
       JOIN LATERAL (
         SELECT o.id FROM edition_source_observations o
          WHERE o.capture_item_id = c.id AND o.edition_id = e.id
            AND o.space_id = c.space_id AND o.library_id = c.library_id
            AND o.source_provider = e.source_provider AND o.source_item_id = e.source_item_id
          ORDER BY o.observed_at DESC, o.id DESC LIMIT 1
       ) evidence ON TRUE
       LEFT JOIN media_variants v ON v.media_id = m.id AND v.source = e.source_provider AND v.source_item_key = e.source_item_id
      WHERE c.id = $1 AND c.space_id = $2 AND c.library_id = $3
        AND c.status = 'converted' AND m.media_type = 'movie'
        AND (copy.id IS NOT NULL OR c.review_decision #> '{capture_metadata_mapping,ownership,reused_existing_copy}' = 'true'::jsonb)
        AND e.source_provider = 'blu-ray.com' AND e.source_item_id = $4`,
    [captureId, scope.spaceId, scope.libraryId, productId]
  );
  return rows[0] || null;
}

async function upsertReviewedBluRayOwnership(options) {
  return upsertReviewedBluRayEdition({ ...options, createOwnedCopy: true });
}

module.exports = {
  buildEditionFacts,
  findReviewedBluRayEdition,
  findReviewedBluRayEditions,
  buildReviewedObjectIdentifiers,
  fingerprint,
  normalizeIdentifierValue,
  readAppliedBluRayCapture,
  upsertReviewedBluRayEdition,
  upsertReviewedBluRayOwnership
};
