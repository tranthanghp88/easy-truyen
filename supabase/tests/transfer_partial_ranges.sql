BEGIN;
SELECT plan(17);
INSERT INTO auth.users(id) VALUES('71000000-0000-4000-8000-000000000001');
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims','{"role":"service_role"}',true);

CREATE TEMP TABLE partial_headers(name text PRIMARY KEY, header jsonb);
INSERT INTO partial_headers VALUES
('one','{"schemaVersion":"a01-a05/1","source":{"application":"a01","bookId":"partial-range-book","revision":"1","exportedAt":"2026-09-13T00:00:00Z","kind":"real"},"book":{"id":"partial-range-book","slug":"partial-range-book","title":"Partial","author":"Test","description":"","status":"ongoing","tags":[]},"chapters":[{"id":"partial-ch-1","number":1,"title":"One","checksum":"c1"}],"manifestChecksum":"m1"}'),
('fifteen','{"schemaVersion":"a01-a05/1","source":{"application":"a01","bookId":"partial-range-book","revision":"2","exportedAt":"2026-09-13T00:00:00Z","kind":"real"},"book":{"id":"partial-range-book","slug":"partial-range-book","title":"Partial","author":"Test","description":"","status":"ongoing","tags":[]},"chapters":[{"id":"partial-ch-15","number":15,"title":"Fifteen","checksum":"c15"}],"manifestChecksum":"m15"}'),
('two-thousand-one','{"schemaVersion":"a01-a05/1","source":{"application":"a01","bookId":"partial-range-book","revision":"3","exportedAt":"2026-09-13T00:00:00Z","kind":"real"},"book":{"id":"partial-range-book","slug":"partial-range-book","title":"Partial","author":"Test","description":"","status":"ongoing","tags":[]},"chapters":[{"id":"partial-ch-2001","number":2001,"title":"Two thousand one","checksum":"c2001"}],"manifestChecksum":"m2001"}');

SELECT throws_ok($$SELECT public.stage_novel('begin','71000000-0000-4000-8000-000000000009','71000000-0000-4000-8000-000000000001',(SELECT header FROM partial_headers WHERE name='two-thousand-one'),0,'new-at-2001')$$,'22023','new novel must start at chapter 1','new novel cannot start at 2001');
SELECT public.stage_novel('begin','71000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000001',(SELECT header FROM partial_headers WHERE name='one'),0,'create');
SELECT public.stage_novel('chapter','71000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000001',p_chapter:='{"id":"partial-ch-1","number":1,"title":"One","checksum":"c1","content":["original one"]}');
SELECT is(public.commit_novel_session('71000000-0000-4000-8000-000000000010','71000000-0000-4000-8000-000000000001')->>'revision','1','initial create committed');

SELECT public.stage_novel('begin','71000000-0000-4000-8000-000000000015','71000000-0000-4000-8000-000000000001',(SELECT header FROM partial_headers WHERE name='fifteen'),1,'add-15');
SELECT is(public.stage_novel('chapter','71000000-0000-4000-8000-000000000015','71000000-0000-4000-8000-000000000001',p_chapter:='{"id":"partial-ch-15","number":15,"title":"Fifteen","checksum":"c15","content":["first fifteen"]}')->'received','[15]'::jsonb,'stage reports actual chapter 15');
SELECT is(public.stage_novel('status','71000000-0000-4000-8000-000000000015','71000000-0000-4000-8000-000000000001')->'received','[15]'::jsonb,'interrupted session resumes with actual number');
SELECT is(public.commit_novel_session('71000000-0000-4000-8000-000000000015','71000000-0000-4000-8000-000000000001')->>'revision','2','chapter 15 addition increments once');
SELECT is((SELECT content->>0 FROM public.published_chapters WHERE book_id='partial-range-book' AND chapter_number=1),'original one','adding chapter 15 preserves chapter 1');

SELECT public.stage_novel('begin','71000000-0000-4000-8000-000000000016','71000000-0000-4000-8000-000000000001',(SELECT header FROM partial_headers WHERE name='fifteen'),2,'update-15');
SELECT public.stage_novel('chapter','71000000-0000-4000-8000-000000000016','71000000-0000-4000-8000-000000000001',p_chapter:='{"id":"partial-ch-15","number":15,"title":"Fifteen","checksum":"c15","content":["updated fifteen"]}');
SELECT is(public.commit_novel_session('71000000-0000-4000-8000-000000000016','71000000-0000-4000-8000-000000000001')->>'revision','3','single chapter update committed');
SELECT is((SELECT content->>0 FROM public.published_chapters WHERE book_id='partial-range-book' AND chapter_number=15),'updated fifteen','chapter 15 content updated');
SELECT is((SELECT content->>0 FROM public.published_chapters WHERE book_id='partial-range-book' AND chapter_number=1),'original one','chapter 15 update preserves omitted chapter 1');

SELECT public.stage_novel('begin','71000000-0000-4000-8000-000000002001','71000000-0000-4000-8000-000000000001',(SELECT header FROM partial_headers WHERE name='two-thousand-one'),3,'add-2001');
SELECT is(public.stage_novel('chapter','71000000-0000-4000-8000-000000002001','71000000-0000-4000-8000-000000000001',p_chapter:='{"id":"partial-ch-2001","number":2001,"title":"Two thousand one","checksum":"c2001","content":["chapter 2001"]}')->'received','[2001]'::jsonb,'stage accepts chapter 2001 without 1-2000');
SELECT throws_ok($$SELECT public.stage_novel('chapter','71000000-0000-4000-8000-000000002001','71000000-0000-4000-8000-000000000001',p_chapter:='{"id":"wrong-id","number":2001,"title":"Two thousand one","checksum":"c2001","content":["chapter 2001"]}')$$,'22023','chapter manifest mismatch','manifest identity cannot change');
SELECT is(public.commit_novel_session('71000000-0000-4000-8000-000000002001','71000000-0000-4000-8000-000000000001')->>'revision','4','chapter 2001 committed');
SELECT is(public.commit_novel_session('71000000-0000-4000-8000-000000002001','71000000-0000-4000-8000-000000000001')->>'revision','4','same request retry is idempotent');
SELECT is((SELECT count(*) FROM public.published_chapters WHERE book_id='partial-range-book'),3::bigint,'partial updates preserve all three chapters');
SELECT is((SELECT chapter_id FROM public.published_chapters WHERE book_id='partial-range-book' AND chapter_number=2001),'partial-ch-2001','chapter 2001 source ID preserved');

-- A later request cannot replace an existing source ID at the same number.
UPDATE partial_headers SET header=jsonb_set(header,'{chapters,0,id}','"replacement-id"') WHERE name='two-thousand-one';
SELECT public.stage_novel('begin','71000000-0000-4000-8000-000000002002','71000000-0000-4000-8000-000000000001',(SELECT header FROM partial_headers WHERE name='two-thousand-one'),4,'replace-id');
SELECT public.stage_novel('chapter','71000000-0000-4000-8000-000000002002','71000000-0000-4000-8000-000000000001',p_chapter:='{"id":"replacement-id","number":2001,"title":"Two thousand one","checksum":"c2001","content":["changed"]}');
SELECT throws_ok($$SELECT public.commit_novel_session('71000000-0000-4000-8000-000000002002','71000000-0000-4000-8000-000000000001')$$,'22023','source chapter identity changed','existing chapter ID cannot change');
SELECT is((SELECT revision FROM public.published_books WHERE id='partial-range-book'),4::bigint,'rejected identity change leaves revision intact');

SELECT * FROM finish();
ROLLBACK;
