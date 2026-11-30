-- 3.32.4 adds durable, exact-library CSV staging. Uploaded file bytes are
-- never persisted: only a digest, detected schema, normalized rows, and
-- bounded validation evidence survive the request.

CREATE TABLE public.import_staging_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id INTEGER NOT NULL REFERENCES public.spaces(id) ON DELETE RESTRICT,
  library_id INTEGER NOT NULL,
  created_by INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
  source_preset VARCHAR(32) NOT NULL CHECK (source_preset IN ('collectz', 'calibre', 'delicious')),
  source_filename VARCHAR(255) NOT NULL,
  source_content_type VARCHAR(120),
  source_byte_size INTEGER NOT NULL CHECK (source_byte_size BETWEEN 1 AND 10485760),
  source_sha256 CHAR(64) NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  detected_encoding VARCHAR(32) NOT NULL DEFAULT 'utf-8',
  detected_delimiter VARCHAR(8) NOT NULL DEFAULT ',',
  source_headers JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(source_headers) = 'array'),
  field_mapping JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(field_mapping) = 'object'),
  mapping_revision INTEGER NOT NULL DEFAULT 1 CHECK (mapping_revision > 0),
  status VARCHAR(24) NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'cancelled', 'expired')),
  row_count INTEGER NOT NULL DEFAULT 0 CHECK (row_count >= 0),
  valid_row_count INTEGER NOT NULL DEFAULT 0 CHECK (valid_row_count >= 0),
  invalid_row_count INTEGER NOT NULL DEFAULT 0 CHECK (invalid_row_count >= 0),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (CURRENT_TIMESTAMP + INTERVAL '14 days'),
  cancelled_at TIMESTAMPTZ,
  expired_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT import_staging_batches_library_fk FOREIGN KEY (space_id, library_id)
    REFERENCES public.libraries(space_id, id) ON DELETE CASCADE,
  CONSTRAINT import_staging_batches_id_scope_key UNIQUE (id, space_id, library_id),
  CONSTRAINT import_staging_batch_counts CHECK (valid_row_count + invalid_row_count = row_count)
);

CREATE TABLE public.import_staging_rows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID NOT NULL,
  space_id INTEGER NOT NULL,
  library_id INTEGER NOT NULL,
  row_number INTEGER NOT NULL CHECK (row_number > 0),
  source_data JSONB NOT NULL CHECK (jsonb_typeof(source_data) = 'object'),
  normalized_data JSONB NOT NULL CHECK (jsonb_typeof(normalized_data) = 'object'),
  validation_errors JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(validation_errors) = 'array'),
  validation_warnings JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(validation_warnings) = 'array'),
  status VARCHAR(16) NOT NULL CHECK (status IN ('valid', 'invalid')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT import_staging_rows_batch_fk FOREIGN KEY (batch_id, space_id, library_id)
    REFERENCES public.import_staging_batches(id, space_id, library_id) ON DELETE CASCADE,
  CONSTRAINT import_staging_rows_batch_position UNIQUE (batch_id, row_number)
);

CREATE INDEX import_staging_batches_scope_time
  ON public.import_staging_batches(space_id, library_id, created_at DESC);
CREATE INDEX import_staging_rows_batch_position_idx
  ON public.import_staging_rows(batch_id, row_number);

CREATE TRIGGER update_import_staging_batches_updated_at
  BEFORE UPDATE ON public.import_staging_batches
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE OR REPLACE FUNCTION collectz_scope.immutable_import_staging_owner()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF (OLD.space_id, OLD.library_id) IS DISTINCT FROM (NEW.space_id, NEW.library_id) THEN
    RAISE EXCEPTION 'Import staging ownership is immutable' USING ERRCODE = '42501';
  END IF;
  IF TG_TABLE_NAME = 'import_staging_rows' AND OLD.batch_id IS DISTINCT FROM NEW.batch_id THEN
    RAISE EXCEPTION 'Import staging batch ownership is immutable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION collectz_scope.immutable_import_staging_owner() FROM PUBLIC;

CREATE TRIGGER import_staging_batches_immutable_owner
  BEFORE UPDATE ON public.import_staging_batches
  FOR EACH ROW EXECUTE FUNCTION collectz_scope.immutable_import_staging_owner();
CREATE TRIGGER import_staging_rows_immutable_owner
  BEFORE UPDATE ON public.import_staging_rows
  FOR EACH ROW EXECUTE FUNCTION collectz_scope.immutable_import_staging_owner();

ALTER TABLE public.import_staging_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_staging_rows ENABLE ROW LEVEL SECURITY;
CREATE POLICY import_staging_batches_scope ON public.import_staging_batches
  USING (collectz_scope.allows_library(space_id, library_id))
  WITH CHECK (collectz_scope.allows_library(space_id, library_id));
CREATE POLICY import_staging_rows_scope ON public.import_staging_rows
  USING (collectz_scope.allows_library(space_id, library_id))
  WITH CHECK (collectz_scope.allows_library(space_id, library_id));
