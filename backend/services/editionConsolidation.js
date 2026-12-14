'use strict';

const { createHash } = require('node:crypto');
const { normalizeOwnedFormats } = require('./mediaFormats');
const { normalizeIsbn } = require('./importIdentifiers');

const EDITION_CONSOLIDATION_TYPES = ['movie', 'book', 'comic_book'];
const BARCODE_SCHEMES = new Set(['gs1.upc', 'gs1.ean']);
const ISBN_SCHEMES = new Set(['isbn', 'isbn.10', 'isbn.13']);
const BOOK_FILE_FORMATS = new Set(['epub', 'pdf']);

function fail(message, status = 409) {
  throw Object.assign(new Error(message), { status });
}

async function lockEditionWork(db, scope, mediaId) {
  const result = await db.query(
    `SELECT w.id, m.media_type FROM collection_works w JOIN media m ON m.id = w.media_id
      AND m.space_id = w.space_id AND m.library_id = w.library_id
      WHERE w.space_id=$1 AND w.library_id=$2 AND w.media_id=$3 AND m.media_type=ANY($4::text[])
      FOR UPDATE OF m, w`, [scope.spaceId, scope.libraryId, mediaId, EDITION_CONSOLIDATION_TYPES]
  );
  if (!result.rowCount) fail('Work not found in the active library.', 404);
  return result.rows[0];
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
    `SELECT c.*, compared.edition_name AS compared_name, applied.name AS applied_name, undone.name AS undone_name,
        EXTRACT(EPOCH FROM c.applied_at) AS applied_order, EXTRACT(EPOCH FROM c.undone_at) AS undone_order
      FROM edition_consolidations c
      JOIN collection_editions compared ON compared.id=c.compared_id
       AND compared.space_id=c.space_id AND compared.library_id=c.library_id
      LEFT JOIN users applied ON applied.id=c.applied_by
      LEFT JOIN users undone ON undone.id=c.undone_by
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
    country: row.country,
    consolidated: Boolean(row.consolidated)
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

function historyEdition(edition) {
  const { id, name, format, provider, product_id } = publicEdition(edition);
  return { id, name, format, provider, product_id };
}

function historySummary(editions, copyCount, reason) {
  return { editions: editions.map(historyEdition), copy_count: copyCount, reason };
}

function publicHistory(receipts, rows, undoable) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return receipts
    .flatMap((receipt) => [
      { receipt, action: 'merge', at: receipt.applied_at, order: receipt.applied_order, summary: receipt.applied_summary },
      ...(receipt.undone_at
        ? [{ receipt, action: 'undo', at: receipt.undone_at, order: receipt.undone_order, summary: receipt.undone_summary }]
        : [])
    ])
    .sort((a, b) => Number(a.order) - Number(b.order) || Number(a.action === 'undo') - Number(b.action === 'undo'))
    .map(({ receipt, action, at, summary }) => ({
      operation_id: receipt.id,
      action,
      occurred_at: at,
      editions: summary?.editions ?? [receipt.survivor_id, receipt.compared_id].map((id) => historyEdition(byId.get(id) || { id })),
      copy_count: summary?.copy_count ?? null,
      reviewer_name: (action === 'merge' ? receipt.applied_name : receipt.undone_name) ?? null,
      reason: summary?.reason ?? null,
      undo_available: action === 'merge' && undoable.has(receipt.id)
    }));
}

function reviewedFormats(mediaType, row) {
  const formats = normalizeOwnedFormats(mediaType, row.owned_formats, row.format_label).sort();
  if (mediaType === 'book') {
    const fileFormat = String(row.format_label || '').trim().toLowerCase();
    const ownedFormats = (row.owned_formats || []).map((value) => String(value ?? '').trim().toLowerCase()).filter(Boolean);
    if (BOOK_FILE_FORMATS.has(fileFormat)) {
      return ownedFormats.every((value) => value === fileFormat || value === 'digital') ? [fileFormat] : [];
    }
    if (ownedFormats.some((value) => BOOK_FILE_FORMATS.has(value))) return [];
  }
  return mediaType === 'movie' ? formats.filter((value) => value !== 'digital') : formats;
}

function parseComicBarcode(value) {
  const digits = String(value ?? '').replace(/[\s-]/g, '');
  if (!/^(?:\d{12,13}|\d{17,18})$/.test(digits)) return null;
  const hasSupplement = digits.length > 13;
  const base = (hasSupplement ? digits.slice(0, -5) : digits).padStart(13, '0');
  const sum = [...base].reverse().reduce((total, digit, index) => total + Number(digit) * (index % 2 ? 3 : 1), 0);
  if (sum % 10) return null;
  return { base, release: hasSupplement ? base + digits.slice(-5) : null };
}

function checkComicRelease(rows, identifiers, blockers) {
  const bases = new Set();
  const releases = new Set();
  const editionsWithRelease = new Set();
  for (const identifier of identifiers) {
    if (!BARCODE_SCHEMES.has(identifier.identifier_scheme)) continue;
    const barcode = parseComicBarcode(identifier.identifier_value_normalized);
    if (!barcode) continue;
    bases.add(barcode.base);
    if (barcode.release) {
      releases.add(barcode.release);
      editionsWithRelease.add(identifier.edition_id);
    }
  }
  if (bases.size > 1 || releases.size > 1) {
    blockers.push('The comic Editions have conflicting release barcodes.');
  } else if (rows.some(({ id, reviewed_at }) => !reviewed_at || !editionsWithRelease.has(id))) {
    blockers.push('Confirm the same full comic barcode, including its five-digit supplement, on every reviewed Edition.');
  }
}

function checkBookRelease(rows, identifiers, blockers) {
  const isbns = new Map(rows.map(({ id }) => [id, new Set()]));
  for (const identifier of identifiers) {
    if (!ISBN_SCHEMES.has(identifier.identifier_scheme)) continue;
    const isbn = normalizeIsbn(identifier.identifier_value_normalized);
    if (isbn) isbns.get(identifier.edition_id).add(isbn);
  }
  const shared = new Set([...isbns.values()].flatMap((values) => [...values]));
  if (shared.size > 1) {
    blockers.push('The Editions have conflicting ISBNs.');
  } else if (!shared.size || rows.some(({ id, reviewed_at }) => !reviewed_at || !isbns.get(id).size)) {
    blockers.push('Confirm the same valid ISBN on every reviewed Edition.');
  }
}

function reviewPair(mediaType, left, right, evidence, receipts) {
  const [first] = left;
  const [second] = right;
  const blockers = [];
  const leftIds = new Set(left.map(({ id }) => id));
  const active = receipts.filter(({ undone_at }) => !undone_at);
  if (active.some(({ compared_id }) => compared_id === first.id || compared_id === second.id)) {
    blockers.push('Choose visible Editions. Undo the current consolidation to review a hidden Edition separately.');
  }
  if (left.length > 1) blockers.push('Choose a separate surviving Edition and compare the existing group to it.');
  if ([...left, ...right].some((edition) => edition.source_provider === 'legacy_media')) {
    blockers.push('A legacy Edition establishes a format. Verify the exact release before consolidating it with another Edition.');
  }
  if (mediaType === 'book') checkBookRelease([...left, ...right], evidence.identifiers, blockers);
  if (mediaType === 'comic_book') checkComicRelease([...left, ...right], evidence.identifiers, blockers);
  for (const a of left) {
    for (const b of right) {
      const formats = reviewedFormats(mediaType, a);
      if (!formats.length || formats.join(',') !== reviewedFormats(mediaType, b).join(',') ||
          (mediaType !== 'movie' && (formats.length !== 1 || formats.includes('digital')))) {
        blockers.push(mediaType === 'book'
          ? 'Choose Editions with the same reviewed format. Digital books require EPUB or PDF.'
          : 'Choose Editions with the same reviewed physical format.');
      }
      if (a.country && b.country && a.country.trim().toLowerCase() !== b.country.trim().toLowerCase()) {
        blockers.push('The Editions have different release markets.');
      }
      if (a.source_provider === 'blu-ray.com' && b.source_provider === 'blu-ray.com' && a.source_item_id !== b.source_item_id) {
        blockers.push('The Editions have different Blu-ray.com product IDs.');
      }
    }
  }
  const leftIdentifiers = evidence.identifiers.filter((row) => leftIds.has(row.edition_id));
  const rightIdentifiers = evidence.identifiers.filter((row) => !leftIds.has(row.edition_id));
  const productSchemes = new Set([...BARCODE_SCHEMES, 'amazon.asin']);
  for (const identifier of leftIdentifiers) {
    if (mediaType === 'book' && ISBN_SCHEMES.has(identifier.identifier_scheme)) continue;
    if (mediaType === 'comic_book' && BARCODE_SCHEMES.has(identifier.identifier_scheme)) continue;
    if (rightIdentifiers.some((other) => other.identifier_scheme === identifier.identifier_scheme &&
      other.identifier_value_normalized !== identifier.identifier_value_normalized &&
      (productSchemes.has(identifier.identifier_scheme) ||
        (identifier.resolution_strength === 'exclusive' && other.resolution_strength === 'exclusive')))) {
      blockers.push(`The Editions have conflicting ${identifier.identifier_scheme} identifiers.`);
    }
  }
  const previousAttempts = receipts.filter((row) => row.undone_at && row.survivor_id === first.id && row.compared_id === second.id).map(({ id }) => id);
  const relevantReceipts = active.filter(({ survivor_id }) => [...left, ...right].some(({ id }) => id === survivor_id)).map(({ id }) => id);
  const visibleId = (sourceId) => leftIds.has(sourceId) ? first.id : second.id;
  return {
    survivor: publicEdition({ ...first, consolidated: left.length > 1 }),
    compared: publicEdition({ ...second, consolidated: right.length > 1 }),
    identifiers: evidence.identifiers.map(({ edition_id, identifier_scheme, identifier_value_normalized, source_provider }) => ({
      edition_id: visibleId(edition_id), scheme: identifier_scheme, value: identifier_value_normalized, provider: source_provider
    })),
    copies: evidence.copies.map(({ id, edition_id, ownership_status, condition_label, location }) => ({
      id, edition_id: visibleId(edition_id), ownership_status, condition: condition_label, location
    })),
    observation_count: evidence.observations.length,
    blockers: [...new Set(blockers)],
    fingerprint: createHash('sha256').update(JSON.stringify({ left, right, evidence, previousAttempts, relevantReceipts })).digest('hex')
  };
}

function editionGroup(root, rows, nextMember) {
  const group = [root];
  let memberId = nextMember.get(root.id);
  while (memberId) {
    group.push(rows.get(memberId));
    memberId = nextMember.get(memberId);
  }
  return group;
}

async function getEditionConsolidation(db, scope, mediaId, pair = null) {
  const { id: workId, media_type: mediaType } = await lockEditionWork(db, scope, mediaId);
  const rows = await readRows(db, scope, workId);
  const receipts = await readReceiptRows(db, scope, workId);
  const active = receipts.filter(({ undone_at }) => !undone_at);
  const hidden = new Set(active.map(({ compared_id }) => compared_id));
  const nextMember = new Map(active.map(({ survivor_id, compared_id }) => [survivor_id, compared_id]));
  if (!pair) {
    const operations = active.filter(({ survivor_id }) => !hidden.has(survivor_id)).map(publicReceipt);
    return {
      editions: rows.filter(({ id }) => !hidden.has(id)).map((row) => publicEdition({ ...row, consolidated: nextMember.has(row.id) })),
      operations,
      history: publicHistory(receipts, rows, new Set(operations.map(({ id }) => id)))
    };
  }
  const byId = new Map(rows.map((row) => [row.id, row]));
  const first = byId.get(pair.survivorId);
  const second = byId.get(pair.comparedId);
  if (!first || !second || first === second) fail('Choose two Editions from the same Work.', 404);
  const left = editionGroup(first, byId, nextMember);
  const right = editionGroup(second, byId, nextMember);
  const evidence = await readEvidence(db, scope, [...left, ...right].map(({ id }) => id));
  return { review: reviewPair(mediaType, left, right, evidence, receipts), receipts, members: [...left, ...right] };
}

async function applyEditionConsolidation(db, scope, actorId, mediaId, pair, fingerprint, reason = null) {
  const { review, receipts, members } = await getEditionConsolidation(db, scope, mediaId, pair);
  const prior = receipts.find((row) => row.fingerprint === fingerprint &&
    row.survivor_id === pair.survivorId && row.compared_id === pair.comparedId);
  if (prior) {
    if (prior.undone_at) fail('This preview was already applied and undone. Open a fresh preview.');
    return publicReceipt(prior);
  }
  if (review.fingerprint !== fingerprint) fail('Edition evidence changed after preview. Review it again before applying.');
  if (review.blockers.length) fail(review.blockers[0]);
  const result = await db.query(
    `INSERT INTO edition_consolidations (space_id,library_id,survivor_id,compared_id,fingerprint,applied_by,applied_at,applied_summary)
      VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp(),$7) RETURNING *`,
    [scope.spaceId, scope.libraryId, pair.survivorId, pair.comparedId, fingerprint, actorId,
      JSON.stringify(historySummary(members, review.copies.length, reason))]
  );
  return publicReceipt({ ...result.rows[0], compared_name: review.compared.name });
}

async function undoEditionConsolidation(db, scope, actorId, mediaId, operationId, reason = null) {
  const { id: workId } = await lockEditionWork(db, scope, mediaId);
  const receipts = await readReceiptRows(db, scope, workId);
  const receipt = receipts.find(({ id }) => id === operationId);
  if (!receipt) fail('Edition consolidation history was not found for this Work.', 404);
  if (receipt.undone_at) return publicReceipt(receipt);
  if (receipts.some((row) => !row.undone_at && row.compared_id === receipt.survivor_id)) {
    fail('Undo the newer Edition consolidation first.');
  }
  const rowsById = new Map((await readRows(db, scope, workId)).map((row) => [row.id, row]));
  const links = new Map(receipts.filter(({ undone_at }) => !undone_at).map(({ survivor_id, compared_id }) => [survivor_id, compared_id]));
  const members = editionGroup(rowsById.get(receipt.survivor_id), rowsById, links);
  const copies = await db.query(
    `SELECT id FROM owned_copies
       WHERE space_id=$1 AND library_id=$2 AND edition_id=ANY($3::uuid[]) ORDER BY id FOR UPDATE`,
    [scope.spaceId, scope.libraryId, members.map(({ id }) => id)]
  );
  const { rows } = await db.query(
    `UPDATE edition_consolidations SET undone_at=clock_timestamp(), undone_by=$1, undone_summary=$5
      WHERE id=$2 AND space_id=$3 AND library_id=$4 RETURNING *`,
    [actorId, operationId, scope.spaceId, scope.libraryId, JSON.stringify(historySummary(members, copies.rowCount, reason))]
  );
  return publicReceipt({ ...rows[0], compared_name: receipt.compared_name });
}

module.exports = { EDITION_CONSOLIDATION_TYPES, getEditionConsolidation, applyEditionConsolidation, undoEditionConsolidation };
