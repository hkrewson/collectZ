ALTER TABLE public.edition_consolidations
  ADD COLUMN applied_summary JSONB,
  ADD COLUMN undone_summary JSONB,
  ADD CHECK (undone_summary IS NULL OR undone_at IS NOT NULL);

CREATE FUNCTION collectz_scope.guard_edition_consolidation_summary() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.applied_summary IS DISTINCT FROM OLD.applied_summary
     OR (NEW.undone_summary IS DISTINCT FROM OLD.undone_summary
         AND (OLD.undone_at IS NOT NULL OR NEW.undone_at IS NULL)) THEN
    RAISE EXCEPTION 'Edition consolidation history summaries are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION collectz_scope.guard_edition_consolidation_summary() FROM PUBLIC;

CREATE TRIGGER edition_consolidation_summary_guard
  BEFORE UPDATE OF applied_summary, undone_summary ON public.edition_consolidations
  FOR EACH ROW EXECUTE FUNCTION collectz_scope.guard_edition_consolidation_summary();
