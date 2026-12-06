CREATE TABLE public.edition_consolidations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id INTEGER NOT NULL,
  library_id INTEGER NOT NULL,
  survivor_id UUID NOT NULL,
  compared_id UUID NOT NULL,
  fingerprint CHAR(64) NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  applied_by INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  undone_by INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
  undone_at TIMESTAMPTZ,
  CHECK (survivor_id <> compared_id),
  FOREIGN KEY (survivor_id, space_id, library_id)
    REFERENCES public.collection_editions(id, space_id, library_id) ON DELETE CASCADE,
  FOREIGN KEY (compared_id, space_id, library_id)
    REFERENCES public.collection_editions(id, space_id, library_id) ON DELETE CASCADE,
  UNIQUE (survivor_id, compared_id, fingerprint)
);

CREATE UNIQUE INDEX edition_consolidations_active_survivor ON public.edition_consolidations(survivor_id) WHERE undone_at IS NULL;
CREATE UNIQUE INDEX edition_consolidations_active_compared ON public.edition_consolidations(compared_id) WHERE undone_at IS NULL;
ALTER TABLE public.edition_consolidations ENABLE ROW LEVEL SECURITY;
CREATE POLICY edition_consolidations_scope ON public.edition_consolidations
  USING (collectz_scope.allows_library(space_id, library_id))
  WITH CHECK (collectz_scope.allows_library(space_id, library_id));

CREATE FUNCTION collectz_scope.guard_edition_consolidation() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE parent_work UUID;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.id, NEW.space_id, NEW.library_id, NEW.survivor_id, NEW.compared_id,
        NEW.fingerprint, NEW.applied_at) IS DISTINCT FROM
       (OLD.id, OLD.space_id, OLD.library_id, OLD.survivor_id, OLD.compared_id,
        OLD.fingerprint, OLD.applied_at)
       OR (OLD.undone_at IS NOT NULL AND NEW.undone_at IS DISTINCT FROM OLD.undone_at) THEN
      RAISE EXCEPTION 'Edition consolidation history is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  SELECT work_id INTO parent_work FROM public.collection_editions
   WHERE id = NEW.survivor_id AND space_id = NEW.space_id AND library_id = NEW.library_id;
  PERFORM id FROM public.collection_works WHERE id = parent_work FOR UPDATE;
  IF parent_work IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.collection_editions WHERE id = NEW.compared_id AND work_id = parent_work
      AND space_id = NEW.space_id AND library_id = NEW.library_id
  ) THEN
    RAISE EXCEPTION 'Edition consolidation requires one Work' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM public.edition_consolidations
    WHERE space_id = NEW.space_id AND library_id = NEW.library_id AND undone_at IS NULL
      AND (survivor_id IN (NEW.survivor_id, NEW.compared_id) OR compared_id IN (NEW.survivor_id, NEW.compared_id))) THEN
    RAISE EXCEPTION 'An Edition already has an active consolidation' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION collectz_scope.guard_edition_consolidation() FROM PUBLIC;

CREATE TRIGGER edition_consolidation_guard
  BEFORE INSERT OR UPDATE ON public.edition_consolidations
  FOR EACH ROW EXECUTE FUNCTION collectz_scope.guard_edition_consolidation();

CREATE FUNCTION collectz_scope.guard_consolidated_edition_work() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.work_id IS DISTINCT FROM OLD.work_id AND EXISTS (
     SELECT 1 FROM public.edition_consolidations WHERE space_id = OLD.space_id AND library_id = OLD.library_id
       AND undone_at IS NULL AND (survivor_id = OLD.id OR compared_id = OLD.id)
  ) THEN
    RAISE EXCEPTION 'Undo the Edition consolidation before moving it to another Work' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION collectz_scope.guard_consolidated_edition_work() FROM PUBLIC;

CREATE TRIGGER consolidated_edition_work_guard BEFORE UPDATE OF work_id ON public.collection_editions
  FOR EACH ROW EXECUTE FUNCTION collectz_scope.guard_consolidated_edition_work();

-- Source rows keep their evidence and write-side identity. Consumers use this
-- projection to read all catalog records under the visible Edition.
CREATE VIEW public.collection_edition_membership WITH (security_invoker = true) AS
SELECT e.id AS source_id, COALESCE(c.survivor_id, e.id) AS edition_id, e.work_id, e.space_id, e.library_id
  FROM public.collection_editions e
  LEFT JOIN public.edition_consolidations c ON c.compared_id = e.id
    AND c.space_id = e.space_id AND c.library_id = e.library_id AND c.undone_at IS NULL;
