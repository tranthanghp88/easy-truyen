BEGIN;
SELECT plan(9);
SELECT has_table('public','published_books','published books table exists');
SELECT has_table('public','published_chapters','published chapters table exists');
SELECT has_table('public','publish_requests','publish request ledger exists');
SELECT ok((SELECT public FROM storage.buckets WHERE id='novel-covers'),'novel covers are publicly readable');
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims','{"role":"service_role"}',true);
CREATE TEMP TABLE publish_result AS SELECT public.publish_novel(
  '{"requestId":"10000000-0000-4000-8000-000000000001","mode":"create","bookId":"20000000-0000-4000-8000-000000000001","book":{"title":"Hosted Test","author":"Admin","description":"","status":"ongoing","tags":["Test"],"color":"coral"},"chapters":[{"number":1,"title":"Chương 1","content":["Nội dung"]}]}'::jsonb,
  'hosted-test',NULL,NULL) AS value;
SELECT is((SELECT value->>'status' FROM publish_result),'applied','create is applied');
SELECT is((SELECT count(*) FROM public.published_chapters WHERE book_id='20000000-0000-4000-8000-000000000001'),1::bigint,'chapter is durable');
SELECT is((public.publish_novel(
  '{"requestId":"10000000-0000-4000-8000-000000000001","mode":"create","bookId":"20000000-0000-4000-8000-000000000001","book":{"title":"Hosted Test","author":"Admin","description":"","status":"ongoing","tags":["Test"],"color":"coral"},"chapters":[{"number":1,"title":"Chương 1","content":["Nội dung"]}]}'::jsonb,'hosted-test',NULL,NULL)->>'revision')::bigint,1::bigint,'duplicate request is idempotent');
SELECT is(public.publish_novel(
  '{"requestId":"10000000-0000-4000-8000-000000000002","mode":"update","bookId":"20000000-0000-4000-8000-000000000001","expectedRevision":0,"existingBookSlug":"hosted-test","book":{"title":"Hosted Test","author":"Admin","description":"","status":"ongoing","tags":["Test"],"color":"coral"},"chapters":[]}'::jsonb,'hosted-test',NULL,NULL)->>'status','conflict','stale revision returns conflict');
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SELECT throws_ok($$SELECT public.publish_novel('{}'::jsonb,'x',NULL,NULL)$$,'42501','service role required','non-service caller is rejected');
SELECT * FROM finish();
ROLLBACK;