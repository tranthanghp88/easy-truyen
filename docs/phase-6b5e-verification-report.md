# Phase 6B.5E Verification Report

Date: 2026-09-02 (Asia/Saigon)
Baseline commit: `5361a9e`
Environment: Node `v24.14.0`, npm `11.9.0`, Supabase CLI `2.116.0`

## Outcome

**Automated acceptance: PASS.** Phase 6B.5A-6B.5E sync behavior is covered by unit contracts, PostgreSQL/RLS tests, real concurrent RPC tests, mocked browser conflict flows, a real two-browser Supabase Local convergence test, the existing Phase 1-6A regression suite, Publisher regression tests, lint, build, diff validation, and a production-bundle safety scan.

**Manual external-email acceptance: NEEDS MANUAL TEST.** Confirmation and password-recovery delivery through a deployed email provider cannot be proven by Supabase Local. This does not block the local sync implementation, but must be checked before an Internet-accessible deployment.

No Phase 6B.6 work was started. No commit was created.

## Acceptance command

```powershell
npm run test:phase6b5e
```

Final result: `ALL REQUIRED GATES PASS`.

| Gate | Result | Evidence |
| --- | --- | --- |
| Unit contracts | PASS | 116/116 tests; rerun on 2026-09-07 after reading-sync remediation |
| PostgreSQL RLS/RPC contracts | PASS | 99 pgTAP assertions |
| Real PostgreSQL concurrency | PASS | 1/1 integration test, all sync RPCs plus distinct concurrent reading/speech mutations |
| Real Supabase Local convergence | PASS | 1/1 Playwright test with two isolated browser contexts; reading chapter, reader settings and bookmark converge; passed during reading-sync remediation |
| Mocked browser conflict workflow | PASS | Included in regression: conflict UI actions plus `Later` across reload and exactly one rebased device mutation |
| Existing Playwright regression | PASS | 45/45 tests; rerun on 2026-09-07 after reading-sync remediation |
| Publisher no-rebuild/incremental workflow | PASS | 1/1; chapter update visible without changing the two built JS/CSS asset hashes |
| Publisher unit/integration | PASS | 19/19 tests |
| ESLint | PASS | `npm run lint` |
| Production build | PASS | `npm run build` |
| Diff whitespace/error check | PASS | `git diff --check` |
| Production bundle scan | PASS | No test hooks, fake tokens, service-role marker, or value-shaped `sb_secret_` credential |

The build emitted only Vite's existing advisory that the main minified chunk exceeds 500 kB; it is not a build failure.

## Finding-to-evidence matrix

| Finding / invariant | Result | Primary evidence |
| --- | --- | --- |
| Atomic local write and enqueue | PASS | Transaction rollback and interrupted-transaction unit tests |
| Rewind detection | PASS | Reading progress pre-write snapshot unit test; forward/rewind/stale pgTAP cases |
| Stable non-UUID IDs | PASS | Publisher bridge update regression and unchanged stable IDs |
| Progress conversion `0..1` / `0..100` | PASS | Domain/transport unit contracts and DB reading assertions |
| Speech validation | PASS | Rate/locale/voiceURI tests; unsupported server voiceURI pgTAP rejection |
| Secure mutation UUIDs | PASS | UUID generation/validation tests |
| Corrupt metadata and unresolved recovery | PASS | Corrupt metadata/conflict/pull-state recovery tests |
| Account-switch guard | PASS | Late async chapter resolution is rejected before enqueue |
| Concurrent unresolved records | PASS | Multi-tab unresolved-write test retains both records |
| Locale and device-only voice data | PASS | Locale sync is validated; device voiceURI is preserved locally and excluded from server setting payloads |
| Pull pagination and watermark safety | PASS | Real multi-page keyset test, page rollback, stale-revision rejection |
| Conflict persistence and resolution | PASS | `Later` survives reload; Keep Cloud/Use Device are transactional and stale dialog actions are fenced |
| Tombstones and monotonic state | PASS | Bookmark stale-resurrection and chapter-completion pgTAP cases |
| History cap and stale writes | PASS | 200-item pruning and `applied_and_pruned` pgTAP cases |
| Locking/idempotency | PASS | Lease fencing, mutation acknowledgement fencing, real concurrent RPC and Publisher lock tests |
| Production safety | PASS | Build, Publisher no-rebuild hashes, and bundle marker/credential scan |

## Database verification and local-data note

The initial `supabase db reset --local` failed because the previous local Docker volume had an incomplete legacy Auth schema. With explicit user approval, Supabase Local was stopped with `--no-backup`, its local volume was deleted, and the stack was rebuilt from the repository migrations. The clean rebuild successfully applied the migrations and the 99 pgTAP assertions passed.

Consequences:

- Previous Supabase Local accounts and sync rows were removed and are not recoverable from that deleted volume.
- Novel files under the Publisher local-storage directory were not touched.
- Test accounts created by real browser acceptance are local-only disposable data.

## Test-boundary classification

- Mocked Playwright tests validate deterministic UI state, account-scoped storage, conflict actions, reload persistence, and request shape. They do not prove a real database round trip.
- The real Supabase Local Playwright test validates an actual authenticated server round trip and convergence between two independent browser contexts.
- PostgreSQL tests validate RLS, revisions, tombstones, pruning, validation, and race behavior at the database boundary.
- Publisher no-rebuild is a developer/integration acceptance test. It proves incremental publication and asset stability; it is not an end-user UX acceptance test involving manual package files.
- End-user publication UX remains separate from the internal Publisher package format and is outside Phase 6B.5E.

## Harness fixes discovered during verification

1. `publisher-no-rebuild.spec.ts` spawned Vite through a shell, so killing the shell could leave the child preview server holding port 3006. It now spawns Node/Vite directly and waits for both temporary servers to exit. Ports 3001, 3005, and 3006 were free after the final run.
2. The first bundle scan treated the literal `sb_secret_` key-type check inside Supabase JS as a credential. The scanner now rejects only value-shaped secrets while retaining the other forbidden-marker checks.

## Rollback / fallback

Reading-sync remediation: the real two-context test reproduced chapter 2 in raw receiving-browser storage while the repository rejected it because `clientMutatedAt` was not mapped to required local `updatedAt`. `syncLocalApply.ts` now normalizes that timestamp, retains percent conversion, and uses the canonical `speech-progress:v1` key. `BookDetailPage.tsx` subscribes to progress/bookmark events. Unit regression validates repository-readable progress and device speech preservation; browser regression checks chapter 2 and the Continue link without reloading browser B. This remediation requires no new schema or storage format.

Verification closure on 2026-09-07: unit 116/116, UI regression 45/45, production build, ESLint and diff check passed. The real Supabase two-context regression passed in the preceding remediation run; it was not rerun during this closure. Database and Publisher gates above retain their earlier baseline results because this remediation does not change either subsystem.

Existing browser entries written by the old code may remain stale until a fresh server update. Refresh both browsers, advance slightly in the browser holding the desired position, and leave the other on book details for a sync cycle. Resolve any conflict using the desired copy; do not clear all browser data.

- Application sync changes can be disabled with the existing feature configuration while preserving account-scoped local data and queued mutations.
- Database changes are additive migrations. Do not delete sync tables as a routine rollback; first disable client sync, export affected rows, and restore from a known-good migration/database backup.
- Conflict and corrupt-record recovery fails closed: records remain available for inspection instead of being silently discarded.
- The verification-only scripts/config/tests can be reverted independently from runtime implementation if the harness must be replaced.

## Remaining manual acceptance before public deployment

Run against the intended hosted Supabase project and email provider:

1. Register a fresh account and confirm the verification email arrives and its link completes sign-in.
2. Request password recovery and verify the recovery link can set a new password exactly once.
3. Sign in on two physical devices, change a reader setting and bookmark/progress on device A, then confirm convergence on device B.
4. Exercise an intentional same-entity conflict and verify `Later`, `Use cloud`, and `Use this device` behavior in the deployed environment.

Until those checks pass, hosted email delivery and cross-device behavior should be reported as **NEEDS MANUAL TEST**, not automated PASS.
