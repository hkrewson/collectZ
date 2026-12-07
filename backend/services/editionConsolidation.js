'use strict';

const { createHash } = require('node:crypto');
const { normalizeOwnedFormats } = require('./mediaFormats');

function fail(message, status = 409) {
  throw Object.assign(new Error(message), { status });
}

async function lockMovieWork(db, scope, mediaId) {
  const result = await db.query(
    `SELECT w.id FROM collection_works w JOIN media m ON m.id = w.media_id
      WHERE w.space_id=$1 AND w.library_id=$2 AND w.media_id=$3 AND m.media_type='movie'
      FOR UPDATE OF m, w`, [scope.spaceId, scope.libraryId, mediaId]
  );
  if (!result.rowCount) fail('Movie Work not found in the active library.', 404);
  return result.rows[0].id;
}

async function readRows(db, scope, workId) {
  // Lock both Editions before reading dependent rows. New copy/identifier/
  // observation links take a foreign-key lock on their source Edition.
  return (await db.query(
    `SELECT e.*, e.xmin::text AS revision FROM collection_editions e
      WHERE e.space_id=$1 AND e.library_id=$2 AND e.work_id=$3 ORDER BY e.id FOR UPDATE`,
    [scope.spaceId, scope.libraryId, workId]
  )).rows;
}

async function readReceiptRows(db, scope, workId) {
  return (await db.query(
    `SELECT c.*, compared.edition_name AS compared_name
      FROM edition_consolidations c
      JOIN collection_editions compared ON compared.id=c.compared_id
       AND compared.space_id=c.space_id AND compared.library_id=c.library_id
      WHERE c.space_id=$1 AND c.library_id=$2 AND compared.work_id=$3
      ORDER BY c.applied_at DESC, c.id`,
    [scope.spaceId, scope.libraryId, workId]
  )).rows;
}

async function readEvidence(db, scope, ids) {
  const params = [scope.spaceId, scope.libraryId, ids];
  const identifiers = (await db.query(
    `SELECT id, edition_id, identifier_scheme, identifier_value_normalized, resolution_strength, source_provider
       FROM collection_object_identifiers
      WHERE space_id=$1 AND library_id=$2 AND edition_id=ANY($3::uuid[]) ORDER BY id FOR UPDATE`, params
  )).rows;
  const copies = (await db.query(
    `SELECT id, edition_id, ownership_status, condition_label, location, acquisition_notes, updated_at, xmin::text AS revision
       FROM owned_copies WHERE space_id=$1 AND library_id=$2 AND edition_id=ANY($3::uuid[]) ORDER BY id FOR UPDATE`, params
  )).rows;
  const observations = (await db.query(
    `SELECT id, edition_id, source_provider FROM edition_source_observations
      WHERE space_id=$1 AND library_id=$2 AND edition_id=ANY($3::uuid[]) ORDER BY id`, params
  )).rows;
  return { identifiers, copies, observations };
}

function publicEdition(row) {
  return {
    id: row.id,
    name: row.edition_name || row.release_title || row.format_label || 'Edition',
    format: row.format_label,
    provider: row.source_provider,
    product_id: row.source_item_id,
    country: row.country
  };
}

function publicReceipt(row) {
  return {
    id: row.id,
    survivor_id: row.survivor_id,
    compared_id: row.compared_id,
    compared_name: row.compared_name,
    applied_at: row.applied_at,
    undone: Boolean(row.undone_at)
  };
}

function physicalFormats(row) {
  return normalizeOwnedFormats('movie', row.owned_formats, row.format_label).filter((value) => value !== 'digital').sort();
}

function reviewPair(first, second, evidence, receipts) {
  const blockers = [];
  if ([first, second].some((edition) => edition.source_provider === 'legacy_media')) {
    blockers.push('A legacy Edition establishes a format. Verify the exact release before consolidating it with another Edition.');
  }
  const formats = physicalFormats(first);
  if (!formats.length || formats.join(',') !== physicalFormats(second).join(',')) {
    blockers.push('Choose Editions with the same reviewed physical format.');
  }
  if (first.country && second.country && first.country.trim().toLowerCase() !== second.country.trim().toLowerCase()) {
    blockers.push('The Editions have different release markets.');
  }
  if (first.source_provider === 'blu-ray.com' && second.source_provider === 'blu-ray.com' && first.source_item_id !== second.source_item_id) {
    blockers.push('The Editions have different Blu-ray.com product IDs.');
  }
  const left = evidence.identifiers.filter((row) => row.edition_id === first.id);
  const right = evidence.identifiers.filter((row) => row.edition_id === second.id);
  const productSchemes = new Set(['gs1.upc', 'gs1.ean', 'amazon.asin']);
  for (const identifier of left) {
    if (right.some((other) => other.identifier_scheme === identifier.identifier_scheme &&
      other.identifier_value_normalized !== identifier.identifier_value_normalized &&
      (productSchemes.has(identifier.identifier_scheme) ||
        (identifier.resolution_strength === 'exclusive' && other.resolution_strength === 'exclusive')))) {
      blockers.push(`The Editions have conflicting ${identifier.identifier_scheme} identifiers.`);
    }
  }
  if (receipts.some((row) => !row.undone_at && [row.survivor_id, row.compared_id].some((id) => id === first.id || id === second.id))) {
    blockers.push('Undo the current consolidation before comparing either of these Editions again.');
  }
  const previousAttempts = receipts.filter((row) => row.undone_at && row.survivor_id === first.id && row.compared_id === second.id).map(({ id }) => id);
  return {
    survivor: publicEdition(first),
    compared: publicEdition(second),
    identifiers: evidence.identifiers.map(({ edition_id, identifier_scheme, identifier_value_normalized, source_provider }) => ({
      edition_id, scheme: identifier_scheme, value: identifier_value_normalized, provider: source_provider
    })),
    copies: evidence.copies.map(({ id, edition_id, ownership_status, condition_label, location }) => ({
      id, edition_id, ownership_status, condition: condition_label, location
    })),
    observation_count: evidence.observations.length,
    blockers: [...new Set(blockers)],
    fingerprint: createHash('sha256').update(JSON.stringify({ first, second, evidence, previousAttempts })).digest('hex')
  };
}

async function getEditionConsolidation(db, scope, mediaId, pair = null) {
  const workId = await lockMovieWork(db, scope, mediaId);
  const rows = await readRows(db, scope, workId);
  const receipts = await readReceiptRows(db, scope, workId);
  if (!pair) {
    const active = receipts.filter(({ undone_at }) => !undone_at);
    const grouped = new Set(active.flatMap(({ survivor_id, compared_id }) => [survivor_id, compared_id]));
    return { editions: rows.filter(({ id }) => !grouped.has(id)).map(publicEdition), operations: active.map(publicReceipt) };
  }
  const first = rows.find(({ id }) => id === pair.survivorId);
  const second = rows.find(({ id }) => id === pair.comparedId);
  if (!first || !second || first === second) fail('Choose two Editions from the same Work.', 404);
  const evidence = await readEvidence(db, scope, [first.id, second.id]);
  return { review: reviewPair(first, second, evidence, receipts), receipts };
}

async function applyEditionConsolidation(db, scope, actorId, mediaId, pair, fingerprint) {
  const { review, receipts } = await getEditionConsolidation(db, scope, mediaId, pair);
  const prior = receipts.find((row) => row.fingerprint === fingerprint &&
    row.survivor_id === pair.survivorId && row.compared_id === pair.comparedId);
  if (prior) {
    if (prior.undone_at) fail('This preview was already applied and undone. Open a fresh preview.');
    return publicReceipt(prior);
  }
  if (review.fingerprint !== fingerprint) fail('Edition evidence changed after preview. Review it again before applying.');
  if (review.blockers.length) fail(review.blockers[0]);
  const result = await db.query(
    `INSERT INTO edition_consolidations (space_id,library_id,survivor_id,compared_id,fingerprint,applied_by)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [scope.spaceId, scope.libraryId, pair.survivorId, pair.comparedId, fingerprint, actorId]
  );
  return publicReceipt({ ...result.rows[0], compared_name: review.compared.name });
}

async function undoEditionConsolidation(db, scope, actorId, mediaId, operationId) {
  const workId = await lockMovieWork(db, scope, mediaId);
  const receipts = await readReceiptRows(db, scope, workId);
  const receipt = receipts.find(({ id }) => id === operationId);
  if (!receipt) fail('Edition consolidation history was not found for this Work.', 404);
  if (receipt.undone_at) return publicReceipt(receipt);
  const { rows } = await db.query(
    `UPDATE edition_consolidations SET undone_at=CURRENT_TIMESTAMP, undone_by=$1
      WHERE id=$2 AND space_id=$3 AND library_id=$4 RETURNING *`,
    [actorId, operationId, scope.spaceId, scope.libraryId]
  );
  return publicReceipt({ ...rows[0], compared_name: receipt.compared_name });
}

module.exports = { getEditionConsolidation, applyEditionConsolidation, undoEditionConsolidation };
