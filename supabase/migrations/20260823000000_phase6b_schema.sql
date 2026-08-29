-- Migration Phase 6B: Multi-Account Authentication & Multi-Device Sync
-- Initial Schema, RLS Policies, triggers, grants and RPC functions

-- ============================================================================
-- 1. Database Tables & Constraints
-- ============================================================================

-- Table public.profiles
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name text,
  created_at timestamp with time zone NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamp with time zone NOT NULL DEFAULT pg_catalog.now()
);

-- Table public.reading_progress
CREATE TABLE IF NOT EXISTS public.reading_progress (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  book_id text NOT NULL,
  chapter_id text NOT NULL,
  chapter_number integer NOT NULL CHECK (chapter_number >= 1),
  progress_percent double precision NOT NULL CHECK (progress_percent >= 0 AND progress_percent <= 100),
  paragraph_index integer NOT NULL DEFAULT 0 CHECK (paragraph_index >= 0),
  paragraph_offset double precision NOT NULL DEFAULT 0 CHECK (paragraph_offset >= 0 AND paragraph_offset <= 1),
  paragraph_fingerprint text NOT NULL DEFAULT '',
  updated_at timestamp with time zone NOT NULL DEFAULT pg_catalog.now(),
  client_mutated_at timestamp with time zone NOT NULL,
  server_revision bigint NOT NULL DEFAULT 1 CHECK (server_revision >= 1),
  last_mutation_id uuid NOT NULL,
  client_device_id uuid NOT NULL,
  CONSTRAINT reading_progress_user_book_unique UNIQUE (user_id, book_id)
);

-- Table public.speech_progress
CREATE TABLE IF NOT EXISTS public.speech_progress (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  book_id text NOT NULL,
  chapter_id text NOT NULL,
  chapter_number integer NOT NULL CHECK (chapter_number >= 1),
  paragraph_index integer NOT NULL CHECK (paragraph_index >= 0),
  paragraph_count integer NOT NULL CHECK (paragraph_count > 0),
  playback_rate double precision NOT NULL DEFAULT 1.0 CHECK (playback_rate >= 0.5 AND playback_rate <= 2.0),
  auto_next boolean NOT NULL DEFAULT true,
  updated_at timestamp with time zone NOT NULL DEFAULT pg_catalog.now(),
  client_mutated_at timestamp with time zone NOT NULL,
  server_revision bigint NOT NULL DEFAULT 1 CHECK (server_revision >= 1),
  last_mutation_id uuid NOT NULL,
  voice_locale text NOT NULL DEFAULT 'vi-VN',
  CONSTRAINT speech_progress_user_book_unique UNIQUE (user_id, book_id),
  CONSTRAINT speech_progress_paragraph_check CHECK (paragraph_index < paragraph_count)
);

-- Table public.chapter_states
CREATE TABLE IF NOT EXISTS public.chapter_states (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  book_id text NOT NULL,
  chapter_id text NOT NULL,
  chapter_number integer NOT NULL CHECK (chapter_number >= 1),
  status text NOT NULL CHECK (status IN ('reading', 'completed')),
  updated_at timestamp with time zone NOT NULL DEFAULT pg_catalog.now(),
  server_revision bigint NOT NULL DEFAULT 1 CHECK (server_revision >= 1),
  last_mutation_id uuid NOT NULL,
  CONSTRAINT chapter_states_user_book_chapter_unique UNIQUE (user_id, book_id, chapter_id)
);

-- Table public.bookmarks (Scoped by user_id and id to prevent cross-account duplicate IDs conflicts)
CREATE TABLE IF NOT EXISTS public.bookmarks (
  id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  book_id text NOT NULL,
  chapter_id text NOT NULL,
  chapter_number integer NOT NULL CHECK (chapter_number >= 1),
  paragraph_index integer NOT NULL CHECK (paragraph_index >= 0),
  note text NOT NULL DEFAULT '',
  created_at timestamp with time zone NOT NULL,
  updated_at timestamp with time zone NOT NULL DEFAULT pg_catalog.now(),
  deleted_at timestamp with time zone DEFAULT null,
  server_revision bigint NOT NULL DEFAULT 1 CHECK (server_revision >= 1),
  last_mutation_id uuid NOT NULL,
  PRIMARY KEY (user_id, id)
);

-- Table public.reading_history
CREATE TABLE IF NOT EXISTS public.reading_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  book_id text NOT NULL,
  book_title text NOT NULL,
  book_cover text NOT NULL,
  book_author text NOT NULL,
  chapter_id text NOT NULL,
  chapter_number integer NOT NULL CHECK (chapter_number >= 1),
  progress_percent double precision NOT NULL CHECK (progress_percent >= 0 AND progress_percent <= 100),
  visited_at timestamp with time zone NOT NULL,
  updated_at timestamp with time zone NOT NULL DEFAULT pg_catalog.now(),
  last_mutation_id uuid NOT NULL,
  CONSTRAINT reading_history_user_book_unique UNIQUE (user_id, book_id)
);

-- Table public.user_settings
CREATE TABLE IF NOT EXISTS public.user_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  setting_key text NOT NULL,
  setting_value jsonb NOT NULL,
  updated_at timestamp with time zone NOT NULL DEFAULT pg_catalog.now(),
  server_revision bigint NOT NULL DEFAULT 1 CHECK (server_revision >= 1),
  last_mutation_id uuid NOT NULL,
  CONSTRAINT user_settings_user_key_unique UNIQUE (user_id, setting_key)
);

-- ============================================================================
-- 2. Row Level Security (RLS) Policies
-- ============================================================================

-- Helper to check if caller has admin claim in JWT app_metadata (non-recursive)
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean AS $$
BEGIN
  RETURN coalesce((auth.jwt() -> 'app_metadata' ->> 'role'), 'user') = 'admin';
END;
$$ LANGUAGE plpgsql SECURITY INVOKER SET search_path = '';

REVOKE EXECUTE ON FUNCTION public.is_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;

-- Profiles RLS
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Profiles read self or admin" ON public.profiles
  FOR SELECT TO authenticated USING (auth.uid() = id OR public.is_admin());

CREATE POLICY "Profiles user update self name" ON public.profiles
  FOR UPDATE TO authenticated USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- Private tables RLS (Restrict users to SELECT their own rows, direct INSERT/UPDATE/DELETE is handled via RPCs)
ALTER TABLE public.reading_progress ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Reading progress owner read" ON public.reading_progress
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

ALTER TABLE public.speech_progress ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Speech progress owner read" ON public.speech_progress
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

ALTER TABLE public.chapter_states ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Chapter states owner read" ON public.chapter_states
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

ALTER TABLE public.bookmarks ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Bookmarks owner read" ON public.bookmarks
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

ALTER TABLE public.reading_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Reading history owner read" ON public.reading_history
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

ALTER TABLE public.user_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY "User settings owner read" ON public.user_settings
  FOR SELECT TO authenticated USING (auth.uid() = user_id);


-- ============================================================================
-- 3. SQL Privileges (Grants) - Strict RPC enforcement
-- ============================================================================

-- Revoke all table write privileges from PUBLIC and anon
REVOKE ALL ON public.profiles FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.reading_progress FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.speech_progress FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.chapter_states FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.bookmarks FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.reading_history FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.user_settings FROM PUBLIC, anon, authenticated;

-- Grant SELECT only to authenticated (prevents direct write bypass of conflict/revision rules)
GRANT SELECT ON public.profiles TO authenticated;
GRANT SELECT ON public.reading_progress TO authenticated;
GRANT SELECT ON public.speech_progress TO authenticated;
GRANT SELECT ON public.chapter_states TO authenticated;
GRANT SELECT ON public.bookmarks TO authenticated;
GRANT SELECT ON public.reading_history TO authenticated;
GRANT SELECT ON public.user_settings TO authenticated;

-- Grant UPDATE ONLY on display_name column of profiles

GRANT UPDATE(display_name) ON public.profiles TO authenticated;

-- ============================================================================
-- 4. SQL Triggers
-- ============================================================================

-- Function to handle updated_at timestamps automatically
CREATE OR REPLACE FUNCTION public.handle_updated_at()
RETURNS trigger AS $$
BEGIN
  new.updated_at = pg_catalog.now();
  RETURN new;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

REVOKE EXECUTE ON FUNCTION public.handle_updated_at() FROM PUBLIC, anon;

CREATE OR REPLACE TRIGGER on_profile_updated
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- Trigger function for creating profile automatically after signup
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger AS $$
BEGIN
  INSERT INTO public.profiles (id, display_name)
  VALUES (new.id, coalesce(new.raw_user_meta_data->>'display_name', ''))
  ON CONFLICT (id) DO NOTHING;
  RETURN new;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon;

CREATE OR REPLACE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();


-- ============================================================================
-- 5. Atomic Sync Stored Procedures (RPCs) - SECURITY DEFINER
-- ============================================================================

-- RPC: sync_reading_progress
CREATE OR REPLACE FUNCTION public.sync_reading_progress(
  p_book_id text,
  p_chapter_id text,
  p_chapter_number integer,
  p_progress_percent double precision,
  p_paragraph_index integer,
  p_paragraph_offset double precision,
  p_paragraph_fingerprint text,
  p_client_mutated_at timestamp with time zone,
  p_client_device_id uuid,
  p_base_revision bigint,
  p_is_explicit_jump boolean,
  p_mutation_id uuid
)
RETURNS jsonb AS $$
DECLARE
  v_user_id uuid;
  v_capped_mutated timestamp with time zone;
  v_existing public.reading_progress%ROWTYPE;
  v_updated public.reading_progress%ROWTYPE;
  v_rows_affected integer;
  v_status text;
BEGIN
  -- 1. Get authenticated user manually (SECURITY DEFINER bypasses RLS/writes)
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- 2. Cap client clock skew
  v_capped_mutated := LEAST(coalesce(p_client_mutated_at, pg_catalog.now()), pg_catalog.now());

  -- 3. Check for duplicate mutation (Idempotency)
  SELECT * INTO v_existing FROM public.reading_progress 
  WHERE user_id = v_user_id AND book_id = p_book_id;

  IF FOUND AND v_existing.last_mutation_id = p_mutation_id THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'duplicate',
      'current', pg_catalog.to_jsonb(v_existing),
      'server_revision', v_existing.server_revision
    );
  END IF;

  -- 4. Execute atomic UPSERT with conflict filters
  INSERT INTO public.reading_progress (
    user_id, book_id, chapter_id, chapter_number, progress_percent, 
    paragraph_index, paragraph_offset, paragraph_fingerprint, updated_at, client_mutated_at, server_revision, last_mutation_id, client_device_id
  ) VALUES (
    v_user_id, p_book_id, p_chapter_id, p_chapter_number, p_progress_percent,
    p_paragraph_index, p_paragraph_offset, p_paragraph_fingerprint, pg_catalog.now(), v_capped_mutated, 1, p_mutation_id, p_client_device_id
  )
  ON CONFLICT (user_id, book_id) DO UPDATE SET
    chapter_id = EXCLUDED.chapter_id,
    chapter_number = EXCLUDED.chapter_number,
    progress_percent = EXCLUDED.progress_percent,
    paragraph_index = EXCLUDED.paragraph_index,
    paragraph_offset = EXCLUDED.paragraph_offset,
    paragraph_fingerprint = EXCLUDED.paragraph_fingerprint,
    updated_at = EXCLUDED.updated_at,
    client_mutated_at = EXCLUDED.client_mutated_at,
    server_revision = public.reading_progress.server_revision + 1,
    last_mutation_id = EXCLUDED.last_mutation_id,
    client_device_id = EXCLUDED.client_device_id
  WHERE
    public.reading_progress.last_mutation_id <> EXCLUDED.last_mutation_id AND (
      EXCLUDED.chapter_number > public.reading_progress.chapter_number
      OR
      (
        EXCLUDED.chapter_number = public.reading_progress.chapter_number
        AND EXCLUDED.progress_percent > public.reading_progress.progress_percent
      )
      OR
      (
        EXCLUDED.chapter_number = public.reading_progress.chapter_number
        AND EXCLUDED.progress_percent = public.reading_progress.progress_percent
        AND EXCLUDED.client_mutated_at > public.reading_progress.client_mutated_at
      )
      -- Explicit Jump with base_revision matching cloud state
      OR
      (
        p_is_explicit_jump = true
        AND public.reading_progress.server_revision = p_base_revision
      )
    );

  GET DIAGNOSTICS v_rows_affected = ROW_COUNT;

  -- 5. Read back modified state
  SELECT * INTO v_updated FROM public.reading_progress 
  WHERE user_id = v_user_id AND book_id = p_book_id;

  -- 6. Evaluate execution status
  IF v_rows_affected = 1 THEN
    v_status := 'applied';
  ELSE
    IF v_updated.last_mutation_id = p_mutation_id THEN
      v_status := 'duplicate';
    ELSIF p_is_explicit_jump = true AND p_base_revision <> v_updated.server_revision THEN
      v_status := 'conflict';
    ELSE
      v_status := 'unchanged';
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'status', v_status,
    'current', pg_catalog.to_jsonb(v_updated),
    'server_revision', v_updated.server_revision
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

-- Thu hồi quyền mặc định và cấp quyền chính xác
REVOKE EXECUTE ON FUNCTION public.sync_reading_progress(text, text, integer, double precision, integer, double precision, text, timestamp with time zone, uuid, bigint, boolean, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_reading_progress(text, text, integer, double precision, integer, double precision, text, timestamp with time zone, uuid, bigint, boolean, uuid) TO authenticated;


-- RPC: sync_speech_progress
CREATE OR REPLACE FUNCTION public.sync_speech_progress(
  p_book_id text,
  p_chapter_id text,
  p_chapter_number integer,
  p_paragraph_index integer,
  p_paragraph_count integer,
  p_playback_rate double precision,
  p_auto_next boolean,
  p_client_mutated_at timestamp with time zone,
  p_base_revision bigint,
  p_voice_locale text,
  p_is_explicit_jump boolean,
  p_mutation_id uuid
)
RETURNS jsonb AS $$
DECLARE
  v_user_id uuid;
  v_capped_mutated timestamp with time zone;
  v_existing public.speech_progress%ROWTYPE;
  v_updated public.speech_progress%ROWTYPE;
  v_rows_affected integer;
  v_status text;
BEGIN
  -- 1. Get authenticated user
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- 2. Cap client clock skew
  v_capped_mutated := LEAST(coalesce(p_client_mutated_at, pg_catalog.now()), pg_catalog.now());

  -- 3. Lock and retrieve existing row
  SELECT * INTO v_existing FROM public.speech_progress 
  WHERE user_id = v_user_id AND book_id = p_book_id;

  -- 4. Check for duplicate mutation (Idempotency)
  IF FOUND AND v_existing.last_mutation_id = p_mutation_id THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'duplicate',
      'current', pg_catalog.to_jsonb(v_existing),
      'server_revision', v_existing.server_revision
    );
  END IF;

  -- 5. Execute atomic UPSERT with conflict filters
  INSERT INTO public.speech_progress (
    user_id, book_id, chapter_id, chapter_number, paragraph_index, paragraph_count,
    playback_rate, auto_next, updated_at, client_mutated_at, server_revision, last_mutation_id, voice_locale
  ) VALUES (
    v_user_id, p_book_id, p_chapter_id, p_chapter_number, p_paragraph_index, p_paragraph_count,
    p_playback_rate, p_auto_next, pg_catalog.now(), v_capped_mutated, 1, p_mutation_id, p_voice_locale
  )
  ON CONFLICT (user_id, book_id) DO UPDATE SET
    chapter_id = EXCLUDED.chapter_id,
    chapter_number = EXCLUDED.chapter_number,
    paragraph_index = EXCLUDED.paragraph_index,
    paragraph_count = EXCLUDED.paragraph_count,
    playback_rate = EXCLUDED.playback_rate,
    auto_next = EXCLUDED.auto_next,
    updated_at = EXCLUDED.updated_at,
    client_mutated_at = EXCLUDED.client_mutated_at,
    server_revision = public.speech_progress.server_revision + 1,
    last_mutation_id = EXCLUDED.last_mutation_id,
    voice_locale = EXCLUDED.voice_locale
  WHERE
    public.speech_progress.last_mutation_id <> EXCLUDED.last_mutation_id AND (
      EXCLUDED.chapter_number > public.speech_progress.chapter_number
      OR
      (
        EXCLUDED.chapter_number = public.speech_progress.chapter_number
        AND EXCLUDED.paragraph_index > public.speech_progress.paragraph_index
      )
      OR
      (
        EXCLUDED.chapter_number = public.speech_progress.chapter_number
        AND EXCLUDED.paragraph_index = public.speech_progress.paragraph_index
        AND EXCLUDED.client_mutated_at > public.speech_progress.client_mutated_at
      )
      -- Explicit Jump with base_revision matching cloud state
      OR
      (
        p_is_explicit_jump = true
        AND public.speech_progress.server_revision = p_base_revision
      )
    );

  GET DIAGNOSTICS v_rows_affected = ROW_COUNT;

  -- Lấy kết quả sau biến đổi
  SELECT * INTO v_updated FROM public.speech_progress 
  WHERE user_id = v_user_id AND book_id = p_book_id;

  -- Xác định trạng thái kết quả trả về
  IF v_rows_affected = 1 THEN
    v_status := 'applied';
  ELSE
    IF v_updated.last_mutation_id = p_mutation_id THEN
      v_status := 'duplicate';
    ELSIF p_is_explicit_jump = true AND p_base_revision <> v_updated.server_revision THEN
      v_status := 'conflict';
    ELSE
      v_status := 'unchanged';
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'status', v_status,
    'current', pg_catalog.to_jsonb(v_updated),
    'server_revision', v_updated.server_revision
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

-- Thu hồi quyền mặc định và cấp quyền chính xác
REVOKE EXECUTE ON FUNCTION public.sync_speech_progress(text, text, integer, integer, integer, double precision, boolean, timestamp with time zone, bigint, text, boolean, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_speech_progress(text, text, integer, integer, integer, double precision, boolean, timestamp with time zone, bigint, text, boolean, uuid) TO authenticated;


-- RPC: sync_chapter_states
CREATE OR REPLACE FUNCTION public.sync_chapter_states(
  p_book_id text,
  p_chapter_id text,
  p_chapter_number integer,
  p_status text,
  p_mutation_id uuid
)
RETURNS jsonb AS $$
DECLARE
  v_user_id uuid;
  v_existing public.chapter_states%ROWTYPE;
  v_updated public.chapter_states%ROWTYPE;
  v_rows_affected integer;
  v_status text;
BEGIN
  -- 1. Get authenticated user
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- 2. Check for duplicate mutation (Idempotency)
  SELECT * INTO v_existing FROM public.chapter_states
  WHERE user_id = v_user_id AND book_id = p_book_id AND chapter_id = p_chapter_id;

  IF FOUND AND v_existing.last_mutation_id = p_mutation_id THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'duplicate',
      'current', pg_catalog.to_jsonb(v_existing)
    );
  END IF;

  -- 3. Execute atomic insert/update
  INSERT INTO public.chapter_states (
    user_id, book_id, chapter_id, chapter_number, status, updated_at, server_revision, last_mutation_id
  ) VALUES (
    v_user_id, p_book_id, p_chapter_id, p_chapter_number, p_status, pg_catalog.now(), 1, p_mutation_id
  )
  ON CONFLICT (user_id, book_id, chapter_id) DO UPDATE SET
    status = EXCLUDED.status,
    updated_at = EXCLUDED.updated_at,
    server_revision = public.chapter_states.server_revision + 1,
    last_mutation_id = EXCLUDED.last_mutation_id
  WHERE
    public.chapter_states.last_mutation_id <> EXCLUDED.last_mutation_id
    AND NOT (public.chapter_states.status = 'completed' AND EXCLUDED.status = 'reading');

  GET DIAGNOSTICS v_rows_affected = ROW_COUNT;

  SELECT * INTO v_updated FROM public.chapter_states
  WHERE user_id = v_user_id AND book_id = p_book_id AND chapter_id = p_chapter_id;

  IF v_rows_affected = 1 THEN
    v_status := 'applied';
  ELSE
    IF v_updated.last_mutation_id = p_mutation_id THEN
      v_status := 'duplicate';
    ELSE
      v_status := 'unchanged';
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'status', v_status,
    'current', pg_catalog.to_jsonb(v_updated)
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

-- Thu hồi quyền mặc định và cấp quyền chính xác
REVOKE EXECUTE ON FUNCTION public.sync_chapter_states(text, text, integer, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_chapter_states(text, text, integer, text, uuid) TO authenticated;


-- RPC: sync_bookmarks
CREATE OR REPLACE FUNCTION public.sync_bookmarks(
  p_id uuid,
  p_book_id text,
  p_chapter_id text,
  p_chapter_number integer,
  p_paragraph_index integer,
  p_note text,
  p_created_at timestamp with time zone,
  p_is_deleted boolean,
  p_mutation_id uuid
)
RETURNS jsonb AS $$
DECLARE
  v_user_id uuid;
  v_existing public.bookmarks%ROWTYPE;
  v_updated public.bookmarks%ROWTYPE;
  v_rows_affected integer;
  v_status text;
  v_deleted_at timestamp with time zone;
BEGIN
  -- 1. Get authenticated user
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- Server-side tombstone deletion timestamp (anti-client clock skew)
  v_deleted_at := CASE WHEN p_is_deleted THEN pg_catalog.now() ELSE NULL END;

  -- 2. Check for duplicate mutation (Idempotency - strictly scoped by caller user_id)
  SELECT * INTO v_existing FROM public.bookmarks WHERE user_id = v_user_id AND id = p_id;

  IF FOUND AND v_existing.last_mutation_id = p_mutation_id THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'duplicate',
      'current', pg_catalog.to_jsonb(v_existing)
    );
  END IF;

  -- 3. Execute atomic sync (Scoped by user_id and id)
  INSERT INTO public.bookmarks (
    id, user_id, book_id, chapter_id, chapter_number, paragraph_index, note, created_at, updated_at, deleted_at, server_revision, last_mutation_id
  ) VALUES (
    p_id, v_user_id, p_book_id, p_chapter_id, p_chapter_number, p_paragraph_index, p_note, p_created_at, pg_catalog.now(), v_deleted_at, 1, p_mutation_id
  )
  ON CONFLICT (user_id, id) DO UPDATE SET
    note = EXCLUDED.note,
    updated_at = EXCLUDED.updated_at,
    deleted_at = EXCLUDED.deleted_at,
    server_revision = public.bookmarks.server_revision + 1,
    last_mutation_id = EXCLUDED.last_mutation_id
  WHERE
    public.bookmarks.last_mutation_id <> EXCLUDED.last_mutation_id
    AND (
      (public.bookmarks.deleted_at IS NULL)
      OR
      (EXCLUDED.deleted_at IS NOT NULL AND EXCLUDED.deleted_at > public.bookmarks.deleted_at)
    );

  GET DIAGNOSTICS v_rows_affected = ROW_COUNT;

  SELECT * INTO v_updated FROM public.bookmarks WHERE user_id = v_user_id AND id = p_id;

  IF v_rows_affected = 1 THEN
    v_status := 'applied';
  ELSE
    IF v_updated.last_mutation_id = p_mutation_id THEN
      v_status := 'duplicate';
    ELSE
      v_status := 'unchanged';
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'status', v_status,
    'current', pg_catalog.to_jsonb(v_updated)
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

-- Thu hồi quyền mặc định và cấp quyền chính xác
REVOKE EXECUTE ON FUNCTION public.sync_bookmarks(uuid, text, text, integer, integer, text, timestamp with time zone, boolean, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_bookmarks(uuid, text, text, integer, integer, text, timestamp with time zone, boolean, uuid) TO authenticated;


-- RPC: sync_reading_history
CREATE OR REPLACE FUNCTION public.sync_reading_history(
  p_book_id text,
  p_book_title text,
  p_book_cover text,
  p_book_author text,
  p_chapter_id text,
  p_chapter_number integer,
  p_progress_percent double precision,
  p_visited_at timestamp with time zone,
  p_mutation_id uuid
)
RETURNS jsonb AS $$
DECLARE
  v_user_id uuid;
  v_capped_visited timestamp with time zone;
  v_existing public.reading_history%ROWTYPE;
  v_updated public.reading_history%ROWTYPE;
  v_rows_affected integer;
  v_status text;
BEGIN
  -- 1. Get authenticated user
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- 2. Cap client clock skew
  v_capped_visited := LEAST(coalesce(p_visited_at, pg_catalog.now()), pg_catalog.now());

  -- 3. Check for duplicate mutation (Idempotency)
  SELECT * INTO v_existing FROM public.reading_history 
  WHERE user_id = v_user_id AND book_id = p_book_id;

  IF FOUND AND v_existing.last_mutation_id = p_mutation_id THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'duplicate',
      'current', pg_catalog.to_jsonb(v_existing)
    );
  END IF;

  -- 4. Execute atomic history write
  INSERT INTO public.reading_history (
    user_id, book_id, book_title, book_cover, book_author, chapter_id, chapter_number, progress_percent, visited_at, updated_at, last_mutation_id
  ) VALUES (
    v_user_id, p_book_id, p_book_title, p_book_cover, p_book_author, p_chapter_id, p_chapter_number, p_progress_percent, v_capped_visited, pg_catalog.now(), p_mutation_id
  )
  ON CONFLICT (user_id, book_id) DO UPDATE SET
    chapter_id = EXCLUDED.chapter_id,
    chapter_number = EXCLUDED.chapter_number,
    progress_percent = EXCLUDED.progress_percent,
    visited_at = EXCLUDED.visited_at,
    updated_at = EXCLUDED.updated_at,
    last_mutation_id = EXCLUDED.last_mutation_id
  WHERE public.reading_history.last_mutation_id <> EXCLUDED.last_mutation_id;

  GET DIAGNOSTICS v_rows_affected = ROW_COUNT;

  -- 5. Clean up old history records (> 200) within the transaction
  DELETE FROM public.reading_history
  WHERE user_id = v_user_id
    AND id NOT IN (
      SELECT id FROM public.reading_history
      WHERE user_id = v_user_id
      ORDER BY visited_at DESC
      LIMIT 200
    );

  -- 6. Check if the newly written history row was pruned immediately
  SELECT * INTO v_updated FROM public.reading_history 
  WHERE user_id = v_user_id AND book_id = p_book_id;

  IF v_rows_affected = 1 THEN
    IF FOUND THEN
      v_status := 'applied';
    ELSE
      v_status := 'applied_and_pruned';
    END IF;
  ELSE
    IF FOUND AND v_updated.last_mutation_id = p_mutation_id THEN
      v_status := 'duplicate';
    ELSE
      v_status := 'unchanged';
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'status', v_status,
    'current', pg_catalog.to_jsonb(v_updated)
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

-- Thu hồi quyền mặc định và cấp quyền chính xác
REVOKE EXECUTE ON FUNCTION public.sync_reading_history(text, text, text, text, text, integer, double precision, timestamp with time zone, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_reading_history(text, text, text, text, text, integer, double precision, timestamp with time zone, uuid) TO authenticated;


-- RPC: sync_user_settings
CREATE OR REPLACE FUNCTION public.sync_user_settings(
  p_setting_key text,
  p_setting_value jsonb,
  p_client_mutated_at timestamp with time zone,
  p_base_revision bigint,
  p_mutation_id uuid
)
RETURNS jsonb AS $$
DECLARE
  v_user_id uuid;
  v_existing public.user_settings%ROWTYPE;
  v_updated public.user_settings%ROWTYPE;
  v_rows_affected integer;
  v_status text;
  v_is_valid boolean := false;
  v_val_text text;
BEGIN
  -- 1. Get authenticated user
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- 2. Validate key & value structure using CASE (Single source of truth)
  v_val_text := p_setting_value #>> '{}';
  
  CASE p_setting_key
    WHEN 'fontSize' THEN
      IF jsonb_typeof(p_setting_value) = 'number' AND v_val_text::integer >= 12 AND v_val_text::integer <= 32 THEN
        v_is_valid := true;
      END IF;
    WHEN 'theme' THEN
      IF jsonb_typeof(p_setting_value) = 'string' AND v_val_text IN ('light', 'warm', 'dark', 'midnight') THEN
        v_is_valid := true;
      END IF;
    WHEN 'width' THEN
      IF jsonb_typeof(p_setting_value) = 'number' AND v_val_text::integer >= 400 AND v_val_text::integer <= 1200 THEN
        v_is_valid := true;
      END IF;
    WHEN 'preferredVoiceLocale' THEN
      IF jsonb_typeof(p_setting_value) = 'string' AND pg_catalog.length(v_val_text) >= 2 THEN
        v_is_valid := true;
      END IF;
    ELSE
      v_is_valid := false;
  END CASE;

  IF NOT v_is_valid THEN
    RAISE EXCEPTION 'Validation failed: Invalid setting value for key %', p_setting_key;
  END IF;

  -- 3. Check for duplicate mutation (Idempotency)
  SELECT * INTO v_existing FROM public.user_settings
  WHERE user_id = v_user_id AND setting_key = p_setting_key;

  IF FOUND AND v_existing.last_mutation_id = p_mutation_id THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'duplicate',
      'current', pg_catalog.to_jsonb(v_existing),
      'server_revision', v_existing.server_revision
    );
  END IF;

  -- 4. Execute atomic UPSERT with base revision validation
  INSERT INTO public.user_settings (
    user_id, setting_key, setting_value, updated_at, server_revision, last_mutation_id
  ) VALUES (
    v_user_id, p_setting_key, p_setting_value, pg_catalog.now(), 1, p_mutation_id
  )
  ON CONFLICT (user_id, setting_key) DO UPDATE SET
    setting_value = EXCLUDED.setting_value,
    updated_at = EXCLUDED.updated_at,
    server_revision = public.user_settings.server_revision + 1,
    last_mutation_id = EXCLUDED.last_mutation_id
  WHERE
    public.user_settings.last_mutation_id <> EXCLUDED.last_mutation_id
    AND p_base_revision = public.user_settings.server_revision;

  GET DIAGNOSTICS v_rows_affected = ROW_COUNT;

  SELECT * INTO v_updated FROM public.user_settings
  WHERE user_id = v_user_id AND setting_key = p_setting_key;

  IF v_rows_affected = 1 THEN
    v_status := 'applied';
  ELSE
    IF v_updated.last_mutation_id = p_mutation_id THEN
      v_status := 'duplicate';
    ELSIF p_base_revision <> v_updated.server_revision THEN
      v_status := 'conflict';
    ELSE
      v_status := 'unchanged';
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'status', v_status,
    'current', pg_catalog.to_jsonb(v_updated),
    'server_revision', v_updated.server_revision
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

-- Thu hồi quyền mặc định và cấp quyền chính xác
REVOKE EXECUTE ON FUNCTION public.sync_user_settings(text, jsonb, timestamp with time zone, bigint, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_user_settings(text, jsonb, timestamp with time zone, bigint, uuid) TO authenticated;


-- ============================================================================
-- 6. Database Indexes for Performance
-- ============================================================================

CREATE INDEX IF NOT EXISTS reading_history_user_visited_idx ON public.reading_history (user_id, visited_at DESC);
CREATE INDEX IF NOT EXISTS bookmarks_user_book_idx ON public.bookmarks (user_id, book_id);
CREATE INDEX IF NOT EXISTS reading_progress_user_updated_idx ON public.reading_progress (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS speech_progress_user_updated_idx ON public.speech_progress (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS chapter_states_user_book_idx ON public.chapter_states (user_id, book_id);
CREATE INDEX IF NOT EXISTS user_settings_user_idx ON public.user_settings (user_id);
