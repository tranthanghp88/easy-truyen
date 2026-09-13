-- Support contiguous partial source ranges while preserving durable session semantics.
CREATE OR REPLACE FUNCTION public.stage_novel(p_action text, p_request uuid, p_owner uuid, p_header jsonb DEFAULT NULL, p_revision bigint DEFAULT NULL, p_identity text DEFAULT NULL, p_chapter jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  s public.publish_sessions%ROWTYPE;
  old jsonb;
  manifest_chapter jsonb;
  manifest_matches integer;
  n integer;
BEGIN
  IF coalesce(auth.jwt()->>'role','') <> 'service_role' THEN RAISE EXCEPTION 'service role required' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_request::text, 7));
  SELECT * INTO s FROM public.publish_sessions WHERE request_id=p_request FOR UPDATE;
  IF NOT FOUND THEN
    IF p_action <> 'begin' OR p_header IS NULL OR p_revision IS NULL OR p_identity IS NULL THEN RAISE EXCEPTION 'session missing' USING ERRCODE='22023'; END IF;
    IF p_revision = 0 AND coalesce((p_header->'chapters'->0->>'number')::integer, 0) <> 1 THEN
      RAISE EXCEPTION 'new novel must start at chapter 1' USING ERRCODE='22023';
    END IF;
    INSERT INTO public.publish_sessions(request_id,owner_id,identity_hash,header,expected_revision)
      VALUES(p_request,p_owner,p_identity,p_header,p_revision) RETURNING * INTO s;
  END IF;
  IF s.owner_id <> p_owner THEN RAISE EXCEPTION 'session owner mismatch' USING ERRCODE='42501'; END IF;
  IF p_action='begin' AND (s.identity_hash IS DISTINCT FROM p_identity OR s.header IS DISTINCT FROM p_header OR s.expected_revision IS DISTINCT FROM p_revision) THEN
    RAISE EXCEPTION 'request payload mismatch' USING ERRCODE='22023';
  END IF;
  IF p_action='chapter' THEN
    n := (p_chapter->>'number')::integer;
    SELECT count(*), (jsonb_agg(descriptor)->0)
      INTO manifest_matches, manifest_chapter
      FROM jsonb_array_elements(s.header->'chapters') AS descriptor
      WHERE (descriptor->>'number')::integer = n;
    IF n IS NULL OR n < 1 OR manifest_matches <> 1 OR
      (p_chapter - 'content') IS DISTINCT FROM manifest_chapter THEN
      RAISE EXCEPTION 'chapter manifest mismatch' USING ERRCODE='22023';
    END IF;
    SELECT chapter INTO old FROM public.publish_session_chapters WHERE request_id=p_request AND chapter_number=n;
    IF FOUND AND old IS DISTINCT FROM p_chapter THEN RAISE EXCEPTION 'chapter payload mismatch' USING ERRCODE='22023'; END IF;
    IF s.result IS NULL THEN
      IF old IS NULL AND coalesce((SELECT sum(octet_length(chapter::text)) FROM public.publish_session_chapters WHERE request_id=p_request),0) + octet_length(p_chapter::text) > 134217728 THEN
        RAISE EXCEPTION 'session exceeds 128 MiB' USING ERRCODE='22023';
      END IF;
      INSERT INTO public.publish_session_chapters VALUES(p_request,n,p_chapter) ON CONFLICT DO NOTHING;
    END IF;
  ELSIF p_action NOT IN ('begin','status') THEN RAISE EXCEPTION 'invalid action' USING ERRCODE='22023';
  END IF;
  RETURN jsonb_build_object('result',s.result,'received',coalesce((SELECT jsonb_agg(chapter_number ORDER BY chapter_number) FROM public.publish_session_chapters WHERE request_id=p_request),'[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.stage_novel(text,uuid,uuid,jsonb,bigint,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stage_novel(text,uuid,uuid,jsonb,bigint,text,jsonb) TO service_role;
