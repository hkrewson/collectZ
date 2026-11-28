-- Expand the native Edition current-state projection for reliable reviewed
-- Blu-ray release facts. Source observations remain the immutable evidence.

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.collection_editions
  ADD COLUMN IF NOT EXISTS release_title VARCHAR(500),
  ADD COLUMN IF NOT EXISTS country VARCHAR(120),
  ADD COLUMN IF NOT EXISTS studio_label VARCHAR(500),
  ADD COLUMN IF NOT EXISTS content_rating VARCHAR(100),
  ADD COLUMN IF NOT EXISTS cover_url TEXT,
  ADD COLUMN IF NOT EXISTS source_url TEXT;

ALTER TABLE public.collection_editions
  DROP CONSTRAINT IF EXISTS collection_editions_cover_url_length,
  ADD CONSTRAINT collection_editions_cover_url_length
    CHECK (cover_url IS NULL OR char_length(cover_url) <= 2000),
  DROP CONSTRAINT IF EXISTS collection_editions_source_url_length,
  ADD CONSTRAINT collection_editions_source_url_length
    CHECK (source_url IS NULL OR char_length(source_url) <= 2000);
