BEGIN;
SELECT plan(10);
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims','{"role":"service_role"}',true);

INSERT INTO public.published_books(id,slug,title,author,status,revision)
VALUES('delete-chapter-book','delete-chapter-book','Delete chapter','Test','ongoing',4);
INSERT INTO public.published_chapters(book_id,chapter_number,chapter_id,title,content) VALUES
('delete-chapter-book',1,'delete-chapter-id-1','First','["first p1", "first p2"]'),
('delete-chapter-book',2,'delete-chapter-id-2','Middle','["middle p1", "middle p2"]'),
('delete-chapter-book',3,'delete-chapter-id-3','Last','["last p1", "last p2", "last p3"]');

SELECT is(public.delete_published_chapter('71000000-0000-4000-8000-000000000021','delete-chapter-book',2,4)->>'status','deleted','middle chapter is deleted');
SELECT is((SELECT count(*) FROM public.published_chapters WHERE book_id='delete-chapter-book'),2::bigint,'only one chapter is removed');
SELECT is((SELECT title FROM public.published_chapters WHERE book_id='delete-chapter-book' AND chapter_number=1),'First','first neighbor title is unchanged');
SELECT is((SELECT content FROM public.published_chapters WHERE book_id='delete-chapter-book' AND chapter_number=1),'["first p1", "first p2"]'::jsonb,'first neighbor paragraphs are unchanged');
SELECT is((SELECT chapter_id FROM public.published_chapters WHERE book_id='delete-chapter-book' AND chapter_number=2),'delete-chapter-id-3','last neighbor keeps identity and shifts into deleted slot');
SELECT is((SELECT content FROM public.published_chapters WHERE book_id='delete-chapter-book' AND chapter_number=2),'["last p1", "last p2", "last p3"]'::jsonb,'shifted neighbor paragraphs are unchanged');
SELECT is((SELECT revision FROM public.published_books WHERE id='delete-chapter-book'),5::bigint,'book revision increments once');
SELECT is(public.delete_published_chapter('71000000-0000-4000-8000-000000000021','delete-chapter-book',2,4)->>'status','deleted','same request is idempotent');
SELECT is((SELECT count(*) FROM public.published_chapters WHERE book_id='delete-chapter-book'),2::bigint,'repeated request removes nothing else');
SELECT is(public.delete_published_chapter('71000000-0000-4000-8000-000000000022','delete-chapter-book',2,4)->>'status','conflict','stale repeated click conflicts safely');

SELECT * FROM finish();
ROLLBACK;
