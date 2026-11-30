-- 3.32.5 makes staged rows editable and match-reviewable without granting
-- them any authority to mutate canonical collection records.

ALTER TABLE public.import_staging_rows
  ADD COLUMN included BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN row_revision INTEGER NOT NULL DEFAULT 1 CHECK (row_revision > 0),
  ADD COLUMN selected_candidate_key VARCHAR(200),
  ADD COLUMN match_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(match_snapshot) = 'object'),
  ADD COLUMN match_snapshot_hash CHAR(64),
  ADD COLUMN match_evaluated_at TIMESTAMPTZ,
  ADD COLUMN reviewed_by INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN reviewed_at TIMESTAMPTZ,
  ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX import_staging_rows_batch_included_idx
  ON public.import_staging_rows(batch_id, included, row_number);

CREATE TRIGGER update_import_staging_rows_updated_at
  BEFORE UPDATE ON public.import_staging_rows
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
