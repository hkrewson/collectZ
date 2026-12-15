CREATE TABLE IF NOT EXISTS public.provider_observation_proposals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id INTEGER NOT NULL,
  library_id INTEGER NOT NULL,
  media_id INTEGER NOT NULL,
  provider_observation_id UUID NOT NULL,
  field_path VARCHAR(100) NOT NULL,
  plan_fingerprint CHAR(64) NOT NULL CHECK (plan_fingerprint ~ '^[0-9a-f]{64}$'),
  request_fingerprint CHAR(64) NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  idempotency_key UUID NOT NULL,
  comparison JSONB NOT NULL CHECK (jsonb_typeof(comparison) = 'object'),
  rationale VARCHAR(500) NOT NULL,
  submitted_by INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
  credential_kind TEXT NOT NULL CHECK (credential_kind IN ('pat', 'service_account')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT provider_observation_proposals_media_fk
    FOREIGN KEY (media_id, space_id, library_id)
    REFERENCES public.media(id, space_id, library_id) ON DELETE CASCADE,
  CONSTRAINT provider_observation_proposals_library_fk
    FOREIGN KEY (space_id, library_id) REFERENCES public.libraries(space_id, id) ON DELETE CASCADE,
  CONSTRAINT provider_observation_proposals_observation_fk
    FOREIGN KEY (provider_observation_id, space_id)
    REFERENCES public.provider_source_observations(id, space_id) ON DELETE CASCADE,
  CONSTRAINT provider_observation_proposals_idempotency
    UNIQUE (space_id, library_id, submitted_by, idempotency_key)
);

CREATE INDEX provider_observation_proposals_review
  ON public.provider_observation_proposals (space_id, library_id, media_id, provider_observation_id, created_at DESC, id DESC);

ALTER TABLE public.provider_observation_proposals ENABLE ROW LEVEL SECURITY;
CREATE POLICY provider_observation_proposals_select ON public.provider_observation_proposals FOR SELECT
  USING (collectz_scope.allows_library(space_id, library_id));
CREATE POLICY provider_observation_proposals_insert ON public.provider_observation_proposals FOR INSERT
  WITH CHECK (collectz_scope.allows_library(space_id, library_id));
