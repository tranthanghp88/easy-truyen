# Account management before online rollout

Date: 2026-09-10
Baseline commit: `8e6e9d7 feat(auth): automate migration and finish phase 6b7`
Status: implementation complete, awaiting user UAT and a later commit.

## Behavior

- Authenticated users can open **Thông tin tài khoản** from the account menu at `/tai-khoan`.
- The page shows display name, email, account creation date, and current avatar.
- Password changes require at least 8 characters and matching confirmation, then use Supabase Auth `updateUser`.
- Avatar accepts JPG, PNG, or WebP up to 2 MB.
- Avatars live in a private Supabase Storage bucket. RLS limits select/insert/update/delete to objects under the signed-in user's UID folder.
- Auth metadata stores only `avatar_path`. The UI obtains a one-hour signed URL at runtime; it does not persist a public URL.
- A failed metadata update removes the newly uploaded object. A successful replacement removes the prior owned avatar on a best-effort basis.
- Profile updates touch `user_metadata` only. The protected `app_metadata.role` admin claim is preserved.

## Files

- `src/pages/AccountPage.tsx`
- `src/auth/AuthProvider.tsx`
- `src/components/AccountMenu.tsx`
- `src/App.tsx`
- `src/styles/production.css`
- `supabase/migrations/20260910000000_account_avatars.sql`
- `supabase/tests/account_avatars_rls.sql`
- `tests/e2e/auth.spec.ts`

## Automated verification

- `npm run test:unit`: 171/171 PASS.
- `npm run test:db`: 106/106 PASS across the avatar and existing Phase 6B contracts.
- Auth Playwright file: 15/15 PASS.
- Full Playwright regression: 50/50 PASS.
- `npm run lint`: PASS with 0 errors and 0 warnings.
- `npm run build`: PASS.
- Migration applied successfully to Supabase Local.

## User UAT

1. Sign in, open the avatar menu, choose **Thông tin tài khoản**, and verify name, email, and creation date.
2. Upload a JPG/PNG/WebP below 2 MB. Verify it appears on the page and in the header, then reload and confirm it remains visible.
3. Attempt an unsupported file or file over 2 MB and confirm it is rejected.
4. Change to a temporary password of at least 8 characters, sign out, confirm the old password fails and the new password succeeds.
5. After signing back in, confirm admin still sees **Đăng truyện** and can access `/dang-truyen`.
6. Sign into a second account and confirm it cannot see the first account's avatar.

Use a temporary password during UAT and change it again afterward if this is the primary account.