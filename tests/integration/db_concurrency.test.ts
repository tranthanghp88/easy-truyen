import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg, { type Client } from 'pg';

const connectionString = process.env.DATABASE_URL ?? process.env.SUPABASE_DB_URL;
const acceptanceRequired =
  process.env.REQUIRE_DATABASE_TESTS === '1'
  || process.env.npm_lifecycle_event === 'test:concurrency:required';
const userId = '00000000-0000-0000-0000-00000000006b';
const deviceId = '00000000-0000-0000-0000-00000000d06b';

type Domain = {
  name: string;
  table: string;
  lockSql: string;
  lockArgs: unknown[];
  seedSql: string;
  seedArgs: unknown[];
  raceSql: string;
  raceArgs: unknown[];
  verifySql: string;
  verify: (row: Record<string, unknown>) => void;
};

function createClient(name: string) {
  return new pg.Client({ connectionString, application_name: `phase6b-${name}` });
}

async function authenticate(db: Client) {
  await db.query('SET ROLE authenticated');
  await db.query("SELECT pg_catalog.set_config('request.jwt.claims', $1, false)", [
    JSON.stringify({ sub: userId, role: 'authenticated' }),
  ]);
}

async function waitUntilBothCallsAreBlocked(admin: Client) {
  const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
    await admin.query('SELECT pg_catalog.pg_stat_clear_snapshot()');  
    const result = await admin.query<{ count: string }>(`
      SELECT count(*)::text AS count
      FROM pg_catalog.pg_stat_activity
      WHERE application_name IN ('phase6b-racer-1', 'phase6b-racer-2')
        AND state = 'active'
        AND wait_event_type = 'Lock'
    `);
    if (Number(result.rows[0]?.count) === 2) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const diagnostic = await admin.query(`
  SELECT
    pid,
    application_name,
    state,
    wait_event_type,
    wait_event,
    query
  FROM pg_catalog.pg_stat_activity
  WHERE application_name IN ('phase6b-racer-1', 'phase6b-racer-2')
  ORDER BY application_name
`);

throw new Error(
  'The two RPC calls did not overlap on the locked row within 5 seconds\n'
  + JSON.stringify(diagnostic.rows, null, 2)
);
}

async function raceSameMutation(admin: Client, first: Client, second: Client, domain: Domain) {
  await first.query(domain.seedSql, domain.seedArgs);

  // A third connection temporarily locks the seeded row. Both RPC calls must reach
  // the same lock before it is released, which makes the overlap deterministic.
  await admin.query('BEGIN');
  await admin.query(domain.lockSql, domain.lockArgs);
  const query1 = first.query(domain.raceSql, domain.raceArgs);
  const query2 = second.query(domain.raceSql, domain.raceArgs);
  try {
    await waitUntilBothCallsAreBlocked(admin);
  } finally {
    await admin.query('COMMIT');
  }

  const [result1, result2] = await Promise.all([query1, query2]);
  const statuses = [result1.rows[0].result.status, result2.rows[0].result.status].sort();
  assert.deepEqual(statuses, ['applied', 'duplicate'], `${domain.name}: expected applied + duplicate`);

  const verified = await admin.query(domain.verifySql, [userId]);
  assert.equal(verified.rowCount, 1, `${domain.name}: exactly one logical row must remain`);
  domain.verify(verified.rows[0]);
}

test('all sync RPCs are idempotent under real concurrent connections', async (t) => {
  if (!connectionString) {
    if (acceptanceRequired) {
      assert.fail('DATABASE_URL or SUPABASE_DB_URL is required for Phase 6B acceptance');
    }
    t.skip('DATABASE_URL or SUPABASE_DB_URL is not configured');
    return;
  }

  const admin = createClient('admin');
  const first = createClient('racer-1');
  const second = createClient('racer-2');
  await Promise.all([admin.connect(), first.connect(), second.connect()]);

  try {
    await admin.query(
      `INSERT INTO auth.users
         (id, instance_id, aud, role, email, encrypted_password, raw_app_meta_data,
          raw_user_meta_data, created_at, updated_at)
       VALUES ($1, '00000000-0000-0000-0000-000000000000', 'authenticated',
          'authenticated', 'phase6b-concurrency@example.invalid', '', '{"provider":"email","providers":["email"]}',
          '{"display_name":"Phase 6B concurrency"}', pg_catalog.now(), pg_catalog.now())
       ON CONFLICT (id) DO NOTHING`,
      [userId],
    );
    await Promise.all([authenticate(first), authenticate(second)]);

    const now = new Date().toISOString();
    const domains: Domain[] = [
      {
        name: 'reading_progress', table: 'reading_progress',
        lockSql: "SELECT 1 FROM public.reading_progress WHERE user_id=$1 AND book_id='race-reading' FOR UPDATE", lockArgs: [userId],
        seedSql: "SELECT public.sync_reading_progress($1,$2,1,10,0,0,'seed',$3,$4,0,false,$5) AS result",
        seedArgs: ['race-reading', 'chapter-1', now, deviceId, '10000000-0000-0000-0000-000000000001'],
        raceSql: "SELECT public.sync_reading_progress($1,$2,1,20,1,0.5,'race',$3,$4,1,false,$5) AS result",
        raceArgs: ['race-reading', 'chapter-1', now, deviceId, '20000000-0000-0000-0000-000000000001'],
        verifySql: "SELECT server_revision, last_mutation_id::text FROM public.reading_progress WHERE user_id=$1 AND book_id='race-reading'",
        verify: (row) => { assert.equal(row.server_revision, '2'); assert.equal(row.last_mutation_id, '20000000-0000-0000-0000-000000000001'); },
      },
      {
        name: 'speech_progress', table: 'speech_progress',
        lockSql: "SELECT 1 FROM public.speech_progress WHERE user_id=$1 AND book_id='race-speech' FOR UPDATE", lockArgs: [userId],
        seedSql: "SELECT public.sync_speech_progress($1,$2,1,0,10,1,true,$3,0,'vi-VN',false,$4) AS result",
        seedArgs: ['race-speech', 'chapter-1', now, '10000000-0000-0000-0000-000000000002'],
        raceSql: "SELECT public.sync_speech_progress($1,$2,1,2,10,1,true,$3,1,'vi-VN',false,$4) AS result",
        raceArgs: ['race-speech', 'chapter-1', now, '20000000-0000-0000-0000-000000000002'],
        verifySql: "SELECT server_revision, last_mutation_id::text FROM public.speech_progress WHERE user_id=$1 AND book_id='race-speech'",
        verify: (row) => { assert.equal(row.server_revision, '2'); assert.equal(row.last_mutation_id, '20000000-0000-0000-0000-000000000002'); },
      },
      {
        name: 'chapter_states', table: 'chapter_states',
        lockSql: "SELECT 1 FROM public.chapter_states WHERE user_id=$1 AND book_id='race-state' AND chapter_id='chapter-1' FOR UPDATE", lockArgs: [userId],
        seedSql: "SELECT public.sync_chapter_states($1,$2,1,'reading',$3) AS result",
        seedArgs: ['race-state', 'chapter-1', '10000000-0000-0000-0000-000000000003'],
        raceSql: "SELECT public.sync_chapter_states($1,$2,1,'completed',$3) AS result",
        raceArgs: ['race-state', 'chapter-1', '20000000-0000-0000-0000-000000000003'],
        verifySql: "SELECT server_revision, last_mutation_id::text FROM public.chapter_states WHERE user_id=$1 AND book_id='race-state'",
        verify: (row) => { assert.equal(row.server_revision, '2'); assert.equal(row.last_mutation_id, '20000000-0000-0000-0000-000000000003'); },
      },
      {
        name: 'bookmarks', table: 'bookmarks',
        lockSql: "SELECT 1 FROM public.bookmarks WHERE user_id=$1 AND id='30000000-0000-0000-0000-000000000004' FOR UPDATE", lockArgs: [userId],
        seedSql: "SELECT public.sync_bookmarks($1,'race-bookmark','chapter-1',1,0,'seed',$2,false,$3) AS result",
        seedArgs: ['30000000-0000-0000-0000-000000000004', now, '10000000-0000-0000-0000-000000000004'],
        raceSql: "SELECT public.sync_bookmarks($1,'race-bookmark','chapter-1',1,0,'race',$2,false,$3) AS result",
        raceArgs: ['30000000-0000-0000-0000-000000000004', now, '20000000-0000-0000-0000-000000000004'],
        verifySql: "SELECT server_revision, last_mutation_id::text FROM public.bookmarks WHERE user_id=$1 AND id='30000000-0000-0000-0000-000000000004'",
        verify: (row) => { assert.equal(row.server_revision, '2'); assert.equal(row.last_mutation_id, '20000000-0000-0000-0000-000000000004'); },
      },
      {
        name: 'reading_history', table: 'reading_history',
        lockSql: "SELECT 1 FROM public.reading_history WHERE user_id=$1 AND book_id='race-history' FOR UPDATE", lockArgs: [userId],
        seedSql: "SELECT public.sync_reading_history($1,'Book','','Author',$2,1,10,$3,$4) AS result",
        seedArgs: ['race-history', 'chapter-1', now, '10000000-0000-0000-0000-000000000005'],
        raceSql: "SELECT public.sync_reading_history($1,'Book','','Author',$2,1,20,$3,$4) AS result",
        raceArgs: ['race-history', 'chapter-1', now, '20000000-0000-0000-0000-000000000005'],
        verifySql: "SELECT last_mutation_id::text, progress_percent FROM public.reading_history WHERE user_id=$1 AND book_id='race-history'",
        verify: (row) => { assert.equal(row.last_mutation_id, '20000000-0000-0000-0000-000000000005'); assert.equal(row.progress_percent, 20); },
      },
      {
        name: 'user_settings', table: 'user_settings',
        lockSql: "SELECT 1 FROM public.user_settings WHERE user_id=$1 AND setting_key='theme' FOR UPDATE", lockArgs: [userId],
        seedSql: 'SELECT public.sync_user_settings($1,$2::jsonb,$3,0,$4) AS result',
        seedArgs: ['theme', '"light"', now, '10000000-0000-0000-0000-000000000006'],
        raceSql: 'SELECT public.sync_user_settings($1,$2::jsonb,$3,1,$4) AS result',
        raceArgs: ['theme', '"warm"', now, '20000000-0000-0000-0000-000000000006'],
        verifySql: "SELECT server_revision, last_mutation_id::text FROM public.user_settings WHERE user_id=$1 AND setting_key='theme'",
        verify: (row) => { assert.equal(row.server_revision, '2'); assert.equal(row.last_mutation_id, '20000000-0000-0000-0000-000000000006'); },
      },
    ];

    for (const domain of domains) await raceSameMutation(admin, first, second, domain);

    // Distinct mutations racing on the same reading row may produce applied/applied
    // or applied/unchanged depending on lock order, but the final value must never
    // regress below the furthest forward intent.
    await first.query(
      "SELECT public.sync_reading_progress($1,$2,1,0.1,1,0,'seed',$3,$4,0,false,$5)",
      ['race-reading-distinct', 'chapter-1', now, deviceId, '30000000-0000-4000-8000-000000000001'],
    );
    await admin.query('BEGIN');
    await admin.query(
      "SELECT 1 FROM public.reading_progress WHERE user_id=$1 AND book_id='race-reading-distinct' FOR UPDATE",
      [userId],
    );
    const readingLow = first.query(
      "SELECT public.sync_reading_progress($1,$2,1,0.2,2,0,'low',$3,$4,1,false,$5) AS result",
      ['race-reading-distinct', 'chapter-1', now, deviceId, '30000000-0000-4000-8000-000000000002'],
    );
    const readingHigh = second.query(
      "SELECT public.sync_reading_progress($1,$2,1,0.3,3,0,'high',$3,$4,1,false,$5) AS result",
      ['race-reading-distinct', 'chapter-1', now, deviceId, '30000000-0000-4000-8000-000000000003'],
    );
    try {
      await waitUntilBothCallsAreBlocked(admin);
    } finally {
      await admin.query('COMMIT');
    }
    await Promise.all([readingLow, readingHigh]);
    const readingFinal = await admin.query(
      "SELECT progress_percent, paragraph_index FROM public.reading_progress WHERE user_id=$1 AND book_id='race-reading-distinct'",
      [userId],
    );
    assert.equal(readingFinal.rows[0]?.progress_percent, 0.3);
    assert.equal(readingFinal.rows[0]?.paragraph_index, 3);

    await first.query(
      "SELECT public.sync_speech_progress($1,$2,1,1,10,1,true,$3,0,'vi-VN',false,$4)",
      ['race-speech-distinct', 'chapter-1', now, '30000000-0000-4000-8000-000000000011'],
    );
    await admin.query('BEGIN');
    await admin.query(
      "SELECT 1 FROM public.speech_progress WHERE user_id=$1 AND book_id='race-speech-distinct' FOR UPDATE",
      [userId],
    );
    const speechLow = first.query(
      "SELECT public.sync_speech_progress($1,$2,1,2,10,1,true,$3,1,'vi-VN',false,$4) AS result",
      ['race-speech-distinct', 'chapter-1', now, '30000000-0000-4000-8000-000000000012'],
    );
    const speechHigh = second.query(
      "SELECT public.sync_speech_progress($1,$2,1,3,10,1,true,$3,1,'vi-VN',false,$4) AS result",
      ['race-speech-distinct', 'chapter-1', now, '30000000-0000-4000-8000-000000000013'],
    );
    try {
      await waitUntilBothCallsAreBlocked(admin);
    } finally {
      await admin.query('COMMIT');
    }
    await Promise.all([speechLow, speechHigh]);
    const speechFinal = await admin.query(
      "SELECT paragraph_index FROM public.speech_progress WHERE user_id=$1 AND book_id='race-speech-distinct'",
      [userId],
    );
    assert.equal(speechFinal.rows[0]?.paragraph_index, 3);
  } finally {
    await admin.query('ROLLBACK').catch(() => undefined);
    await admin.query('DELETE FROM auth.users WHERE id = $1', [userId]).catch(() => undefined);
    await Promise.all([admin.end(), first.end(), second.end()]);
  }
});
