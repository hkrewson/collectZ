'use strict';

const { createHash } = require('node:crypto');
const pool = require('../db/pool');
const { withAuthorizedScopeTransaction } = require('../db/scopeBroker');
const { exactScope, loadScopedMedia, proposalPlanFingerprint } = require('./mcpReadTools');
const { loadProviderObservationApplyPreview } = require('./providerSourceObservations');

const COMMON_FIELDS = [
  'media.title',
  'media.year',
  'media.release_date',
  'type_details.publisher',
  'type_details.series',
  'type_details.series_index'
];
const FIELDS_BY_MEDIA_TYPE = Object.freeze({
  book: [...COMMON_FIELDS, 'type_details.author'],
  comic_book: [
    ...COMMON_FIELDS,
    'type_details.volume',
    'type_details.issue_number',
    'type_details.cover_date'
  ]
});
const PROPOSABLE_FIELDS = [...new Set(Object.values(FIELDS_BY_MEDIA_TYPE).flat())];

function toolError(code, message) {
  return Object.assign(new Error(message), { code });
}

function submissionResult(row, replayed) {
  return {
    proposal_id: row.id,
    media_id: row.media_id,
    observation_id: row.provider_observation_id,
    field_path: row.field_path,
    submitted_at: row.created_at,
    replayed
  };
}

async function submitMetadataProposal(principal, args) {
  const scope = exactScope(principal);
  return withAuthorizedScopeTransaction(pool, scope, scope.actorId, async (client) => {
    const media = await loadScopedMedia(client, scope, args.id, { lock: true });
    const fieldsForType = media && Object.hasOwn(FIELDS_BY_MEDIA_TYPE, media.media_type)
      ? FIELDS_BY_MEDIA_TYPE[media.media_type]
      : null;
    if (!fieldsForType) {
      throw toolError('MCP_ITEM_NOT_FOUND', 'No such book or comic exists in the active library.');
    }
    const key = [scope.spaceId, scope.libraryId, scope.actorId, args.idempotency_key];
    const fingerprint = createHash('sha256').update(JSON.stringify([
      media.id, args.observation_id, args.field_path, args.proposal_fingerprint, args.rationale
    ])).digest('hex');
    const readExisting = async () => (await client.query(
      `SELECT id, media_id, provider_observation_id, field_path, created_at, request_fingerprint
         FROM provider_observation_proposals
        WHERE space_id = $1 AND library_id = $2 AND submitted_by = $3 AND idempotency_key = $4`,
      key
    )).rows[0];
    const replay = (row) => {
      if (row.request_fingerprint !== fingerprint) {
        throw toolError('MCP_PROPOSAL_KEY_CONFLICT', 'That idempotency key was already used for a different proposal.');
      }
      return submissionResult(row, true);
    };
    const existing = await readExisting();
    if (existing) return replay(existing);

    const identity = await client.query(
      `SELECT emi.external_id_normalized
         FROM provider_source_observations pso
         JOIN external_media_identities emi ON emi.space_id = pso.space_id AND emi.id = pso.external_identity_id
           AND emi.provider_connection_id = pso.provider_connection_id
         JOIN provider_connections pc ON pc.space_id = emi.space_id AND pc.id = emi.provider_connection_id
        WHERE pso.space_id = $1 AND pso.id = $2 AND emi.media_id = $3
          AND pso.source_kind IN ('bookorbit_native', 'bookorbit_opds')
          AND pc.provider_type = 'bookorbit' AND emi.identity_kind = 'book' AND emi.active
          AND emi.external_id_normalized ~ '^urn:bookorbit:book:[0-9]+$'
        FOR SHARE OF emi`,
      [scope.spaceId, args.observation_id, media.id]
    );
    if (!identity.rows[0]) {
      throw toolError('MCP_ITEM_NOT_FOUND', 'No active BookOrbit observation matches this item.');
    }
    const preview = await loadProviderObservationApplyPreview(client, {
      spaceId: scope.spaceId,
      mediaId: media.id,
      observationId: args.observation_id,
      canonicalMedia: media
    });
    if (!preview || proposalPlanFingerprint(preview) !== args.proposal_fingerprint) {
      throw toolError('MCP_PROPOSAL_STALE', 'The observation plan changed. Get a new plan before submitting.');
    }
    const field = preview.fields.find((entry) => entry.fieldPath === args.field_path);
    if (!fieldsForType.includes(args.field_path) || !field || field.control?.locked) {
      throw toolError('MCP_PROPOSAL_FIELD_UNAVAILABLE', 'Choose an unlocked metadata field for this media type with an observed change.');
    }
    const comparison = {
      label: field.label,
      currentValue: field.currentValue ?? null,
      proposedValue: field.proposedValue ?? null,
      bookOrbitId: identity.rows[0].external_id_normalized.split(':').at(-1),
      mediaType: media.media_type
    };
    const inserted = await client.query(
      `INSERT INTO provider_observation_proposals (
         space_id, library_id, submitted_by, idempotency_key, media_id, provider_observation_id,
         field_path, plan_fingerprint, request_fingerprint, comparison, rationale, credential_kind
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT ON CONSTRAINT provider_observation_proposals_idempotency DO NOTHING
       RETURNING id, media_id, provider_observation_id, field_path, created_at`,
      [...key, media.id, args.observation_id, args.field_path, args.proposal_fingerprint, fingerprint,
        JSON.stringify(comparison), args.rationale, principal.authType]
    );
    return inserted.rows[0] ? submissionResult(inserted.rows[0], false) : replay(await readExisting());
  });
}

module.exports = { PROPOSABLE_FIELDS, submitMetadataProposal };
