ALTER TABLE public.published_chapters
  ALTER COLUMN chapter_id DROP DEFAULT,
  ALTER COLUMN chapter_id TYPE text USING chapter_id::text,
  ALTER COLUMN chapter_id SET DEFAULT gen_random_uuid()::text;