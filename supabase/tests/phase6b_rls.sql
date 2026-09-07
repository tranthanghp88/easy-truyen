-- Phase 6B.1 database acceptance tests. Run with: supabase test db
-- Fixtures use the real Supabase auth.users table; the transaction is rolled back.
BEGIN;
SELECT * FROM no_plan();

INSERT INTO auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
) VALUES
  ('00000000-0000-0000-0000-00000000006a', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'phase6b-a@example.invalid', '', pg_catalog.now(),
   '{"provider":"email","providers":["email"]}', '{"display_name":"User A"}', pg_catalog.now(), pg_catalog.now()),
  ('00000000-0000-0000-0000-00000000006b', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'phase6b-b@example.invalid', '', pg_catalog.now(),
   '{"provider":"email","providers":["email"]}', '{"display_name":"User B"}', pg_catalog.now(), pg_catalog.now());

SELECT ok((SELECT display_name = 'User A' FROM public.profiles WHERE id = '00000000-0000-0000-0000-00000000006a'),
  'Real auth.users insert fires the profile trigger for User A');
SELECT ok((SELECT display_name = 'User B' FROM public.profiles WHERE id = '00000000-0000-0000-0000-00000000006b'),
  'Real auth.users insert fires the profile trigger for User B');

INSERT INTO public.reading_progress
  (user_id, book_id, chapter_id, chapter_number, progress_percent, client_mutated_at, last_mutation_id, client_device_id)
VALUES ('00000000-0000-0000-0000-00000000006a', 'book-a', 'chapter-1', 1, 10, pg_catalog.now(),
        '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001');
INSERT INTO public.speech_progress
  (user_id, book_id, chapter_id, chapter_number, paragraph_index, paragraph_count, client_mutated_at, last_mutation_id)
VALUES ('00000000-0000-0000-0000-00000000006a', 'book-a', 'chapter-1', 1, 0, 10, pg_catalog.now(),
        '10000000-0000-0000-0000-000000000002');
INSERT INTO public.chapter_states (user_id, book_id, chapter_id, chapter_number, status, last_mutation_id)
VALUES ('00000000-0000-0000-0000-00000000006a', 'book-a', 'chapter-1', 1, 'reading',
        '10000000-0000-0000-0000-000000000003');
INSERT INTO public.bookmarks
  (id, user_id, book_id, chapter_id, chapter_number, paragraph_index, note, created_at, last_mutation_id)
VALUES ('30000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000006a',
        'book-a', 'chapter-1', 1, 0, 'A note', pg_catalog.now(), '10000000-0000-0000-0000-000000000004');
INSERT INTO public.reading_history
  (user_id, book_id, book_title, book_cover, book_author, chapter_id, chapter_number, progress_percent, visited_at, last_mutation_id)
VALUES ('00000000-0000-0000-0000-00000000006a', 'book-a', 'Book A', '', 'Author', 'chapter-1', 1, 10,
        pg_catalog.now(), '10000000-0000-0000-0000-000000000005');
INSERT INTO public.user_settings (user_id, setting_key, setting_value, last_mutation_id)
VALUES ('00000000-0000-0000-0000-00000000006a', 'theme', '"light"',
        '10000000-0000-0000-0000-000000000006');

-- Static schema and hardening of all six RPCs.
SELECT has_table('public', table_name, format('%s exists', table_name))
FROM unnest(ARRAY['profiles','reading_progress','speech_progress','chapter_states','bookmarks','reading_history','user_settings']) AS table_name;
SELECT col_is_pk('public', 'bookmarks', ARRAY['user_id', 'id'], 'Bookmarks are namespaced by (user_id, id)');

CREATE TEMP TABLE phase6b_rpc(signature regprocedure) ON COMMIT DROP;
INSERT INTO phase6b_rpc VALUES
  ('public.sync_reading_progress(text,text,integer,double precision,integer,double precision,text,timestamp with time zone,uuid,bigint,boolean,uuid)'),
  ('public.sync_speech_progress(text,text,integer,integer,integer,double precision,boolean,timestamp with time zone,bigint,text,boolean,uuid)'),
  ('public.sync_chapter_states(text,text,integer,text,uuid)'),
  ('public.sync_bookmarks(uuid,text,text,integer,integer,text,timestamp with time zone,boolean,uuid)'),
  ('public.sync_reading_history(text,text,text,text,text,integer,double precision,timestamp with time zone,uuid)'),
  ('public.sync_user_settings(text,jsonb,timestamp with time zone,bigint,uuid)');

SELECT ok(p.prosecdef, p.oid::regprocedure || ' is SECURITY DEFINER')
FROM phase6b_rpc r JOIN pg_catalog.pg_proc p ON p.oid = r.signature;
SELECT ok(p.proconfig IS NOT NULL AND 'search_path=""' = ANY(p.proconfig)
          AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres',
          p.oid::regprocedure || ' has empty search_path and trusted postgres owner')
FROM phase6b_rpc r JOIN pg_catalog.pg_proc p ON p.oid = r.signature;
SELECT ok(NOT pg_catalog.has_function_privilege('anon', signature, 'EXECUTE')
          AND NOT EXISTS (
            SELECT 1
            FROM pg_catalog.pg_proc p
            CROSS JOIN LATERAL pg_catalog.aclexplode(
              coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))
            ) acl
            WHERE p.oid = signature AND acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
          ),
          signature::text || ' denies anon and PUBLIC execution')
FROM phase6b_rpc;

-- Check cutoff function security mode (SECURITY INVOKER)
SELECT ok(NOT p.prosecdef, 'get_sync_snapshot_cutoff is SECURITY INVOKER')
FROM pg_catalog.pg_proc p WHERE p.oid = 'public.get_sync_snapshot_cutoff()'::regprocedure;

-- Keyset indexes verification
SELECT has_index('public', tbl, idx, format('Keyset index %s exists on %s', idx, tbl))
FROM (VALUES
  ('reading_progress', 'idx_reading_progress_keyset'),
  ('speech_progress', 'idx_speech_progress_keyset'),
  ('chapter_states', 'idx_chapter_states_keyset'),
  ('bookmarks', 'idx_bookmarks_keyset'),
  ('user_settings', 'idx_user_settings_keyset')
) AS indexes(tbl, idx);

-- Anonymous users cannot read any private table or call cutoff.
SET LOCAL ROLE anon;
SELECT throws_like('SELECT public.get_sync_snapshot_cutoff()', '%permission denied%',
                   'Anonymous execution of get_sync_snapshot_cutoff is denied');
SELECT throws_like(format('SELECT * FROM public.%I LIMIT 1', table_name), '%permission denied%',
                   format('Anonymous SELECT is denied on %s', table_name))
FROM unnest(ARRAY['profiles','reading_progress','speech_progress','chapter_states','bookmarks','reading_history','user_settings']) AS table_name;
RESET ROLE;

-- User B cannot see any User A row in all seven RLS tables.
SET LOCAL ROLE authenticated;
SELECT pg_catalog.set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000006b","role":"authenticated"}', true);
SELECT ok(public.get_sync_snapshot_cutoff() IS NOT NULL, 'Authenticated user can call get_sync_snapshot_cutoff');
SELECT is_empty(format('SELECT 1 FROM public.%I WHERE %I = %L', table_name, owner_column,
                       '00000000-0000-0000-0000-00000000006a'),
                format('RLS isolates User A rows in %s', table_name))
FROM (VALUES
  ('profiles','id'), ('reading_progress','user_id'), ('speech_progress','user_id'),
  ('chapter_states','user_id'), ('bookmarks','user_id'), ('reading_history','user_id'), ('user_settings','user_id')
) AS private_table(table_name, owner_column);

-- Direct writes are denied on every private sync table.
WITH insert_case(table_name, statement) AS (VALUES
  ('reading_progress', $$INSERT INTO public.reading_progress(user_id,book_id,chapter_id,chapter_number,progress_percent,client_mutated_at,last_mutation_id,client_device_id) VALUES('00000000-0000-0000-0000-00000000006b','x','x',1,0,now(),'40000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000001')$$),
  ('speech_progress', $$INSERT INTO public.speech_progress(user_id,book_id,chapter_id,chapter_number,paragraph_index,paragraph_count,client_mutated_at,last_mutation_id) VALUES('00000000-0000-0000-0000-00000000006b','x','x',1,0,1,now(),'40000000-0000-0000-0000-000000000002')$$),
  ('chapter_states', $$INSERT INTO public.chapter_states(user_id,book_id,chapter_id,chapter_number,status,last_mutation_id) VALUES('00000000-0000-0000-0000-00000000006b','x','x',1,'reading','40000000-0000-0000-0000-000000000003')$$),
  ('bookmarks', $$INSERT INTO public.bookmarks(id,user_id,book_id,chapter_id,chapter_number,paragraph_index,created_at,last_mutation_id) VALUES('50000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-00000000006b','x','x',1,0,now(),'40000000-0000-0000-0000-000000000004')$$),
  ('reading_history', $$INSERT INTO public.reading_history(user_id,book_id,book_title,book_cover,book_author,chapter_id,chapter_number,progress_percent,visited_at,last_mutation_id) VALUES('00000000-0000-0000-0000-00000000006b','x','x','','x','x',1,0,now(),'40000000-0000-0000-0000-000000000005')$$),
  ('user_settings', $$INSERT INTO public.user_settings(user_id,setting_key,setting_value,last_mutation_id) VALUES('00000000-0000-0000-0000-00000000006b','theme','"dark"','40000000-0000-0000-0000-000000000006')$$)
)
SELECT throws_like(statement, '%permission denied%', format('Direct INSERT is denied on %s', table_name)) FROM insert_case;
SELECT throws_like(format('UPDATE public.%I SET user_id=user_id', table_name), '%permission denied%',
                   format('Direct UPDATE is denied on %s', table_name))
FROM unnest(ARRAY['reading_progress','speech_progress','chapter_states','bookmarks','reading_history','user_settings']) AS table_name;
SELECT throws_like(format('DELETE FROM public.%I', table_name), '%permission denied%',
                   format('Direct DELETE is denied on %s', table_name))
FROM unnest(ARRAY['reading_progress','speech_progress','chapter_states','bookmarks','reading_history','user_settings']) AS table_name;
SELECT throws_like('UPDATE public.profiles SET created_at=pg_catalog.now()', '%permission denied%',
                   'Profile system columns cannot be updated directly');

-- Empty auth.uid() is rejected by all six RPCs.
SELECT pg_catalog.set_config('request.jwt.claims', '{}', true);
WITH rpc_call(name, statement) AS (VALUES
  ('reading_progress', $$SELECT public.sync_reading_progress('x','x',1,0,0,0,'',now(),'60000000-0000-0000-0000-000000000001',0,false,'70000000-0000-0000-0000-000000000001')$$),
  ('speech_progress', $$SELECT public.sync_speech_progress('x','x',1,0,1,1,true,now(),0,'vi-VN',false,'70000000-0000-0000-0000-000000000002')$$),
  ('chapter_states', $$SELECT public.sync_chapter_states('x','x',1,'reading','70000000-0000-0000-0000-000000000003')$$),
  ('bookmarks', $$SELECT public.sync_bookmarks('60000000-0000-0000-0000-000000000004','x','x',1,0,'',now(),false,'70000000-0000-0000-0000-000000000004')$$),
  ('reading_history', $$SELECT public.sync_reading_history('x','x','','x','x',1,0,now(),'70000000-0000-0000-0000-000000000005')$$),
  ('user_settings', $$SELECT public.sync_user_settings('theme','"light"',now(),0,'70000000-0000-0000-0000-000000000006')$$)
)
SELECT throws_like(statement, '%Not authenticated%', format('%s RPC rejects an empty auth.uid()', name)) FROM rpc_call;

-- The same bookmark UUID can safely exist in two user namespaces.
SELECT pg_catalog.set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000006b","role":"authenticated"}', true);
SELECT results_eq(
  $$SELECT public.sync_bookmarks('30000000-0000-0000-0000-000000000001','book-b','chapter-1',1,0,'B note',now(),false,'80000000-0000-0000-0000-000000000001')->>'status'$$,
  ARRAY['applied'], 'User B can use the same bookmark UUID in a separate namespace');
SELECT results_eq($$SELECT note FROM public.bookmarks WHERE id='30000000-0000-0000-0000-000000000001'$$,
                  ARRAY['B note'], 'User B only receives their own bookmark');
SELECT pg_catalog.set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000006a","role":"authenticated"}', true);
SELECT results_eq($$SELECT note FROM public.bookmarks WHERE id='30000000-0000-0000-0000-000000000001'$$,
                  ARRAY['A note'], 'User A bookmark was not changed by User B');

-- Phase 6B.5 domain contract semantics on real authenticated RPCs.
SELECT results_eq(
  $$SELECT public.sync_reading_progress('contract-reading','chapter-1',1,0.8,8,0,'forward',now(),
      '91000000-0000-4000-8000-000000000001',0,false,'92000000-0000-4000-8000-000000000001')->>'status'$$,
  ARRAY['applied'], 'Reading forward progress is applied');
SELECT results_eq(
  $$SELECT public.sync_reading_progress('contract-reading','chapter-1',1,0.2,2,0,'stale',now(),
      '91000000-0000-4000-8000-000000000002',1,false,'92000000-0000-4000-8000-000000000002')->>'status'$$,
  ARRAY['unchanged'], 'Stale backward reading progress cannot regress cloud state');
SELECT results_eq(
  $$SELECT public.sync_reading_progress('contract-reading','chapter-1',1,0.2,2,0,'rewind',now(),
      '91000000-0000-4000-8000-000000000003',1,true,'92000000-0000-4000-8000-000000000003')->>'status'$$,
  ARRAY['applied'], 'Explicit rewind with matching revision is applied');
SELECT results_eq(
  $$SELECT public.sync_reading_progress('contract-reading','chapter-1',1,0.1,1,0,'stale-rewind',now(),
      '91000000-0000-4000-8000-000000000004',1,true,'92000000-0000-4000-8000-000000000004')->>'status'$$,
  ARRAY['conflict'], 'Explicit rewind with stale revision returns conflict');
SELECT results_eq(
  $$SELECT server_revision::text || ':' || progress_percent::text FROM public.reading_progress
      WHERE book_id='contract-reading'$$,
  ARRAY['2:0.2'], 'Rejected stale writes do not increase reading revision or change progress');

SELECT results_eq(
  $$SELECT public.sync_chapter_states('contract-state','chapter-1',1,'completed',
      '92000000-0000-4000-8000-000000000010')->>'status'$$,
  ARRAY['applied'], 'Chapter completed state is applied');
SELECT results_eq(
  $$SELECT public.sync_chapter_states('contract-state','chapter-1',1,'reading',
      '92000000-0000-4000-8000-000000000011')->>'status'$$,
  ARRAY['unchanged'], 'Completed chapter cannot regress to reading');
SELECT results_eq(
  $$SELECT status FROM public.chapter_states WHERE book_id='contract-state' AND chapter_id='chapter-1'$$,
  ARRAY['completed'], 'Completed chapter remains completed');

SELECT results_eq(
  $$SELECT public.sync_bookmarks('93000000-0000-4000-8000-000000000001','contract-bookmark','chapter-1',1,1,'live',now(),false,
      '94000000-0000-4000-8000-000000000001')->>'status'$$,
  ARRAY['applied'], 'Bookmark upsert is applied');
SELECT results_eq(
  $$SELECT public.sync_bookmarks('93000000-0000-4000-8000-000000000001','contract-bookmark','chapter-1',1,1,'deleted',now(),true,
      '94000000-0000-4000-8000-000000000002')->>'status'$$,
  ARRAY['applied'], 'Bookmark delete creates a tombstone');
SELECT results_eq(
  $$SELECT public.sync_bookmarks('93000000-0000-4000-8000-000000000001','contract-bookmark','chapter-1',1,1,'stale resurrection',now(),false,
      '94000000-0000-4000-8000-000000000003')->>'status'$$,
  ARRAY['unchanged'], 'Bookmark tombstone rejects a stale resurrection');
SELECT ok(
  (SELECT deleted_at IS NOT NULL AND note='deleted' FROM public.bookmarks
   WHERE id='93000000-0000-4000-8000-000000000001'),
  'Bookmark tombstone remains authoritative');

SELECT results_eq(
  $$SELECT public.sync_reading_history('contract-history','History','','Author','chapter-2',2,0.8,
      '2026-09-02T00:00:00Z','95000000-0000-4000-8000-000000000001')->>'status'$$,
  ARRAY['applied'], 'Reading history accepts a recent visit');
SELECT results_eq(
  $$SELECT public.sync_reading_history('contract-history','History','','Author','chapter-1',1,0.2,
      '2026-09-01T00:00:00Z','95000000-0000-4000-8000-000000000002')->>'status'$$,
  ARRAY['unchanged'], 'Older history mutation cannot overwrite a newer visit');
SELECT results_eq(
  $$SELECT chapter_number::text || ':' || progress_percent::text FROM public.reading_history
      WHERE book_id='contract-history'$$,
  ARRAY['2:0.8'], 'Reading history retains the newer value');

DO $$
DECLARE i integer;
BEGIN
  FOR i IN 1..201 LOOP
    PERFORM public.sync_reading_history(
      'bounded-' || i, 'Bounded ' || i, '', 'Author', 'chapter-1', 1, 0.1,
      pg_catalog.now() - pg_catalog.make_interval(secs => 210 - i),
      ('96000000-0000-4000-8000-' || pg_catalog.lpad(i::text, 12, '0'))::uuid
    );
  END LOOP;
END $$;
SELECT is(
  (SELECT count(*)::integer FROM public.reading_history),
  200, 'Reading history is bounded to the latest 200 rows per user');
SELECT results_eq(
  $$SELECT public.sync_reading_history('bounded-old','Old','','Author','chapter-1',1,0.1,
      '2020-01-01T00:00:00Z','97000000-0000-4000-8000-000000000001')->>'status'$$,
  ARRAY['applied_and_pruned'], 'An immediately pruned history mutation returns applied_and_pruned');

SELECT results_eq(
  $$SELECT public.sync_user_settings('fontSize','18',now(),NULL,
      '98000000-0000-4000-8000-000000000001')->>'status'$$,
  ARRAY['applied'], 'A supported fontSize setting is applied');
SELECT results_eq(
  $$SELECT public.sync_user_settings('width','720',now(),NULL,
      '98000000-0000-4000-8000-000000000002')->>'status'$$,
  ARRAY['applied'], 'A different supported setting key merges independently');
SELECT results_eq(
  $$SELECT public.sync_user_settings('fontSize','20',now(),0,
      '98000000-0000-4000-8000-000000000003')->>'status'$$,
  ARRAY['conflict'], 'A stale same-key setting mutation returns conflict');
SELECT throws_like(
  $$SELECT public.sync_user_settings('voiceURI','"device-only"',now(),NULL,
      '98000000-0000-4000-8000-000000000004')$$,
  '%Validation failed%', 'Unsupported device-only setting key is rejected by RPC');

RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
