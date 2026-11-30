-- 3.32.6 records selected staged-row Apply runs and independent outcomes.
-- Canonical mutations remain outside these history tables and are never
-- represented as rolled back when staging is cancelled.

ALTER TABLE public.import_staging_batches
  DROP CONSTRAINT import_staging_batches_status_check,
  ADD CONSTRAINT import_staging_batches_status_check
    CHECK (status IN ('ready', 'completed', 'cancelled', 'expired')),
  ADD COLUMN applied_row_count INTEGER NOT NULL DEFAULT 0 CHECK (applied_row_count >= 0),
  ADD COLUMN failed_row_count INTEGER NOT NULL DEFAULT 0 CHECK (failed_row_count >= 0),
  ADD COLUMN last_applied_at TIMESTAMPTZ;

ALTER TABLE public.import_staging_rows
  ADD COLUMN apply_status VARCHAR(16) NOT NULL DEFAULT 'pending'
    CHECK (apply_status IN ('pending', 'applied', 'failed')),
  ADD COLUMN apply_attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (apply_attempt_count >= 0),
  ADD COLUMN applied_media_id INTEGER,
  ADD COLUMN applied_by INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN applied_at TIMESTAMPTZ,
  ADD COLUMN last_apply_error_code VARCHAR(80),
  ADD COLUMN last_apply_error_message VARCHAR(500),
  ADD CONSTRAINT import_staging_rows_applied_media_fk
    FOREIGN KEY (applied_media_id, space_id, library_id)
    REFERENCES public.media(id, space_id, library_id) ON DELETE SET NULL (applied_media_id),
  ADD CONSTRAINT import_staging_rows_apply_state_check CHECK (
    (apply_status = 'applied' AND applied_at IS NOT NULL)
    OR (apply_status <> 'applied' AND applied_media_id IS NULL AND applied_at IS NULL)
  ),
  ADD CONSTRAINT import_staging_rows_id_batch_scope_key
    UNIQUE (id, batch_id, space_id, library_id);

CREATE INDEX import_staging_rows_batch_apply_status_idx
  ON public.import_staging_rows(batch_id, apply_status, row_number);

CREATE TABLE public.import_staging_apply_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID NOT NULL,
  space_id INTEGER NOT NULL,
  library_id INTEGER NOT NULL,
  actor_user_id INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
  idempotency_key UUID NOT NULL,
  request_hash CHAR(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  mapping_revision INTEGER NOT NULL CHECK (mapping_revision > 0),
  status VARCHAR(32) NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'completed', 'completed_with_failures')),
  selected_count INTEGER NOT NULL CHECK (selected_count > 0),
  created_count INTEGER NOT NULL DEFAULT 0 CHECK (created_count >= 0),
  updated_count INTEGER NOT NULL DEFAULT 0 CHECK (updated_count >= 0),
  linked_count INTEGER NOT NULL DEFAULT 0 CHECK (linked_count >= 0),
  unchanged_count INTEGER NOT NULL DEFAULT 0 CHECK (unchanged_count >= 0),
  failed_count INTEGER NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TIMESTAMPTZ,
  CONSTRAINT import_staging_apply_runs_batch_fk
    FOREIGN KEY (batch_id, space_id, library_id)
    REFERENCES public.import_staging_batches(id, space_id, library_id) ON DELETE CASCADE,
  CONSTRAINT import_staging_apply_runs_id_scope_key UNIQUE (id, space_id, library_id),
  CONSTRAINT import_staging_apply_runs_idempotency_key UNIQUE (batch_id, idempotency_key),
  CONSTRAINT import_staging_apply_runs_completion_check CHECK (
    (status = 'running' AND completed_at IS NULL)
    OR (status <> 'running' AND completed_at IS NOT NULL
      AND created_count + updated_count + linked_count + unchanged_count + failed_count = selected_count)
  )
);

CREATE TABLE public.import_staging_apply_outcomes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL,
  batch_id UUID NOT NULL,
  row_id UUID,
  space_id INTEGER NOT NULL,
  library_id INTEGER NOT NULL,
  row_number INTEGER NOT NULL CHECK (row_number > 0),
  selected_candidate_key VARCHAR(200),
  planned_action VARCHAR(24) NOT NULL
    CHECK (planned_action IN ('create', 'link_work', 'link_media', 'link_edition', 'link_copy')),
  outcome VARCHAR(16) NOT NULL
    CHECK (outcome IN ('created', 'updated', 'linked', 'unchanged', 'failed')),
  media_id INTEGER,
  review_snapshot_hash CHAR(64),
  error_code VARCHAR(80),
  error_message VARCHAR(500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT import_staging_apply_outcomes_run_fk
    FOREIGN KEY (run_id, space_id, library_id)
    REFERENCES public.import_staging_apply_runs(id, space_id, library_id) ON DELETE CASCADE,
  CONSTRAINT import_staging_apply_outcomes_batch_fk
    FOREIGN KEY (batch_id, space_id, library_id)
    REFERENCES public.import_staging_batches(id, space_id, library_id) ON DELETE CASCADE,
  CONSTRAINT import_staging_apply_outcomes_row_fk
    FOREIGN KEY (row_id, batch_id, space_id, library_id)
    REFERENCES public.import_staging_rows(id, batch_id, space_id, library_id) ON DELETE SET NULL (row_id),
  CONSTRAINT import_staging_apply_outcomes_media_fk
    FOREIGN KEY (media_id, space_id, library_id)
    REFERENCES public.media(id, space_id, library_id) ON DELETE SET NULL (media_id),
  CONSTRAINT import_staging_apply_outcomes_run_row_key UNIQUE (run_id, row_id),
  CONSTRAINT import_staging_apply_outcomes_result_check CHECK (
    (outcome = 'failed' AND media_id IS NULL AND error_code IS NOT NULL)
    OR (outcome <> 'failed' AND error_code IS NULL AND error_message IS NULL)
  )
);

CREATE INDEX import_staging_apply_runs_batch_time_idx
  ON public.import_staging_apply_runs(batch_id, started_at DESC);
CREATE INDEX import_staging_apply_outcomes_run_row_idx
  ON public.import_staging_apply_outcomes(run_id, row_number);

CREATE OR REPLACE FUNCTION collectz_scope.immutable_import_apply_owner()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF (OLD.space_id, OLD.library_id, OLD.batch_id)
      IS DISTINCT FROM (NEW.space_id, NEW.library_id, NEW.batch_id) THEN
    RAISE EXCEPTION 'Import Apply ownership is immutable' USING ERRCODE = '42501';
  END IF;
  IF TG_TABLE_NAME = 'import_staging_apply_outcomes' AND OLD.run_id IS DISTINCT FROM NEW.run_id THEN
    RAISE EXCEPTION 'Import Apply run ownership is immutable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION collectz_scope.immutable_import_apply_owner() FROM PUBLIC;

CREATE TRIGGER import_staging_apply_runs_immutable_owner
  BEFORE UPDATE ON public.import_staging_apply_runs
  FOR EACH ROW EXECUTE FUNCTION collectz_scope.immutable_import_apply_owner();
CREATE TRIGGER import_staging_apply_outcomes_immutable_owner
  BEFORE UPDATE ON public.import_staging_apply_outcomes
  FOR EACH ROW EXECUTE FUNCTION collectz_scope.immutable_import_apply_owner();

ALTER TABLE public.import_staging_apply_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_staging_apply_outcomes ENABLE ROW LEVEL SECURITY;
CREATE POLICY import_staging_apply_runs_scope ON public.import_staging_apply_runs
  USING (collectz_scope.allows_library(space_id, library_id))
  WITH CHECK (collectz_scope.allows_library(space_id, library_id));
CREATE POLICY import_staging_apply_outcomes_scope ON public.import_staging_apply_outcomes
  USING (collectz_scope.allows_library(space_id, library_id))
  WITH CHECK (collectz_scope.allows_library(space_id, library_id));
