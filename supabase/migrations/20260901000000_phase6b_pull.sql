-- Phase 6B.5C Database Pull Contract & Keyset Indexes

-- 1. Server Cutoff Function (SECURITY INVOKER)
CREATE OR REPLACE FUNCTION public.get_sync_snapshot_cutoff()
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT now();
$$;

-- Revoke execution from PUBLIC and anon; grant only to authenticated
REVOKE EXECUTE ON FUNCTION public.get_sync_snapshot_cutoff() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_sync_snapshot_cutoff() TO authenticated;

-- 2. Keyset Indexes for (user_id, updated_at, id)
CREATE INDEX IF NOT EXISTS idx_reading_progress_keyset
  ON public.reading_progress (user_id, updated_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_speech_progress_keyset
  ON public.speech_progress (user_id, updated_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_chapter_states_keyset
  ON public.chapter_states (user_id, updated_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_bookmarks_keyset
  ON public.bookmarks (user_id, updated_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_user_settings_keyset
  ON public.user_settings (user_id, updated_at ASC, id ASC);
