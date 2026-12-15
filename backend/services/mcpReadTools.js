'use strict';

const { createHash } = require('node:crypto');
const pool = require('../db/pool');
const { withAuthorizedScopeTransaction } = require('../db/scopeBroker');
const { listLibrariesForUser } = require('./libraries');
const { listReviewedEditions } = require('./editionReadback');
const {
  listProviderSourceObservations,
  loadProviderObservationApplyPreview
} = require('./providerSourceObservations');

const MAX_SEARCH_RESULTS = 50;
const SAFE_METADATA_KEYS = Object.freeze([
  'upc',
  'ean',
  'ean_upc',
  'isbn',
  'barcode',
  'tmdb_id',
  'imdb_id',
  'metron_issue_id',
  'provider_item_id',
  'provider_issue_id',
  'calibre_entry_id',
  'plex_item_key',
  'plex_rating_key'
]);

function exactScope(principal) {
  const actorId = Number(principal?.actorId);
  const spaceId = Number(principal?.spaceId);
  const libraryId = Number(principal?.libraryId);
  if (!Number.isInteger(actorId) || actorId <= 0) {
    const error = new Error('The MCP credential has no authorized actor.');
    error.code = 'MCP_SCOPE_UNAVAILABLE';
    throw error;
  }
  if (!Number.isInteger(spaceId) || spaceId <= 0 || !Number.isInteger(libraryId) || libraryId <= 0) {
    const error = new Error('Select an active CollectZ library before using collection tools.');
    error.code = 'MCP_SCOPE_UNAVAILABLE';
    throw error;
  }
  return { actorId, spaceId, libraryId };
}

function publicIdentifier(row = {}) {
  return {
    target: row.target_kind || 'media',
    scheme: row.identifier_scheme || row.key,
    value: row.identifier_value_raw || row.value,
    strength: row.resolution_strength || null,
    provider: row.source_provider || null,
    last_seen_at: row.last_seen_at || null
  };
}

function publicExternalIdentity(row = {}) {
  return {
    provider: row.provider_type,
    kind: row.identity_kind,
    external_id: row.external_id_raw,
    source_url: row.source_url || null,
    first_seen_at: row.first_seen_at,
    last_seen_at: row.last_seen_at
  };
}

function publicMedia(row = {}) {
  return {
    canonical_id: row.public_id,
    media_id: Number(row.id),
    work_id: row.work_id || null,
    title: row.title,
    original_title: row.original_title || null,
    media_type: row.media_type,
    year: row.year === null || row.year === undefined ? null : Number(row.year),
    format: row.format || null,
    owned_formats: Array.isArray(row.owned_formats) ? row.owned_formats : [],
    poster_path: row.poster_path || null,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

function itemLocator(id) {
  const rawId = String(id || '').trim();
  const numericId = /^\d+$/.test(rawId) ? Number(rawId) : null;
  const uuidId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(rawId)
    ? rawId
    : null;
  if (!numericId && !uuidId) {
    const error = new Error('Item id must be a canonical UUID or positive media id.');
    error.code = 'INVALID_MCP_ARGUMENT';
    throw error;
  }
  return { numericId, uuidId };
}

async function loadScopedMedia(client, scope, id, { lock = false } = {}) {
  const { numericId, uuidId } = itemLocator(id);
  const result = await client.query(
    `SELECT m.*
       FROM media m
      WHERE m.space_id = $1 AND m.library_id = $2
        AND (($3::integer IS NOT NULL AND m.id = $3) OR ($4::uuid IS NOT NULL AND m.public_id = $4))
      LIMIT 1 ${lock ? 'FOR SHARE' : ''}`,
    [scope.spaceId, scope.libraryId, numericId, uuidId]
  );
  return result.rows[0] || null;
}

function publicObservationField(field = {}) {
  return {
    field_path: field.fieldPath,
    label: field.label,
    current_value: field.currentValue ?? null,
    observed_value: field.observedValue ?? field.proposedValue ?? null,
    eligible: field.eligible === undefined ? null : Boolean(field.eligible),
    blocker: field.blocker || null,
    control: field.control ? {
      authority: field.control.authority || null,
      provider_write_mode: field.control.providerWriteMode || null,
      locked: Boolean(field.control.locked),
      same_provider: Boolean(field.control.sameProvider)
    } : null,
    review: field.review ? {
      decision: field.review.decision,
      current: Boolean(field.review.current),
      deferred_until: field.review.deferredUntil || null,
      created_at: field.review.createdAt
    } : null
  };
}

function publicPlanningItem(row = {}) {
  return {
    canonical_id: row.public_id,
    media_id: Number(row.id),
    title: row.title,
    media_type: row.media_type,
    year: row.year === null || row.year === undefined ? null : Number(row.year)
  };
}

function publicObservationSummary(observation = {}) {
  const comparison = observation.comparison || {};
  const applies = Array.isArray(observation.applies) ? observation.applies : [];
  return {
    observation_id: observation.id,
    provider: {
      type: observation.providerConnection?.providerType || null,
      display_name: observation.providerConnection?.displayName || null
    },
    identity: {
      kind: observation.identity?.kind || null,
      active: Boolean(observation.identity?.active)
    },
    source_kind: observation.sourceKind,
    schema_version: observation.schemaVersion,
    fingerprint: observation.fingerprint,
    source_updated_at: observation.sourceUpdatedAt || null,
    observed_at: observation.observedAt,
    comparison: {
      status: comparison.status || 'unavailable',
      compared_field_count: Number(comparison.comparedFieldCount || 0),
      difference_count: Number(comparison.differenceCount || 0),
      fields: Array.isArray(comparison.fields) ? comparison.fields.map(publicObservationField) : []
    },
    apply_history: {
      count: applies.length,
      latest_at: applies[0]?.appliedAt || null
    }
  };
}

async function listLibraries(principal) {
  const actorId = Number(principal?.actorId);
  if (!Number.isInteger(actorId) || actorId <= 0) {
    throw new Error('The MCP credential has no authorized actor.');
  }
  const libraries = await listLibrariesForUser({ userId: actorId, role: principal?.role || 'user' });
  return {
    active_library_id: Number(principal?.libraryId || 0) || null,
    libraries: libraries.map((library) => ({
      id: Number(library.id),
      name: library.name,
      description: library.description || null,
      workspace_id: Number(library.space_id),
      item_count: Number(library.item_count || 0),
      active: Number(library.id) === Number(principal?.libraryId || 0)
    }))
  };
}

async function searchItems(principal, { query, media_type: mediaType = null, limit = 20 } = {}) {
  const scope = exactScope(principal);
  const normalizedQuery = String(query || '').trim();
  if (!normalizedQuery) throw new Error('Search query is required.');
  const boundedLimit = Math.max(1, Math.min(MAX_SEARCH_RESULTS, Number(limit) || 20));
  const normalizedMediaType = String(mediaType || '').trim().toLowerCase() || null;
  const bookOrbitQuery = /^(?:bookorbit:|urn:bookorbit:book:)(\d*)$/i.exec(normalizedQuery);
  const bookOrbitId = bookOrbitQuery?.[1];

  return withAuthorizedScopeTransaction(
    pool,
    { spaceId: scope.spaceId, libraryId: scope.libraryId },
    scope.actorId,
    async (client) => {
      const params = [scope.spaceId, scope.libraryId, normalizedQuery];
      if (!bookOrbitQuery) params.push(`%${normalizedQuery}%`, SAFE_METADATA_KEYS);
      let mediaTypeClause = '';
      if (normalizedMediaType) {
        params.push(normalizedMediaType);
        mediaTypeClause = `AND m.media_type = $${params.length}`;
      }
      let exactBookOrbitClause = '';
      if (bookOrbitQuery) {
        if (bookOrbitId) params.push(`urn:bookorbit:book:${bookOrbitId}`);
        exactBookOrbitClause = `EXISTS (
          SELECT 1 FROM external_media_identities emi
          JOIN provider_connections pc ON pc.space_id = emi.space_id AND pc.id = emi.provider_connection_id
          WHERE emi.media_id = m.id AND emi.space_id = m.space_id AND emi.active
            AND pc.provider_type = 'bookorbit' AND emi.identity_kind = 'book'
            ${bookOrbitId ? `AND emi.external_id_normalized = $${params.length}` : ''}
        )`;
      }
      params.push(boundedLimit);
      const result = await client.query(
        `SELECT m.id, m.public_id, m.title, m.original_title, m.media_type, m.year,
                m.format, m.owned_formats, m.poster_path, m.created_at, m.updated_at,
                cw.id AS work_id
           FROM media m
           LEFT JOIN collection_works cw
             ON cw.media_id = m.id AND cw.space_id = m.space_id AND cw.library_id = m.library_id
          WHERE m.space_id = $1 AND m.library_id = $2
            AND (${exactBookOrbitClause || `
              m.public_id::text = $3
              OR m.id::text = $3
              OR to_tsvector('simple', COALESCE(m.title, '') || ' ' || COALESCE(m.original_title, ''))
                   @@ plainto_tsquery('simple', $3)
              OR m.title ILIKE $4
              OR m.original_title ILIKE $4
              OR COALESCE(m.upc, '') ILIKE $4
              OR EXISTS (
                SELECT 1 FROM media_metadata mm
                 WHERE mm.media_id = m.id
                   AND mm."key" = ANY($5::text[])
                   AND mm."value" ILIKE $4
              )
              OR EXISTS (
                SELECT 1
                  FROM collection_object_identifiers coi
                 WHERE coi.space_id = m.space_id AND coi.library_id = m.library_id
                   AND (coi.work_id = cw.id OR coi.edition_id IN (
                     SELECT ce.id FROM collection_editions ce WHERE ce.work_id = cw.id
                   ))
                   AND coi.identifier_value_raw ILIKE $4
              )`})
            ${mediaTypeClause}
          ORDER BY CASE WHEN lower(m.title) = lower($3) THEN 0 ELSE 1 END,
                   m.title ASC, m.id ASC
          LIMIT $${params.length}`,
        params
      );
      return {
        scope: { workspace_id: scope.spaceId, library_id: scope.libraryId },
        query: normalizedQuery,
        count: result.rows.length,
        items: result.rows.map(publicMedia)
      };
    }
  );
}

async function getItem(principal, { id } = {}) {
  const scope = exactScope(principal);
  const { numericId, uuidId } = itemLocator(id);

  return withAuthorizedScopeTransaction(
    pool,
    { spaceId: scope.spaceId, libraryId: scope.libraryId },
    scope.actorId,
    async (client) => {
      const itemResult = await client.query(
        `SELECT m.*, cw.id AS work_id, cw.work_kind
           FROM media m
           LEFT JOIN collection_works cw
             ON cw.media_id = m.id AND cw.space_id = m.space_id AND cw.library_id = m.library_id
          WHERE m.space_id = $1 AND m.library_id = $2
            AND (($3::integer IS NOT NULL AND m.id = $3) OR ($4::uuid IS NOT NULL AND m.public_id = $4))
          LIMIT 1`,
        [scope.spaceId, scope.libraryId, numericId, uuidId]
      );
      const row = itemResult.rows[0];
      if (!row) return null;

      const [metadataResult, identityResult, externalIdentityResult, editions, copiesResult, provenanceResult] = await Promise.all([
        client.query(
          `SELECT "key", "value" FROM media_metadata
            WHERE media_id = $1 AND "key" = ANY($2::text[])
            ORDER BY "key", "value"`,
          [row.id, SAFE_METADATA_KEYS]
        ),
        row.work_id
          ? client.query(
              `SELECT target_kind, identifier_scheme, identifier_value_raw,
                      resolution_strength, source_provider, last_seen_at
                 FROM collection_object_identifiers
                WHERE space_id = $1 AND library_id = $2
                  AND (work_id = $3 OR edition_id IN (
                    SELECT id FROM collection_editions WHERE work_id = $3
                  ))
                ORDER BY target_kind, identifier_scheme, identifier_value_normalized`,
              [scope.spaceId, scope.libraryId, row.work_id]
            )
          : Promise.resolve({ rows: [] }),
        client.query(
          `SELECT pc.provider_type, emi.identity_kind, emi.external_id_raw, emi.source_url,
                  emi.first_seen_at, emi.last_seen_at
             FROM external_media_identities emi
             JOIN provider_connections pc
               ON pc.id = emi.provider_connection_id AND pc.space_id = emi.space_id
            WHERE emi.space_id = $1 AND emi.media_id = $2 AND emi.active = TRUE
            ORDER BY pc.provider_type, emi.identity_kind, emi.external_id_normalized`,
          [scope.spaceId, row.id]
        ),
        listReviewedEditions(client, {
          mediaId: Number(row.id),
          spaceId: scope.spaceId,
          libraryId: scope.libraryId
        }),
        client.query(
          `SELECT oc.id, member.edition_id, oc.ownership_status, oc.source_kind,
                  oc.condition_label, oc.location, oc.acquired_at, oc.created_at, oc.updated_at
             FROM owned_copies oc
             JOIN collection_edition_membership member ON member.source_id = oc.edition_id
             JOIN collection_editions ce
               ON ce.id = member.edition_id AND ce.space_id = oc.space_id AND ce.library_id = oc.library_id
             JOIN collection_works cw
               ON cw.id = ce.work_id AND cw.space_id = ce.space_id AND cw.library_id = ce.library_id
            WHERE cw.media_id = $1 AND oc.space_id = $2 AND oc.library_id = $3
            ORDER BY oc.created_at, oc.id`,
          [row.id, scope.spaceId, scope.libraryId]
        ),
        client.query(
          `SELECT pc.provider_type AS provider, pso.source_kind, pso.schema_version,
                  pso.source_updated_at, pso.observed_at
             FROM provider_source_observations pso
             JOIN provider_connections pc
               ON pc.id = pso.provider_connection_id AND pc.space_id = pso.space_id
            WHERE pso.space_id = $1 AND pso.observed_media_public_id = $2
            ORDER BY pso.observed_at DESC
            LIMIT 25`,
          [scope.spaceId, row.public_id]
        )
      ]);

      const metadataIdentifiers = metadataResult.rows.map(publicIdentifier);
      if (row.upc && !metadataIdentifiers.some((entry) => entry.scheme === 'upc' && entry.value === row.upc)) {
        metadataIdentifiers.unshift(publicIdentifier({ key: 'upc', value: row.upc }));
      }
      return {
        scope: { workspace_id: scope.spaceId, library_id: scope.libraryId },
        item: {
          ...publicMedia(row),
          work_kind: row.work_kind || null,
          overview: row.overview || null,
          notes: row.notes || null,
          identifiers: [...metadataIdentifiers, ...identityResult.rows.map(publicIdentifier)],
          provider_identities: externalIdentityResult.rows.map(publicExternalIdentity),
          editions,
          owned_copies: copiesResult.rows.map((copy) => ({
            id: copy.id,
            edition_id: copy.edition_id,
            status: copy.ownership_status,
            source: copy.source_kind,
            condition: copy.condition_label || null,
            location: copy.location || null,
            acquired_at: copy.acquired_at || null,
            created_at: copy.created_at,
            updated_at: copy.updated_at
          })),
          provenance: provenanceResult.rows
        }
      };
    }
  );
}

async function listMetadataObservations(principal, { id, page = 1, limit = 20 } = {}) {
  const scope = exactScope(principal);
  const boundedPage = Math.max(1, Number(page) || 1);
  const boundedLimit = Math.max(1, Math.min(25, Number(limit) || 20));
  return withAuthorizedScopeTransaction(
    pool,
    { spaceId: scope.spaceId, libraryId: scope.libraryId },
    scope.actorId,
    async (client) => {
      const media = await loadScopedMedia(client, scope, id);
      if (!media) return null;
      const result = await listProviderSourceObservations(client, {
        spaceId: scope.spaceId,
        mediaId: Number(media.id),
        canonicalMedia: media,
        page: boundedPage,
        limit: boundedLimit
      });
      return {
        scope: { workspace_id: scope.spaceId, library_id: scope.libraryId },
        item: publicPlanningItem(media),
        observations: result.observations.map(publicObservationSummary),
        pagination: {
          page: result.pagination.page,
          limit: result.pagination.limit,
          total: result.pagination.total,
          total_pages: result.pagination.totalPages,
          has_more: result.pagination.hasMore
        }
      };
    }
  );
}

async function planMetadataUpdate(principal, { id, observation_id: observationId } = {}) {
  const scope = exactScope(principal);
  const normalizedObservationId = String(observationId || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(normalizedObservationId)) {
    const error = new Error('Observation id must be a UUID returned by metadata observation listing.');
    error.code = 'INVALID_MCP_ARGUMENT';
    throw error;
  }
  return withAuthorizedScopeTransaction(
    pool,
    { spaceId: scope.spaceId, libraryId: scope.libraryId },
    scope.actorId,
    async (client) => {
      const media = await loadScopedMedia(client, scope, id);
      if (!media) return null;
      const preview = await loadProviderObservationApplyPreview(client, {
        spaceId: scope.spaceId,
        mediaId: Number(media.id),
        observationId: normalizedObservationId,
        canonicalMedia: media
      });
      if (!preview) return null;
      return {
        scope: { workspace_id: scope.spaceId, library_id: scope.libraryId },
        item: publicPlanningItem(media),
        plan: {
          observation_id: preview.observationId,
          observation_fingerprint: preview.observationFingerprint,
          proposal_fingerprint: proposalPlanFingerprint(preview),
          provider: {
            type: preview.providerConnection?.providerType || null,
            display_name: preview.providerConnection?.displayName || null
          },
          status: preview.status,
          eligible_count: preview.eligibleCount,
          blocked_count: preview.blockedCount,
          canonical_apply_available: Boolean(preview.mutationEnabled),
          fields: preview.fields.map(publicObservationField)
        },
        read_only: true
      };
    }
  );
}

function proposalPlanFingerprint(preview) {
  return createHash('sha256').update(`collectz:mcp:metadata-proposal:v1:${preview.planFingerprint}`).digest('hex');
}

module.exports = {
  MAX_SEARCH_RESULTS,
  SAFE_METADATA_KEYS,
  exactScope,
  loadScopedMedia,
  proposalPlanFingerprint,
  listLibraries,
  searchItems,
  getItem,
  listMetadataObservations,
  planMetadataUpdate
};
