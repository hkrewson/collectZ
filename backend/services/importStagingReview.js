'use strict';

const crypto = require('crypto');
const { hasBookEditionFormatConflict } = require('./mediaFormats');

function clean(value) {
  return String(value ?? '').trim();
}

function normalizeTitle(value) {
  return clean(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function normalizeIdentifier(kind, value) {
  const raw = clean(value).toLowerCase();
  return kind === 'asin' ? raw.replace(/\s+/g, '') : raw.replace(/[^a-z0-9]/g, '');
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  }
  return value;
}

function hashSnapshot(value) {
  return crypto.createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
}

async function buildStagedMatchSnapshot(client, scope, normalizedData) {
  const title = normalizeTitle(normalizedData?.title);
  const mediaType = clean(normalizedData?.media_type);
  const year = Number(normalizedData?.year) || null;
  const identifiers = {
    isbn: normalizeIdentifier('isbn', normalizedData?.identifiers?.isbn),
    upc: normalizeIdentifier('upc', normalizedData?.identifiers?.upc),
    asin: normalizeIdentifier('asin', normalizedData?.identifiers?.asin)
  };
  if (!title || !mediaType) {
    const empty = { version: 1, candidates: [], suggestedOutcome: 'conflict', reason: 'Row needs valid title and media type.' };
    return { ...empty, planHash: hashSnapshot(empty), evaluatedAt: new Date().toISOString() };
  }

  const found = await client.query(`
    SELECT m.id AS media_id, m.public_id, m.title, m.media_type, m.year, m.format,
           m.upc, m.type_details, m.updated_at AS media_updated_at,
           w.id AS work_id, w.updated_at AS work_updated_at
      FROM media m
      LEFT JOIN collection_works w
        ON w.media_id = m.id AND w.space_id = m.space_id AND w.library_id = m.library_id
     WHERE m.space_id = $7 AND m.library_id = $8 AND m.media_type = $1
       AND (
         regexp_replace(lower(m.title), '[^a-z0-9]+', ' ', 'g') = $2
         OR ($3 <> '' AND regexp_replace(lower(COALESCE(m.upc, '')), '[^a-z0-9]', '', 'g') = $3)
         OR ($4 <> '' AND regexp_replace(lower(COALESCE(m.type_details->>'isbn', '')), '[^a-z0-9]', '', 'g') = $4)
         OR ($5 <> '' AND regexp_replace(lower(COALESCE(m.type_details->>'asin', '')), '\\s', '', 'g') = $5)
         OR EXISTS (
           SELECT 1
             FROM collection_object_identifiers oi
             LEFT JOIN collection_editions oe ON oi.target_kind = 'edition' AND oe.id = oi.edition_id
            WHERE oi.space_id = $7 AND oi.library_id = $8
              AND ((oi.target_kind = 'work' AND oi.work_id = w.id)
                OR (oi.target_kind = 'edition' AND oe.work_id = w.id))
              AND (
                ($3 <> '' AND oi.identifier_scheme IN ('gs1.upc','gs1.ean') AND regexp_replace(lower(oi.identifier_value_normalized), '[^a-z0-9]', '', 'g') = $3)
                OR ($4 <> '' AND oi.identifier_scheme IN ('isbn','isbn.10','isbn.13') AND regexp_replace(lower(oi.identifier_value_normalized), '[^a-z0-9]', '', 'g') = $4)
                OR ($5 <> '' AND oi.identifier_scheme = 'amazon.asin' AND regexp_replace(lower(oi.identifier_value_normalized), '\\s', '', 'g') = $5)
              )
         )
       )
     ORDER BY (m.year IS NOT DISTINCT FROM $6) DESC, m.updated_at DESC, m.id
     LIMIT 12
  `, [mediaType, title, identifiers.upc, identifiers.isbn, identifiers.asin, year, scope.spaceId, scope.libraryId]);

  const workIds = found.rows.map((row) => row.work_id).filter(Boolean);
  const editionRows = workIds.length ? await client.query(`
    SELECT e.id, e.work_id, e.edition_name, e.format_label, e.release_date, e.source_provider,
           e.source_item_id, e.updated_at,
           COALESCE((SELECT jsonb_agg(jsonb_build_object(
             'scheme', oi.identifier_scheme, 'value', oi.identifier_value_normalized
           ) ORDER BY oi.identifier_scheme, oi.identifier_value_normalized)
             FROM collection_object_identifiers oi
             JOIN collection_edition_membership member ON member.source_id = oi.edition_id
             WHERE oi.target_kind = 'edition' AND member.edition_id = e.id), '[]'::jsonb) AS identifiers,
           COALESCE((SELECT jsonb_agg(jsonb_build_object(
             'id', c.id, 'status', c.ownership_status, 'condition', c.condition_label,
             'location', c.location, 'updatedAt', c.updated_at,
             'sourceEditionId', c.edition_id, 'sourceEditionName', source.edition_name,
             'sourceEditionFormat', source.format_label
           ) ORDER BY c.created_at, c.id)
             FROM owned_copies c
             JOIN collection_edition_membership member ON member.source_id = c.edition_id
             JOIN collection_editions source ON source.id=c.edition_id AND source.work_id=e.work_id
               AND source.space_id=e.space_id AND source.library_id=e.library_id
             WHERE member.edition_id = e.id), '[]'::jsonb) AS copies
      FROM collection_editions e
      JOIN collection_edition_membership visible ON visible.source_id = e.id AND visible.edition_id = e.id
     WHERE e.work_id = ANY($1::uuid[])
     ORDER BY e.created_at, e.id
  `, [workIds]) : { rows: [] };

  const editionsByWork = new Map();
  const worksWithEditionIdentifier = new Set();
  for (const edition of editionRows.rows) {
    const values = Array.isArray(edition.identifiers) ? edition.identifiers : [];
    const exactIdentifier = values.some((entry) => {
      if (['gs1.upc', 'gs1.ean'].includes(entry.scheme)) return normalizeIdentifier('upc', entry.value) === identifiers.upc && Boolean(identifiers.upc);
      if (['isbn', 'isbn.10', 'isbn.13'].includes(entry.scheme)) return normalizeIdentifier('isbn', entry.value) === identifiers.isbn && Boolean(identifiers.isbn);
      return entry.scheme === 'amazon.asin' && normalizeIdentifier('asin', entry.value) === identifiers.asin && Boolean(identifiers.asin);
    });
    if (exactIdentifier) worksWithEditionIdentifier.add(edition.work_id);
    const formatConflict = hasBookEditionFormatConflict(mediaType, normalizedData?.format, edition.format_label);
    const item = {
      id: edition.id,
      candidateKey: `edition:${edition.id}`,
      name: edition.edition_name,
      format: edition.format_label,
      releaseDate: edition.release_date,
      provider: edition.source_provider,
      providerItemId: edition.source_item_id,
      identifiers: values,
      ownedCopies: (edition.copies || []).map(({ sourceEditionId, sourceEditionName, sourceEditionFormat, ...copy }) => ({
        ...copy,
        candidateKey: `copy:${copy.id}`,
        ...(sourceEditionId && sourceEditionId !== edition.id ? { sourceEditionId, sourceEditionName, sourceEditionFormat } : {})
      })),
      exactIdentifier: exactIdentifier && !formatConflict,
      ...(formatConflict ? { formatConflict: true } : {}),
      targetVersion: String(edition.updated_at || '')
    };
    editionsByWork.set(edition.work_id, [...(editionsByWork.get(edition.work_id) || []), item]);
  }

  const candidates = found.rows.map((row) => {
    const sameTitle = normalizeTitle(row.title) === title;
    const sameYear = year !== null && Number(row.year) === year;
    const legacyUpc = identifiers.upc && normalizeIdentifier('upc', row.upc) === identifiers.upc;
    const legacyIsbn = identifiers.isbn && normalizeIdentifier('isbn', row.type_details?.isbn) === identifiers.isbn;
    const legacyAsin = identifiers.asin && normalizeIdentifier('asin', row.type_details?.asin) === identifiers.asin;
    const editions = editionsByWork.get(row.work_id) || [];
    const exactIdentifier = Boolean(legacyUpc || legacyIsbn || legacyAsin || worksWithEditionIdentifier.has(row.work_id));
    const reasons = [];
    if (exactIdentifier) reasons.push({ code: 'identifier_exact', label: 'Exact identifier match' });
    if (sameTitle && sameYear) reasons.push({ code: 'title_year_exact', label: 'Exact title and year' });
    else if (sameTitle) reasons.push({ code: 'title_exact', label: 'Exact normalized title' });
    const confidence = exactIdentifier ? 'high' : (sameTitle && sameYear ? 'medium' : 'review');
    return {
      candidateKey: row.work_id ? `work:${row.work_id}` : `media:${row.media_id}`,
      targetKind: row.work_id ? 'work' : 'compatibility_media',
      workId: row.work_id,
      mediaId: row.media_id,
      publicId: row.public_id,
      title: row.title,
      mediaType: row.media_type,
      year: row.year,
      format: row.format,
      nativeWork: Boolean(row.work_id),
      confidence,
      reasons,
      editions,
      targetVersion: [row.media_updated_at, row.work_updated_at, ...editions.flatMap((edition) => [edition.targetVersion, ...edition.ownedCopies.map((copy) => copy.updatedAt)])].join('|')
    };
  }).sort((a, b) => {
    const rank = { high: 0, medium: 1, review: 2 };
    return rank[a.confidence] - rank[b.confidence] || Number(Boolean(b.nativeWork)) - Number(Boolean(a.nativeWork)) || a.mediaId - b.mediaId;
  }).slice(0, 5);

  const highCount = candidates.filter((candidate) => candidate.confidence === 'high').length;
  const suggestedOutcome = candidates.length === 0 ? 'create' : (highCount === 1 || (highCount === 0 && candidates.length === 1) ? 'link' : 'conflict');
  const snapshot = { version: 1, candidates, suggestedOutcome };
  return { ...snapshot, planHash: hashSnapshot(snapshot), evaluatedAt: new Date().toISOString() };
}

function candidateKeys(snapshot) {
  const keys = new Set(['create:new']);
  for (const candidate of snapshot?.candidates || []) {
    keys.add(candidate.candidateKey);
    for (const edition of candidate.editions || []) {
      if (edition.formatConflict) continue;
      keys.add(edition.candidateKey);
      for (const copy of edition.ownedCopies || []) keys.add(copy.candidateKey);
    }
  }
  return keys;
}

module.exports = { buildStagedMatchSnapshot, candidateKeys, hashSnapshot, normalizeIdentifier, normalizeTitle };
