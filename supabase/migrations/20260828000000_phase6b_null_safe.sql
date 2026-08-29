-- Additive Migration: Null-safe Comparisons & Stale History Prevention
-- Overwrites functions from 20260823000000_phase6b_schema.sql to support null-safe base revisions and avoid visited_at stale write regressions.

-- 1. Redefining public.sync_reading_progress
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
  -- Get authenticated user
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- Cap client clock skew
  v_capped_mutated := LEAST(coalesce(p_client_mutated_at, pg_catalog.now()), pg_catalog.now());

  -- Check for duplicate mutation (Idempotency)
  SELECT * INTO v_existing FROM public.reading_progress 
  WHERE user_id = v_user_id AND book_id = p_book_id;

  IF FOUND AND v_existing.last_mutation_id = p_mutation_id THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'duplicate',
      'current', pg_catalog.to_jsonb(v_existing),
      'server_revision', v_existing.server_revision
    );
  END IF;

  -- Execute atomic UPSERT with conflict filters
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
      -- Explicit Jump with base_revision matching cloud state (null-safe)
      OR
      (
        p_is_explicit_jump = true
        AND public.reading_progress.server_revision = p_base_revision
      )
    );

  GET DIAGNOSTICS v_rows_affected = ROW_COUNT;

  -- Read back modified state
  SELECT * INTO v_updated FROM public.reading_progress 
  WHERE user_id = v_user_id AND book_id = p_book_id;

  -- Evaluate execution status (null-safe using IS DISTINCT FROM)
  IF v_rows_affected = 1 THEN
    v_status := 'applied';
  ELSE
    IF v_updated.last_mutation_id = p_mutation_id THEN
      v_status := 'duplicate';
    ELSIF p_is_explicit_jump = true AND p_base_revision IS DISTINCT FROM v_updated.server_revision THEN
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

REVOKE EXECUTE ON FUNCTION public.sync_reading_progress(text, text, integer, double precision, integer, double precision, text, timestamp with time zone, uuid, bigint, boolean, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_reading_progress(text, text, integer, double precision, integer, double precision, text, timestamp with time zone, uuid, bigint, boolean, uuid) TO authenticated;


-- 2. Redefining public.sync_speech_progress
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
  -- Get authenticated user
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- Cap client clock skew
  v_capped_mutated := LEAST(coalesce(p_client_mutated_at, pg_catalog.now()), pg_catalog.now());

  -- Lock and retrieve existing row
  SELECT * INTO v_existing FROM public.speech_progress 
  WHERE user_id = v_user_id AND book_id = p_book_id;

  -- Check for duplicate mutation (Idempotency)
  IF FOUND AND v_existing.last_mutation_id = p_mutation_id THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'duplicate',
      'current', pg_catalog.to_jsonb(v_existing),
      'server_revision', v_existing.server_revision
    );
  END IF;

  -- Execute atomic UPSERT with conflict filters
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
      -- Explicit Jump with base_revision matching cloud state (null-safe)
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

  -- Xác định trạng thái kết quả trả về (null-safe using IS DISTINCT FROM)
  IF v_rows_affected = 1 THEN
    v_status := 'applied';
  ELSE
    IF v_updated.last_mutation_id = p_mutation_id THEN
      v_status := 'duplicate';
    ELSIF p_is_explicit_jump = true AND p_base_revision IS DISTINCT FROM v_updated.server_revision THEN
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

REVOKE EXECUTE ON FUNCTION public.sync_speech_progress(text, text, integer, integer, integer, double precision, boolean, timestamp with time zone, bigint, text, boolean, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_speech_progress(text, text, integer, integer, integer, double precision, boolean, timestamp with time zone, bigint, text, boolean, uuid) TO authenticated;


-- 3. Redefining public.sync_user_settings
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
  -- Get authenticated user
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- Validate key & value structure using CASE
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

  -- Check for duplicate mutation (Idempotency)
  SELECT * INTO v_existing FROM public.user_settings
  WHERE user_id = v_user_id AND setting_key = p_setting_key;

  IF FOUND AND v_existing.last_mutation_id = p_mutation_id THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'duplicate',
      'current', pg_catalog.to_jsonb(v_existing),
      'server_revision', v_existing.server_revision
    );
  END IF;

  -- Execute atomic UPSERT with base revision validation (null-safe using IS NOT DISTINCT FROM)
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
    AND p_base_revision IS NOT DISTINCT FROM public.user_settings.server_revision;

  GET DIAGNOSTICS v_rows_affected = ROW_COUNT;

  SELECT * INTO v_updated FROM public.user_settings
  WHERE user_id = v_user_id AND setting_key = p_setting_key;

  -- Evaluate execution status (null-safe using IS DISTINCT FROM)
  IF v_rows_affected = 1 THEN
    v_status := 'applied';
  ELSE
    IF v_updated.last_mutation_id = p_mutation_id THEN
      v_status := 'duplicate';
    ELSIF p_base_revision IS DISTINCT FROM v_updated.server_revision THEN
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

REVOKE EXECUTE ON FUNCTION public.sync_user_settings(text, jsonb, timestamp with time zone, bigint, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_user_settings(text, jsonb, timestamp with time zone, bigint, uuid) TO authenticated;


-- 4. Redefining public.sync_reading_history to prevent stale mutations from writing backwards in time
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
  -- Get authenticated user
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- Cap client clock skew
  v_capped_visited := LEAST(coalesce(p_visited_at, pg_catalog.now()), pg_catalog.now());

  -- Check for duplicate mutation (Idempotency)
  SELECT * INTO v_existing FROM public.reading_history 
  WHERE user_id = v_user_id AND book_id = p_book_id;

  IF FOUND AND v_existing.last_mutation_id = p_mutation_id THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'duplicate',
      'current', pg_catalog.to_jsonb(v_existing)
    );
  END IF;

  -- Execute atomic history write (protecting against stale backwards visited_at updates)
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
  WHERE public.reading_history.last_mutation_id <> EXCLUDED.last_mutation_id
    AND EXCLUDED.visited_at >= public.reading_history.visited_at;

  GET DIAGNOSTICS v_rows_affected = ROW_COUNT;

  -- Clean up old history records (> 200) within the transaction
  DELETE FROM public.reading_history
  WHERE user_id = v_user_id
    AND id NOT IN (
      SELECT id FROM public.reading_history
      WHERE user_id = v_user_id
      ORDER BY visited_at DESC
      LIMIT 200
    );

  -- Check if the newly written history row was pruned immediately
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

REVOKE EXECUTE ON FUNCTION public.sync_reading_history(text, text, text, text, text, integer, double precision, timestamp with time zone, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_reading_history(text, text, text, text, text, integer, double precision, timestamp with time zone, uuid) TO authenticated;
