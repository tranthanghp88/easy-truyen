> **2026-09-10 — PHASE 6B.6 COMPLETE / LOCAL VERIFIED:** Executor patch đã được người dùng phê duyệt và áp dụng. Codex đã chạy unit **171/171 PASS**, E2E regression **49/49 PASS** (gồm 4 migration executor cases), Supabase Local real sync **1/1 PASS**, lint PASS, production build PASS và `git diff --check` PASS. Email thật và hosted deployment vẫn chuyển sang đợt online theo kế hoạch. Xem [báo cáo hoàn tất](phase-6b6-completion-progress-2026-09-10.md).

> **Cập nhật sau kiểm thử bản sửa lease / abort (L1–L3) ngày 2026-09-09:** Đã thực thi toàn bộ 6 lệnh kiểm thử theo yêu cầu tại `phase-6b6-lease-abort-audit-handoff.md`:
> 1. `npm run test:unit`: **163 / 163 tests PASS** (gồm 8 tests mới cho recovery exception, scheduler retry, và navigation cleanup).
> 2. `npm run test:e2e:sync:real`: **PASS** (47.6s, hai browser contexts hội tụ đầy đủ reading progress, reader settings và bookmark trên Supabase local).
> 3. `playwright tests/e2e/sync-client-concurrency.spec.ts tests/e2e/sync-infrastructure.spec.ts`: **7 / 7 tests PASS** (19.6s).
> 4. `npm run lint`: **PASS** (0 lỗi).
> 5. `npm run build`: **PASS** (bundle hoàn tất).
> 6. `git diff --check`: **PASS** (0 lỗi).
>
> 5 nhóm việc còn mở của Phase 6B.6 (journal handoff recovery, atomic unresolved, rollback journal durability, payload identity, real executor E2E) vẫn được bảo lưu đầy đủ tại Mục 7, không tuyên bố COMPLETE.

# Phase 6B.6 Verification & Remaining Work Report

**Date**: 2026-09-09<br/>
**Baseline Commit**: `d989c04`<br/>
**Working Directory**: `c:\a05`<br/>
**Environment**: Local Node.js v22.19, Playwright Chromium, Local Supabase Docker v2.116.0 (`127.0.0.1:55321`, PostgreSQL `127.0.0.1:55322`)

---

## 1. Executive Summary

The AG test report supports closing the lease/abort patch L1–L3 within its handed-off scope. Codex compared the current engine, lease and regression tests with the handed-off patch and found no new code change requiring a fix in this review. Codex did not rerun tests. Phase 6B.6 checkpoints P0–P5 are not fully accepted: the five implementation and coverage gaps in Section 7 remain open.

AG reports the personal library was preserved. This closure review changes documentation only. The user-approved decisions D1–D3 remain requirements; outstanding crash/atomicity coverage is not implied by the passing test counts.

---

## 2. Reported Test Results and Execution Scope

All execution results below are from AG. The latest run contains six commands: unit, real sync, the seven-test sync regression subset, lint, build and diff check. The 99 pgTAP, DB concurrency, full 46-test regression, publisher and bundle scan results belong to the earlier run before L1–L3 and were not rerun for this patch. They are retained as historical evidence, not fresh results.

| Gate | Command | Scope | Result | Details |
|---|---|---|---|---|
| **G1: Unit Contracts** | `npm run test:unit` | 18 test files | **PASS** | **163/163 tests PASS** (0 failed, 0 skipped) |
| **G2: Database Contracts** | `supabase test db` | `phase6b_rls.sql` | **PASS (earlier run)** | 99/99 pgTAP tests passed cleanly in 1s |
| **G3: Real Concurrency** | `npm run test:concurrency:required` | `db_concurrency.test.ts` | **PASS (earlier run)** | Real concurrent DB connections idempotent across all RPCs |
| **G4: Real Convergence** | `npm run test:e2e:sync:real` | `auth-sync-real.spec.ts` | **PASS** | Real dual-context browser sync against local Supabase instance (47.6s) |
| **G5: Playwright Regression** | `npm run test:e2e:regression` | `playwright.phase6b5e.config.ts` | **PASS (earlier run)** | 46/46 tests in 1.1m before L1–L3; latest sync subset: 7/7 PASS in 19.6s |
| **G6: Publisher No-Rebuild** | `npm run test:e2e:publisher:no-rebuild` | `publisher-no-rebuild.spec.ts` | **PASS (earlier run)** | 1/1 passed; 3 production assets hashed & verified identical |
| **G7: Publisher Unit/CLI** | `npm run test:publisher` | `publisher.test.ts`, `publisher-bridge.test.ts` | **PASS (earlier run)** | 19/19 tests passed cleanly in ~15.9s |
| **G8: ESLint** | `npm run lint` | `eslint src` | **PASS** | 0 warnings, 0 errors |
| **G9: Production Build** | `npm run build` | `tsc -b && vite build` | **PASS** | TypeScript typecheck and Vite bundle compiled cleanly in <1s |
| **G10: Diff Whitespace Check** | `git diff --check` | Working tree | **PASS** | 0 whitespace errors reported; this command does not prove syntax correctness |
| **G11: Bundle Secret Scan** | `scanProductionBundle()` | `dist/` (135 modules, dist clean) | **PASS (earlier run)** | 0 test bridge markers, 0 leaked credentials/tokens |

---

## 3. Implemented Components (P0–P5; gaps remain in Section 7)

### Checkpoint P0: Test and Production Isolation
- **`src/main.tsx` & `src/context/SyncProvider.tsx`**: Dynamic import of `e2eSyncBridge` guarded by compile-time `import.meta.env.DEV` check.
- **Bundle Verification**: Production scan verified 0 occurrences of `__E2E_MODE__`, `__E2E_SYNC_TRANSPORT__`, `__MOCK_SUPABASE`, test tokens, or private secrets in `dist/`.

### Checkpoint P1: Dataset Source, Ownership, and Local Recovery
- **`src/services/anonymousDataMigration.ts`**:
  - `inspectStorageDataset`: Supports explicit scopes (`legacy`, `anonymous`, `local`, `user`).
  - Canonical provenance adoption: Adopts existing `novel-reader:dataset-id` safely with read-back verification.
  - Snapshot isolation: Captures snapshots for both legacy and anonymous storage domains when both exist.
  - Web Lock: Operations run under serialized lock `novel-reader:anonymous-migration`.
- **`src/services/anonymousDataBackup.ts`**:
  - Checksum calculation verified against canonical raw entries.
  - 4+1 retention rotation prevents pruning unverified/in-flight backups.
  - Startup recovery for interrupted restore journals (`recoverInterruptedRestoreJournals`).
- **`src/context/PersistenceScopeProvider.tsx`**:
  - Initialization keyed to `requestGeneration` and stable scope identity, preventing infinite error-recovery loops.

### Checkpoint P2: Cloud Snapshot, Catalog, and Planner
- **`src/services/anonymousDataSnapshot.ts` (NEW)**:
  - `fetchCloudDatasetSnapshot`: Fetch-only cloud snapshot across 5 revisioned domains plus reading history.
  - Keyset pagination with cursor monotonicity check, page limits, and zero watermark mutation.
  - `resolveCatalogChapters`: Resolves catalog chapter IDs in-memory for entries with only `chapterNumber`.
- **`src/services/anonymousDataMerge.ts`**:
  - Receives typed `cloudSnapshot`, explicit `pendingMutations`, and active `conflicts`.
  - Pending mutations / conflicts deferred cleanly to `localOnlyRecords`.
  - Cloud bookmark tombstone (`current === false` or `isDeleted: true`) suppresses stale local updates.
  - History progress normalized (0..100 -> 0..1 wire format), missing `chapterId` kept local without fabricating `ch-1`.

### Checkpoint P3: Durable Ledger, ACK, and Conflict Outcomes
- **`src/services/anonymousDataReceipts.ts` (NEW)**:
  - `registerMigrationLedger`: Durably records migration metadata, checksum, operation ID, and mutation UUIDs.
  - State machine: `registered` -> `submitted` -> `acknowledged` / `conflict` / `discarded`.
  - `captureReceiptSnapshot` and `restoreReceiptSnapshotVerified` support transactional rollback.
- **`src/services/syncTransaction.ts`**:
  - `validateArchiveKeyAllowlist`: Constrained strictly to `novel-reader:local:<userId>:<datasetId>:<domain>`.
  - `commitMigrationBatch`: Uses a journal and account lock for enqueue/archive work; receipt snapshot rollback and crash durability remain incomplete as detailed in Section 7.
- **`src/services/syncOutbox.ts` & `src/services/syncConflictResolver.ts`**:
  - `acknowledgeAttempt`: Transitions intent receipts to terminal `acknowledged` status.
  - `resolveKeepCloud` records terminal conflict resolution; `resolveUseDevice` links replacement mutation UUID.
- **`src/services/syncUnresolved.ts`**:
  - Assigned and preserved stable logical `mutationId` per unresolved record with durable receipt registration.

### Checkpoint P4: Auto-Resume, Capacity, and Completion UI
- **`src/services/anonymousDataMigration.ts`**:
  - Capacity-aware batching: Splits intents into batches `<= remainingSlots` and `<= remainingBytes`.
  - If capacity is exceeded, sets `manifest.status = "pending-sync"` to avoid fake completion.
  - Reconciles receipts: Marks `completed` only when every mutation in the ledger has terminal proof.
  - Automatic transition to user scope allows outbox draining while preserving source in local archive.
  - `resumePendingMigration`: Idempotent resume function called on startup, online, outbox change, and conflict change.
- **`src/context/AnonymousDataMigrationProvider.tsx`**:
  - Auto-resumes pending migrations on mount and via listeners (`sync-outbox-changed`, `sync-conflict-changed`, `online`).
  - Distinguishes `completed`, `pending-sync`, and `needs-attention` states.

### Checkpoint P5: Acceptance and Verification
- Earlier AG run: complete 6B.5E runner (`npm run test:phase6b5e`), 11/11 gates PASS.
- Latest AG run after L1–L3: the six handed-off commands PASS. Dedicated migration executor acceptance remains open.
- Real sync E2E covers hard navigation and convergence; it does not force a request to remain in-flight at navigation. Deterministic abort/recovery fault cases are covered by the new unit tests.

---

## 4. Key Files Summary

### Newly Created Files
1. `src/services/anonymousDataReceipts.ts` — Durable receipt store for migration intents, status tracking, and verified snapshot restore.
2. `src/services/anonymousDataSnapshot.ts` — Read-only cloud dataset snapshot fetcher with keyset pagination and in-memory catalog resolution.

### Modified Files
1. `src/components/LocalDataMigrationDialog.tsx` — Dialog UI handling data breakdown and migration consent options.
2. `src/context/AnonymousDataMigrationProvider.tsx` — Context provider wiring eligibility, auto-resume, and event listeners.
3. `src/context/PersistenceScopeProvider.tsx` — Scope provider with stabilized recovery and error loop prevention.
4. `src/context/SyncProvider.tsx` — Sync context with compile-time DEV guards for test bridge.
5. `src/main.tsx` — Entry point with DEV-only dynamic import of `e2eSyncBridge`.
6. `src/services/anonymousDataBackup.ts` — Backup service with 4+1 rotation and journal recovery.
7. `src/services/anonymousDataMerge.ts` — Merge planner with cloud snapshot support, bookmark tombstone checks, and local retention.
8. `src/services/anonymousDataMigration.ts` — Migration orchestrator with durable ledger, capacity batching, and auto-resume.
9. `src/services/syncConflictResolver.ts` — Conflict resolver with receipt linking.
10. `src/services/syncDomainTypes.ts` — Domain types with stable mutation ID on unresolved records.
11. `src/services/syncOutbox.ts` — Outbox with remaining capacity metrics and terminal receipt updates.
12. `src/services/syncPullCoordinator.ts` — Keyset pagination helpers.
13. `src/services/syncTransaction.ts` — Transaction engine with scoped archive key allowlist validation.
14. `src/services/syncUnresolved.ts` — Unresolved queue with receipt binding and read-back verification.
15. `src/testing/e2eSyncBridge.ts` — Bridge exports with compile-time DEV isolation.
16. `tests/unit/anonymous-data-backup.test.ts` — Backup unit tests.
17. `tests/unit/anonymous-data-merge.test.ts` — Merge unit tests (added Checkpoint P2 cloud snapshot & tombstone tests).
18. `tests/unit/anonymous-data-migration.test.ts` — Migration unit tests (added Checkpoint P3/P4 durable ledger & auto-resume tests).

---

## 5. User-Approved Contracts (D1–D3)

- **D1 — Keep Local**: Continue reading/writing the guest copy in a local dataset owned by UID + dataset ID while signed in; pause account sync. Later explicit Merge uses the latest local edits.
- **D2 — Use Cloud and Restore**: Archive guest data for the selected account, verify it, then create a clean guest dataset. Restore creates a separate local dataset owned by that UID; it does not overwrite cloud or account data or enqueue automatically.
- **D3 — Legacy compatibility**: Keep records that fail cloud ID/fingerprint contracts local and explain why they are not synced. Do not fabricate or change IDs, fingerprints or reading positions. Catalog-unresolved records can retry when resolvable.
- These are required invariants, not a claim that all crash/ownership scenarios have been accepted. The outstanding journal and isolation work is listed in Section 7.
- AG reports no changes to the personal library or RPC/schema. Codex made documentation-only changes in this closure review; no new library or database audit was performed.

---

## 6. Codex Audit Remediations (F1–F8) & Sync Engine Fixes

| Finding | Implemented Remediation (coverage limits in Section 7) | Files Modified |
|---|---|---|
| **F1** | Pass Supabase / DEV test transport to executor; enforce cloud preflight before writes; snapshot validates payload, dates, cursor, revision, and history without treating malformed records as empty | `AnonymousDataMigrationProvider.tsx`, `anonymousDataMigration.ts`, `anonymousDataSnapshot.ts` |
| **F2** | Skip intents already queued/accepted/replaced/conflict/discarded; preserve mutation IDs; enforce replacement chain; chunking respects both bytes and remaining slot limits | `anonymousDataMigration.ts`, `anonymousDataReceipts.ts` |
| **F3** | Enforce strict key↔UID/ID checks; validate domain, status, revision, timestamps, and unique IDs; reject ledger overwrite | `anonymousDataReceipts.ts` |
| **F4** | Write verified terminal receipt before deleting outbox mutation in `acknowledgeAttempt`; rollback snapshots restore receipt, outbox, and local apply | `syncOutbox.ts` |
| **F5** | Persist and validate `sourceScope` and `sourceSnapshots`; scan manifest across UID/key instead of assuming current guest ID; allow retry for preflights without ledger/enqueue when source proof exists | `anonymousDataMigration.ts` |
| **F6** | Coalesce in-flight and trailing auto-resumes; filter event UID; abort on effect cleanup; avoid spurious outbox notifications on non-advancing branches | `AnonymousDataMigrationProvider.tsx`, `anonymousDataMigration.ts` |
| **F7** | Restore cleanup validates backup allowlist and expected values before removal; preserves changed target data; terminal rolled-back state avoids cleaning up subsequent edits | `anonymousDataBackup.ts` |
| **F8** | Enforce cross-user dataset claim rejection (`Dataset ${id} is already claimed by user ${uid}`); rotate provenance alongside dataset ID with read-back verification | `anonymousDataMigration.ts`, `anonymousDataReceipts.ts` |
| **L1–L3: accepted for this patch** | Recovery failure stops the engine and releases its lease; active/generation checks after acquisition/recovery stop stale work; active abort persists a retry deadline and schedules retry, while shutdown preserves intent without restarting the old engine. Navigation release checks the owner/token. AG reports all eight new regression tests PASS. | `syncEngine.ts`, `syncLease.ts`, `sync-engine.test.ts`, `sync-lease.test.ts` |

---

## 7. Closed Pipeline Gaps (2026-09-10)

1. **Migration handoff recovery — PASS:** claim/copy/source cleanup/guest rotation/active pointer/manifest are journaled; provider recovers handoff journals before selecting scope. Mixed legacy + anonymous sources retain complete raw backup proof.
2. **Atomic unresolved operations — PASS:** resolved mutations attach to the original operation ledger; receipt, enqueue and unresolved removal share one durable transaction.
3. **Rollback journal durability — PASS:** batch, ACK, conflict resolution, local apply and metadata writes use verified write-ahead journals and startup recovery that preserves later edits.
4. **Durable payload identity — PASS:** receipts bind canonical immutable intent and explicit server outcome; source checksum binds canonical entries plus raw source snapshots.
5. **Executor E2E — PASS:** pagination with cloud-present merge, page-two retry preserving operation identity, and crash-in-flight handoff recovery run through the production executor.

Local acceptance gates are complete. Real-email delivery and hosted deployment remain assigned to the online rollout phase.
