'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { normalizeOwnedFormats, getOwnedFormatLabel } = require('./mediaFormats');
const { resolveRelationshipOwner } = require('./objectRelationships');
const { mergeDuplicateIntoCanonical, revertDuplicateAttachIntoSeparateRow } = require('../scripts/repair-book-comic-duplicates');

// These projections have mutable links to the movie but independent identity.
const MEDIA_LINKS = {
  capture_items: 'linked_media_id',
  wanted_items: 'linked_media_id'
};
const WORK_LINKS = ['collection_editions', 'collection_object_identifiers', 'collection_work_user_states'];
const WORK_METADATA_FIELDS = ['original_title', 'overview'];
const WORK_CONSOLIDATION_TYPES = ['movie', 'comic_book', 'book'];

function fail(message, status = 409) {
  throw Object.assign(new Error(message), { status });
}

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

async function loadWorkPair(db, scope, survivorId, comparedId, lock = false) {
  const result = await db.query(
    `SELECT m.*, m.xmin::text AS revision FROM media m
      WHERE space_id = $1 AND library_id = $2 AND id = ANY($3::int[]) AND media_type = ANY($4::text[])
      ORDER BY id ${lock ? 'FOR UPDATE' : ''}`,
    [scope.spaceId, scope.libraryId, [survivorId, comparedId], WORK_CONSOLIDATION_TYPES]
  );
  const survivor = result.rows.find((row) => row.id === survivorId);
  const compared = result.rows.find((row) => row.id === comparedId && row.media_type === survivor?.media_type);
  return [survivor, compared];
}

async function readWorkGraph(db, scope, mediaId, lock) {
  const [spaceId, libraryId] = [scope.spaceId, scope.libraryId];
  const locking = lock ? 'FOR UPDATE' : '';
  const work = (await db.query(
    `SELECT * FROM collection_works WHERE space_id = $1 AND library_id = $2 AND media_id = $3 ${locking}`,
    [spaceId, libraryId, mediaId]
  )).rows[0] || null;
  const links = {};
  for (const table of WORK_LINKS) {
    links[table] = work ? (await db.query(
      `SELECT * FROM ${table} WHERE space_id = $1 AND library_id = $2 AND work_id = $3 ORDER BY id ${locking}`,
      [spaceId, libraryId, work.id]
    )).rows : [];
  }
  const editionIds = links.collection_editions.map(({ id }) => id);
  const copies = (await db.query(
    `SELECT * FROM owned_copies WHERE space_id = $1 AND library_id = $2 AND edition_id = ANY($3::uuid[])
      ORDER BY id ${locking}`, [spaceId, libraryId, editionIds]
  )).rows;
  const sources = (await db.query(
    `SELECT id, edition_id, identifier_scheme, identifier_value_normalized, resolution_strength, xmin::text AS revision
       FROM collection_object_identifiers
      WHERE space_id = $1 AND library_id = $2 AND edition_id = ANY($3::uuid[]) ORDER BY id ${locking}`,
    [spaceId, libraryId, editionIds]
  )).rows;
  const observations = (await db.query(
    `SELECT id FROM edition_source_observations
      WHERE space_id = $1 AND library_id = $2 AND edition_id = ANY($3::uuid[]) ORDER BY id`,
    [spaceId, libraryId, editionIds]
  )).rows;
  const mediaLinks = {};
  for (const [table, column] of Object.entries(MEDIA_LINKS)) {
    mediaLinks[table] = (await db.query(
      `SELECT id, xmin::text AS revision FROM ${table}
        WHERE space_id = $1 AND library_id = $2 AND ${column} = $3 ORDER BY id ${locking}`,
      [spaceId, libraryId, mediaId]
    )).rows;
  }
  const compatibility = {};
  for (const table of ['media_metadata', 'media_variants', 'collection_items', 'canonical_media_field_controls', 'external_media_identities']) {
    compatibility[table] = (await db.query(
      `SELECT xmin::text AS revision, to_jsonb(t) AS row FROM ${table} t WHERE media_id = $1
        ORDER BY to_jsonb(t)::text ${locking}`, [mediaId]
    )).rows;
  }
  return { work, links, mediaLinks, copies, sources, observations, compatibility };
}

async function hasActiveEditionConsolidation(db, editionIds) {
  if (!editionIds.length) return false;
  return (await db.query(
    `SELECT 1 FROM edition_consolidations WHERE undone_at IS NULL
      AND (survivor_id = ANY($1::uuid[]) OR compared_id = ANY($1::uuid[])) LIMIT 1`,
    [editionIds]
  )).rowCount > 0;
}

function proposeLegacyEdition(survivor, compared, first, second) {
  const left = first.links.collection_editions;
  const right = second.links.collection_editions;
  if (Boolean(left.length) === Boolean(right.length)) return null;
  const legacy = left.length ? compared : survivor;
  const reviewed = left.length ? left : right;
  const formats = normalizeOwnedFormats('movie', [...(legacy.owned_formats || []), legacy.format]);
  const [format] = formats;
  if (formats.length !== 1 || format === 'digital') return null;
  if (reviewed.some((edition) => {
    const physical = normalizeOwnedFormats('movie', edition.owned_formats, edition.format_label).filter((value) => value !== 'digital');
    return !physical.length || physical.includes(format);
  })) return null;
  return { media_id: legacy.id, title: legacy.title, format, format_label: getOwnedFormatLabel('movie', format) };
}

async function createLegacyEdition(db, scope, actorId, workId, legacy, publicId) {
  return (await db.query(
    `INSERT INTO collection_editions AS e
       (space_id, library_id, work_id, source_provider, source_item_id, edition_name, format_label, owned_formats, reviewed_at, reviewed_by)
     VALUES ($1, $2, $3, 'legacy_media', $4, $5, $6, ARRAY[$7::text], CURRENT_TIMESTAMP, $8)
     RETURNING to_jsonb(e) AS snapshot`,
    [scope.spaceId, scope.libraryId, workId, publicId, `Legacy ${legacy.format_label}`, legacy.format_label, legacy.format, actorId]
  )).rows[0].snapshot;
}

async function removeLegacyEdition(db, scope, edition) {
  const params = [edition.id, scope.spaceId, scope.libraryId];
  // Moving the Edition between Works bumps updated_at. Compare its actual saved fields.
  // Serialize with FK inserts so no dependent record can be added after the checks.
  const current = await db.query(
    `SELECT id FROM collection_editions e WHERE id = $1 AND space_id = $2 AND library_id = $3
        AND to_jsonb(e) - 'updated_at' = $4::jsonb - 'updated_at' FOR UPDATE`, [...params, edition]
  );
  if (!current.rowCount) fail('The adopted legacy Edition changed. Review its later edits before undoing.');
  const { rows: [linked] } = await db.query(
    `SELECT EXISTS (SELECT 1 FROM owned_copies WHERE edition_id = $1)
         OR EXISTS (SELECT 1 FROM edition_source_observations WHERE edition_id = $1)
         OR EXISTS (SELECT 1 FROM collection_object_identifiers WHERE edition_id = $1)
         OR EXISTS (SELECT 1 FROM wanted_items WHERE linked_edition_id = $1)
         OR EXISTS (SELECT 1 FROM edition_consolidations WHERE survivor_id = $1 OR compared_id = $1) AS present`,
    [edition.id]
  );
  if (linked.present) fail('The adopted legacy Edition has later links. Review those records before undoing.');
  await db.query('DELETE FROM collection_editions WHERE id = $1 AND space_id = $2 AND library_id = $3', params);
}

async function previewWorkRelationships(db, scope, survivorId, comparedId, lock) {
  const { rows } = await db.query(
    `SELECT id, source_type, source_id, target_type, target_id, relationship_type,
            label, library_id, archived_at, xmin::text AS revision
       FROM object_relationships
      WHERE space_id = $1 AND (
        (source_type = 'media' AND source_id = ANY($2::int[]))
        OR (target_type = 'media' AND target_id = ANY($2::int[]))
      )
      ORDER BY id ${lock ? 'FOR UPDATE' : ''}`,
    [scope.spaceId, [survivorId, comparedId]]
  );
  const links = [];
  const moves = [];
  let unavailableCount = 0;
  const owners = new Map();
  const linkKey = (sourceType, sourceId, targetType, targetId, kind) =>
    `${sourceType}:${sourceId}:${targetType}:${targetId}:${kind}`;
  const activeKeys = new Set(rows.filter((row) => !row.archived_at).map((row) =>
    linkKey(row.source_type, row.source_id, row.target_type, row.target_id, row.relationship_type)));
  const hasEndpoint = (type, id, movieId) => type === 'media' && id === movieId;
  for (const row of rows) {
    const outgoing = hasEndpoint(row.source_type, row.source_id, comparedId);
    if (!outgoing && !hasEndpoint(row.target_type, row.target_id, comparedId)) continue;
    const ownerType = outgoing ? row.target_type : row.source_type;
    const ownerId = outgoing ? row.target_id : row.source_id;
    if (row.library_id !== scope.libraryId || row.archived_at) {
      unavailableCount += 1;
      continue;
    }
    const ownerKey = `${ownerType}:${ownerId}`;
    if (!owners.has(ownerKey)) {
      const owner = await resolveRelationshipOwner(db, { ownerType, ownerId, scopeContext: scope }).catch((error) => {
        if (error.status !== 404) throw error;
        return null;
      });
      owners.set(ownerKey, owner);
    }
    const owner = owners.get(ownerKey);
    if (!owner) {
      unavailableCount += 1;
      continue;
    }
    const selfLink = ownerType === 'media' && [survivorId, comparedId].includes(ownerId);
    const collision = activeKeys.has(linkKey(row.source_type, outgoing ? survivorId : row.source_id,
      row.target_type, outgoing ? row.target_id : survivorId, row.relationship_type));
    links.push({
      id: row.id,
      kind: row.relationship_type,
      label: row.label,
      direction: outgoing ? 'outgoing' : 'incoming',
      counterpart_title: owner.title,
      outcome: selfLink ? 'self_link' : collision ? 'collision' : 'requires_move'
    });
    if (!selfLink && !collision) {
      moves.push({ id: row.id, outgoing, counterpart_type: ownerType, counterpart_id: ownerId, kind: row.relationship_type });
    }
  }
  return { rows, moves, links, unavailable_count: unavailableCount };
}

async function reviewBookOrbitWork(db, scope, survivor, compared, first, second, blockers, lock) {
  const comic = survivor.media_type === 'comic_book';
  const label = comic ? 'Comic' : 'Book';
  const identities = [first, second].flatMap(({ compatibility }) =>
    compatibility.external_media_identities.map(({ row }) => row).filter(({ active }) => active));
  if (identities.length !== 1) {
    blockers.push(`${label} consolidation requires one active BookOrbit catalog identity across the pair.`);
    return null;
  }
  const [identity] = identities;
  const connection = (await db.query(
    `SELECT id, provider_type, status FROM provider_connections WHERE id = $1 AND space_id = $2 ${lock ? 'FOR SHARE' : ''}`,
    [identity.provider_connection_id, scope.spaceId]
  )).rows[0];
  if (connection?.provider_type !== 'bookorbit' || connection.status !== 'active' || identity.identity_kind !== 'book') {
    blockers.push(`${label} consolidation requires an active BookOrbit catalog connection.`);
    return null;
  }
  const linked = identity.media_id === survivor.id ? survivor : compared;
  const local = linked === survivor ? compared : survivor;
  const linkedDetails = linked.type_details || {};
  const localDetails = local.type_details || {};
  const normalized = (value) => String(value ?? '').trim().toLowerCase().replace(/^#\s*/, '');
  const conflicts = (keys) => keys.some((key) => {
    const a = normalized(localDetails[key]);
    const b = normalized(linkedDetails[key]);
    return a && b && a !== b;
  });
  const providerKeys = ['provider_item_id', ...Object.keys(localDetails).filter((key) => /^bookorbit_.*_id$/.test(key))];
  if (comic) {
    const issue = (row) =>
      normalized(row.type_details?.issue_number || row.title.match(/#\s*([\w.]+)\s*$/)?.[1]).replace(/^0+(?=\d)/, '');
    const linkedIssue = issue(linked);
    const localIssue = issue(local);
    if (!linkedIssue || !localIssue) blockers.push('Confirm the issue number on both comics before applying.');
    if (conflicts(['series', 'volume', ...providerKeys]) || (linkedIssue && localIssue && linkedIssue !== localIssue)) {
      blockers.push('The comic issues or provider identifiers conflict.');
    }
  } else if (conflicts(['author', 'series', 'series_index', ...providerKeys])) {
    blockers.push('The book authors, series positions, or provider identifiers conflict.');
  }
  const { rows: memberships } = await db.query(
    `SELECT id, media_id, provider_connection_id, xmin::text AS revision
       FROM media_series_memberships WHERE space_id = $1 AND media_id = ANY($2::int[])
       ORDER BY id ${lock ? 'FOR UPDATE' : ''}`,
    [scope.spaceId, [survivor.id, compared.id]]
  );
  if (memberships.some((row) => row.media_id !== linked.id || row.provider_connection_id !== connection.id)) {
    blockers.push(`The ${comic ? 'comics' : 'books'} have other series memberships that require separate review.`);
  }
  return { connection, identityId: identity.id, moveIdentity: linked === compared, memberships };
}

async function moveBookOrbitMemberships(db, scope, connectionId, from, to) {
  await db.query(
    `UPDATE media_series_memberships SET media_id = $1
      WHERE space_id = $2 AND provider_connection_id = $3 AND media_id = $4`,
    [to, scope.spaceId, connectionId, from]
  );
}

async function reviewWorkConsolidation(db, scope, survivor, compared, lock = false) {
  const first = await readWorkGraph(db, scope, survivor.id, lock);
  const second = await readWorkGraph(db, scope, compared.id, lock);
  const blockers = [];
  const movie = survivor.media_type === 'movie';
  const book = survivor.media_type === 'book';
  const catalog = movie ? null : await reviewBookOrbitWork(db, scope, survivor, compared, first, second, blockers, lock);
  const normalized = (value) => String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  const sameTitle = normalized(survivor.title) === normalized(compared.title);
  const sharedMovieId = movie && survivor.tmdb_id && survivor.tmdb_id === compared.tmdb_id;
  const author = normalized(survivor.type_details?.author);
  const sameBookAuthor = book && author && author === normalized(compared.type_details?.author);
  const differentYears = survivor.year && compared.year && survivor.year !== compared.year;
  if ((!sameTitle && !sharedMovieId) || (differentYears && !sameBookAuthor)) {
    blockers.push(book
      ? 'Confirm matching book titles and verify the author when publication years differ.'
      : 'Confirm matching titles and release years before applying.');
  }
  if (movie && survivor.tmdb_id && compared.tmdb_id && survivor.tmdb_id !== compared.tmdb_id) {
    blockers.push('The movies have different TMDB IDs.');
  }
  if (movie && first.links.collection_editions.length + second.links.collection_editions.length === 0) {
    blockers.push('At least one reviewed Edition is required.');
  }
  if (await hasActiveEditionConsolidation(db, second.links.collection_editions.map(({ id }) => id))) {
    blockers.push('Undo the compared Work’s active Edition consolidations before moving its Editions.');
  }
  const firstIdentifiers = first.links.collection_object_identifiers;
  for (const id of second.links.collection_object_identifiers) {
    if (firstIdentifiers.some((other) => other.identifier_scheme === id.identifier_scheme &&
        (other.identifier_value_normalized === id.identifier_value_normalized ||
          (other.resolution_strength === 'exclusive' && id.resolution_strength === 'exclusive')))) {
      blockers.push(`Review the Work identifier overlap for ${id.identifier_scheme}.`);
    }
  }
  if (second.links.collection_work_user_states.some((row) => first.links.collection_work_user_states.some((other) => other.user_id === row.user_id))) {
    blockers.push('Both Works have watch history for the same account.');
  }
  if (second.mediaLinks.capture_items.length !== (await db.query(
    'SELECT COUNT(*)::int AS count FROM capture_items WHERE linked_media_id = $1', [compared.id]
  )).rows[0].count || second.mediaLinks.wanted_items.length !== (await db.query(
    'SELECT COUNT(*)::int AS count FROM wanted_items WHERE linked_media_id = $1', [compared.id]
  )).rows[0].count) {
    blockers.push('A linked capture or wanted item belongs to a different library.');
  }
  const comparedHistory = (await db.query(
    `SELECT to_jsonb(h) AS receipt FROM media_repair_history h
      WHERE canonical_media_id = $1 ORDER BY id ${lock ? 'FOR UPDATE' : ''}`, [compared.id]
  )).rows.map(({ receipt }) => receipt);
  const { rows: relationshipRows, moves: relationshipMoves, ...relationshipReview } =
    await previewWorkRelationships(db, scope, survivor.id, compared.id, lock);
  if (relationshipReview.links.some(({ outcome }) => outcome !== 'requires_move')) {
    blockers.push('Resolve conflicting relationships before applying.');
  }
  if (relationshipReview.unavailable_count) {
    blockers.push('Review archived or out-of-library relationships separately before applying.');
  }
  if (!movie && relationshipMoves.length) {
    blockers.push(`${book ? 'Book' : 'Comic'} relationships require separate review before consolidation.`);
  }
  const unsupported = (await db.query(
    `SELECT
       EXISTS (SELECT 1 FROM media_repair_history WHERE canonical_media_id = $1 AND reverted_at IS NULL) AS history,
       EXISTS (SELECT 1 FROM media_loans WHERE media_id = $2)
       OR EXISTS (SELECT 1 FROM media_loan_reminders WHERE media_id = $2) AS loans,
       EXISTS (SELECT 1 FROM provider_observation_field_reviews WHERE media_id = $2)
       OR EXISTS (SELECT 1 FROM provider_observation_apply_events WHERE media_id = $2)
       OR EXISTS (SELECT 1 FROM provider_observation_proposals WHERE media_id = $2 AND space_id = $4 AND library_id = $5)
       OR EXISTS (SELECT 1 FROM media_review_decisions WHERE media_id = $2)
       OR EXISTS (SELECT 1 FROM media_merge_recommendation_feedback
                    WHERE pair_low_media_id = $2 OR pair_high_media_id = $2 OR canonical_media_id = $2 OR duplicate_media_id = $2) AS reviews,
       EXISTS (SELECT 1 FROM import_staging_apply_outcomes WHERE media_id = $2)
       OR EXISTS (SELECT 1 FROM import_staging_rows WHERE applied_media_id = $2) AS imports,
       EXISTS (SELECT 1 FROM plex_reconciliation_reviews WHERE existing_media_id = $2 OR resolved_media_id = $2)
       OR (NOT $3::boolean AND EXISTS (SELECT 1 FROM media_series_memberships WHERE media_id = $2)) AS integrations`,
    [survivor.id, compared.id, !movie, scope.spaceId, scope.libraryId]
  )).rows[0];
  unsupported.history = unsupported.history || comparedHistory.some(({ context }) => !context.workConsolidation);
  for (const [kind, present] of Object.entries(unsupported)) {
    if (present) blockers.push(`The pair has ${kind} that require separate review before consolidation.`);
  }
  const legacyAdoption = movie ? proposeLegacyEdition(survivor, compared, first, second) : null;
  const controlledPaths = new Set([first, second].flatMap(({ compatibility }) =>
    compatibility.canonical_media_field_controls.map(({ row }) => row.field_path)));
  const metadataChoices = (movie ? WORK_METADATA_FIELDS : [])
    .filter((key) => compared[key]?.trim() && survivor[key] !== compared[key])
    .map((key) => ({
      key, survivor: survivor[key], comparison: compared[key],
      selectable: !controlledPaths.has(`media.${key}`)
    }));
  return { first, second, comparedHistory, legacyAdoption, metadataChoices, relationshipReview, relationshipMoves, catalog, blockers: [...new Set(blockers)],
    fingerprint: digest({ survivor, compared, first, second, comparedHistory, unsupported, legacyAdoption, relationshipRows, relationshipReview, catalog }) };
}

function publicOperation(history) {
  const op = history.context.workConsolidation;
  return {
    id: op.id,
    compared_id: history.duplicate_media_id,
    compared_title: history.snapshot.media.title,
    edition_count: op.workLinks.collection_editions.length + Number(Boolean(op.adoptedEdition)),
    adopted_edition_id: op.adoptedEdition?.id || null,
    applied_at: history.applied_at,
    undone: Boolean(history.reverted_at)
  };
}

async function operationHistory(db, mediaId, comparedId = null, lock = false) {
  const result = await db.query(
    `SELECT id, canonical_media_id, duplicate_media_id, snapshot, context, applied_at, reverted_at
       FROM media_repair_history WHERE canonical_media_id = $1 AND repair_type = 'duplicate_attach'
        AND context ? 'workConsolidation'
        AND ($2::int IS NULL OR duplicate_media_id = $2)
      ORDER BY applied_at DESC, duplicate_media_id ${lock ? 'FOR UPDATE' : ''}`,
    [mediaId, comparedId]
  );
  return result.rows;
}

async function summarizeMovedEditions(db, scope, workId, editionIds, adoptedEdition) {
  const [{ rows: editions }, { rows: copies }] = await Promise.all([
    db.query(`SELECT id, edition_name, release_title, format_label FROM collection_editions
      WHERE space_id=$1 AND library_id=$2 AND work_id=$3 AND id=ANY($4::uuid[]) ORDER BY id FOR UPDATE`,
    [scope.spaceId, scope.libraryId, workId, editionIds]),
    db.query(`SELECT c.id FROM owned_copies c JOIN collection_editions e ON e.id=c.edition_id
      WHERE c.space_id=$1 AND c.library_id=$2 AND e.work_id=$3 AND e.id=ANY($4::uuid[]) ORDER BY c.id FOR UPDATE OF c`,
    [scope.spaceId, scope.libraryId, workId, editionIds])
  ]);
  return {
    editions: editions.map((edition) => ({ id: edition.id, name: edition.edition_name || edition.release_title || edition.format_label || 'Edition' })),
    copy_count: copies.length,
    legacy_edition: adoptedEdition ? editions.find(({ id }) => id === adoptedEdition.id)?.format_label || 'Legacy Edition' : null
  };
}

function workEvents(receipt, survivorTitle, undoAvailable) {
  const operation = receipt.context.workConsolidation;
  function event(action, occurredAt, summary) {
    return {
      operation_id: operation.id,
      action,
      occurred_at: new Date(occurredAt).toISOString(),
      survivor_id: receipt.canonical_media_id,
      survivor_title: operation.survivorTitle || survivorTitle || 'Movie record',
      compared_id: receipt.duplicate_media_id,
      compared_title: receipt.snapshot.media.title,
      editions: summary?.editions ?? null,
      edition_count: summary?.editions.length ?? publicOperation(receipt).edition_count,
      copy_count: summary?.copy_count ?? null,
      actor_id: summary?.actor_id ?? null,
      reason: summary?.reason ?? null,
      legacy_edition: summary?.legacy_edition ?? (operation.adoptedEdition ? 'Legacy Edition' : null),
      undo_available: action === 'merge' && undoAvailable && !receipt.reverted_at
    };
  }
  return [
    event('merge', receipt.applied_at, operation.applySummary),
    ...(receipt.reverted_at ? [event('undo', receipt.reverted_at, operation.undoSummary)] : [])
  ];
}

async function moveLinks(db, scope, table, column, ids, from, to, cast) {
  if (ids.length === 0) return;
  const result = await db.query(
    `UPDATE ${table} SET ${column} = $1 WHERE space_id = $2 AND library_id = $3
      AND ${column} = $4 AND id = ANY($5::${cast}[])`,
    [to, scope.spaceId, scope.libraryId, from, ids]
  );
  if (result.rowCount !== ids.length) fail('A linked record changed. Reload Library Consolidation before retrying.');
}

async function writeReviewedMetadata(db, scope, mediaId, changes, valueKey) {
  if (!changes.length) return;
  const values = Object.fromEntries(changes.map((change) => [change.key, change[valueKey]]));
  await db.query(
    `UPDATE media SET
       original_title = CASE WHEN $4::jsonb ? 'original_title' THEN $4::jsonb->>'original_title' ELSE original_title END,
       overview = CASE WHEN $4::jsonb ? 'overview' THEN $4::jsonb->>'overview' ELSE overview END,
       updated_at = NOW()
     WHERE id = $1 AND space_id = $2 AND library_id = $3`,
    [mediaId, scope.spaceId, scope.libraryId, values]
  );
}

async function applyWorkConsolidation(db, scope, actorId, survivorId, comparedId, fingerprint, adoptLegacy = false, reason = null, useComparedFields = []) {
  const selected = WORK_METADATA_FIELDS.filter((key) => useComparedFields.includes(key));
  const [survivor, compared] = await loadWorkPair(db, scope, survivorId, comparedId, true);
  if (!survivor) fail('Record not found in the active library.', 404);
  const [prior] = await operationHistory(db, survivorId, comparedId, true);
  if (prior?.context.workConsolidation.fingerprint === fingerprint) {
    if (prior.reverted_at) fail('This preview was already applied and undone. Open a fresh preview.');
    if (adoptLegacy !== Boolean(prior.context.workConsolidation.adoptedEdition)) fail('This preview was already applied with a different legacy Edition choice.');
    const appliedKeys = (prior.context.workConsolidation.metadataChanges || []).map(({ key }) => key);
    if (digest(appliedKeys) !== digest(selected)) fail('This preview was already applied with different Work metadata choices.');
    return publicOperation(prior);
  }
  if (!compared) fail('Record not found in the active library.', 404);

  const review = await reviewWorkConsolidation(db, scope, survivor, compared, true);
  if (review.fingerprint !== fingerprint) fail('The records changed after preview. Review them again before applying.');
  if (review.blockers.length) fail(review.blockers[0]);
  if (adoptLegacy && !review.legacyAdoption) fail('The legacy movie does not establish a distinct physical format.');
  const metadataChanges = review.metadataChoices.filter(({ key, selectable }) => selectable && selected.includes(key));
  if (metadataChanges.length !== selected.length) fail('A selected Work field is unavailable for this preview.');
  let targetWork = review.first.work;
  if (!targetWork) {
    targetWork = (await db.query(
      `INSERT INTO collection_works (space_id, library_id, media_id, work_kind, created_by)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [scope.spaceId, scope.libraryId, survivorId, survivor.media_type, actorId]
    )).rows[0];
  }

  const workLinks = Object.fromEntries(WORK_LINKS.map((table) => [table, review.second.links[table].map(({ id }) => id)]));
  const mediaLinks = Object.fromEntries(Object.keys(MEDIA_LINKS).map((table) => [table, review.second.mediaLinks[table].map(({ id }) => id)]));
  for (const table of WORK_LINKS) {
    await moveLinks(db, scope, table, 'work_id', workLinks[table], review.second.work?.id, targetWork.id, 'uuid');
  }
  for (const [table, column] of Object.entries(MEDIA_LINKS)) {
    await moveLinks(db, scope, table, column, mediaLinks[table], comparedId, survivorId, 'int');
  }
  const legacy = review.legacyAdoption;
  const adoptedEdition = adoptLegacy
    ? await createLegacyEdition(db, scope, actorId, targetWork.id, legacy, legacy.media_id === survivorId ? survivor.public_id : compared.public_id)
    : null;
  const { catalog } = review;
  if (catalog?.moveIdentity) {
    await moveBookOrbitMemberships(db, scope, catalog.connection.id, comparedId, survivorId);
  }
  // Preserve the receipt key understood by older releases for comic operations.
  const catalogReceiptKey = survivor.media_type === 'comic_book' ? 'bookOrbitComic' : 'bookOrbitCatalog';
  const operation = {
    adoptedEdition, metadataChanges, relationshipMoves: review.relationshipMoves,
    ...(catalog && { [catalogReceiptKey]: {
      connectionId: catalog.connection.id, identityId: catalog.identityId, moved: catalog.moveIdentity
    } }),
    id: randomUUID(), fingerprint, originalWork: review.second.work, targetWorkId: targetWork.id,
    createdTargetWork: !review.first.work, workLinks, mediaLinks,
    // The compared media row owns these receipts through a cascading foreign key.
    suspendedHistory: review.comparedHistory,
    survivorTitle: survivor.title,
    applySummary: {
      ...await summarizeMovedEditions(db, scope, targetWork.id,
        [...workLinks.collection_editions, ...(adoptedEdition ? [adoptedEdition.id] : [])], adoptedEdition),
      actor_id: actorId,
      reason
    },
    priorEvents: prior?.reverted_at ? [
      ...(prior.context.workConsolidation.priorEvents || []), ...workEvents(prior, survivor.title, false)
    ] : []
  };
  await mergeDuplicateIntoCanonical(db, survivor, compared, {
    action: 'library_work_consolidation',
    summary: 'Same Work with distinct Editions'
  }, actorId, operation);
  await writeReviewedMetadata(db, scope, survivorId, metadataChanges, 'comparison');
  return publicOperation((await operationHistory(db, survivorId, comparedId))[0]);
}

function hasSuspendedOperation(receipt, comparedId, operationId) {
  return (receipt.context.workConsolidation.suspendedHistory || []).some((nested) =>
    !nested.reverted_at && (
      (nested.duplicate_media_id === comparedId && nested.context.workConsolidation.id === operationId) ||
      hasSuspendedOperation(nested, comparedId, operationId)
    )
  );
}

async function undoWorkConsolidation(db, scope, actorId, survivorId, comparedId, operationId, reason = null) {
  const [survivor] = await loadWorkPair(db, scope, survivorId, comparedId, true);
  if (!survivor) fail('Record not found in the active library.', 404);
  const [history] = await operationHistory(db, survivorId, comparedId, true);
  const operation = history?.context.workConsolidation;
  if (!operation || operation.id !== operationId) {
    const currentHistory = await operationHistory(db, survivorId);
    if (currentHistory.some((receipt) => !receipt.reverted_at && hasSuspendedOperation(receipt, comparedId, operationId))) {
      fail('Undo the newer consolidation before undoing this Work.');
    }
    fail('Work consolidation history was not found.', 404);
  }
  if (history.reverted_at) return publicOperation(history);
  const bookOrbit = operation.bookOrbitCatalog ?? operation.bookOrbitComic;
  const currentDetails = { ...survivor.type_details };
  const appliedDetails = { ...operation.appliedFields.typeDetails };
  let refreshedAt;
  if (bookOrbit) {
    const { rowCount } = await db.query(
      `SELECT 1 FROM external_media_identities
        WHERE space_id=$1 AND media_id=$2 AND id=$3 AND provider_connection_id=$4 AND active FOR UPDATE`,
      [scope.spaceId, survivorId, bookOrbit.identityId, bookOrbit.connectionId]
    );
    if (!rowCount) fail('The BookOrbit catalog identity changed after consolidation.');
    if (currentDetails.source_updated_at !== appliedDetails.source_updated_at && currentDetails.source_updated_at) {
      const control = await db.query(
        `SELECT 1 FROM canonical_media_field_controls
          WHERE space_id=$1 AND media_id=$2 AND source_provider_connection_id=$3
            AND field_path='type_details.source_updated_at' AND authority='provider' AND NOT locked FOR UPDATE`,
        [scope.spaceId, survivorId, bookOrbit.connectionId]
      );
      if (control.rowCount) {
        refreshedAt = currentDetails.source_updated_at;
        delete currentDetails.source_updated_at;
        delete appliedDetails.source_updated_at;
      }
    }
  }
  const metadataChanges = operation.metadataChanges || [];
  if (metadataChanges.some(({ key, comparison }) => survivor[key] !== comparison)) {
    fail('Reviewed Work metadata changed after consolidation. Undo would overwrite those edits.');
  }
  if (metadataChanges.length) {
    const controls = await db.query(
      'SELECT 1 FROM canonical_media_field_controls WHERE media_id = $1 AND field_path = ANY($2::text[]) FOR UPDATE',
      [survivorId, metadataChanges.map(({ key }) => `media.${key}`)]
    );
    if (controls.rowCount) fail('Reviewed Work metadata gained field controls after consolidation.');
  }
  if (digest(currentDetails) !== digest(appliedDetails) ||
      operation.appliedFields.ownedFormats.some((format) => !(survivor.owned_formats || []).includes(format))) {
    fail('Work metadata changed after consolidation. Undo would overwrite those edits.');
  }
  const target = await db.query('SELECT id FROM collection_works WHERE id = $1 AND media_id = $2 FOR UPDATE', [
    operation.targetWorkId, survivorId
  ]);
  if (!target.rowCount) fail('The surviving Work changed after consolidation.');

  for (const [table, rows, column] of [
    ['media_variants', history.snapshot.media_variants, 'media_id'],
    ['collection_items', history.snapshot.collection_items, 'media_id'],
    ['media', history.snapshot.child_series_refs, 'series_id']
  ]) {
    const ids = rows.map(({ id }) => id);
    const retained = await db.query(
      `SELECT id FROM ${table} WHERE id = ANY($1::int[]) AND ${column} = $2 FOR UPDATE`, [ids, survivorId]
    );
    if (retained.rowCount !== ids.length) fail('A moved record changed after consolidation.');
  }
  if (await hasActiveEditionConsolidation(db, operation.workLinks.collection_editions)) {
    fail('Undo the active Edition consolidation before restoring the moved Editions.');
  }
  const undoSummary = await summarizeMovedEditions(db, scope, operation.targetWorkId,
    [...operation.workLinks.collection_editions, ...(operation.adoptedEdition ? [operation.adoptedEdition.id] : [])], operation.adoptedEdition);
  if (operation.adoptedEdition) await removeLegacyEdition(db, scope, operation.adoptedEdition);
  await revertDuplicateAttachIntoSeparateRow(db, survivor, comparedId, actorId, operation);
  if (bookOrbit?.moved) {
    await moveBookOrbitMemberships(db, scope, bookOrbit.connectionId, survivorId, comparedId);
  }
  if (refreshedAt) {
    await db.query(
      `UPDATE media SET type_details = jsonb_set(COALESCE(type_details, '{}'::jsonb),
        '{source_updated_at}', to_jsonb($4::text))
        WHERE space_id = $1 AND library_id = $2 AND id = $3`,
      [scope.spaceId, scope.libraryId, bookOrbit.moved ? comparedId : survivorId, refreshedAt]
    );
  }
  await writeReviewedMetadata(db, scope, survivorId, metadataChanges, 'survivor');
  await db.query(`UPDATE media_repair_history SET context=jsonb_set(context, '{workConsolidation,undoSummary}', $2::jsonb)
    WHERE id=$1`, [history.id, JSON.stringify({ ...undoSummary, actor_id: actorId, reason })]);

  const suspendedHistory = operation.suspendedHistory || [];
  if (suspendedHistory.length) {
    const restored = await db.query(
      `INSERT INTO media_repair_history
         (id, canonical_media_id, duplicate_media_id, repair_type, snapshot, context, applied_at, reverted_at, created_at, updated_at)
       SELECT id, canonical_media_id, duplicate_media_id, repair_type, snapshot, context, applied_at, reverted_at, created_at, updated_at
         FROM jsonb_populate_recordset(NULL::media_repair_history, $1::jsonb)
        WHERE canonical_media_id = $2`,
      [JSON.stringify(suspendedHistory), comparedId]
    );
    if (restored.rowCount !== suspendedHistory.length) fail('The earlier Work history could not be restored.');
  }

  if (operation.originalWork) {
    const original = operation.originalWork;
    await db.query(
      `INSERT INTO collection_works (id, space_id, library_id, media_id, work_kind, created_by, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [original.id, scope.spaceId, scope.libraryId, comparedId, original.work_kind, original.created_by, original.created_at, original.updated_at]
    );
    for (const table of WORK_LINKS) {
      await moveLinks(db, scope, table, 'work_id', operation.workLinks[table], operation.targetWorkId, original.id, 'uuid');
    }
  }
  for (const [table, column] of Object.entries(MEDIA_LINKS)) {
    await moveLinks(db, scope, table, column, operation.mediaLinks[table], survivorId, comparedId, 'int');
  }
  // A fresh Blu-ray receipt can arrive while the source Edition is on the
  // survivor. Its immutable observation identifies which restored movie owns it.
  const movedEditions = operation.workLinks.collection_editions;
  if (movedEditions.length) {
    await db.query(
      `UPDATE capture_items c SET linked_media_id=$1
        WHERE c.space_id=$2 AND c.library_id=$3 AND c.linked_media_id=$4
          AND c.review_decision->>'capture_import_mode'='known_bluray_edition'
          AND EXISTS (SELECT 1 FROM edition_source_observations evidence
            WHERE evidence.capture_item_id=c.id AND evidence.space_id=c.space_id
              AND evidence.library_id=c.library_id AND evidence.edition_id=ANY($5::uuid[]))`,
      [comparedId, scope.spaceId, scope.libraryId, survivorId, movedEditions]
    );
  }
  if (operation.createdTargetWork) {
    await db.query(
      `DELETE FROM collection_works WHERE id = $1
        AND NOT EXISTS (SELECT 1 FROM collection_editions WHERE work_id = $1)
        AND NOT EXISTS (SELECT 1 FROM collection_object_identifiers WHERE work_id = $1)
        AND NOT EXISTS (SELECT 1 FROM collection_work_user_states WHERE work_id = $1)`, [operation.targetWorkId]
    );
  }
  return { ...publicOperation(history), undone: true };
}

async function listWorkConsolidations(db, scope, media) {
  const receipts = await operationHistory(db, media.id);
  const entries = new Map();
  const nestedIds = new Set();
  const pending = receipts.map((receipt) => ({ receipt, title: media.title, direct: true }));
  for (const { receipt, title, direct } of pending) {
    const operation = receipt.context.workConsolidation;
    if (entries.has(operation.id)) continue;
    entries.set(operation.id, { receipt, title, direct });
    for (const nested of operation.suspendedHistory || []) {
      nestedIds.add(nested.id);
      pending.push({ receipt: nested, title: receipt.snapshot.media.title, direct: false });
    }
  }
  // An Undo restores the old receipt under its original Work. Read its current
  // status only if the receipt and the restored movie still match this library.
  const restored = nestedIds.size ? (await db.query(`
    SELECT h.id, h.canonical_media_id, h.duplicate_media_id, h.snapshot, h.context, h.applied_at, h.reverted_at
    FROM media_repair_history h JOIN media m ON m.id=h.canonical_media_id
    WHERE m.space_id=$1 AND m.library_id=$2 AND m.media_type=$4
      AND h.id=ANY($3::int[]) AND h.context ? 'workConsolidation'`,
  [scope.spaceId, scope.libraryId, [...nestedIds], media.media_type])).rows : [];
  const restoredByOperation = new Map(restored.map((receipt) => [receipt.context.workConsolidation.id, receipt]));
  const replacedEvents = new Map();
  for (const receipt of restored) {
    for (const event of receipt.context.workConsolidation.priorEvents || []) {
      if (entries.has(event.operation_id)) {
        const earlier = replacedEvents.get(event.operation_id) || [];
        earlier.push(event);
        replacedEvents.set(event.operation_id, earlier);
      }
    }
  }
  const history = new Map();
  for (const [id, { receipt, title, direct }] of entries) {
    const live = restoredByOperation.get(id);
    for (const event of [
      ...(receipt.context.workConsolidation.priorEvents || []),
      ...(replacedEvents.get(id) || workEvents(live || receipt, title, direct || Boolean(live)))
    ]) {
      history.set(`${event.operation_id}:${event.action}`, event);
    }
  }
  const events = [...history.values()].sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
  const reviewerIds = [...new Set(events.map(({ actor_id }) => actor_id).filter(Boolean))];
  const { rows: reviewers } = reviewerIds.length
    ? await db.query('SELECT id, name FROM users WHERE id = ANY($1::int[])', [reviewerIds])
    : { rows: [] };
  const names = new Map(reviewers.map(({ id, name }) => [id, name]));
  return {
    operations: receipts.filter((row) => !row.reverted_at).map(publicOperation),
    history: events.map(({ actor_id: actorId, ...event }) => ({
      ...event, reason: event.reason ?? null, reviewer_name: names.get(actorId) ?? null
    }))
  };
}

module.exports = { WORK_CONSOLIDATION_TYPES, WORK_METADATA_FIELDS, loadWorkPair, reviewWorkConsolidation, applyWorkConsolidation, undoWorkConsolidation, listWorkConsolidations };
