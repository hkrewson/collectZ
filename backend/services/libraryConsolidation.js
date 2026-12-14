'use strict';

const { listReviewedEditions, publicIdentifier } = require('./editionReadback');

const CANDIDATE_LIMIT = 20;

function summarizeRecord(row) {
  return {
    id: row.id,
    media_type: row.media_type,
    title: row.title,
    year: row.year,
    poster_path: row.poster_path,
    format: row.format,
    owned_formats: row.owned_formats || [],
    upc: row.upc,
    tmdb_id: row.tmdb_id,
    director: row.director,
    ...(row.media_type === 'book' && { author: row.type_details?.author || null }),
    original_title: row.original_title,
    estimated_value: row.estimated_value_mid,
    valuation_currency: row.valuation_currency
  };
}

async function findLibraryDuplicateCandidates(db, record) {
  const result = await db.query(
    `WITH scoped_identifiers AS (
       SELECT w.media_id, i.target_kind, i.identifier_scheme, i.identifier_value_normalized
         FROM collection_object_identifiers i
         LEFT JOIN collection_editions e
           ON e.id = i.edition_id AND e.space_id = i.space_id AND e.library_id = i.library_id
         JOIN collection_works w
           ON w.id = COALESCE(i.work_id, e.work_id) AND w.space_id = i.space_id AND w.library_id = i.library_id
        WHERE i.space_id = $1 AND i.library_id = $2 AND i.resolution_strength <> 'grouping'
     ), shared_identifiers AS (
       SELECT DISTINCT candidate.media_id
         FROM scoped_identifiers anchor
         JOIN scoped_identifiers candidate USING (target_kind, identifier_scheme, identifier_value_normalized)
        WHERE anchor.media_id = $3 AND candidate.media_id <> $3
     ), bookorbit_records AS (
       SELECT i.media_id FROM external_media_identities i
       JOIN provider_connections c ON c.id = i.provider_connection_id AND c.space_id = i.space_id
       WHERE i.space_id = $1 AND i.active AND i.identity_kind = 'book'
         AND c.provider_type = 'bookorbit' AND c.status = 'active' AND $9 IN ('comic_book', 'book')
     ), matches AS (
       SELECT m.*,
              (shared.media_id IS NOT NULL) AS same_reviewed_identifier,
              (m.media_type = 'movie' AND m.tmdb_id IS NOT NULL AND m.tmdb_id = $4) AS same_tmdb,
              COALESCE(NULLIF(REGEXP_REPLACE(m.upc, '[^0-9]', '', 'g'), '') =
                       NULLIF(REGEXP_REPLACE($5::text, '[^0-9]', '', 'g'), ''), FALSE) AS same_barcode,
              ($9 = 'book' AND NULLIF(LOWER(REGEXP_REPLACE(BTRIM(m.type_details->>'author'), '[[:space:]]+', ' ', 'g')), '') =
                 NULLIF(LOWER(REGEXP_REPLACE(BTRIM($10::text), '[[:space:]]+', ' ', 'g')), '')) AS same_author,
              LOWER(REGEXP_REPLACE(BTRIM(m.title), '[[:space:]]+', ' ', 'g')) =
              LOWER(REGEXP_REPLACE(BTRIM($6::text), '[[:space:]]+', ' ', 'g')) AS same_title
         FROM media m LEFT JOIN shared_identifiers shared ON shared.media_id = m.id
        WHERE m.space_id = $1 AND m.library_id = $2 AND m.media_type = $9 AND m.id <> $3
          AND ($9 = 'movie' OR EXISTS (SELECT 1 FROM bookorbit_records lc WHERE lc.media_id IN ($3, m.id)))
          AND NOT EXISTS (
            SELECT 1 FROM media_merge_recommendation_feedback feedback
             WHERE feedback.space_id = $1 AND feedback.library_id = $2
               AND feedback.pair_low_media_id = LEAST(m.id, $3)
               AND feedback.pair_high_media_id = GREATEST(m.id, $3)
               AND feedback.outcome IN ('rejected', 'deferred')
          )
     )
     SELECT *, (same_title AND year IS NOT NULL AND year = $7) AS same_year
       FROM matches
      WHERE same_reviewed_identifier OR same_tmdb OR same_barcode OR (same_title AND (year = $7 OR year IS NULL OR $7 IS NULL OR same_author))
      ORDER BY same_reviewed_identifier DESC, same_tmdb DESC NULLS LAST, same_barcode DESC, same_year DESC NULLS LAST, id
      LIMIT $8`,
    [record.space_id, record.library_id, record.id, record.tmdb_id, record.upc, record.title, record.year, CANDIDATE_LIMIT, record.media_type, record.type_details?.author]
  );
  return result.rows.map((row) => ({
    ...summarizeRecord(row),
    evidence: [
      ...(row.same_reviewed_identifier ? ['Shared reviewed identifier'] : []),
      ...(row.same_tmdb ? ['Shared TMDB movie ID'] : []),
      ...(row.same_barcode ? ['Shared barcode'] : []),
      ...(row.same_title ? [row.same_year ? 'Matching title and year' : 'Matching title'] : []),
      ...(row.same_author ? ['Matching author'] : [])
    ],
    confidence: row.same_reviewed_identifier || row.same_tmdb || row.same_barcode ? 'identifier match' : row.same_year ? 'title and year' : 'title only'
  }));
}

async function listLibrarySuggestionDecisions(db, scope, mediaId, mediaType) {
  const { rows } = await db.query(
    `SELECT f.id AS feedback_id, m.id AS compared_id, m.title, m.year, m.format,
            f.outcome, f.reason, f.context->>'reason_code' AS reason_code, f.created_at, u.name AS reviewer_name
       FROM media_merge_recommendation_feedback f
       JOIN media m ON m.id = CASE WHEN f.pair_low_media_id = $3 THEN f.pair_high_media_id ELSE f.pair_low_media_id END
        AND m.space_id = f.space_id AND m.library_id = f.library_id AND m.media_type = $4
       LEFT JOIN users u ON u.id = f.created_by
      WHERE f.space_id = $1 AND f.library_id = $2 AND f.outcome IN ('rejected', 'deferred')
        AND $3 IN (f.pair_low_media_id, f.pair_high_media_id)
        AND (f.outcome = 'rejected' OR NOT EXISTS (
          SELECT 1 FROM media_merge_recommendation_feedback rejected
           WHERE rejected.space_id = f.space_id AND rejected.library_id = f.library_id
             AND rejected.pair_low_media_id = f.pair_low_media_id AND rejected.pair_high_media_id = f.pair_high_media_id
             AND rejected.outcome = 'rejected'
        ))
      ORDER BY f.created_at DESC, f.id DESC`,
    [scope.spaceId, scope.libraryId, mediaId, mediaType]
  );
  return {
    deferred_suggestions: rows.filter(({ outcome }) => outcome === 'deferred'),
    dismissed_suggestions: rows.filter(({ outcome }) => outcome === 'rejected')
  };
}

async function readConsolidationSide(db, record, dependentCounts, actorId) {
  const { id: mediaId, space_id: spaceId, library_id: libraryId } = record;
  const params = [mediaId, spaceId, libraryId];
  const editions = await listReviewedEditions(db, { mediaId, spaceId, libraryId });
  const work = await db.query('SELECT id FROM collection_works WHERE media_id = $1 AND space_id = $2 AND library_id = $3', params);
  const identifiers = await db.query(
      `SELECT i.target_kind, i.identifier_scheme, i.identifier_value_raw, i.identifier_value_normalized,
              i.resolution_strength, i.source_provider, i.last_seen_at
         FROM collection_object_identifiers i
         JOIN collection_works w ON w.id = i.work_id AND w.space_id = i.space_id AND w.library_id = i.library_id
        WHERE w.media_id = $1 AND w.space_id = $2 AND w.library_id = $3
        ORDER BY i.identifier_scheme, i.identifier_value_normalized`,
    params
  );
  const providerIdentities = await db.query(
      `SELECT i.identity_kind AS kind, i.external_id_raw AS value
         FROM external_media_identities i
        WHERE i.media_id = $1 AND i.space_id = $2 AND i.active
        ORDER BY i.identity_kind, i.external_id_raw`,
    [mediaId, spaceId]
  );
  const evidence = await db.query(
      `SELECT
         (SELECT COUNT(*)::int FROM edition_source_observations o
           JOIN collection_editions e ON e.id = o.edition_id AND e.space_id = o.space_id AND e.library_id = o.library_id
           JOIN collection_works w ON w.id = e.work_id AND w.space_id = e.space_id AND w.library_id = e.library_id
          WHERE w.media_id = $1 AND w.space_id = $2 AND w.library_id = $3) AS edition_observations,
         (SELECT COUNT(*)::int FROM object_relationships r
          WHERE r.space_id = $2 AND r.library_id = $3 AND r.archived_at IS NULL
            AND ((r.source_type = 'media' AND r.source_id = $1) OR (r.target_type = 'media' AND r.target_id = $1))) AS relationships,
         (SELECT COUNT(*)::int FROM provider_source_observations o
           JOIN external_media_identities i ON i.id = o.external_identity_id AND i.space_id = o.space_id
          WHERE i.media_id = $1 AND i.space_id = $2) AS provider_observations`,
    params
  );
  const watchState = await db.query(
      `SELECT s.watch_state FROM collection_work_user_states s
        JOIN collection_works w ON w.id = s.work_id AND w.space_id = s.space_id AND w.library_id = s.library_id
        WHERE w.media_id = $1 AND w.space_id = $2 AND w.library_id = $3 AND s.user_id = $4`,
    [...params, actorId]
  );
  return {
    ...summarizeRecord(record),
    work_id: work.rows[0]?.id || null,
    watch_state: watchState.rows[0]?.watch_state || null,
    identifiers: identifiers.rows.map(publicIdentifier),
    provider_identities: providerIdentities.rows,
    evidence: evidence.rows[0],
    dependents: dependentCounts,
    editions: editions.map((edition) => ({
      id: edition.id,
      provider: edition.provider,
      provider_item_id: edition.provider_item_id,
      edition_name: edition.edition_name,
      release_title: edition.release_title,
      format_label: edition.format_label,
      owned_copy_count: edition.owned_copy_count,
      asking_price: edition.latest_source_evidence?.valuation || null,
      owned_copies: edition.owned_copies.map(({ id, ownership_status, condition, location, acquisition_notes, acquired_at }) => ({
        id, ownership_status, condition, location, acquisition_notes, acquired_at
      })),
      identifiers: edition.identifiers.map(({ target, scheme, value }) => ({ target, scheme, value }))
    }))
  };
}

function buildDistinctEditionsPlan(survivor, other) {
  const warnings = [];
  if (survivor.media_type === 'movie' && survivor.tmdb_id && other.tmdb_id && survivor.tmdb_id !== other.tmdb_id) {
    warnings.push('The records have different TMDB movie IDs.');
  }
  for (const identifier of survivor.identifiers.filter((item) => item.strength === 'exclusive')) {
    if (other.identifiers.some((item) => item.strength === 'exclusive' && item.scheme === identifier.scheme &&
      item.normalized_value !== identifier.normalized_value)) {
      warnings.push(`The Works have different ${identifier.scheme} identifiers.`);
    }
  }
  const editions = [
    ...survivor.editions.map((edition) => ({ ...edition, action: 'preserve', from_title: survivor.title })),
    ...other.editions.map((edition) => ({ ...edition, action: 'move', from_title: other.title }))
  ];
  return {
    decision: 'same_work_distinct_editions',
    survivor_id: survivor.id,
    media_type: survivor.media_type,
    survivor_title: survivor.title,
    editions,
    edition_count: editions.length,
    owned_copy_count: editions.reduce((total, edition) => total + edition.owned_copy_count, 0),
    legacy_record_ids: [survivor, other].filter((side) => side.editions.length === 0).map((side) => side.id),
    fields_to_review: ['title', 'original_title', 'year', 'director'].flatMap((key) => {
      const left = survivor[key];
      const right = other[key];
      return left !== right && right ? [{ key, survivor: left, comparison: right, action: left ? 'choose' : 'fill' }] : [];
    }),
    warnings: [...new Set(warnings)]
  };
}

module.exports = { summarizeRecord, findLibraryDuplicateCandidates, listLibrarySuggestionDecisions, readConsolidationSide, buildDistinctEditionsPlan };
