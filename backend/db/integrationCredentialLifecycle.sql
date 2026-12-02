CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.integration_credential_lifecycle_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id INTEGER NOT NULL REFERENCES public.spaces(id) ON DELETE CASCADE,
  subject_type VARCHAR(32) NOT NULL
    CHECK (subject_type IN ('app_integration', 'provider_connection')),
  subject_id TEXT NOT NULL CHECK (BTRIM(subject_id) <> ''),
  provider VARCHAR(80) NOT NULL
    CHECK (provider ~ '^[a-z][a-z0-9_-]{1,79}$'),
  credential_kind VARCHAR(80) NOT NULL
    CHECK (credential_kind ~ '^[a-z][a-z0-9_.-]{1,79}$'),
  event_type VARCHAR(24) NOT NULL
    CHECK (event_type IN ('discovered', 'created', 'replaced', 'cleared', 'undecryptable', 'restored')),
  previous_present BOOLEAN NOT NULL,
  current_present BOOLEAN NOT NULL,
  actor_user_id INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
  reason VARCHAR(80) NOT NULL
    CHECK (reason ~ '^[a-z][a-z0-9_.:-]{1,79}$'),
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT integration_credential_lifecycle_presence_check CHECK (
    (event_type = 'discovered' AND NOT previous_present AND current_present)
    OR (event_type = 'created' AND NOT previous_present AND current_present)
    OR (event_type = 'replaced' AND previous_present AND current_present)
    OR (event_type = 'cleared' AND previous_present AND NOT current_present)
    OR (event_type = 'undecryptable' AND previous_present AND current_present)
    OR (event_type = 'restored' AND NOT previous_present AND current_present)
  )
);

CREATE INDEX IF NOT EXISTS integration_credential_lifecycle_history
  ON public.integration_credential_lifecycle_events
  (space_id, provider, credential_kind, occurred_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS integration_credential_lifecycle_subject
  ON public.integration_credential_lifecycle_events
  (space_id, subject_type, subject_id, occurred_at DESC, id DESC);

CREATE OR REPLACE FUNCTION collectz_scope.immutable_integration_credential_lifecycle_event()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'Integration credential lifecycle events are append-only' USING ERRCODE = '42501';
END;
$$;
REVOKE ALL ON FUNCTION collectz_scope.immutable_integration_credential_lifecycle_event() FROM PUBLIC;

DROP TRIGGER IF EXISTS integration_credential_lifecycle_append_only
  ON public.integration_credential_lifecycle_events;
CREATE TRIGGER integration_credential_lifecycle_append_only
  BEFORE UPDATE ON public.integration_credential_lifecycle_events
  FOR EACH ROW EXECUTE FUNCTION collectz_scope.immutable_integration_credential_lifecycle_event();

CREATE OR REPLACE FUNCTION collectz_scope.guard_integration_credential_lifecycle_delete()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF pg_trigger_depth() <= 1 THEN
    RAISE EXCEPTION 'Integration credential lifecycle events are append-only' USING ERRCODE = '42501';
  END IF;
  IF session_user <> current_user
     AND NOT collectz_scope.allows_workspace(OLD.space_id) THEN
    RAISE EXCEPTION 'Integration credential lifecycle deletion requires authorized workspace scope' USING ERRCODE = '42501';
  END IF;
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION collectz_scope.guard_integration_credential_lifecycle_delete() FROM PUBLIC;

DROP TRIGGER IF EXISTS integration_credential_lifecycle_scoped_delete
  ON public.integration_credential_lifecycle_events;
CREATE TRIGGER integration_credential_lifecycle_scoped_delete
  BEFORE DELETE ON public.integration_credential_lifecycle_events
  FOR EACH ROW EXECUTE FUNCTION collectz_scope.guard_integration_credential_lifecycle_delete();

ALTER TABLE public.integration_credential_lifecycle_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS integration_credential_lifecycle_scope
  ON public.integration_credential_lifecycle_events;
CREATE POLICY integration_credential_lifecycle_scope
  ON public.integration_credential_lifecycle_events
  USING (collectz_scope.allows_workspace(space_id))
  WITH CHECK (collectz_scope.allows_workspace(space_id));

INSERT INTO public.integration_credential_lifecycle_events
  (space_id, subject_type, subject_id, provider, credential_kind, event_type,
   previous_present, current_present, actor_user_id, reason)
SELECT slots.space_id, 'app_integration', slots.integration_id::text,
       slots.provider, slots.credential_kind, 'discovered', false, true, NULL,
       'migration_162_presence_baseline'
  FROM (
    SELECT id AS integration_id, space_id, 'barcode' AS provider, 'api_key' AS credential_kind
      FROM public.app_integrations WHERE space_id IS NOT NULL AND barcode_api_key_encrypted IS NOT NULL
    UNION ALL SELECT id, space_id, 'tmdb', 'api_key' FROM public.app_integrations WHERE space_id IS NOT NULL AND tmdb_api_key_encrypted IS NOT NULL
    UNION ALL SELECT id, space_id, 'plex', 'api_key' FROM public.app_integrations WHERE space_id IS NOT NULL AND plex_api_key_encrypted IS NOT NULL
    UNION ALL SELECT id, space_id, 'books', 'api_key' FROM public.app_integrations WHERE space_id IS NOT NULL AND books_api_key_encrypted IS NOT NULL
    UNION ALL SELECT id, space_id, 'audio', 'api_key' FROM public.app_integrations WHERE space_id IS NOT NULL AND audio_api_key_encrypted IS NOT NULL
    UNION ALL SELECT id, space_id, 'games', 'api_key' FROM public.app_integrations WHERE space_id IS NOT NULL AND games_api_key_encrypted IS NOT NULL
    UNION ALL SELECT id, space_id, 'games', 'client_secret' FROM public.app_integrations WHERE space_id IS NOT NULL AND games_client_secret_encrypted IS NOT NULL
    UNION ALL SELECT id, space_id, 'comics', 'api_key' FROM public.app_integrations WHERE space_id IS NOT NULL AND comics_api_key_encrypted IS NOT NULL
    UNION ALL SELECT id, space_id, 'cwa', 'password' FROM public.app_integrations WHERE space_id IS NOT NULL AND cwa_password_encrypted IS NOT NULL
    UNION ALL SELECT id, space_id, 'kavita', 'api_key' FROM public.app_integrations WHERE space_id IS NOT NULL AND kavita_api_key_encrypted IS NOT NULL
    UNION ALL SELECT id, space_id, 'vision', 'api_key' FROM public.app_integrations WHERE space_id IS NOT NULL AND vision_api_key_encrypted IS NOT NULL
    UNION ALL SELECT id, space_id, 'pricecharting', 'api_key' FROM public.app_integrations WHERE space_id IS NOT NULL AND pricecharting_api_key_encrypted IS NOT NULL
    UNION ALL SELECT id, space_id, 'ebay_browse', 'client_secret' FROM public.app_integrations WHERE space_id IS NOT NULL AND ebay_browse_client_secret_encrypted IS NOT NULL
  ) slots;

INSERT INTO public.integration_credential_lifecycle_events
  (space_id, subject_type, subject_id, provider, credential_kind, event_type,
   previous_present, current_present, actor_user_id, reason)
SELECT c.space_id, 'provider_connection', c.id::text, c.provider_type,
       'credential_payload', 'discovered', false, true, NULL,
       'migration_162_presence_baseline'
  FROM public.provider_connections c
  JOIN public.provider_connection_credentials cc
    ON cc.space_id = c.space_id AND cc.provider_connection_id = c.id;
