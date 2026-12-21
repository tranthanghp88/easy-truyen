-- Delete one chapter atomically. Later chapter numbers are compacted so the
-- existing dense chapter navigation contract remains valid.
CREATE OR REPLACE FUNCTION public.delete_published_chapter(
  p_request uuid,
  p_book_id text,
  p_chapter_number integer,
  p_expected_revision bigint
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  b public.published_books%ROWTYPE;
  prior public.publish_requests%ROWTYPE;
  identity jsonb;
  r jsonb;
  chapter_row record;
BEGIN
  IF coalesce(auth.jwt()->>'role','') <> 'service_role' THEN RAISE EXCEPTION 'service role required' USING ERRCODE='42501'; END IF;
  IF p_book_id IS NULL OR btrim(p_book_id)='' OR p_chapter_number < 1 OR p_expected_revision < 1 THEN RAISE EXCEPTION 'invalid delete chapter request' USING ERRCODE='22023'; END IF;
  identity := jsonb_build_object('operation','delete-chapter','bookId',p_book_id,'chapterNumber',p_chapter_number,'expectedRevision',p_expected_revision);
  PERFORM pg_advisory_xact_lock(hashtextextended(p_book_id,0));
  SELECT * INTO prior FROM public.publish_requests WHERE request_id=p_request;
  IF FOUND THEN
    IF prior.payload_identity IS DISTINCT FROM identity THEN RAISE EXCEPTION 'request payload mismatch' USING ERRCODE='22023'; END IF;
    RETURN prior.result;
  END IF;
  SELECT * INTO b FROM public.published_books WHERE id=p_book_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'book not found' USING ERRCODE='P0002'; END IF;
  IF b.revision <> p_expected_revision THEN
    r := jsonb_build_object('requestId',p_request,'bookId',p_book_id,'chapterNumber',p_chapter_number,'revision',b.revision,'status','conflict');
    INSERT INTO public.publish_requests(request_id,book_id,result,payload_identity) VALUES(p_request,p_book_id,r,identity);
    RETURN r;
  END IF;
  DELETE FROM public.published_chapters WHERE book_id=p_book_id AND chapter_number=p_chapter_number;
  IF NOT FOUND THEN
    r := jsonb_build_object('requestId',p_request,'bookId',p_book_id,'chapterNumber',p_chapter_number,'revision',b.revision,'status','already_deleted');
    INSERT INTO public.publish_requests(request_id,book_id,result,payload_identity) VALUES(p_request,p_book_id,r,identity);
    RETURN r;
  END IF;
  FOR chapter_row IN
    SELECT chapter_number FROM public.published_chapters
    WHERE book_id=p_book_id AND chapter_number>p_chapter_number
    ORDER BY chapter_number
  LOOP
    UPDATE public.published_chapters
    SET chapter_number=chapter_row.chapter_number-1
    WHERE book_id=p_book_id AND chapter_number=chapter_row.chapter_number;
  END LOOP;
  UPDATE public.published_books SET revision=revision+1,updated_at=now() WHERE id=p_book_id RETURNING revision INTO b.revision;
  r := jsonb_build_object('requestId',p_request,'bookId',p_book_id,'chapterNumber',p_chapter_number,'revision',b.revision,'status','deleted');
  INSERT INTO public.publish_requests(request_id,book_id,result,payload_identity) VALUES(p_request,p_book_id,r,identity);
  RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.delete_published_chapter(uuid,text,integer,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.delete_published_chapter(uuid,text,integer,bigint) TO service_role;
