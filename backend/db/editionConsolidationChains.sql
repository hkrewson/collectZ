-- Each visible Edition can absorb one member or an existing chain. Keep the
-- one-edge indexes and the same-Work foreign keys from migration 164.
CREATE OR REPLACE FUNCTION collectz_scope.guard_edition_consolidation() RETURNS TRIGGER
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
    IF OLD.undone_at IS NOT NULL OR NEW.undone_at IS NULL THEN
      RETURN NEW;
    END IF;
  END IF;

  SELECT work_id INTO parent_work FROM public.collection_editions
   WHERE id = NEW.survivor_id AND space_id = NEW.space_id AND library_id = NEW.library_id;
  PERFORM id FROM public.collection_works WHERE id = parent_work
    AND space_id = NEW.space_id AND library_id = NEW.library_id FOR UPDATE;
  IF parent_work IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.collection_editions WHERE id = NEW.compared_id AND work_id = parent_work
      AND space_id = NEW.space_id AND library_id = NEW.library_id
  ) THEN
    RAISE EXCEPTION 'Edition consolidation requires one Work' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF EXISTS (SELECT 1 FROM public.edition_consolidations
      WHERE space_id = OLD.space_id AND library_id = OLD.library_id AND undone_at IS NULL
        AND compared_id = OLD.survivor_id) THEN
      RAISE EXCEPTION 'Undo the newer Edition consolidation first' USING ERRCODE = '23514';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM public.edition_consolidations
    WHERE space_id = NEW.space_id AND library_id = NEW.library_id AND undone_at IS NULL
      AND (survivor_id = NEW.survivor_id OR compared_id IN (NEW.survivor_id, NEW.compared_id))) THEN
    RAISE EXCEPTION 'Choose a separate surviving Edition and a visible compared Edition' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END;
$$;

-- Resolve a source's visible Edition through indexed parent links. Write-side
-- ownership stays on the source. Scope and Work stay fixed for each walk.
CREATE OR REPLACE VIEW public.collection_edition_membership WITH (security_invoker = true) AS
SELECT e.id AS source_id, visible.id AS edition_id, e.work_id, e.space_id, e.library_id
  FROM public.collection_editions e
 CROSS JOIN LATERAL (
   WITH RECURSIVE path AS (
     SELECT e.id, 0 AS distance
     UNION ALL
     SELECT parent.id, path.distance + 1
       FROM path
       JOIN public.edition_consolidations c ON c.compared_id = path.id
         AND c.space_id = e.space_id AND c.library_id = e.library_id AND c.undone_at IS NULL
       JOIN public.collection_editions parent ON parent.id = c.survivor_id AND parent.work_id = e.work_id
         AND parent.space_id = e.space_id AND parent.library_id = e.library_id
   )
   SELECT id FROM path ORDER BY distance DESC LIMIT 1
 ) visible;
