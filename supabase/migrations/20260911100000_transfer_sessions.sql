-- Private durable staging; no catalog row is visible before the final transaction.
CREATE TABLE public.publish_sessions (
  request_id uuid PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES auth.users(id),
  identity_hash text NOT NULL,
  header jsonb NOT NULL,
  expected_revision bigint NOT NULL CHECK (expected_revision >= 0),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.publish_session_chapters (
  request_id uuid NOT NULL REFERENCES public.publish_sessions(request_id),
  chapter_number integer NOT NULL,
  chapter jsonb NOT NULL,
  PRIMARY KEY (request_id, chapter_number)
);
ALTER TABLE public.publish_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.publish_session_chapters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.publish_sessions, public.publish_session_chapters FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.publish_sessions, public.publish_session_chapters TO service_role;
ALTER TABLE public.published_books ADD COLUMN source_metadata jsonb;
ALTER TABLE public.publish_requests ADD COLUMN payload_identity jsonb;

CREATE OR REPLACE FUNCTION public.stage_novel(p_action text, p_request uuid, p_owner uuid, p_header jsonb DEFAULT NULL, p_revision bigint DEFAULT NULL, p_identity text DEFAULT NULL, p_chapter jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE s public.publish_sessions%ROWTYPE; old jsonb; n integer;
BEGIN
  IF coalesce(auth.jwt()->>'role','') <> 'service_role' THEN RAISE EXCEPTION 'service role required' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_request::text, 7));
  SELECT * INTO s FROM public.publish_sessions WHERE request_id=p_request FOR UPDATE;
  IF NOT FOUND THEN
    IF p_action <> 'begin' OR p_header IS NULL OR p_revision IS NULL OR p_identity IS NULL THEN RAISE EXCEPTION 'session missing' USING ERRCODE='22023'; END IF;
    INSERT INTO public.publish_sessions(request_id,owner_id,identity_hash,header,expected_revision)
      VALUES(p_request,p_owner,p_identity,p_header,p_revision) RETURNING * INTO s;
  END IF;
  IF s.owner_id <> p_owner THEN RAISE EXCEPTION 'session owner mismatch' USING ERRCODE='42501'; END IF;
  IF p_action='begin' AND (s.identity_hash IS DISTINCT FROM p_identity OR s.header IS DISTINCT FROM p_header OR s.expected_revision IS DISTINCT FROM p_revision) THEN
    RAISE EXCEPTION 'request payload mismatch' USING ERRCODE='22023';
  END IF;
  IF p_action='chapter' THEN
    n := (p_chapter->>'number')::integer;
    IF n IS NULL OR n < 1 OR n > jsonb_array_length(s.header->'chapters') OR
      (p_chapter - 'content') IS DISTINCT FROM (s.header->'chapters'->(n-1)) THEN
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

CREATE OR REPLACE FUNCTION public.commit_novel_session(p_request uuid, p_owner uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE s public.publish_sessions%ROWTYPE; b public.published_books%ROWTYPE; meta jsonb; c jsonb; rev bigint; r jsonb; bid text;
BEGIN
  IF coalesce(auth.jwt()->>'role','') <> 'service_role' THEN RAISE EXCEPTION 'service role required' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_request::text,7));
  SELECT * INTO s FROM public.publish_sessions WHERE request_id=p_request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'session missing' USING ERRCODE='22023'; END IF;
  IF s.owner_id <> p_owner THEN RAISE EXCEPTION 'session owner mismatch' USING ERRCODE='42501'; END IF;
  IF s.result IS NOT NULL THEN RETURN s.result; END IF;
  meta := s.header->'book'; bid := meta->>'id';
  PERFORM pg_advisory_xact_lock(hashtextextended(bid,0));
  IF (SELECT count(*) FROM public.publish_session_chapters WHERE request_id=p_request) <> jsonb_array_length(s.header->'chapters') THEN
    RAISE EXCEPTION 'missing chapters' USING ERRCODE='22023';
  END IF;
  SELECT * INTO b FROM public.published_books WHERE id=bid FOR UPDATE;
  IF coalesce(b.revision,0) <> s.expected_revision OR (b.id IS NOT NULL AND b.slug <> meta->>'slug') THEN
    r := jsonb_build_object('publishId',p_request,'bookId',bid,'slug',coalesce(b.slug,meta->>'slug'),'revision',coalesce(b.revision,0),'status','conflict');
    UPDATE public.publish_sessions SET result=r WHERE request_id=p_request;
    RETURN r;
  END IF;
  IF EXISTS(SELECT 1 FROM public.published_books WHERE slug=meta->>'slug' AND id<>bid) THEN RAISE EXCEPTION 'slug conflict' USING ERRCODE='23505'; END IF;
  IF EXISTS(SELECT 1 FROM public.publish_session_chapters sc JOIN public.published_chapters pc ON pc.book_id=bid AND pc.chapter_number=sc.chapter_number WHERE sc.request_id=p_request AND pc.chapter_id <> sc.chapter->>'id') THEN
    RAISE EXCEPTION 'source chapter identity changed' USING ERRCODE='22023';
  END IF;
  rev := coalesce(b.revision,0)+1;
  INSERT INTO public.published_books(id,slug,title,author,description,status,tags,revision,source_metadata)
    VALUES(bid,meta->>'slug',meta->>'title',meta->>'author',meta->>'description',meta->>'status',meta->'tags',rev,s.header->'source')
    ON CONFLICT(id) DO UPDATE SET title=EXCLUDED.title,author=EXCLUDED.author,description=EXCLUDED.description,status=EXCLUDED.status,tags=EXCLUDED.tags,revision=EXCLUDED.revision,source_metadata=EXCLUDED.source_metadata,updated_at=now();
  FOR c IN SELECT chapter FROM public.publish_session_chapters WHERE request_id=p_request ORDER BY chapter_number LOOP
    INSERT INTO public.published_chapters(book_id,chapter_number,chapter_id,title,content)
      VALUES(bid,(c->>'number')::integer,c->>'id',c->>'title',c->'content')
      ON CONFLICT(book_id,chapter_number) DO UPDATE SET title=EXCLUDED.title,content=EXCLUDED.content,updated_at=now();
  END LOOP;
  -- Upsert only: omitted existing chapters remain intact.
  r := jsonb_build_object('publishId',p_request,'bookId',bid,'slug',meta->>'slug','revision',rev,'status','applied');
  INSERT INTO public.publish_requests(request_id,book_id,result,payload_identity) VALUES(p_request,bid,r,jsonb_build_object('sessionHash',s.identity_hash));
  UPDATE public.publish_sessions SET result=r WHERE request_id=p_request;
  RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.commit_novel_session(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_novel_session(uuid,uuid) TO service_role;
-- Bind legacy multipart requests to their exact payload too; preserve the original API.
ALTER FUNCTION public.publish_novel(jsonb,text,text,text) RENAME TO publish_novel_legacy;
REVOKE ALL ON FUNCTION public.publish_novel_legacy(jsonb,text,text,text) FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE public.publisher_cover_objects (
  path text PRIMARY KEY,
  request_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','retained','deleting','deleted')),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.publisher_cover_objects ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.publisher_cover_objects FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.publisher_cover_objects TO service_role;
CREATE OR REPLACE FUNCTION public.publish_novel(p_command jsonb,p_slug text,p_cover text DEFAULT NULL,p_cover_path text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r jsonb; identity jsonb; previous jsonb; rid uuid; old_path text;
BEGIN
 IF coalesce(auth.jwt()->>'role','') <> 'service_role' THEN RAISE EXCEPTION 'service role required' USING ERRCODE='42501'; END IF;
 rid := (p_command->>'requestId')::uuid;
 PERFORM pg_advisory_xact_lock(hashtextextended(rid::text,7));
 identity := jsonb_build_object('command',p_command,'slug',p_slug);
 SELECT result,payload_identity INTO r,previous FROM public.publish_requests WHERE request_id=rid;
 IF FOUND THEN
   IF previous IS DISTINCT FROM identity THEN RAISE EXCEPTION 'request payload mismatch' USING ERRCODE='22023'; END IF;
   RETURN r;
 END IF;
 IF p_command->>'mode'='update' AND (p_command->>'expectedRevision' IS NULL OR (p_command->>'expectedRevision')::bigint < 1) THEN
   RAISE EXCEPTION 'expected revision required' USING ERRCODE='22023';
 END IF;
 IF p_cover_path IS NOT NULL THEN
   IF NOT EXISTS(SELECT 1 FROM public.publisher_cover_objects WHERE path=p_cover_path AND request_id=rid AND state='pending' FOR UPDATE) THEN
     RAISE EXCEPTION 'cover reservation missing' USING ERRCODE='22023';
   END IF;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_command->>'bookId',0));
 SELECT cover_path INTO old_path FROM public.published_books WHERE id=p_command->>'bookId';
 r := public.publish_novel_legacy(p_command,p_slug,p_cover,p_cover_path);
 IF r->>'status'='conflict' THEN
   INSERT INTO public.publish_requests(request_id,book_id,result,payload_identity) VALUES(rid,p_command->>'bookId',r,identity);
 ELSE
   UPDATE public.publish_requests SET payload_identity=identity WHERE request_id=rid;
   IF p_cover_path IS NOT NULL THEN
     UPDATE public.publisher_cover_objects SET state='retained' WHERE path=p_cover_path;
     IF old_path IS NOT NULL AND old_path <> p_cover_path THEN
       INSERT INTO public.publisher_cover_objects(path,request_id,created_at) VALUES(old_path,rid,now()-interval '2 hours') ON CONFLICT(path) DO UPDATE SET state='pending',request_id=rid,created_at=EXCLUDED.created_at;
     END IF;
   END IF;
 END IF;
 RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.publish_novel(jsonb,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.publish_novel(jsonb,text,text,text) TO service_role;

-- Lock against late RPC commits and permanently retire a path before deleting it.
CREATE OR REPLACE FUNCTION public.retire_publisher_cover(p_path text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE obj public.publisher_cover_objects%ROWTYPE;
BEGIN
 IF coalesce(auth.jwt()->>'role','') <> 'service_role' THEN RAISE EXCEPTION 'service role required' USING ERRCODE='42501'; END IF;
 SELECT * INTO obj FROM public.publisher_cover_objects WHERE path=p_path;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(obj.request_id::text,7));
 SELECT * INTO obj FROM public.publisher_cover_objects WHERE path=p_path FOR UPDATE;
 IF EXISTS(SELECT 1 FROM public.published_books WHERE cover_path=p_path) THEN RETURN false; END IF;
 UPDATE public.publisher_cover_objects SET state='deleting' WHERE path=p_path;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.retire_publisher_cover(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.retire_publisher_cover(text) TO service_role;
