-- Backfill only from the exact compatibility variant for the same provider
-- and product id. Never borrow release facts from another Edition on the Work.

WITH exact_variants AS (
  SELECT DISTINCT ON (ce.id)
         ce.id AS edition_id,
         mv.raw_json,
         mv.updated_at
    FROM public.collection_editions ce
    JOIN public.collection_works cw
      ON cw.id = ce.work_id
     AND cw.space_id = ce.space_id
     AND cw.library_id = ce.library_id
    JOIN public.media_variants mv
      ON mv.media_id = cw.media_id
     AND mv.source = ce.source_provider
     AND mv.source_item_key = ce.source_item_id
   WHERE ce.source_provider = 'blu-ray.com'
   ORDER BY ce.id, mv.updated_at DESC, mv.id DESC
), normalized AS (
  SELECT edition_id,
         NULLIF(BTRIM(raw_json #>> '{page_metadata,release_title}'), '') AS release_title,
         NULLIF(BTRIM(raw_json #>> '{page_metadata,country}'), '') AS country,
         NULLIF(BTRIM(raw_json #>> '{page_metadata,release_details,studio}'), '') AS studio_label,
         NULLIF(BTRIM(raw_json #>> '{page_metadata,release_details,rating}'), '') AS content_rating,
         CASE
           WHEN (raw_json #>> '{page_metadata,cover_image_url}') ~ '^https?://'
           THEN LEFT(raw_json #>> '{page_metadata,cover_image_url}', 2000)
           ELSE NULL
         END AS cover_url,
         CASE
           WHEN COALESCE(raw_json ->> 'canonical_url', raw_json ->> 'url') ~ '^https?://'
           THEN LEFT(COALESCE(raw_json ->> 'canonical_url', raw_json ->> 'url'), 2000)
           ELSE NULL
         END AS source_url,
         jsonb_strip_nulls(jsonb_build_object(
           'video', NULLIF(BTRIM(raw_json #>> '{page_metadata,specs,video}'), ''),
           'audio', NULLIF(BTRIM(raw_json #>> '{page_metadata,specs,audio}'), ''),
           'subtitles', NULLIF(BTRIM(raw_json #>> '{page_metadata,specs,subtitles}'), ''),
           'discs', NULLIF(BTRIM(raw_json #>> '{page_metadata,specs,discs}'), ''),
           'digital', NULLIF(BTRIM(raw_json #>> '{page_metadata,specs,digital}'), ''),
           'packaging', NULLIF(BTRIM(raw_json #>> '{page_metadata,specs,packaging}'), ''),
           'playback', NULLIF(BTRIM(raw_json #>> '{page_metadata,specs,playback}'), '')
         )) AS captured_technical_facts
    FROM exact_variants
)
UPDATE public.collection_editions ce
   SET release_title = COALESCE(ce.release_title, LEFT(n.release_title, 500)),
       country = COALESCE(ce.country, LEFT(n.country, 120)),
       studio_label = COALESCE(ce.studio_label, LEFT(n.studio_label, 500)),
       content_rating = COALESCE(ce.content_rating, LEFT(n.content_rating, 100)),
       cover_url = COALESCE(ce.cover_url, n.cover_url),
       source_url = COALESCE(ce.source_url, n.source_url),
       technical_facts = n.captured_technical_facts || ce.technical_facts,
       updated_at = CASE
         WHEN n.release_title IS NOT NULL
           OR n.country IS NOT NULL
           OR n.studio_label IS NOT NULL
           OR n.content_rating IS NOT NULL
           OR n.cover_url IS NOT NULL
           OR n.source_url IS NOT NULL
           OR n.captured_technical_facts <> '{}'::jsonb
         THEN CURRENT_TIMESTAMP
         ELSE ce.updated_at
       END
  FROM normalized n
 WHERE ce.id = n.edition_id;
