-- Apply and Undo call this only after the exact Work receipt exists and both
-- movie rows are present. Endpoint changes are the only writes this can make.
CREATE FUNCTION collectz_scope.move_work_relationships(
  p_survivor integer, p_compared integer, p_operation uuid, p_actor integer, p_undo boolean
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  scope_space integer;
  scope_library integer;
  moves jsonb;
  link record;
  counterpart_exists boolean;
  from_movie integer;
  to_movie integer;
BEGIN
  SELECT m.space_id, m.library_id, h.context->'workConsolidation'->'relationshipMoves'
    INTO scope_space, scope_library, moves
    FROM public.media_repair_history h
    JOIN public.media m ON m.id = h.canonical_media_id AND m.media_type = 'movie'
    JOIN public.media c ON c.id = h.duplicate_media_id AND c.media_type = 'movie'
      AND c.space_id = m.space_id AND c.library_id = m.library_id
   WHERE h.canonical_media_id = p_survivor AND h.duplicate_media_id = p_compared
     AND h.repair_type = 'duplicate_attach' AND h.reverted_at IS NULL
     AND h.context->'workConsolidation'->>'id' = p_operation::text
   FOR UPDATE OF h, m, c;
  IF NOT FOUND OR NOT collectz_scope.allows_library(scope_space, scope_library)
     OR NOT collectz_scope.allows(scope_space, scope_library, p_actor)
     OR NOT EXISTS (SELECT 1 FROM public.users WHERE id = p_actor AND role IN ('admin', 'support_admin')) THEN
    RAISE EXCEPTION 'Work relationship move is outside the authorized receipt' USING ERRCODE = '42501';
  END IF;

  from_movie := CASE WHEN p_undo THEN p_survivor ELSE p_compared END;
  to_movie := CASE WHEN p_undo THEN p_compared ELSE p_survivor END;
  FOR link IN
    SELECT * FROM jsonb_to_recordset(moves) AS x(
      id integer, outgoing boolean, counterpart_type text, counterpart_id integer, kind text
    ) ORDER BY id
  LOOP
    counterpart_exists := false;
    CASE link.counterpart_type
      WHEN 'media' THEN
        SELECT true INTO counterpart_exists FROM public.media WHERE id = link.counterpart_id
          AND space_id = scope_space AND library_id = scope_library AND id NOT IN (from_movie, to_movie) FOR SHARE;
      WHEN 'art' THEN
        SELECT true INTO counterpart_exists FROM public.art_items WHERE id = link.counterpart_id
          AND space_id = scope_space AND library_id = scope_library AND archived_at IS NULL FOR SHARE;
      WHEN 'collectible' THEN
        SELECT true INTO counterpart_exists FROM public.collectibles WHERE id = link.counterpart_id
          AND space_id = scope_space AND library_id = scope_library AND archived_at IS NULL FOR SHARE;
      WHEN 'event' THEN
        SELECT true INTO counterpart_exists FROM public.events WHERE id = link.counterpart_id
          AND space_id = scope_space AND library_id = scope_library AND archived_at IS NULL FOR SHARE;
      ELSE
        RAISE EXCEPTION 'Unsupported Work relationship counterpart' USING ERRCODE = '23514';
    END CASE;
    IF counterpart_exists IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Work relationship counterpart changed library or is unavailable' USING ERRCODE = '23514';
    END IF;
    UPDATE public.object_relationships
       SET source_id = CASE WHEN link.outgoing THEN to_movie ELSE source_id END,
           target_id = CASE WHEN link.outgoing THEN target_id ELSE to_movie END
     WHERE id = link.id AND relationship_type = link.kind AND archived_at IS NULL
       AND space_id = scope_space AND library_id = scope_library
       AND (source_type, source_id, target_type, target_id) = (
         CASE WHEN link.outgoing THEN 'media' ELSE link.counterpart_type END,
         CASE WHEN link.outgoing THEN from_movie ELSE link.counterpart_id END,
         CASE WHEN link.outgoing THEN link.counterpart_type ELSE 'media' END,
         CASE WHEN link.outgoing THEN link.counterpart_id ELSE from_movie END
       );
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Reviewed Work relationship changed' USING ERRCODE = '23514';
    END IF;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION collectz_scope.move_work_relationships(integer,integer,uuid,integer,boolean) FROM PUBLIC;
DO $$
DECLARE runtime name;
BEGIN
  FOR runtime IN SELECT DISTINCT runtime_role FROM collectz_scope.brokers
    WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = runtime_role)
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION collectz_scope.move_work_relationships(integer,integer,uuid,integer,boolean) TO %I', runtime);
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION collectz_scope.enforce_object_relationship_scope()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  source_space INTEGER;
  source_library INTEGER;
  target_space INTEGER;
  target_library INTEGER;
  source_active BOOLEAN;
  target_active BOOLEAN;
  endpoint_move BOOLEAN := false;
BEGIN
  IF TG_OP = 'UPDATE'
     AND (OLD.source_type, OLD.source_id, OLD.target_type, OLD.target_id, OLD.space_id, OLD.library_id)
         IS DISTINCT FROM
         (NEW.source_type, NEW.source_id, NEW.target_type, NEW.target_id, NEW.space_id, NEW.library_id) THEN
    endpoint_move := current_user <> session_user AND current_user = (
      SELECT pg_get_userbyid(proowner) FROM pg_proc
       WHERE oid = 'collectz_scope.move_work_relationships(integer,integer,uuid,integer,boolean)'::regprocedure
    );
    IF NOT endpoint_move OR
       (OLD.source_type, OLD.target_type, OLD.space_id, OLD.library_id)
          IS DISTINCT FROM (NEW.source_type, NEW.target_type, NEW.space_id, NEW.library_id) OR
       NOT collectz_scope.allows_library(NEW.space_id, NEW.library_id) THEN
      RAISE EXCEPTION 'Object relationship ownership and endpoints are immutable' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.source_type = 'media' THEN
    SELECT space_id, library_id, true INTO source_space, source_library, source_active FROM public.media WHERE id = NEW.source_id FOR KEY SHARE;
  ELSIF NEW.source_type = 'art' THEN
    SELECT space_id, library_id, archived_at IS NULL INTO source_space, source_library, source_active FROM public.art_items WHERE id = NEW.source_id FOR KEY SHARE;
  ELSIF NEW.source_type = 'collectible' THEN
    SELECT space_id, library_id, archived_at IS NULL INTO source_space, source_library, source_active FROM public.collectibles WHERE id = NEW.source_id FOR KEY SHARE;
  ELSIF NEW.source_type = 'event' THEN
    SELECT space_id, library_id, archived_at IS NULL INTO source_space, source_library, source_active FROM public.events WHERE id = NEW.source_id FOR KEY SHARE;
  END IF;

  IF NEW.target_type = 'media' THEN
    SELECT space_id, library_id, true INTO target_space, target_library, target_active FROM public.media WHERE id = NEW.target_id FOR KEY SHARE;
  ELSIF NEW.target_type = 'art' THEN
    SELECT space_id, library_id, archived_at IS NULL INTO target_space, target_library, target_active FROM public.art_items WHERE id = NEW.target_id FOR KEY SHARE;
  ELSIF NEW.target_type = 'collectible' THEN
    SELECT space_id, library_id, archived_at IS NULL INTO target_space, target_library, target_active FROM public.collectibles WHERE id = NEW.target_id FOR KEY SHARE;
  ELSIF NEW.target_type = 'event' THEN
    SELECT space_id, library_id, archived_at IS NULL INTO target_space, target_library, target_active FROM public.events WHERE id = NEW.target_id FOR KEY SHARE;
  END IF;

  IF source_space IS NULL OR source_library IS NULL THEN
    RAISE EXCEPTION 'Object relationship source is missing or unscoped' USING ERRCODE = '23503';
  END IF;
  IF target_space IS NULL OR target_library IS NULL THEN
    RAISE EXCEPTION 'Object relationship target is missing or unscoped' USING ERRCODE = '23503';
  END IF;
  IF source_space IS DISTINCT FROM target_space THEN
    RAISE EXCEPTION 'Object relationship endpoints must share a workspace' USING ERRCODE = '23503';
  END IF;
  IF endpoint_move AND (source_library <> NEW.library_id OR target_library <> NEW.library_id) THEN
    RAISE EXCEPTION 'Work relationships must stay in their exact library' USING ERRCODE = '23514';
  END IF;
  IF NEW.archived_at IS NULL AND (NOT COALESCE(source_active, false) OR NOT COALESCE(target_active, false)) THEN
    RAISE EXCEPTION 'Active object relationships require active endpoints' USING ERRCODE = '23503';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.libraries l
     WHERE l.id = source_library AND l.space_id = source_space
  ) OR NOT EXISTS (
    SELECT 1 FROM public.libraries l
     WHERE l.id = target_library AND l.space_id = target_space
  ) THEN
    RAISE EXCEPTION 'Object relationship endpoints must belong to valid workspace libraries' USING ERRCODE = '23503';
  END IF;
  IF (NEW.space_id, NEW.library_id) IS DISTINCT FROM (source_space, source_library) THEN
    RAISE EXCEPTION 'Object relationship scope must match its source' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION collectz_scope.enforce_object_relationship_scope() FROM PUBLIC;


-- An older backend can read the receipt but cannot perform its endpoint moves.
-- Refuse to mark an Undo complete unless the recorded links were restored.
CREATE FUNCTION collectz_scope.require_restored_work_relationships()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(OLD.context->'workConsolidation'->'relationshipMoves') AS x(
      id integer, outgoing boolean, counterpart_type text, counterpart_id integer, kind text
    )
    WHERE NOT EXISTS (
      SELECT 1 FROM public.object_relationships r
       WHERE r.id = x.id AND r.archived_at IS NULL AND r.relationship_type = x.kind
         AND (r.source_type, r.source_id, r.target_type, r.target_id) = (
           CASE WHEN x.outgoing THEN 'media' ELSE x.counterpart_type END,
           CASE WHEN x.outgoing THEN OLD.duplicate_media_id ELSE x.counterpart_id END,
           CASE WHEN x.outgoing THEN x.counterpart_type ELSE 'media' END,
           CASE WHEN x.outgoing THEN x.counterpart_id ELSE OLD.duplicate_media_id END
         )
    )
  ) THEN
    RAISE EXCEPTION 'Work relationship endpoints must be restored before Undo completes' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION collectz_scope.require_restored_work_relationships() FROM PUBLIC;

CREATE TRIGGER work_relationship_undo_guard
  BEFORE UPDATE OF reverted_at ON public.media_repair_history
  FOR EACH ROW WHEN (
    OLD.reverted_at IS NULL AND NEW.reverted_at IS NOT NULL
    AND (OLD.context->'workConsolidation') ? 'relationshipMoves'
  ) EXECUTE FUNCTION collectz_scope.require_restored_work_relationships();
