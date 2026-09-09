# Phase tiếp theo: hoàn tất 6B.6 và nghiệm thu 6B.7 liên quan

Ngày 2026-09-09. Baseline code: **d989c04**, nhánh main; baseline 6B.5E: 8db4aaf.

**Một task duy nhất cho AG, checkpoint nội bộ P0 → P5, sau đó Codex audit. Không chia thành prompt nhỏ. Đây là plan, chưa implement.**

## 1. Kết quả và phạm vi

Đóng migration pipeline còn thiếu: đúng nguồn guest/owned-local, cloud snapshot thực, ledger/ACK bền vững, tự tiếp tục khi reload/online/queue có chỗ, completion đúng và backup/restore an toàn. Kiểm thử 6B.7 gồm migration/isolation/recovery, bundle production, Supabase Local thật và regression liên quan.

Sau task này PASS mới chuyển nghiệm thu publishing/admin hiện có → triển khai online/email thật → tích hợp a01 → a05. Không viết lại Publisher đã có ở commit 5361a9e. Không bắt đầu hosted, thay SQL/RPC, hoặc sửa a01 trong task này. Email thật và hosted đã được người dùng chuyển sang đợt online; Supabase Local/DB không tự động được miễn.

## 2. Trạng thái đã xác minh

| Phân loại | Hiện trạng và bằng chứng |
|---|---|
| VERIFIED | `anonymousDataMigration.executeAnonymousDataMigration`: Web Lock, backup/manifest, enqueue batches tối đa 50; guard ds-empty đã có. |
| VERIFIED | `getMigrationEligibility` inspect guest, executor ưu tiên active-local pointer; UI và executor có thể chọn khác source sau Keep Local/Restore. |
| VERIFIED | Legacy và anonymous cùng tồn tại nhưng executor chọn một scope. Provenance và `novel-reader:dataset-id` là hai cơ chế lưu ID; sourceChecksum có thể chỉ là backup ID. |
| VERIFIED | `buildAnonymousMergePlan` nhận explicit snapshots nhưng executor lấy target từ account cache, chưa fetch cloud thật. |
| VERIFIED | `SupabaseSyncTransport` có getSnapshotCutoff/listDomainPage/getReadingHistorySnapshot; `SyncPullCoordinator.runPullCycle` vừa fetch vừa apply, nên không gọi nguyên cycle trong Keep Local. |
| VERIFIED | `syncOutbox.acknowledgeAttempt` đã guard UID/generation/lease và verified rollback, nhưng không có migration receipt tồn tại sau outbox delete. |
| VERIFIED | `SyncProvider` chỉ chạy engine ở user scope; Keep Local dùng local scope. Merge pending có thể không drain và chưa auto-resume. |
| VERIFIED | `syncUnresolved.processResolvedRecord` còn sinh UUID mới; chưa có atomic binding tới migration receipt. |
| VERIFIED | Restore ghi plannedKeys nhưng rollback chỉ writtenKeys sau read-back; thiếu startup recovery đầy đủ khi chết giữa chừng. |
| VERIFIED | `main.tsx` dùng `window.__E2E_MODE__ === true || import.meta.env.DEV`, có thể giữ dynamic import test bridge trong production. |
| VERIFIED | `.local-storage/novels/index.json` đã khôi phục từ manifest Siêu cấp thần tướng và Chinh Phụ Ngâm; nội dung và index ngoài Git. `Header` có Đăng truyện; page vẫn kiểm tra admin. |
| VERIFIED — báo cáo | User gửi AG 146 unit/46 E2E + lint/build/diff PASS trước các sửa lỗi thực tế mới nhất. Codex chưa chạy lại test. |
| UNKNOWN | UAT đọc truyện/Keep Local sau sửa cuối và trạng thái Supabase Local phiên AG; không được tự ghi PASS. |

Flow hiện tại: dialog → migration provider → executor → inspect/backup/manifest → planner → unresolved/batch outbox/archive → SyncEngine/transport → ACK/conflict. Hạ tầng transaction/pull/conflict đã có, cần nối migration vào, không tạo sync engine/RPC thứ hai.

Nguồn sự thật: manifest/catalog/chapter của data server cho truyện/ID; raw guest/owned-local cho dữ liệu chưa nhập; cloud và server revision cho trạng thái tài khoản. Account cache/React state/queue absence không chứng minh cloud empty hoặc ACK. Durable receipt chỉ ghi nhận server result đã được validate, không tạo bằng chứng giả.

## 3. Contract/invariant đã chốt với người dùng

- Keep Local: đang đăng nhập vẫn đọc/ghi owned-local UID, pause account sync; Merge sau đó lấy thay đổi local mới nhất.
- Use Cloud: archive guest thuộc UID vừa chọn, guest mới sạch; giữ account pending/conflict hiện hữu.
- Restore: tạo local dataset riêng thuộc đúng UID, không enqueue hoặc overwrite cloud/account cache. Merge sau restore cần explicit consent.
- Record thiếu cloud contract: giữ raw local và lý do; không đổi bookmark ID, không bịa chapter/fingerprint/vị trí. Catalog thiếu có thể retry bằng ID thật từ repository.
- UID A/B, A→B→A, tab race, offline, reload, quota phải guard trong lock và sau await. Source cleanup bằng exact snapshot, không blanket delete.
- Completion chỉ khi từng record có disposition và mỗi generated intent có terminal proof; queue rỗng/cache/timestamp không phải proof. Local-only/unresolved không được gọi synced.
- Backup protected không tự prune khi còn local-only/unresolved hoặc thiếu proof. Không thêm policy xóa/retention mới.
- Không seed/mock/copy fixture vào thư viện thật; không chạy generate:fixtures để chữa app. Tests dùng temp root, không sửa `.local-storage`, `.publisher` hoặc backup cá nhân.

## 4. Kiến trúc đề xuất

Giữ executor/planner/outbox/transaction/engine/conflict center hiện hữu. Chỉ thêm hai module hẹp:

- **NEW FILE `src/services/anonymousDataSnapshot.ts`**: đọc cloud qua SyncTransport, resolve catalog source trong bộ nhớ, trả typed snapshot/revisions/completeness. Coordinator hiện có vừa fetch vừa apply và đòi user scope; cần fetch-only path để không phá Keep Local. Tách helper nhỏ từ coordinator khi tránh duplicate.
- **NEW FILE `src/services/anonymousDataReceipts.ts`**: mutation ↔ operation/dataset/UID binding, persisted outcome, read-back/recovery helpers. Outbox chưa có record sống sau delete nên cần module này; không queue/transport/RPC mới.

Flow mới: discover source → consent → verified backup/frozen source/ownership → fetch cloud/catalog → deterministic planner → persist full ledger → durable scope handoff → enqueue vừa capacity → engine ACK/conflict → receipt → reconcile/finalize exact source. Retained local archive vẫn truy cập qua Restore.

Schema migration metadata/receipt dùng version riêng; reader/domain schema không đổi. Validator đọc v1 cũ, chỉ adopt/nâng cấp có journal khi đủ UID/source/intent proof. Missing/corrupt ledger giữ raw và recovery, không overwrite operation mới. Checksum phải tính từ canonical raw entries và khớp backup, không dùng backup ID thay checksum.

Cutoff/pagination hiện có không được gọi là MVCC snapshot: write sau cutoff có thể làm snapshot stale; RPC revision/conflict vẫn quyết định. Snapshot không dùng để xóa cloud/account pending. Network ngoài critical write lock; trước commit verify UID/generation/source/pending snapshot lại.

## 5. Checkpoint P0 — Cô lập test và production

**Mục tiêu:** production không test bridge; test không ghi thư viện cá nhân.

**Files:** `src/main.tsx`, `src/context/SyncProvider.tsx`, `tests/e2e/error-boundary.spec.ts`, `tests/e2e/sync-infrastructure.spec.ts`, `docs/phase-6b6-verification-report.md`.

**Tái sử dụng:** installE2eSyncBridge, testTransport injection, DEV flag, regression config. **Thay đổi:** compile-time DEV guard cho dynamic import và global test transport; production window flag không được override transport. DEV auto-install được giữ nếu harness cần. Không đổi auth/admin/RPC để test PASS. Đọc publisher test config xác nhận temp roots; không suy đoán test nào đã làm mất index trước đây. Record evidence đúng phiên bản.

**Flow:** DEV → harness, production → transport thật/disabled khi thiếu config. **Error/compatibility:** nếu runner ghi live storage thì dừng gate; fix harness trong phạm vi cụ thể trước khi chạy. Không component mới, không đổi API/reader.

**Phụ thuộc:** None. **Verification:** G1/G2/G3 ở dưới, scan bundle dùng logic sẵn trong verify-phase6b5e.mjs sau một build.

**PASS:** production assets không có bridge implementation/global transport override; DEV tests hoạt động; personal index/chunks không đổi. **FAIL:** nới security hoặc thay live data thành fixture.

## 6. Checkpoint P1 — Nguồn dataset, ownership và recovery local

**Mục tiêu:** UI/executor chọn đúng nguồn, mọi local choice sống qua reload/account switch.

**Files:** `src/services/anonymousDataMigration.ts`, `src/services/anonymousDataBackup.ts`, `src/services/storageScope.ts`, `src/context/PersistenceScopeProvider.tsx`, `src/context/AnonymousDataMigrationProvider.tsx`, `src/components/LocalDataMigrationDialog.tsx`, `src/components/AnonymousBackupRestore.tsx`, `tests/unit/anonymous-data-migration.test.ts`, `tests/unit/anonymous-data-backup.test.ts`, `tests/unit/storage-scope.test.ts`.

**Tái sử dụng:** inspectAnonymousDataset/getMigrationEligibility, getSourceKeySnapshots/validateMigrationManifest, buildScopedKey/active-local pointer, backup envelope/checksum/journal/Web Locks.

**Thay đổi cụ thể:**

1. Thêm inspector nhận scope rõ, giữ guest wrapper API cũ. Discovery trả source kind/UID/dataset/raw snapshot. Active-local UID phải inspect chính dataset đó, không lấy guest ds-empty hoặc guest của B. Manual open và execute dùng cùng discovery; source thay đổi thì yêu cầu review lại consent.
2. Một canonical provenance verified, hỗ trợ dataset-id cũ bằng adoption có verify. Corrupt provenance không tự tạo ID mới. Defaults không auto migration; raw corrupt không bị coi empty để xóa. Validate sourceSnapshots exact key/domain/UID/value trước dùng.
3. Nếu legacy+anon đều có data, backup/chụp cả hai và giữ origin; planner mới giải trùng, không bỏ scope hoặc duplicate snapshot.
4. Persist handoff/finalization journal trước copy/claim/pointer/clear. Rotate guest ID sạch sau verified archive ownership, không trước. Source thay đổi thì dừng cleanup; completed chỉ sau finalize. Shared claim lock và UID generation sau await.
5. Restore rollback bao gồm attempted current key trước setItem. Bổ sung startup recovery cho running/failed journals, chỉ plannedKeys exact UID/dataset; không xóa key có giá trị khác dự kiến. Chỉ chọn pointer sau full restore verify; rollback fail giữ recovery/raw journal.
6. Keep Local retry không xóa source=destination; logout guest sạch, login A đúng local. Use Cloud không flush/discard pending cũ. Backup list đúng owner và refresh sau restore.
7. PersistenceScopeProvider hiện effect phụ thuộc scopeState và chỉ short-circuit ready; lỗi có thể tạo error state mới lặp mãi. Khóa initialization theo identity/request generation, không retry do chính error state vừa ghi. Không reset read-write để vượt recovery lock; retry chỉ khi explicit retry/scope change hợp lệ và recovery journals đã xử lý. Test lỗi init lặp không spam writes/events, UI error ổn định.

**Component mới:** private helpers trong service sẵn có, không provider mới. **Flow:** discovery → backup → local journal → copy/claim/rotation/pointer → notify sau commit. **Error/compatibility:** v1 thiếu proof giữ recovery; format future read-only; quota không đổi pointer; reader IDs/schema không đổi.

**Phụ thuộc:** P0. **Verification:** G1 migration/backup/storage-scope, G3 user flows. **PASS:** A/B/restore chọn đúng source, legacy+anon nguyên vẹn, crash từng write recover đúng, ds-empty không operation. **FAIL:** chỉ count hoặc đóng dialog mà không đối chiếu raw.

## 7. Checkpoint P2 — Cloud snapshot, catalog và planner

**Mục tiêu:** build intent từ source frozen và cloud thật, giữ account pending/conflict.

**Files:** **NEW FILE** `src/services/anonymousDataSnapshot.ts`; `src/services/anonymousDataMigration.ts`, `src/services/anonymousDataMerge.ts`, `src/services/syncPullCoordinator.ts` (chỉ helper fetch/pagination), `src/services/syncLocalApply.ts` (chỉ export pure conversion nếu dùng), `src/services/syncUnresolved.ts`, `tests/unit/anonymous-data-merge.test.ts`, `tests/unit/anonymous-data-migration.test.ts`, `tests/unit/sync-pull.test.ts`.

**Tái sử dụng:** SyncTransport snapshot/page/history APIs, SupabaseSyncTransport, cursor validation, validateDomainPayload, resolveChapterId/novelRepository.getChapter, getAllMutationsForUser/listConflicts.

**Thay đổi:**

1. Executor nhận transport/signal nhất quán với engine. Fetch đầy đủ 5 revisioned domains từ đầu (`lastCompletedCutoff: null`) và history API riêng. Validate cursor tiến, hasMore, duplicate/domain/entity/revision/payload từng page. Không mutate cache/pull cutoff. Page fail/abort ⇒ incomplete, không fallback empty cache để tạo intents.
2. Network ngoài write lock. Trước commit check UID/generation/source checksum/pending+conflict snapshot. Có đổi thì replan phần chưa persist hoặc attention; không thay payload intent đã enqueue.
3. Planner nhận typed cloud snapshot + revision + pending/conflict explicit. Entity đang pending/conflict: giữ nguyên, trì hoãn migration entity đó tới khi resolve rồi reconcile lại; không lấy revision mới để bypass intent cũ.
4. Resolve chapter bằng catalog stable ID cho bookId/chapterNumber hợp lệ. Catalog unavailable ⇒ unresolved operation-scoped ID/payload nguyên vẹn. Thiếu fingerprint/UUID ⇒ local-only; không tạo chapterId từ số hay thay bookmark ID.
5. Local reading/history 0..100 → wire 0..1 đúng một lần; speech bỏ voiceURI chỉ ở wire. Timestamps lấy dữ liệu có thật, không dùng now để local thắng cloud. Reading/speech forward, chapter completed không downgrade, bookmark tombstone thắng stale, history cap theo server, settings theo key/revision. Domain validators/RPC hiện có phải giữ nguyên.
6. Mọi source record/raw hỏng có disposition và origin; dữ liệu không chọn vẫn retained archive. Không bỏ thầm record hoặc để payload invalid lên RPC.

**Component/flow:** snapshot module fetch-only → resolve/normalize → deterministic actions/unresolved/local-only; tái sử dụng thay vì gọi full pull cycle đang apply cache.

**Error/compatibility:** offline/page2 fail giữ source/backup; chưa đạt contract giữ local. Snapshot stale do concurrent writes được RPC/conflict xử lý, không hứa snapshot serializable. **Phụ thuộc:** P1.

**Verification:** G1 merge/migration/pull, G4 real-local. **PASS:** cache empty/cloud có progress+tombstone không bị overwrite; >100 rows pagination, percentages 0/0.5/1/50/100, mixed legacy/unresolved/raw có assertions. **FAIL:** chỉ mock cloud empty rồi coi đủ coverage.

## 8. Checkpoint P3 — Durable ledger, ACK và conflict outcomes

**Mục tiêu:** xác định từng intent sau outbox delete và resume không nhân đôi.

**Files:** **NEW FILE** `src/services/anonymousDataReceipts.ts`; `src/services/anonymousDataMigration.ts`, `src/services/syncTransaction.ts`, `src/services/syncOutbox.ts`, `src/services/syncConflictResolver.ts`, `src/services/syncUnresolved.ts`, `src/services/syncDomainTypes.ts`, `tests/unit/sync-transaction.test.ts`, `tests/unit/sync-outbox.test.ts`, `tests/unit/sync-conflict-resolver.test.ts`, `tests/unit/anonymous-data-migration.test.ts`.

**Tái sử dụng:** mutation envelopes, acquireWriteLock, capture/restore verified snapshots, acknowledgeAttempt, exact conflict guards, batch prepared/enqueued/completed journal.

**Thay đổi:**

1. Persist full ledger/IDs/payloads/source checksum/backup/operation binding trước enqueue. Receipt scope UID+mutationId; validate dataset/operation/immutable intent identity. Dùng canonical stable payload identity, không coi retry/attempt hoặc revision rebase là mutation mới.
2. Journal có submitted proof + exact archive ownership. Thu hẹp validateArchiveKeyAllowlist cho migration theo UID + dataset của chính operation; không cho dùng mọi user key hoặc dataset khác cùng UID làm archive, không cho điều khiển internal journal/pointer qua archive payload. Không overwrite journal cũ. Replay theo mutation/receipt proof: registered chưa submit được enqueue lần đầu; submitted mất không receipt ⇒ recovery/attention, không UUID mới hoặc completed giả.
3. Trong acknowledgeAttempt, sau UID/generation/lease guard và server result validation, ghi verified terminal receipt cùng transaction của apply/rebase/delete. Receipt nằm trong rollback snapshots/journal; crash quanh write/apply/delete phải recover. Không để receipt completed khi local apply rollback. Direct discard/legacy acknowledge không tự tạo success receipt.
4. Conflict chưa terminal. resolveKeepCloud chỉ ghi resolved-by-user sau exact action commit. resolveUseDevice liên kết replacement UUID vào intent gốc và chờ replacement ACK; enqueue chưa là success. applied_and_pruned ghi đúng status server, không hứa history record còn trên cloud.
5. Unresolved có stable logical ID và mutation UUID persist một lần khi resolve. Enqueue + remove unresolved có journal/receipt binding; reload/retry không sinh operation mới hoặc xóa record khác.
6. Receipt/journal malformed/UID mismatch/unknown version: preserve raw, recovery lock; không tự xóa để hết lỗi. Recovery validation hoàn tất trước mọi delete/restore.

**Component/flow:** receipt store hẹp; prepared → submitted → validated server outcome/user resolution → terminal receipt → reconcile operation. Không transport/queue/RPC mới.

**Error/compatibility:** queue thường không thuộc migration vẫn hoạt động, không backfill receipts toàn tài khoản. V1 đủ proof adopt UUID nguyên vẹn, missing ledger không tự completed. **Phụ thuộc:** P2.

**Verification:** G1 transaction/outbox/conflict/migration; G4 idempotent RPC. **PASS:** crash mọi ranh giới giữ một logical intent; failed rollback không giả ACK; A không đọc B; conflict action đúng mới terminal. **FAIL:** thay receipt bằng queue summary/absence.

## 9. Checkpoint P4 — Auto-resume, capacity và completion UI

**Mục tiêu:** migration tiến tới kết quả thật sau online/reload mà không bấm lại liên tục.

**Files:** `src/services/anonymousDataMigration.ts`, `src/services/storageScope.ts`, `src/services/syncEngine.ts`, `src/context/SyncProvider.tsx`, `src/context/PersistenceScopeProvider.tsx`, `src/context/AnonymousDataMigrationProvider.tsx`, `src/components/LocalDataMigrationDialog.tsx`, `src/components/AnonymousBackupRestore.tsx`, `tests/unit/anonymous-data-migration.test.ts`, `tests/unit/sync-engine.test.ts`, `tests/e2e/anonymous-data-migration.spec.ts`.

**Tái sử dụng:** scope selection/applied events, SyncChannel, online/outbox/pull events, generation guards, getCapacityUsage, P3 ledger/receipts.

**Thay đổi:**

- Sau explicit Merge và durable backup/frozen source/ledger/ownership handoff, chuyển user scope để drain kể cả chưa enqueue hết. Không đợi queue rỗng mới rời local scope. Toàn bộ nguồn vẫn ở owned archive.
- Một coordinator cho active UID, serialized operation bằng Web Lock; trigger startup/login/online/receipt/capacity/conflict resolution. Abort khi UID/generation đổi, cleanup listener/inflight, không tự kích setup loop. novel-storage-scope chỉ khi actual identity đổi.
- Batch vừa remainingItems/remainingBytes, tối đa 50; còn 3 slots thì enqueue ≤3, không chờ đủ 50 mãi. Một item vượt byte cap giữ attention/local-only với lý do. Không busy poll, không xóa pending/blocked cũ để có chỗ. Notify sau ledger/journal durable.
- Resume giữ frozen source/UUID/payload submitted; phần chưa persist đang chờ pending entity P2 có thể refresh snapshot riêng, giữ source binding.
- Completion đòi mọi record có disposition và mọi generated intent có terminal proof. Unresolved không synced. UI phân biệt đang chờ, conflict, còn local-only, recovery; không toast thành công hoặc tự đóng khi chưa xử lý xong. Local-only retained có lý do và Restore, không tuyên bố tất cả đã lên cloud.
- Finalize exact owned snapshots, không xóa key đã đổi hoặc dataset còn đang được ghi. Keep Local/Use Cloud completed chỉ là hoàn tất lựa chọn, không có nghĩa synced.

**Component/flow:** mở rộng coordinator/provider hiện hữu; trigger → reconcile → enqueue → engine → receipt → reconcile/UI. Không provider thứ hai.

**Error/compatibility:** không tự resume Keep Local thành Merge khi chưa consent; giữ account pending. **Phụ thuộc:** P1–P3.

**Verification:** G1 + G3/G4. **PASS:** 0/1/51/>1000 intents, 3 slots còn lại, byte limit, reload/offline/two tabs/A→B→A đều tiến hoặc blocked đúng; Keep Local không sync request. **FAIL:** người dùng phải mở dialog lại để tiến bình thường hoặc discard để queue hết.

## 10. Checkpoint P5 — Acceptance và handoff

**Mục tiêu:** bằng chứng full flow đủ cho Codex audit, không chỉ unit count.

**Files:** `tests/e2e/anonymous-data-migration.spec.ts`, `tests/e2e/auth-sync-real.spec.ts`, `tests/e2e/sync-client-concurrency.spec.ts`, `tests/e2e/sync-infrastructure.spec.ts`, `tests/e2e/reader-progress.spec.ts`, các unit migration/backup/merge nêu ở P1–P4; `docs/phase-6b6-verification-report.md`, `docs/codex-handoff-current-state.md`, `docs/phase-6b6-codex-fix-test-handoff.md`, `docs/phase-6b6-local-user-test-fixes.md`.

**Tái sử dụng:** real-local harness auth-sync-real, fixtures tests/fixtures/a01-compatible, regression config/scripts. Không test runner mới khi harness đủ; không component mới.

**Thay đổi:** tests gọi executor thật, kiểm tra storage/raw checksum/archive/receipt/outbox sau UI/reload. Fake transport cho deterministic failure; real-local riêng chứng minh transport/RLS. Report exact commit/diff, command/exit/count/skips và từng acceptance ID; sửa trạng thái COMPLETE mâu thuẫn. Handoff một báo cáo cuối, không chia lỗi thành prompt mới.

**Flow/error/compatibility:** unit/integration → regression → UAT → audit. Test fixture lỗi không chữa bằng ghi live data. **Phụ thuộc:** P0–P4. **Verification:** G1–G4 và matrix dưới. **PASS:** tất cả tiêu chí đóng, latest diff đã test, không ngoài allowlist. **FAIL/BLOCKED:** thiếu user flow hoặc skip real gate mà ghi PASS.

## 11. Test strategy và lệnh AG

**Lệnh nghiệm thu cuối khuyến nghị: `npm run test:phase6b5e` một lần khi Supabase Local sẵn sàng.** Runner hiện có đã gom G1–G4, publisher regression, lint/build/diff và bundle scan. Không chạy thêm từng gate bên dưới sau khi runner đã PASS. Nếu DB chưa sẵn sàng, chạy riêng phần độc lập và ghi G4 BLOCKED; danh sách dưới mô tả gate và lệnh debug, không yêu cầu chạy hai lần.

Không chạy lặp toàn bộ gate mỗi checkpoint. Viết case cùng thay đổi; khi debug chỉ suite liên quan. Sau P0–P4 chạy G1–G4 một lần trên final code. Nếu sửa tiếp, chỉ rerun phần bị ảnh hưởng và ghi bằng chứng còn hiệu lực. Codex chưa chạy test trong lượt lập plan này.

- **G1:** `npm run test:unit`. Package đã đăng ký các suite nêu trong plan. Không thêm unit file mới chưa đăng ký script.
- **G2:** `npm run lint`, `npm run build`, `git diff --check`. Scan production bundle theo logic sẵn trong `scripts/verify-phase6b5e.mjs`; không build lại chỉ để scan.
- **G3:** `npm run test:e2e:regression`. Cấu hình server riêng reuseExistingServer:false, phục vụ fixtures public/novels; không thay index truyện cá nhân. Port bận thì báo điều kiện chạy, không tự dừng server user. Debug riêng nếu cần: `npx --no-install playwright test --config playwright.phase6b5e.config.ts tests/e2e/anonymous-data-migration.spec.ts`.
- **G4:** Supabase Local/sandbox DB, tài khoản test; không reset DB có dữ liệu. Dùng env local theo setup hiện có, không in key/token trong report. Chạy `npm run test:db`; có DATABASE_URL/SUPABASE_DB_URL local hợp lệ chạy `npm run test:concurrency:required`; với VITE_SUPABASE_URL/VITE_SUPABASE_PUBLISHABLE_KEY local và `$env:REQUIRE_REAL_SYNC_E2E='1'`, chạy `npm run test:e2e:sync:real`. Harness đã có route fixtures/real-local guards. Thiếu env hoặc skipped = BLOCKED, không PASS.

Có thể chọn `npm run test:phase6b5e` thay các gate nó đã gom nếu runner bao phủ case mở rộng, không chạy runner này thêm sau khi đã chạy cùng gate. Email thật/hosted để online; DB local vẫn là gate task này.

### Developer/integration assertions

| ID | Setup → action | PASS observable |
|---|---|---|
| A01 | defaults only → mở dialog/Keep Local | không ds-empty operation/backup/outbox, đóng được |
| A02 | guest legacy+anon → Keep Local → ghi mới/reload/logout/login A | raw/IDs giữ nguyên, đúng local A, sync pause |
| A03 | A local, guest rỗng/thuộc B → restore/merge A | đúng source A; B không nhìn/nhập/restore A |
| A04 | cache rỗng/cloud có data+tombstone, page >100 | cloud policy/revision đúng, không overwrite từ empty cache |
| A05 | catalog thiếu rồi có lại | unresolved giữ identity, một generated intent với chapter ID thật |
| A06 | thiếu fingerprint/UUID/raw JSON lỗi | archive nguyên raw, UI lý do, không invalid RPC |
| A07 | fail mỗi write/read-back/rollback, kill tab | journal/proof retained, không xóa unrelated/pre-existing data |
| A08 | hai tabs/UID tranh guest, A→B→A sau await | một owner, callback cũ abort, không leak pointer/receipt |
| A09 | outbox 997 items + migration 51/>1000 | batch vừa capacity, drain/resume không bấm lại |
| A10 | ACK rồi crash quanh apply/receipt/delete | idempotent replay/recovery, không success giả/UUID mới |
| A11 | conflict Keep Cloud/Use Device, manual discard | đúng terminal receipt/replacement chain, discard không ACK |
| A12 | Use Cloud/Restore khi có pending account cũ | owned archive/guest sạch, pending intact, restore không cloud overwrite |
| A13 | production E2E globals + DEV harness | production không test path, DEV hoạt động |
| A14 | truyện thật/admin publishing sau regression | index/chunks không đổi, đọc được, admin form/non-admin denied |

Mỗi case cần seed riêng, thực thi đúng service/UI đang dùng, assertion sau reload và raw storage. Đóng dialog không phải bằng chứng dữ liệu an toàn. Existing Keep Local click-only test phải mở rộng.

### User acceptance tách riêng

Chỉ mời user thử Merge sau P1–P4 và real-local gate có bằng chứng. Chrome/Edge với A/B: A02/A03/A12; đọc Siêu cấp thần tướng chương 1/2 và Chinh Phụ Ngâm chương 1 từ thư viện và URL trực tiếp; reload không not-found giả; link Đăng truyện nhìn thấy, admin vào form, non-admin bị chặn. Đối chiếu dữ liệu có trước, không yêu cầu user clear storage. E2E fixture không thay thế phần này.

## 12. Risk → prevention → detection → recovery

- Xóa nguồn/local archive sai → exact key/scope+owner journal → checksum/read-back mismatch → giữ raw/backup và dừng finalize.
- Stale UI/UID đổi → unified discovery+generation trong lock → A03/A08 → abort callback/reload đúng UID.
- ACK mất/duplicate replay → durable ledger/receipt+UUID cố định → A10 → replay cùng intent hoặc recovery nếu thiếu proof.
- Partial/stale cloud snapshot → completeness/cursor+RPC revision authority → A04/page2 fail → giữ source, retry, không apply partial.
- Large data/quota → size-aware batch, backup một lần, không copy full dataset mỗi receipt → A09 → pending/attention, không xóa để lấy chỗ.
- Restore sót attempted key → planned intent trước setItem/startup recovery → A07 → verified rollback/recovery lock.
- Test phá catalog cá nhân → temp roots, không seed live index → A14/hashes → restore chỉ backup đã đối chiếu, không mock substitution.
- Bridge production → compile-time DEV guard → A13/bundle scan → block release, không sửa phân quyền.

## 13. Rollback/fallback

Code rollback về d989c04 chỉ sau snapshot raw storage mới và kiểm tra tương thích; ưu tiên revert commit cụ thể sau review, không reset --hard hoặc xóa thay đổi người dùng. Code cũ không hiểu receipt/metadata mới phải recovery/read-only, không replay tùy ý. Giữ nguyên raw backups/receipts. Không rollback cloud bằng delete rows đã ACK; phục hồi nội dung qua Restore local có lựa chọn riêng.

Runtime rollback chỉ keys/mutations journal chứng minh operation sở hữu, verify restore/remove. Key đã đổi khác snapshot thì dừng thay vì overwrite mới bằng cũ. Giữ protected backups và `.local-storage`/`.publisher`; index cá nhân có backup riêng `.local-storage/recovery-backups` ngoài Git. Không tự prune dữ liệu sau rollback.

## 14. Open decisions

Không có quyết định sản phẩm mới chặn task này: Keep Local/account archive/Restore local/local-only đã chốt. Receipt là chi tiết đáp ứng invariant, không đổi RPC. Hosting/domain/object storage/cơ chế a01 chưa chọn và không cần cho task này. Nếu cần thay SQL/RPC/stable ID hoặc retention/xóa mới, ghi OPEN DECISION với bằng chứng và hỏi user; không tự mở rộng allowlist.

## 15. Allowlist và phần giữ nguyên

Allowlist = hợp các existing files được ghi rõ ở P0–P5 và hai NEW FILES anonymousDataSnapshot.ts/anonymousDataReceipts.ts. Không bắt buộc sửa mọi file trong allowlist. Mỗi file đổi phải gắn checkpoint+test/invariant. Các tests migration/backup/merge ở P5 là ba file đã nêu đầy đủ ở P1/P2, không wildcard cho toàn thư mục.

Không dự kiến sửa: SQL/RPC/RLS migrations, Auth callback/AuthProvider, src/data/repository.ts, domain validators/transport contracts, ReaderPage/SpeechReaderProvider, Header/PublishStoryPage/Publisher, public catalog/fixtures, package-lock/package scripts, deployment config, app a01. Giữ nguyên artifact untracked docker, supabase/snippets/, test-data/, tests/concurrency/ đang có trên máy. Existing RLS tests được chạy; gap coverage schema phải báo cụ thể, không sửa policy production trong task này.


### Danh sách file được sửa/tạo (đối chiếu lần hai)

Existing files:

- `docs/codex-handoff-current-state.md`
- `docs/phase-6b6-codex-fix-test-handoff.md`
- `docs/phase-6b6-local-user-test-fixes.md`
- `docs/phase-6b6-verification-report.md`
- `src/components/AnonymousBackupRestore.tsx`
- `src/components/LocalDataMigrationDialog.tsx`
- `src/context/AnonymousDataMigrationProvider.tsx`
- `src/context/PersistenceScopeProvider.tsx`
- `src/context/SyncProvider.tsx`
- `src/main.tsx`
- `src/services/anonymousDataBackup.ts`
- `src/services/anonymousDataMerge.ts`
- `src/services/anonymousDataMigration.ts`
- `src/services/storageScope.ts`
- `src/services/syncConflictResolver.ts`
- `src/services/syncDomainTypes.ts`
- `src/services/syncEngine.ts`
- `src/services/syncLocalApply.ts`
- `src/services/syncOutbox.ts`
- `src/services/syncPullCoordinator.ts`
- `src/services/syncTransaction.ts`
- `src/services/syncUnresolved.ts`
- `tests/e2e/anonymous-data-migration.spec.ts`
- `tests/e2e/auth-sync-real.spec.ts`
- `tests/e2e/error-boundary.spec.ts`
- `tests/e2e/reader-progress.spec.ts`
- `tests/e2e/sync-client-concurrency.spec.ts`
- `tests/e2e/sync-infrastructure.spec.ts`
- `tests/unit/anonymous-data-backup.test.ts`
- `tests/unit/anonymous-data-merge.test.ts`
- `tests/unit/anonymous-data-migration.test.ts`
- `tests/unit/storage-scope.test.ts`
- `tests/unit/sync-conflict-resolver.test.ts`
- `tests/unit/sync-engine.test.ts`
- `tests/unit/sync-outbox.test.ts`
- `tests/unit/sync-pull.test.ts`
- `tests/unit/sync-transaction.test.ts`

NEW FILES:

- `src/services/anonymousDataReceipts.ts`
- `src/services/anonymousDataSnapshot.ts`

## 16. Final plan verification

Kết quả kiểm tra tĩnh lần hai ngày 2026-09-09:

- Existing files trong danh sách trên: tất cả tồn tại; hai module mới được đánh dấu NEW FILE, chưa có trong baseline.
- Các symbols snapshot APIs, runPullCycle, getCapacityUsage, acknowledgeAttempt, exact conflict resolvers, discovery/backup/restore/lock: đã mở lại và đối chiếu.
- Toàn bộ npm scripts trong plan có trong package.json; runner verify-phase6b5e thực sự gọi gate local DB, real sync, regression, publisher, lint/build và scan bundle. Không tạo lệnh giả.
- Dependencies P0 → P1 → P2 → P3 → P4 → P5 hợp lệ; mỗi checkpoint có files/logic/errors/compatibility/test/PASS-FAIL.
- Đã tìm lại reuse qua SyncPullCoordinator, syncLocalApply, transaction/outbox/conflict. Không thấy receipt store tồn tại sau outbox delete; chỉ đề xuất hai module mới cho khoảng trống đã xác minh.
- Đã bổ sung điểm phát hiện ở lần hai: scope initialization error loop/recovery gate và archive allowlist quá rộng cho một migration operation.
- Runtime, bundle sau implementation và Supabase Local phiên AG vẫn UNKNOWN, phải chạy gate; chưa chứng nhận tính đúng runtime từ plan. Static inspection không phải runtime PASS. AG bắt đầu bằng git status --short và xác nhận baseline d989c04, đọc plan này, hoàn thành một task P0–P5. Không audit lại toàn project, không làm lại phần đã đủ contract chỉ vì tên checkpoint giống plan cũ.
