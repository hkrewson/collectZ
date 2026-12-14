'use strict';

const { normalizeIdentifier } = require('./importStagingReview');
const { hasBookEditionFormatConflict } = require('./mediaFormats');

function clean(value, limit = 500) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);
}

function optionalNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function compactDetails(details) {
  return Object.fromEntries(
    Object.entries(details || {})
      .map(([key, value]) => [key, clean(value)])
      .filter(([, value]) => value)
  );
}

function findSelectedCandidate(snapshot, candidateKey) {
  if (candidateKey === 'create:new') {
    return { candidateKey, targetKind: 'create', plannedAction: 'create', mediaId: null, workId: null, editionId: null, copyId: null };
  }
  for (const candidate of snapshot?.candidates || []) {
    if (candidate.candidateKey === candidateKey) {
      return {
        candidateKey,
        targetKind: candidate.targetKind,
        plannedAction: candidate.targetKind === 'work' ? 'link_work' : 'link_media',
        mediaId: Number(candidate.mediaId) || null,
        workId: candidate.workId || null,
        editionId: null,
        copyId: null
      };
    }
    for (const edition of candidate.editions || []) {
      if (edition.formatConflict) continue;
      if (edition.candidateKey === candidateKey) {
        return {
          candidateKey,
          targetKind: 'edition',
          plannedAction: 'link_edition',
          mediaId: Number(candidate.mediaId) || null,
          workId: candidate.workId || null,
          editionId: edition.id,
          copyId: null
        };
      }
      const copy = (edition.ownedCopies || []).find((entry) => entry.candidateKey === candidateKey);
      if (copy) {
        return {
          candidateKey,
          targetKind: 'owned_copy',
          plannedAction: 'link_copy',
          mediaId: Number(candidate.mediaId) || null,
          workId: candidate.workId || null,
          editionId: edition.id,
          copyId: copy.id,
          sourceEditionId: copy.sourceEditionId || edition.id
        };
      }
    }
  }
  return null;
}

function plannedActionFromKey(candidateKey) {
  if (candidateKey === 'create:new') return 'create';
  if (String(candidateKey).startsWith('work:')) return 'link_work';
  if (String(candidateKey).startsWith('media:')) return 'link_media';
  if (String(candidateKey).startsWith('edition:')) return 'link_edition';
  if (String(candidateKey).startsWith('copy:')) return 'link_copy';
  return 'link_media';
}

function buildStagedImportItem(normalized, scope) {
  const mediaType = clean(normalized?.media_type, 40);
  const creator = clean(normalized?.creator);
  const identifiers = normalized?.identifiers || {};
  const typeDetails = compactDetails(normalized?.details);
  if (creator) {
    if (['book', 'comic_book'].includes(mediaType)) typeDetails.author = creator;
    else if (mediaType === 'audio') typeDetails.artist = creator;
    else if (mediaType === 'game' && !typeDetails.developer) typeDetails.developer = creator;
  }
  if (clean(normalized?.external_url, 2000) && !['movie', 'tv_series', 'tv_episode'].includes(mediaType)) {
    typeDetails.provider_external_url = clean(normalized.external_url, 2000);
  }
  if (clean(identifiers.isbn, 80)) typeDetails.isbn = clean(identifiers.isbn, 80);
  if (clean(identifiers.asin, 80)) typeDetails.asin = clean(identifiers.asin, 80);
  if (clean(normalized?.edition, 255)) typeDetails.edition = clean(normalized.edition, 255);
  return {
    title: clean(normalized?.title),
    media_type: mediaType,
    original_title: clean(normalized?.original_title) || null,
    release_date: clean(normalized?.release_date, 10) || null,
    year: Number(normalized?.year) || null,
    format: clean(normalized?.format, 120) || null,
    owned_formats: Array.isArray(normalized?.owned_formats)
      ? normalized.owned_formats.map((value) => clean(value, 120).toLowerCase()).filter(Boolean)
      : (clean(normalized?.format, 120) ? [clean(normalized.format, 120).toLowerCase()] : []),
    genre: clean(normalized?.genre) || null,
    director: clean(normalized?.director) || (['movie', 'tv_series', 'tv_episode'].includes(mediaType) ? creator || null : null),
    cast: clean(normalized?.cast, 2000) || null,
    rating: optionalNumber(normalized?.rating),
    user_rating: optionalNumber(normalized?.user_rating),
    tmdb_url: ['movie', 'tv_series', 'tv_episode'].includes(mediaType) ? clean(normalized?.external_url, 2000) || null : null,
    poster_path: clean(normalized?.image_url, 2000) || null,
    overview: clean(normalized?.overview, 5000) || null,
    runtime: optionalNumber(normalized?.runtime),
    notes: clean(normalized?.notes, 2000) || null,
    upc: clean(identifiers.upc, 80) || null,
    signed_by: clean(normalized?.signed_by) || null,
    signed_role: clean(normalized?.signed_role, 120) || null,
    signed_on: clean(normalized?.signed_on, 10) || null,
    signed_at: clean(normalized?.signed_at) || null,
    location: clean(normalized?.location, 255) || null,
    type_details: typeDetails,
    space_id: scope.spaceId,
    library_id: scope.libraryId
  };
}

function workKind(mediaType) {
  if (mediaType === 'tv_episode') return 'tv_series';
  return ['movie', 'tv_series', 'book', 'comic_book', 'audio', 'game'].includes(mediaType) ? mediaType : 'other';
}

function stagedEditionIdentifiers(normalized) {
  const identifiers = normalized?.identifiers || {};
  return [
    { scheme: 'isbn', raw: clean(identifiers.isbn, 80), normalized: normalizeIdentifier('isbn', identifiers.isbn) },
    { scheme: 'gs1.upc', raw: clean(identifiers.upc, 80), normalized: normalizeIdentifier('upc', identifiers.upc) },
    { scheme: 'amazon.asin', raw: clean(identifiers.asin, 80), normalized: normalizeIdentifier('asin', identifiers.asin) }
  ].filter((entry) => entry.raw && entry.normalized);
}

function needsNativeEdition(normalized, selected) {
  return Boolean(
    selected?.editionId
    || clean(normalized?.edition, 255)
    || clean(normalized?.format, 120)
    || clean(normalized?.release_date, 10)
    || stagedEditionIdentifiers(normalized).length
  );
}

async function ensureStagedNativeTargets(client, { scope, actorUserId, batchId, rowId, mediaId, normalized, selected }) {
  let workId = selected?.workId || null;
  if (workId) {
    const current = await client.query(
      `SELECT w.id FROM media m JOIN collection_works w
         ON w.media_id=m.id AND w.space_id=m.space_id AND w.library_id=m.library_id
        WHERE w.id=$1 AND m.id=$2 AND m.space_id=$3 AND m.library_id=$4
        FOR UPDATE OF m, w`,
      [workId, mediaId, scope.spaceId, scope.libraryId]
    );
    if (!current.rowCount) throw Object.assign(new Error('The selected Work no longer owns the matched record.'), { code: 'STALE_TARGET' });
  } else {
    const inserted = await client.query(
      `
      INSERT INTO collection_works (space_id,library_id,media_id,work_kind,created_by)
      VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (space_id,library_id,media_id) DO UPDATE SET work_kind=collection_works.work_kind
      RETURNING id`,
      [scope.spaceId, scope.libraryId, mediaId, workKind(normalized.media_type), actorUserId]
    );
    workId = inserted.rows[0]?.id;
  }

  let editionId = selected?.editionId || null;
  let copyId = selected?.copyId || null;
  if (editionId) {
    const visibleEditionId = editionId;
    if (copyId) editionId = selected.sourceEditionId;
    const current = await client.query(
      `SELECT e.format_label FROM collection_editions e
         JOIN collection_edition_membership member ON member.source_id=e.id AND member.edition_id=$5
        WHERE e.id=$1 AND e.work_id=$2 AND e.space_id=$3 AND e.library_id=$4
        FOR UPDATE OF e`,
      [editionId, workId, scope.spaceId, scope.libraryId, visibleEditionId]
    );
    if (!current.rowCount) throw Object.assign(new Error('The selected Edition no longer belongs to this Work.'), { code: 'STALE_TARGET' });
    if (hasBookEditionFormatConflict(normalized.media_type, normalized.format, current.rows[0].format_label)) {
      throw Object.assign(new Error('The proposed format no longer matches the selected Edition.'), { code: 'STALE_TARGET' });
    }
    if (copyId) {
      const copy = await client.query(
        `SELECT id FROM owned_copies WHERE id=$1 AND edition_id=$2 AND space_id=$3 AND library_id=$4 FOR SHARE`,
        [copyId, editionId, scope.spaceId, scope.libraryId]
      );
      if (!copy.rowCount) throw Object.assign(new Error('The selected copy no longer belongs to the reviewed Edition.'), { code: 'STALE_TARGET' });
    }
    await client.query(
      `UPDATE collection_editions
          SET edition_name=COALESCE(edition_name,$2),
              release_date=COALESCE(release_date,$3::date),
              format_label=COALESCE(format_label,$4),
              owned_formats=CASE WHEN cardinality(owned_formats)=0 THEN $5::text[] ELSE owned_formats END,
              technical_facts=technical_facts || $6::jsonb,
              reviewed_at=CURRENT_TIMESTAMP,reviewed_by=$7
        WHERE id=$1`,
      [editionId, clean(normalized?.edition, 255) || null, clean(normalized?.release_date, 10) || null,
        clean(normalized?.format, 120) || null, Array.isArray(normalized?.owned_formats) ? normalized.owned_formats : [],
        JSON.stringify(compactDetails(normalized?.details)), actorUserId]
    );
  } else if (needsNativeEdition(normalized, selected)) {
    const sourceItemId = `staged:${batchId}:${rowId}`;
    const formats = clean(normalized?.format, 120) ? [clean(normalized.format, 120).toLowerCase()] : [];
    const edition = await client.query(
      `
      INSERT INTO collection_editions
        (space_id,library_id,work_id,source_provider,source_item_id,edition_name,release_date,format_label,owned_formats,technical_facts,reviewed_at,reviewed_by)
      VALUES ($1,$2,$3,'file_import',$4,$5,$6::date,$7,$8::text[],$9::jsonb,CURRENT_TIMESTAMP,$10)
      ON CONFLICT (space_id,library_id,source_provider,source_item_id) DO UPDATE
        SET reviewed_at=CURRENT_TIMESTAMP,reviewed_by=EXCLUDED.reviewed_by
      WHERE collection_editions.work_id=EXCLUDED.work_id
      RETURNING id`,
      [
        scope.spaceId,
        scope.libraryId,
        workId,
        sourceItemId,
        clean(normalized?.edition, 255) || null,
        clean(normalized?.release_date, 10) || null,
        clean(normalized?.format, 120) || null,
        Array.isArray(normalized?.owned_formats) && normalized.owned_formats.length ? normalized.owned_formats : formats,
        JSON.stringify(compactDetails(normalized?.details)),
        actorUserId
      ]
    );
    if (!edition.rowCount)
      throw Object.assign(new Error('This staged Edition is already attached to another Work.'), { code: 'TARGET_CONFLICT' });
    editionId = edition.rows[0].id;
  }

  if (editionId && !copyId) {
    const sourceItemKey = `staged:${batchId}:${rowId}`;
    const copy = await client.query(
      `
      INSERT INTO owned_copies
        (space_id,library_id,edition_id,ownership_status,source_kind,source_item_key,location,acquisition_notes,created_by)
      VALUES ($1,$2,$3,'owned','file_import_row',$4,$5,$6,$7)
      ON CONFLICT (space_id,library_id,source_kind,source_item_key) DO UPDATE
        SET ownership_status='owned',updated_at=CURRENT_TIMESTAMP
      WHERE owned_copies.edition_id=EXCLUDED.edition_id
      RETURNING id`,
      [scope.spaceId, scope.libraryId, editionId, sourceItemKey, clean(normalized?.location, 255) || null,
        clean(normalized?.notes, 2000) || null, actorUserId]
    );
    if (!copy.rowCount)
      throw Object.assign(new Error('This staged row already created a copy for another Edition.'), { code: 'TARGET_CONFLICT' });
    copyId = copy.rows[0].id;
  }

  if (editionId) {
    for (const identifier of stagedEditionIdentifiers(normalized)) {
      await client.query(
        `
        INSERT INTO collection_object_identifiers
          (space_id,library_id,target_kind,edition_id,identifier_scheme,identifier_value_raw,
           identifier_value_normalized,resolution_strength,source_provider,created_by,updated_by)
        VALUES ($1,$2,'edition',$3,$4,$5,$6,'corroborating','file_import',$7,$7)
        ON CONFLICT DO NOTHING`,
        [scope.spaceId, scope.libraryId, editionId, identifier.scheme, identifier.raw, identifier.normalized, actorUserId]
      );
    }
  }
  return { workId, editionId, copyId };
}

function safeApplyFailure(error) {
  const known = new Map([
    ['STALE_TARGET', 'The selected target changed; refresh matching and review this row again.'],
    ['TARGET_CONFLICT', 'The selected target conflicts with an existing reviewed relationship.'],
    ['CANONICAL_OBJECT_NOT_FOUND', 'The selected collection record is no longer available.']
  ]);
  const code = known.has(error?.code) ? error.code : 'APPLY_FAILED';
  return { code, message: known.get(code) || 'The row could not be applied. Review it and try again.' };
}

module.exports = {
  buildStagedImportItem,
  ensureStagedNativeTargets,
  findSelectedCandidate,
  needsNativeEdition,
  plannedActionFromKey,
  safeApplyFailure,
  stagedEditionIdentifiers,
  workKind
};
