-- 3.32.6 forward-only correction: the shared Apply ownership trigger must
-- inspect outcome-only fields without binding them against the run row shape.

CREATE OR REPLACE FUNCTION collectz_scope.immutable_import_apply_owner()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF (OLD.space_id, OLD.library_id, OLD.batch_id)
      IS DISTINCT FROM (NEW.space_id, NEW.library_id, NEW.batch_id) THEN
    RAISE EXCEPTION 'Import Apply ownership is immutable' USING ERRCODE = '42501';
  END IF;
  IF TG_TABLE_NAME = 'import_staging_apply_outcomes'
      AND (to_jsonb(OLD) ->> 'run_id') IS DISTINCT FROM (to_jsonb(NEW) ->> 'run_id') THEN
    RAISE EXCEPTION 'Import Apply run ownership is immutable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION collectz_scope.immutable_import_apply_owner() FROM PUBLIC;
