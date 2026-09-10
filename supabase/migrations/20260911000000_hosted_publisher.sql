CREATE TABLE public.published_books (
  id text PRIMARY KEY,
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]+$'),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 300),
  author text NOT NULL CHECK (char_length(author) BETWEEN 1 AND 300),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
  cover text NOT NULL DEFAULT 'typographic',
  cover_path text,
  status text NOT NULL CHECK (status IN ('ongoing','completed')),
  tags jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(tags) = 'array'),
  color text NOT NULL DEFAULT 'coral',
  has_audio boolean NOT NULL DEFAULT false,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.published_chapters (
  book_id text NOT NULL REFERENCES public.published_books(id) ON DELETE CASCADE,
  chapter_number integer NOT NULL CHECK (chapter_number >= 1),
  chapter_id uuid NOT NULL DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 300),
  content jsonb NOT NULL CHECK (jsonb_typeof(content) = 'array' AND jsonb_array_length(content) > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (book_id, chapter_number),
  UNIQUE (chapter_id)
);

CREATE TABLE public.publish_requests (
  request_id uuid PRIMARY KEY,
  book_id text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.published_books ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.published_chapters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.publish_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.published_books, public.published_chapters, public.publish_requests FROM PUBLIC, anon, authenticated;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('novel-covers', 'novel-covers', true, 5242880, ARRAY['image/jpeg','image/png','image/webp'])
ON CONFLICT (id) DO UPDATE SET public = true, file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

CREATE OR REPLACE FUNCTION public.publish_novel(p_command jsonb, p_slug text, p_cover text DEFAULT NULL, p_cover_path text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_request_id uuid;
  v_book_id text;
  v_mode text;
  v_existing public.published_books%ROWTYPE;
  v_revision bigint;
  v_result jsonb;
  v_chapter jsonb;
BEGIN
  IF coalesce(auth.jwt()->>'role','') <> 'service_role' THEN RAISE EXCEPTION 'service role required' USING ERRCODE='42501'; END IF;
  v_request_id := (p_command->>'requestId')::uuid;
  v_book_id := p_command->>'bookId';
  v_mode := p_command->>'mode';
  PERFORM pg_advisory_xact_lock(hashtextextended(v_book_id, 0));

  SELECT result INTO v_result FROM public.publish_requests WHERE request_id = v_request_id;
  IF FOUND THEN RETURN v_result; END IF;
  SELECT * INTO v_existing FROM public.published_books WHERE id = v_book_id FOR UPDATE;

  IF v_mode = 'create' THEN
    IF FOUND THEN RAISE EXCEPTION 'book already exists' USING ERRCODE='23505'; END IF;
    v_revision := 1;
  ELSIF v_mode = 'update' THEN
    IF NOT FOUND THEN RAISE EXCEPTION 'book not found' USING ERRCODE='P0002'; END IF;
    IF (p_command->>'expectedRevision')::bigint <> v_existing.revision THEN
      v_result := jsonb_build_object('publishId',v_request_id,'bookId',v_book_id,'slug',v_existing.slug,'revision',v_existing.revision,'status','conflict');
      RETURN v_result;
    END IF;
    v_revision := v_existing.revision + 1;
    p_slug := v_existing.slug;
  ELSE RAISE EXCEPTION 'invalid publish mode' USING ERRCODE='22023'; END IF;

  INSERT INTO public.published_books(id,slug,title,author,description,cover,cover_path,status,tags,color,revision,updated_at)
  VALUES (v_book_id,p_slug,p_command#>>'{book,title}',p_command#>>'{book,author}',coalesce(p_command#>>'{book,description}',''),
    coalesce(p_cover,v_existing.cover,'typographic'),coalesce(p_cover_path,v_existing.cover_path),p_command#>>'{book,status}',
    p_command#>'{book,tags}',coalesce(p_command#>>'{book,color}',v_existing.color,'coral'),v_revision,now())
  ON CONFLICT(id) DO UPDATE SET title=EXCLUDED.title,author=EXCLUDED.author,description=EXCLUDED.description,
    cover=EXCLUDED.cover,cover_path=EXCLUDED.cover_path,status=EXCLUDED.status,tags=EXCLUDED.tags,color=EXCLUDED.color,
    revision=EXCLUDED.revision,updated_at=now();

  FOR v_chapter IN SELECT value FROM jsonb_array_elements(p_command->'chapters') LOOP
    INSERT INTO public.published_chapters(book_id,chapter_number,title,content,updated_at)
    VALUES(v_book_id,(v_chapter->>'number')::integer,v_chapter->>'title',v_chapter->'content',now())
    ON CONFLICT(book_id,chapter_number) DO UPDATE SET title=EXCLUDED.title,content=EXCLUDED.content,updated_at=now();
  END LOOP;

  v_result := jsonb_build_object('publishId',v_request_id,'bookId',v_book_id,'slug',p_slug,'revision',v_revision,'status','applied');
  INSERT INTO public.publish_requests(request_id,book_id,result) VALUES(v_request_id,v_book_id,v_result);
  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.publish_novel(jsonb,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.publish_novel(jsonb,text,text,text) TO service_role;