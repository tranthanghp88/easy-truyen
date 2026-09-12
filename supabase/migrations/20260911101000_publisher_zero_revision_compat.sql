-- Preserve the existing non-negative revision contract: stale zero returns conflict.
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
 IF p_command->>'mode'='update' AND (p_command->>'expectedRevision' IS NULL OR (p_command->>'expectedRevision')::bigint < 0) THEN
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
