-- Forward-only correction for migration 157: PostgreSQL resolves OLD fields
-- against the trigger row type before the TG_TABLE_NAME branch can protect a
-- row-only field. Keep batch and row ownership checks in separate functions.

CREATE OR REPLACE FUNCTION collectz_scope.immutable_import_staging_owner()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF (OLD.space_id, OLD.library_id) IS DISTINCT FROM (NEW.space_id, NEW.library_id) THEN
    RAISE EXCEPTION 'Import staging ownership is immutable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION collectz_scope.immutable_import_staging_owner() FROM PUBLIC;

CREATE OR REPLACE FUNCTION collectz_scope.immutable_import_staging_row_owner()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF (OLD.batch_id, OLD.space_id, OLD.library_id) IS DISTINCT FROM
     (NEW.batch_id, NEW.space_id, NEW.library_id) THEN
    RAISE EXCEPTION 'Import staging row ownership is immutable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION collectz_scope.immutable_import_staging_row_owner() FROM PUBLIC;

DROP TRIGGER IF EXISTS import_staging_rows_immutable_owner ON public.import_staging_rows;
CREATE TRIGGER import_staging_rows_immutable_owner
  BEFORE UPDATE ON public.import_staging_rows
  FOR EACH ROW EXECUTE FUNCTION collectz_scope.immutable_import_staging_row_owner();
