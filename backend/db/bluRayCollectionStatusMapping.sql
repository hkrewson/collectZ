-- 3.31.10 keeps non-owned provider states distinct from Owned Copy state.
-- Wishlist and Ordered intents link to the exact reviewed Edition, while a
-- positive Watched state belongs to the reviewing user and Work.

ALTER TABLE public.wanted_items
  ADD COLUMN IF NOT EXISTS linked_edition_id UUID;

ALTER TABLE public.wanted_items
  DROP CONSTRAINT IF EXISTS wanted_items_linked_edition_scope_fk;
ALTER TABLE public.wanted_items
  ADD CONSTRAINT wanted_items_linked_edition_scope_fk
  FOREIGN KEY (linked_edition_id, space_id, library_id)
  REFERENCES public.collection_editions(id, space_id, library_id)
  ON DELETE SET NULL (linked_edition_id);

CREATE INDEX IF NOT EXISTS wanted_items_linked_edition
  ON public.wanted_items(space_id, library_id, linked_edition_id)
  WHERE linked_edition_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.collection_work_user_states (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id INTEGER NOT NULL REFERENCES public.spaces(id) ON DELETE RESTRICT,
  library_id INTEGER NOT NULL,
  work_id UUID NOT NULL,
  user_id INTEGER NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  watch_state VARCHAR(20) NOT NULL DEFAULT 'watched'
    CHECK (watch_state = 'watched'),
  source_provider VARCHAR(80) NOT NULL
    CHECK (source_provider ~ '^[a-z][a-z0-9_.:-]{1,79}$'),
  source_item_id VARCHAR(255) NOT NULL CHECK (btrim(source_item_id) <> ''),
  watched_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT collection_work_user_states_library_fk
    FOREIGN KEY (space_id, library_id)
    REFERENCES public.libraries(space_id, id) ON DELETE CASCADE,
  CONSTRAINT collection_work_user_states_work_fk
    FOREIGN KEY (work_id, space_id, library_id)
    REFERENCES public.collection_works(id, space_id, library_id) ON DELETE CASCADE,
  CONSTRAINT collection_work_user_states_identity_key
    UNIQUE (space_id, library_id, work_id, user_id),
  CONSTRAINT collection_work_user_states_id_scope_key
    UNIQUE (id, space_id, library_id)
);

CREATE INDEX IF NOT EXISTS collection_work_user_states_user_time
  ON public.collection_work_user_states(space_id, library_id, user_id, watched_at DESC);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'update_collection_work_user_states_updated_at') THEN
    CREATE TRIGGER update_collection_work_user_states_updated_at
      BEFORE UPDATE ON public.collection_work_user_states
      FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
  END IF;
END;
$$;

ALTER TABLE public.collection_work_user_states ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS collection_work_user_states_scope ON public.collection_work_user_states;
CREATE POLICY collection_work_user_states_scope ON public.collection_work_user_states
  USING (collectz_scope.allows_library(space_id, library_id))
  WITH CHECK (collectz_scope.allows_library(space_id, library_id));
