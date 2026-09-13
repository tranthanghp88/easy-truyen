# Build frontend production

Use `npm run build:hosted` for Easy Truyện production. Set `VITE_SUPABASE_ANON_KEY` (or `VITE_SUPABASE_PUBLISHABLE_KEY`) explicitly to the public key for project `cveyohngledwkwxnqwvp` before running it. Never supply a service-role or secret key to a frontend build.

This command verifies the public key against hosted Auth and sets Auth, novel data, and publisher endpoints together. It deliberately does not load credentials from `.env.local`, which may point to local development. `npm run build` remains available for local builds.

After a successful build, run `npx wrangler whoami`, then `npx wrangler pages deploy dist --project-name easy-truyen --branch main`. Verify sign-in, session restoration after reload, and sign-out through the deployed website with a test account. Unit tests with mocked Auth do not validate production configuration.

On 2026-09-13, production login failed because an ordinary build loaded local Supabase Auth from `.env.local` while hosted novel endpoints were explicitly set. The guarded hosted build prevents this configuration mismatch.
