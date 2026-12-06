'use strict';

function objectValue(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function publicIdentifier(row) {
  return {
    target: row.target_kind,
    scheme: row.identifier_scheme,
    value: row.identifier_value_raw,
    normalized_value: row.identifier_value_normalized,
    strength: row.resolution_strength,
    source_provider: row.source_provider,
    last_seen_at: row.last_seen_at
  };
}

function publicValuationEvidence(value) {
  const valuation = objectValue(value);
  if (valuation.amount === null || valuation.amount === undefined || valuation.amount === '') return null;
  const amount = Number(valuation.amount);
  if (!Number.isFinite(amount) || amount < 0) return null;
  return {
    amount,
    currency: typeof valuation.currency === 'string' && valuation.currency.trim()
      ? valuation.currency.trim().toUpperCase()
      : null,
    display: typeof valuation.display === 'string' && valuation.display.trim() ? valuation.display.trim() : null,
    seller: typeof valuation.seller === 'string' && valuation.seller.trim() ? valuation.seller.trim() : null,
    condition: typeof valuation.condition === 'string' && valuation.condition.trim() ? valuation.condition.trim() : 'used',
    price_type: typeof valuation.price_type === 'string' && valuation.price_type.trim()
      ? valuation.price_type.trim()
      : 'asking_price'
  };
}

async function listReviewedEditions(db, { mediaId, spaceId, libraryId }) {
  const editionsResult = await db.query(
    `SELECT ce.id, ce.work_id, ce.source_provider, ce.source_item_id,
            ce.edition_name, ce.release_title, ce.release_date, ce.format_label,
            ce.owned_formats, ce.country, ce.studio_label, ce.content_rating,
            ce.cover_url, ce.source_url, ce.technical_facts, ce.reviewed_at,
            ce.created_at, ce.updated_at,
            EXISTS (SELECT 1 FROM edition_consolidations c WHERE c.survivor_id = ce.id AND c.undone_at IS NULL) AS consolidated,
            COALESCE(copy_stats.copy_count, 0)::int AS owned_copy_count,
            COALESCE(copy_stats.statuses, ARRAY[]::text[]) AS ownership_statuses
       FROM collection_works cw
       JOIN collection_editions ce
         ON ce.work_id = cw.id
        AND ce.space_id = cw.space_id
        AND ce.library_id = cw.library_id
       JOIN collection_edition_membership visible ON visible.source_id = ce.id AND visible.edition_id = ce.id
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS copy_count,
                ARRAY_AGG(DISTINCT oc.ownership_status ORDER BY oc.ownership_status) AS statuses
           FROM owned_copies oc
           JOIN collection_edition_membership member ON member.source_id = oc.edition_id
          WHERE member.edition_id = ce.id
            AND oc.space_id = ce.space_id
            AND oc.library_id = ce.library_id
       ) copy_stats ON TRUE
      WHERE cw.media_id = $1 AND cw.space_id = $2 AND cw.library_id = $3
      ORDER BY ce.reviewed_at DESC, ce.created_at DESC`,
    [mediaId, spaceId, libraryId]
  );
  if (editionsResult.rows.length === 0) return [];

  const editionIds = editionsResult.rows.map((row) => row.id);
  const workIds = [...new Set(editionsResult.rows.map((row) => row.work_id))];
  const identifiersResult = await db.query(
      `SELECT target_kind, i.work_id, member.edition_id, identifier_scheme,
              identifier_value_raw, identifier_value_normalized,
              resolution_strength, source_provider, last_seen_at
         FROM collection_object_identifiers i
         LEFT JOIN collection_edition_membership member ON member.source_id = i.edition_id
        WHERE i.space_id = $1 AND i.library_id = $2
          AND (member.edition_id = ANY($3::uuid[]) OR i.work_id = ANY($4::uuid[]))
        ORDER BY target_kind, identifier_scheme, identifier_value_normalized`,
      [spaceId, libraryId, editionIds, workIds]
    );
  const observationsResult = await db.query(
      `SELECT DISTINCT ON (member.edition_id)
              member.edition_id, source_provider, source_item_id, normalized_facts,
              source_observed_at, observed_at
         FROM edition_source_observations o
         JOIN collection_edition_membership member ON member.source_id = o.edition_id
        WHERE o.space_id = $1 AND o.library_id = $2 AND member.edition_id = ANY($3::uuid[])
        ORDER BY member.edition_id, observed_at DESC, o.id DESC`,
      [spaceId, libraryId, editionIds]
    );
  const sourcesResult = await db.query(
    `SELECT member.edition_id, e.source_provider, e.source_item_id, e.edition_name, e.source_url
       FROM collection_edition_membership member
       JOIN collection_editions e ON e.id = member.source_id
      WHERE member.space_id = $1 AND member.library_id = $2 AND member.edition_id = ANY($3::uuid[])
        AND member.source_id <> member.edition_id
      ORDER BY e.source_provider, e.source_item_id`,
    [spaceId, libraryId, editionIds]
  );
  const variantsResult = await db.query(
      `SELECT DISTINCT ON (ce.id)
              ce.id AS edition_id, mv.raw_json
         FROM collection_editions ce
         JOIN collection_works cw ON cw.id = ce.work_id
         JOIN media_variants mv
           ON mv.media_id = cw.media_id
          AND mv.source = ce.source_provider
          AND mv.source_item_key = ce.source_item_id
        WHERE ce.id = ANY($1::uuid[])
        ORDER BY ce.id, mv.updated_at DESC, mv.id DESC`,
      [editionIds]
    );
  const copiesResult = await db.query(
      `SELECT c.id, member.edition_id, ownership_status, condition_label, location,
              acquisition_notes, acquired_at, source_kind, created_at, updated_at
         FROM owned_copies c
         JOIN collection_edition_membership member ON member.source_id = c.edition_id
        WHERE c.space_id = $1 AND c.library_id = $2 AND member.edition_id = ANY($3::uuid[])
        ORDER BY member.edition_id, c.created_at, c.id`,
      [spaceId, libraryId, editionIds]
    );

  const identifiersByEdition = new Map();
  const workIdentifiers = new Map();
  for (const row of identifiersResult.rows) {
    const map = row.target_kind === 'work' ? workIdentifiers : identifiersByEdition;
    const key = row.target_kind === 'work' ? row.work_id : row.edition_id;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(publicIdentifier(row));
  }
  const observations = new Map(observationsResult.rows.map((row) => [row.edition_id, row]));
  const sources = new Map();
  for (const source of sourcesResult.rows) {
    if (!sources.has(source.edition_id)) sources.set(source.edition_id, []);
    sources.get(source.edition_id).push({
      provider: source.source_provider,
      provider_item_id: source.source_item_id,
      edition_name: source.edition_name,
      source_url: source.source_url
    });
  }
  const variants = new Map(variantsResult.rows.map((row) => [row.edition_id, row.raw_json]));
  const copies = new Map();
  for (const copy of copiesResult.rows) {
    if (!copies.has(copy.edition_id)) copies.set(copy.edition_id, []);
    copies.get(copy.edition_id).push({
      id: copy.id,
      ownership_status: copy.ownership_status,
      condition: copy.condition_label,
      location: copy.location,
      acquisition_notes: copy.acquisition_notes,
      acquired_at: copy.acquired_at,
      source_kind: copy.source_kind,
      created_at: copy.created_at,
      updated_at: copy.updated_at
    });
  }

  return editionsResult.rows.map((row) => {
    const observation = observations.get(row.id);
    const facts = objectValue(observation?.normalized_facts);
    const legacyPage = objectValue(objectValue(variants.get(row.id)).page_metadata);
    const providerRatings = objectValue(facts.provider_ratings);
    const legacyRatings = objectValue(legacyPage.ratings);
    const valuation = publicValuationEvidence(facts.valuation);
    return {
      id: row.id,
      provider: row.source_provider,
      consolidated: row.consolidated,
      contributing_sources: sources.get(row.id) || [],
      provider_item_id: row.source_item_id,
      edition_name: row.edition_name,
      release_title: row.release_title,
      release_date: row.release_date,
      format_label: row.format_label,
      owned_formats: row.owned_formats || [],
      country: row.country,
      studio: row.studio_label,
      content_rating: row.content_rating,
      cover_url: row.cover_url,
      source_url: row.source_url,
      technical_facts: objectValue(row.technical_facts),
      owned_copy_count: Number(row.owned_copy_count || 0),
      owned_copies: copies.get(row.id) || [],
      ownership_statuses: row.ownership_statuses || [],
      reviewed_at: row.reviewed_at,
      identifiers: [...(workIdentifiers.get(row.work_id) || []), ...(identifiersByEdition.get(row.id) || [])],
      latest_source_evidence:
        observation || Object.keys(legacyRatings).length > 0
          ? {
              provider: observation?.source_provider || row.source_provider,
              provider_item_id: observation?.source_item_id || row.source_item_id,
              source_observed_at: observation?.source_observed_at || null,
              observed_at: observation?.observed_at || null,
              ratings: Object.keys(providerRatings).length > 0 ? providerRatings : legacyRatings,
              valuation,
              legacy_variant_fallback: Object.keys(providerRatings).length === 0 && Object.keys(legacyRatings).length > 0
            }
          : null
    };
  });
}

module.exports = { listReviewedEditions, publicIdentifier, publicValuationEvidence };
