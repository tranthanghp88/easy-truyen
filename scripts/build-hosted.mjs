import { spawnSync } from 'node:child_process';

const projectRef = 'cveyohngledwkwxnqwvp';
const url = `https://${projectRef}.supabase.co`;
const key = process.env.VITE_SUPABASE_PUBLISHABLE_KEY || process.env.VITE_SUPABASE_ANON_KEY;
if (!key) throw new Error('Supply a hosted public Supabase key explicitly; .env.local is not used for hosted credentials.');
if (!key.startsWith('sb_publishable_')) {
  let payload;
  try { payload = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString()); } catch { /* Invalid public key. */ }
  if (payload?.role !== 'anon' || payload?.ref !== projectRef) {
    throw new Error('Hosted build requires the target project anon or publishable key. Secret/service keys are forbidden.');
  }
}
const response = await fetch(`${url}/auth/v1/settings`, { headers: { apikey: key } });
if (!response.ok) throw new Error(`Hosted public key verification failed (${response.status}).`);
const env = {
  ...process.env,
  VITE_SUPABASE_URL: url,
  VITE_SUPABASE_PUBLISHABLE_KEY: key,
  VITE_SUPABASE_ANON_KEY: key,
  VITE_NOVEL_DATA_BASE_URL: `${url}/functions/v1/novels`,
  VITE_PUBLISHER_API_URL: `${url}/functions/v1/novels/publish`,
};
for (const [entry, args] of [
  ['node_modules/typescript/bin/tsc', ['-b']],
  ['node_modules/vite/bin/vite.js', ['build']],
]) {
  const result = spawnSync(process.execPath, [entry, ...args], { env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
