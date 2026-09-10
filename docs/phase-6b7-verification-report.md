# Phase 6B.7 — Security and Regression Verification Report

Date: 2026-09-10
Baseline: `37daf2f feat(sync): complete phase 6b6 migration safety`
Status: **LOCAL IMPLEMENTATION AND VERIFICATION COMPLETE**

## Delivered behavior

- Fresh guest reading data is merged into the signed-in account automatically. Normal users are not asked to choose Merge, Use Cloud, Keep Local, backup, or restore.
- Existing in-flight and explicitly deferred migrations keep their stored consent and resume through the durable 6B.6 executor.
- Migration and backup/restore controls are diagnostic tools only. They mount only in a development build with `VITE_DATA_MIGRATION_TOOLS=true` and are absent from production UI.
- Signed-in administrators can reach `/dang-truyen` from the mobile header. Existing route-level admin authorization remains unchanged.
- Guest users with no real reading history do not receive fabricated “Đang đọc” progress (delivered in the 6B.6 baseline).

## Files changed

- `src/context/AnonymousDataMigrationProvider.tsx` — automatic eligible guest merge and durable resume without opening the technical dialog.
- `src/App.tsx` — development-only mounting of migration diagnostics.
- `src/components/AccountMenu.tsx` — development-only migration/backup menu entry.
- `src/components/Header.tsx` — authenticated-admin mobile publisher link.
- `src/styles/production.css` — responsive publisher link visibility.
- `tests/e2e/anonymous-data-migration.spec.ts` — automatic handoff, pagination, retry preservation, and startup crash recovery coverage; manual executor cases use a same-origin document without React background writers.
- `tests/e2e/publisher-workflow.spec.ts` — mobile admin publisher discovery and full publish/read flow.

## Automated acceptance evidence

- Unit contracts: **171/171 PASS**.
- pgTAP RLS/RPC contracts against Supabase Local: **99/99 PASS**.
- Real PostgreSQL concurrent RPC test: **1/1 PASS**.
- Real Supabase two-context convergence: **1/1 PASS**.
- Phase 1–6A and Phase 6B regression: **49/49 PASS**.
- Migration executor target suite: **4/4 PASS**.
- Publisher no-rebuild E2E: **1/1 PASS**.
- Publisher unit/integration: **19/19 PASS**.
- ESLint: **PASS**, 0 errors and 0 warnings.
- TypeScript/Vite production build: **PASS**.
- `git diff --check`: **PASS**.
- Production bundle scan: **PASS**; no E2E bridge, fake token, service-role marker, or value-shaped Supabase secret found.

The first aggregate run was blocked by a stale Vite process on port 3005. After stopping the verified `C:\a05` Vite process, the real Supabase gate passed. The regression run then exposed a test-only race between React background storage writes and manually invoked service executors. The service-level cases were moved to an inert same-origin document, while the crash case still enters the application to verify real startup recovery. The corrected suites pass.

## Deferred online rollout checks

Per project scope, real email delivery/confirmation/recovery and hosted deployment verification are deferred to the online rollout. They are not recorded as PASS here. Hosted acceptance must verify production environment variables, redirect URLs, HTTPS, RLS against the hosted project, and cross-device convergence using real accounts.

## Manual UAT requested from the user

1. In a fresh/incognito browser, open the library and confirm no fabricated “Đang đọc” section appears.
2. As a guest, read a real chapter and add a bookmark; then sign in. Confirm no migration dialog appears and reading continues normally after reload.
3. Sign in to the same account in another browser/device. Confirm progress and bookmark arrive automatically without pressing Merge.
4. Read while offline, reload, reconnect, and confirm the second browser/device converges.
5. Verify account isolation: data created under account A must not appear under account B; returning to A restores A's state.
6. As an admin on a narrow/mobile viewport, open “Đăng truyện”, publish or update a test chapter, and read it. A non-admin visiting `/dang-truyen` must be denied.
7. Open the personal novels, including “Siêu cấp thần tướng”, from the library and by a direct chapter URL after reload.

No normal-user backup/restore list needs UAT because that interface is intentionally hidden. Recovery behavior is covered by automated durability tests and will receive an operator interface only if a future support requirement calls for it.