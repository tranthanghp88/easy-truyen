-- Delete one published novel atomically with revision and idempotency guards.
CREATE OR REPLACE FUNCTION public.delete_published_novel(p_request uuid, p_book_id text, p_expected_revision bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  b public.published_books%ROWTYPE;
  prior public.publish_requests%ROWTYPE;
  identity jsonb;
  r jsonb;
BEGIN
  IF coalesce(auth.jwt()->>'role','') <> 'service_role' THEN RAISE EXCEPTION 'service role required' USING ERRCODE='42501'; END IF;
  IF p_book_id IS NULL OR btrim(p_book_id)='' OR p_expected_revision < 1 THEN RAISE EXCEPTION 'invalid delete request' USING ERRCODE='22023'; END IF;
  identity := jsonb_build_object('operation','delete','bookId',p_book_id,'expectedRevision',p_expected_revision);
  PERFORM pg_advisory_xact_lock(hashtextextended(p_book_id,0));
  SELECT * INTO prior FROM public.publish_requests WHERE request_id=p_request;
  IF FOUND THEN
    IF prior.payload_identity IS DISTINCT FROM identity THEN RAISE EXCEPTION 'request payload mismatch' USING ERRCODE='22023'; END IF;
    RETURN prior.result;
  END IF;
  SELECT * INTO b FROM public.published_books WHERE id=p_book_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'book not found' USING ERRCODE='P0002'; END IF;
  IF b.revision <> p_expected_revision THEN
    r := jsonb_build_object('requestId',p_request,'bookId',p_book_id,'slug',b.slug,'revision',b.revision,'status','conflict');
    INSERT INTO public.publish_requests(request_id,book_id,result,payload_identity) VALUES(p_request,p_book_id,r,identity);
    RETURN r;
  END IF;
  r := jsonb_build_object('requestId',p_request,'bookId',p_book_id,'slug',b.slug,'revision',b.revision,'status','deleted','coverPath',b.cover_path);
  DELETE FROM public.published_books WHERE id=p_book_id;
  INSERT INTO public.publish_requests(request_id,book_id,result,payload_identity) VALUES(p_request,p_book_id,r,identity);
  RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.delete_published_novel(uuid,text,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.delete_published_novel(uuid,text,bigint) TO service_role;
