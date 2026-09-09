# Phase 6B.6 — Implementation plan đợt 1

Ngày: 2026-09-08. Baseline: `8db4aaf`.

Trạng thái: quyết định sản phẩm đã được người dùng chốt; sẵn sàng giao AG triển khai theo checkpoint. Đây là plan, không phải báo cáo implementation hoặc bằng chứng test PASS.

## 1. Lệnh bàn giao cho AG

Thực hiện toàn bộ plan này trong **một task duy nhất**, với checkpoint nội bộ CP1–CP6. Flow: **Codex lập plan → AG code → Codex audit**. Không tách thành nhiều prompt. Hoàn thành kiểm chứng mỗi checkpoint trước khi tiếp tục; chỉ dừng khi có blocker, cần quyết định mới về dữ liệu/kiến trúc hoặc cần sửa ngoài allowlist.

Không audit lại toàn project. Không triển khai online. Không commit/push/deploy nếu chưa được yêu cầu riêng. Giữ nguyên các file ngoài phạm vi và các thay đổi có sẵn của người dùng. Khi hoàn thành, bàn giao diff, verification report và danh sách rủi ro còn lại cho Codex audit.

Người dùng đã cho phép tạo file plan này, dù skill implementation-planning mặc định không sửa repository trong bước planning. Sự cho phép này chỉ dành cho tài liệu plan; không phải yêu cầu implement trong task lập plan.

## 2. Executive summary

6B.5E và sửa đồng bộ Chrome/Edge đã commit tại `8db4aaf`, được người dùng test và xác nhận hoạt động. Code có account-scoped persistence, outbox, pull, conflict và recovery. Chưa có first-login anonymous ownership, ba lựa chọn nhập dữ liệu và restore UI.

Đợt này bổ sung lớp điều phối migration, dùng lại domain/transport/outbox hiện có. Dữ liệu khách phải được backup và đối soát trước khi chuyển ownership hoặc archive. Dữ liệu legacy chưa đạt cloud contract phải còn dùng/khôi phục được local; không tự đổi ID hay suy ra vị trí.

Kết quả mong muốn: người dùng chọn Merge, Use Cloud hoặc Keep Local Temporarily mà không mất dữ liệu, không rò dữ liệu A sang B và không làm regression baseline. Online cá nhân và a01 → a05 là mục tiêu sau cùng; đợt này giữ nguyên stable catalog/publishing contract để chuẩn bị cho các đợt đó.

## 3. Baseline, bằng chứng và phạm vi

### VERIFIED tại bước lập plan

- HEAD là `8db4aaf`; không có tracked diff trước khi tạo tài liệu này.
- `docs/phase-6b5e-verification-report.md` là báo cáo baseline. Không chạy lại test baseline trong bước planning.
- Các mục untracked có sẵn: `docker`, `supabase/snippets/`, `test-data/`, `tests/concurrency/`. Không chỉnh, xóa, move hoặc add chúng vào commit.
- Nguồn roadmap: `docs/phase-6b-implementation-plan-v6.md`, nhất là K–M và 6B.6/6B.7.
- `docs/codex-handoff-current-state.md` và `docs/phase-6b3-local-persistence.md` có bối cảnh cũ; code và báo cáo 6B.5E quyết định hiện trạng.
- Skill đã đọc: `.agents/skills/implementation-planning/SKILL.md`.

### Trong phạm vi

- Toàn bộ 6B.6: Merge/Use Cloud/Keep Local, anonymous ownership, verified backup, restore UI.
- 6B.7 liên quan: migration/merge, failure/recovery, account isolation, multi-context/offline, local RLS, regression và production bundle safety.
- Sửa tối thiểu những đường code trực tiếp cản trở các flow này, được nêu cụ thể bên dưới.

### Non-goals

- Email thật, hosted Supabase, hosted callback và kiểm tra thiết bị thật: chuyển sang đợt triển khai online.
- Không triển khai site, account deletion, a01 import, audio hosting hoặc Publisher.
- Không redesign sync engine, thay schema/RPC, thêm dependency hoặc refactor Reader trên diện rộng.
- Không reset DB, xóa Docker volume, destructive seed hoặc xóa toàn bộ localStorage.

## 4. Quyết định đã được người dùng chốt

### D1 — Keep Local Temporarily

Tiếp tục đọc/ghi dữ liệu khách trong khi vẫn đăng nhập, tạm dừng sync. Để bảo vệ account isolation, tạo bản local thuộc **UID + datasetId**, không tiếp tục dùng anonymous namespace chung sau khi đã claim.

- Backup → copy bản khách sang local scope thuộc A → verify → ghi ownership/choice → tạo anonymous sạch; toàn bộ chuyển tiếp phải có journal và recovery.
- Account cache/outbox/conflicts của A giữ riêng và không bị xóa.
- A reload/đăng nhập lại tiếp tục đúng bản local mới nhất.
- Logout dùng anonymous sạch; B không thấy bản local của A.
- Hiển thị “Đang dùng dữ liệu trên thiết bị — đồng bộ tạm dừng”, có đường mở lại lựa chọn.
- Khi Merge sau đó, dùng bản local mới nhất, gồm các thao tác phát sinh sau lần hoãn.
- Không phát sinh mutation từ write path của local scope. Pending outbox cũ của A được bảo toàn nhưng không gửi tiếp trong chế độ Keep Local.

### D2 — Use Cloud và Restore

- Use Cloud archive nguồn khách theo account vừa chọn, verify rồi tạo anonymous sạch; không upload guest data.
- Chuyển về account scope và sync hiện có. Không xóa pending/conflict cũ để ép cloud thắng.
- Restore tạo bản phục hồi local thuộc đúng UID; không ghi account cache/outbox/cloud.
- Nếu đã có bản local đang dùng, restore tạo bản riêng, không âm thầm thay thế.
- Muốn nhập bản restore vào account phải chọn Merge riêng.
- B không được thấy danh sách hoặc nội dung archive của A.

### D3 — Legacy chưa đạt cloud contract

- Giữ local và báo rõ chưa đồng bộ; không đổi bookmark ID, không fabricate fingerprint/chapter ID/vị trí.
- Thiếu catalog/stable chapter nhưng payload còn lại hợp lệ: unresolved retry.
- ID/fingerprint chưa đạt contract: giữ local với lý do cụ thể; không retry vô hạn.
- Không để pull ghi đè mất phần giữ local; nó nằm trong bản local/archive thuộc account, truy cập được qua UI.
- Có thể kết thúc với “Hoàn tất nhập phần tương thích — còn dữ liệu chỉ trên thiết bị”; không báo “đồng bộ toàn bộ”.

Không còn OPEN DECISION sản phẩm lớn tại thời điểm bàn giao. Nếu phát hiện điều kiện mới buộc đổi các quyết định này, báo lại trước khi làm phần phụ thuộc.

## 5. Current architecture và gap analysis

### VERIFIED flow hiện tại

`AuthProvider → PersistenceScopeProvider → SyncProvider → SpeechReaderProvider/Routes` trong `src/App.tsx`.

`PersistenceScopeProvider` gọi `migrateLegacyStorageToAnonymous`, đổi scope, gọi `initPersistence`, apply theme và phát các event để refresh UI. `SyncProvider` chỉ chạy cho authenticated UID khớp user scope; setup outbox/recovery/unresolved rồi khởi động `SyncEngine`.

| File/symbol hiện hữu | Existing → gap → thay đổi cần thiết |
|---|---|
| `src/services/accountStorageMigration.ts`: `migrateLegacyStorageToAnonymous` | Copy legacy → anonymous, giữ source và backup/journal; `target-conflict` không merge → cần inventory hai nguồn và operation ledger, tránh nhập lại legacy. |
| `src/services/storageScope.ts`: `buildScopedKey`, `getStorageScope`, `setStorageScope`, `STORAGE_DOMAINS` | Legacy/anonymous/user → thêm local scope UID+dataset và metadata/key builders, không đổi existing keys. |
| `src/services/storage.ts`: `progressStorage`, `initPersistence`, `CURRENT_SCHEMA_VERSIONS` | Có local validators nhưng có thể lọc invalid hoặc trả defaults → inventory phải đọc raw và báo disposition, không dùng filtered getters để chứng minh preservation. |
| `src/services/syncTransaction.ts`: `commitLocalAndEnqueue`, `recoverInterruptedTransactions` | Một key/mutation mỗi transaction → bổ sung batch journal cho migration, reuse write/enqueue validation. |
| `src/services/syncOutbox.ts`: `enqueueInternal`, `getAllMutationsForUser`, `notifyOutboxChanged` | Queue bền vững, cap 1.000 mutations/1 MiB, hỗ trợ deferNotification → batch có backpressure, không tăng cap. |
| `src/services/syncUnresolved.ts`: `resolveChapterId`, `getUnresolvedRecords`, `resolvePendingUnresolved`, `processResolvedRecord` | Resolve chapter từ `novelRepository.getChapter` → cần provenance/ledger migration và retry idempotent, không mất intent khi pull. |
| `src/services/syncDomainAdapters.ts`: `adaptReadingProgress`, `adaptSpeechProgress`, `adaptChapterState`, `adaptBookmark`, `adaptReadingHistory`, `adaptUserSetting` | Dựng payload gắn write path → tách helper pure tối thiểu để reuse; không gọi vòng lặp save* vốn ghi trước và enqueue async để nhập dataset. |
| `adaptSpeechProgress`, `processResolvedRecord` | Tham chiếu `device-speech-progress:v1`, khác canonical key → sửa đúng `STORAGE_DOMAINS.speech`/`speech-progress:v1`. |
| `src/services/syncDomainValidators.ts`: `validateDomainPayload` | Bookmark cloud cần UUID v4, reading cần fingerprint không rỗng; local rộng hơn → D3, không nới contract cloud. |
| `src/services/syncReconciler.ts`: `reconcilePulledEntity`, `reconcileReadingHistorySnapshot` | Bảo vệ pending/conflict khi pull, không merge anonymous → thêm pure merge planner, giữ reconciler hiện tại. |
| `src/services/supabaseSyncTransport.ts`: `SupabaseSyncTransport.getSnapshotCutoff/listDomainPage/getReadingHistorySnapshot` | Có validated paginated fetch → reuse cho preflight, không dùng cache để kết luận cloud empty. |
| `src/services/syncLocalApply.ts`: `applyValidatedServerCurrent`, `notifyDomainChange`, snapshot helpers | Có normalization updatedAt, phần trăm và speech canonical → giữ nguyên remediation Chrome/Edge. |

### Source of truth

- Anonymous/local-deferred chưa nhập: dữ liệu local theo scope và raw snapshot/manifest.
- Account: server quyết định revision/conflict; local giữ cache và pending/unresolved intent chưa được server nhận.
- Book/chapter identity: catalog Phase 6A.
- Backup: phục hồi local, không có nghĩa rollback server.

### Constraints và UNKNOWN

- VERIFIED: localStorage không cung cấp transaction nhiều key. Journal/read-back/recovery là bắt buộc.
- VERIFIED: `acquireWriteLock` dùng Web Locks nếu có, fallback lease localStorage. Không coi fallback là atomic cross-account claim.
- VERIFIED: backup Phase 4 và scope migration có format/retention khác nhau; không gom lại hoặc đổi toàn bộ.
- UNKNOWN: dữ liệu thật của người dùng có bao nhiêu record, bao nhiêu legacy invalid/cloud-incompatible. Không đọc profile trình duyệt riêng để đoán; inventory runtime phải báo đúng.
- UNKNOWN: browser mục tiêu có hỗ trợ khóa đủ mạnh hay không. Nếu không bảo đảm exclusive claim/commit, operation mới fail closed, giữ dữ liệu và giải thích; không âm thầm dùng cơ chế yếu rồi báo an toàn.

## 6. Proposed architecture và invariants

Thêm migration orchestration quanh persistence/sync hiện tại. Không tạo sync engine/RPC riêng.

Flow: `auth resolve → dataset ownership/recovery → cloud preflight → consent → verified backup → manifest → local+intent batches → normal sync → reconcile outcomes → archive/rotate`.

Provider tree đề xuất: `AuthProvider → AnonymousDataMigrationProvider → PersistenceScopeProvider → SyncProvider → SpeechReaderProvider/Routes`.

Provider mới sở hữu choice/operation; PersistenceScopeProvider vẫn là nơi chuyển active storage scope. Không cho hai provider cùng tự đổi scope. Auth routes phải còn hoạt động khi onboarding/recovery đang chờ; không chặn callback/reset bằng vòng chờ cloud.

### New components có lý do cụ thể

- `anonymousDataMigration.ts`: ownership/state machine/manifest, hiện chưa có coordinator cấp dataset.
- `anonymousDataBackup.ts`: backup có owner/key allowlist và restore local; backup cũ không đáp ứng ownership.
- `anonymousDataMerge.ts`: pure planner, hiện reconciler chỉ xử lý cloud pull.
- `AnonymousDataMigrationProvider`, `LocalDataMigrationDialog`, `AnonymousBackupRestore`, CSS: nối choice với UX, không đưa fixture/CLI format thành user flow.

### State machine mới

`discovering → awaiting-choice → preparing → importing → pending-sync → completed`; nhánh `deferred`, `needs-attention`, `recovery`.

Manifest versioned chứa operationId, datasetId, UID, source checksum/version, consent, backup references, batch stage, record dispositions và mutation IDs đã cấp. Retry cùng intent giữ ID. Local scope có key đề xuất `novel-reader:local:<uid>:<datasetId>:<domain>`; giữ nguyên các prefix legacy/anonymous/user đang tồn tại. Validate UID và dataset ID, không cho key injection. Metadata là authority; không dựa vào prefix không thôi để quyết định quyền restore.

### Invariants bắt buộc

1. Không upload anonymous khi chưa consent Merge. Cloud lỗi/offline là unknown, không phải empty.
2. Dataset thuộc A không được import/restore/read bởi B hoặc logged-out UI; deferred marker theo UID+datasetId.
3. Không sinh book/chapter ID từ số chương; không đổi bookmark ID hoặc fabricate fingerprint.
4. Reading/speech độc lập; migration không tự thành explicit rewind/seek; completed không regression; tombstone không resurrect.
5. Giữ account pending/conflicts/unresolved/revisions. Merge phải xét account local intent, không chỉ cloud snapshot.
6. Giữ local phần trăm 0..100, wire 0..1 và mapping clientMutatedAt → updatedAt.
7. Chỉ sync setting allowlist hiện tại: fontSize/theme/width/preferredVoiceLocale; không thêm setting contract. Device voiceURI, audio mock và transient player state không upload.
8. Backup allowlisted data, không quét sao chép toàn localStorage/session/token. Checksum phục vụ integrity, không phải authentication/encryption.
9. Không báo synced khi chỉ enqueue. Không lấy việc mutation biến mất khỏi queue làm bằng chứng duy nhất đã nhận server.
10. Guard UID/auth generation/scope/operation/lock sau await và ngay trước write/send/apply/ack. Không giữ write lock qua network request.
11. Giữ journal/recovery backup khi lỗi; không tự xóa corrupt record. Phải đối soát mọi source record.
12. Archive còn dữ liệu chưa giải quyết không bị prune như backup hết hạn thông thường.

### Merge policy

| Domain | Policy |
|---|---|
| Reading | Chọn tiến độ tiến hơn khi đủ bằng chứng; không automatic rewind. Không đủ thông tin so sánh thì giữ source local và báo cần xử lý. Server contract hiện tại quyết định kết quả cuối; không sửa SQL để áp một comparator mới. |
| Speech | Chapter/paragraph độc lập reading; giữ thuộc tính thiết bị local. |
| Chapter states | Union theo stable entity; completed thắng reading. |
| Bookmarks | Merge theo ID; không dedupe vị trí làm mất note. Account/cloud tombstone thắng stale source. Collision cùng ID khác nội dung: giữ source trong archive, không tự tạo ID mới hoặc âm thầm overwrite. |
| History | Theo book và visitedAt gốc, active cap 200; phần ngoài cap còn trong archive. Không đổi visitedAt thành thời điểm migration. |
| Settings | Chỉ key có thật trong source, không upload fallback defaults; account đã có key thì giữ account và bảo toàn source trong archive. |
| Audio/player/device-only | Giữ local/archive; không thêm sync domain. |

Cloud preflight dùng full enumeration riêng với lastCompletedCutoff=null, pagination/validation hiện có; không advance watermark của normal sync. Đây không phải DB transaction snapshot xuyên nhiều request: dữ liệu cloud có thể đổi; revision/RPC/conflict hiện có xử lý stale state. Không hứa cloud snapshot tuyệt đối đứng yên.

## 7. Checkpoints implementation

Mọi tên API mới bên dưới là **proposed**, không phải symbol hiện hữu. Không chạy test của file mới trước khi tạo. Lệnh dùng runner/scripts đã xác minh trong package.json.

### CP1 — Inventory, scope và ownership

**Objective:** phân biệt nguồn, tạo identity bền vững và eligibility đúng account mà chưa nhập dữ liệu.

**Files affected:** sửa `src/services/storageScope.ts`, `src/services/accountStorageMigration.ts`, `tests/unit/account-storage-migration.test.ts`, `package.json`; NEW FILE `src/services/anonymousDataMigration.ts`, `tests/unit/anonymous-data-migration.test.ts`.

**Reuse:** buildScopedKey/STORAGE_DOMAINS, CURRENT_SCHEMA_VERSIONS, migrateLegacyStorageToAnonymous.

**Exact changes:** thêm local scope UID+datasetId và key builders/metadata types; tạo inspectAnonymousDataset, validateMigrationManifest, getMigrationEligibility. Đọc raw bằng explicit scope, không tạm đổi global scope. Phân loại từng record: compatible, catalog-unresolved, local-only incompatible, corrupt. Defaults/journal không tự là dữ liệu cần import. Legacy và anonymous đồng thời tồn tại phải có provenance riêng; không tự merge hoặc nhập lại nguồn đã xử lý. Metadata hỏng không reset thành dataset mới.

**Data flow:** raw source → inventory/dispositions → identity/eligibility. Không enqueue.

**Error/compatibility:** JSON hỏng/future schema → needs-attention/read-only phù hợp, giữ raw; key cũ và legacy source giữ nguyên. Account-owned local chỉ UID tương ứng được mở. Chưa claim chỉ vì đăng nhập.

**Dependencies:** None.

**Verification:** `npx tsx --test tests/unit/anonymous-data-migration.test.ts tests/unit/account-storage-migration.test.ts`.

**PASS:** reload giữ datasetId; A/B eligibility đúng; raw invalid được đếm; legacy target-conflict giữ cả hai nguồn; discovery không tạo domain mutations. **FAIL:** auto-import/claim khi login, source bị mất, lỗi đọc bị coi empty.

### CP2 — Verified backup/restore/recovery

**Objective:** có bản phục hồi hợp lệ trước mọi overwrite/rotation.

**Files:** NEW FILE `src/services/anonymousDataBackup.ts`, `tests/unit/anonymous-data-backup.test.ts`; sửa file mới anonymousDataMigration.ts và package.json.

**Reuse:** scoped key validation, recovery mode và journal/read-back pattern hiện có. Không gọi raw legacy restore để ghi vào active user namespace.

**New API:** createVerifiedDatasetBackup, listRestorableDatasetBackups, restoreDatasetBackup, recoverInterruptedDatasetOperation.

**Exact changes:** envelope version/owner/dataset/time/entries/checksum; allowlist key và scope; kiểm tra source/target; estimate bytes → prune eligible backups → write → exact read-back/content validation. Tối đa 3 completed recovery backups, hết hạn 30 ngày; referenced/incomplete recovery backups và unresolved archives được bảo vệ. Nếu không thể tạo backup mà giữ recovery, dừng; không tăng cap tùy tiện. Restore sang local scope mới; nếu thay thế target thì backup target trước. Validate lại owner tại service boundary, không chỉ UI. Recovery phải read-back từng key và giữ journal khi restore lỗi.

**Data flow:** allowed raw entries → verified envelope → operation writes; restore → new UID-owned local dataset, không account/outbox/cloud.

**Error/compatibility:** quota/permission/checksum/schema/key mismatch dừng trước destructive writes; rollback fail → recovery. Không đổi format/retention backup Phase 4/6B.3. Backup legacy thiếu owner không được tự gán cho UID đang login để restore.

**Dependencies:** CP1.

**Verification:** `npx tsx --test tests/unit/anonymous-data-backup.test.ts tests/unit/account-storage-migration.test.ts`.

**PASS:** inject failure từng write stage vẫn giữ nguồn hoặc recovery có bằng chứng; A backup không restore bởi B; referenced backup không prune; restore không enqueue. **FAIL:** mutate trước verify, mất journal/backup, restore arbitrary key/UID.

### CP3 — Merge planner và payload compatibility

**Objective:** kế hoạch nhập có disposition đầy đủ cho mỗi source record, chưa gửi mutations.

**Files:** NEW FILE `src/services/anonymousDataMerge.ts`, `tests/unit/anonymous-data-merge.test.ts`; sửa `src/services/syncDomainAdapters.ts`, `src/services/syncUnresolved.ts`, `tests/unit/sync-domains.test.ts`, package.json.

**Reuse:** domain payload types, validateDomainPayload, resolveChapterId, getDomainMetadata, transport fetch APIs. Không gọi loop progressStorage.save*.

**Exact changes:** buildAnonymousMergePlan pure từ source/account/cloud; tách helper payload tối thiểu dùng chung với adapters; sửa speech adapter và processResolvedRecord sang canonical speech key. Kiểm tra phần trăm history ở unresolved path, normalize đúng một lần. Giữ mutation provenance/intent liên quan operation. Account pending/conflict không bị overwrite. Stable chapter thiếu thì unresolved; ID/fingerprint incompatible giữ local với lý do, không fabricate. Merge settings không upload default; chapter/audio/speech/bookmark/history preservation có test riêng.

**Data flow:** inventory + account intents + validated cloud pages → actions/payloads/local-only records; chưa write source/target hoặc advance sync watermark.

**Error/compatibility:** cloud partial/error → không kết luận empty; source giữ nguyên. Comparator không mở rộng SQL contract; stale cloud xử lý bởi sync hiện có. Không nới validator để cho payload lỗi qua.

**Dependencies:** CP1; dùng backup CP2 trước khi apply (CP3 bản thân là pure).

**Verification:** `npx tsx --test tests/unit/anonymous-data-merge.test.ts tests/unit/sync-domains.test.ts`.

**PASS:** mọi record có disposition; speech key đúng; D3 giữ nguyên ID/raw; không rewind/tombstone resurrection; cloud unknown không auto-merge; percentage round-trip đúng. **FAIL:** silent filtering, duplicate ID mới mỗi retry, dùng defaults như source.

### CP4 — Batch commit, isolation và sync gate

**Objective:** import/claim/rotation an toàn qua crash, nhiều tab, account switch và outbox cap.

**Files:** sửa file mới anonymousDataMigration.ts; `src/services/syncTransaction.ts`, `src/services/syncUnresolved.ts`, `src/context/SyncProvider.tsx`, `src/services/syncEngine.ts`, `tests/unit/sync-transaction.test.ts`, `tests/unit/sync-engine.test.ts`, các unit mới CP1/CP3.

**Reuse:** acquireWriteLock, enqueueInternal với deferNotification, existing outbox/recovery, getAuthGeneration, metadata, engine stop/abort. Không sửa SQL.

**Exact changes:** thêm commitMigrationBatch trong transaction layer cho local changes + outbox/unresolved intent + manifest advancement. Stage journal có before/after và read-back từng key. Không lồng commitLocalAndEnqueue vào cùng write lock gây deadlock. Batch theo cap thực tế và lượng queue đang có; đầy thì checkpoint/backpressure, cho sync drain các batch committed rồi tiếp tục. Không giữ sync gate suốt toàn operation nếu điều đó ngăn drain; gate khóa đoạn commit/recovery, Keep Local là gate dài hạn riêng.

Claim/rotation serialize theo dataset rồi account theo lock order thống nhất. Nếu thiếu khóa đủ an toàn, fail closed cho operation mới. Network/resolution ở ngoài lock; trước commit đọc lại UID/generation/scope/source checksum/version/operation và snapshot target. Source đổi thì hủy plan cũ và replan, không xóa dữ liệu tab khác mới ghi. Write trong anonymous tab phải không thể xen vào destructive rotation mà bị mất; nếu không bảo đảm exclusivity thì giữ nguyên nguồn, không rotate. Không coi localStorage check-then-set là compare-and-swap.

Manifest lưu IDs để retry cùng intent; không tạo mutation trùng khi crash sau enqueue. Notify sau verified commit. Account pending/conflicts cũ giữ nguyên. Migration unresolved/local-only source phải còn trong owned dataset khi pull; chỉ materialize vào account khi có durable intent bảo vệ. Nếu unresolved chuyển thành mutation, thao tác chuyển trạng thái và intent cũng journal/idempotent.

SyncProvider/engine kiểm tra gate ở start/send/apply/ack, không chỉ React state. Dừng/abort/quiesce request trước scope transition; server có thể đã nhận request cũ, nhưng late response không được apply vào local scope mới. Reconcile sau khi trở lại account mode. Guards nằm trong critical section sau khi chờ lock.

Completion đối soát metadata/server outcome và ledger; mutation biến mất không đủ chứng minh accepted. Nếu không chứng minh được, giữ pending/needs-attention, không archive mất nguồn. completed-compatible có thể còn local-only archive theo D3; UI phải nói rõ.

**Data flow:** prepared manifest → bounded journaled batches → normal queue/RPC → verified outcomes → owned archive/clean anonymous. Keep Local chỉ copy/claim/scope switch, không enqueue.

**Error/compatibility:** rollback batch chưa publish, giữ exact IDs và journal; server partial success → resume/reconcile, không xóa local để giả rollback cloud. Không restore toàn account snapshot đè các writes khác. Restore failure khóa recovery bền qua reload.

**Dependencies:** CP2 + CP3.

**Verification:** `npx tsx --test tests/unit/anonymous-data-migration.test.ts tests/unit/sync-transaction.test.ts tests/unit/sync-engine.test.ts tests/unit/anonymous-data-merge.test.ts`.

**PASS:** double-click/two tabs một operation; hai account không cùng claim; >1.000 records chạy nhiều batch hoặc dừng an toàn không mất record; crash từng stage không duplicate; delayed A response không vào B; outbox cũ giữ nguyên; lock fallback không giả an toàn. **FAIL:** deadlock, queue cap bị tăng để né lỗi, rotate làm mất anonymous write mới, báo synced chỉ vì enqueue.

### CP5 — Onboarding, Keep Local và restore UI

**Objective:** user thực hiện đủ ba lựa chọn và restore qua UI thật.

**Files:** sửa `src/App.tsx`, `src/context/PersistenceScopeProvider.tsx`, `src/context/SyncProvider.tsx`, `src/components/AccountMenu.tsx`; NEW FILE `src/context/AnonymousDataMigrationProvider.tsx`, `src/components/LocalDataMigrationDialog.tsx`, `src/components/AnonymousBackupRestore.tsx`, `src/components/LocalDataMigration.css`, `tests/e2e/anonymous-data-migration.spec.ts`.

**Reuse:** useAuth, scope/persistence initialization, theme/event refresh, normal sync/conflict UI.

**Exact changes:** provider tree theo mục 6; state khởi tạo keyed UID+dataset. Cloud empty/local present đề nghị Merge; cloud present/local empty dùng account; cả hai present đủ 3 lựa chọn; offline cloud unknown cho hoãn/Keep Local, không giả empty. Hiển thị counts/dispositions, progress và lý do chưa đồng bộ. Menu có mở lại choice và restore. Recovery có đường restore ngay cả khi Reader bị chặn. Auth callback/reset routes vẫn truy cập được.

D1: owned local scope phân biệt kind user; account sync dừng; app đọc/ghi đúng bản local mới nhất; logout anonymous sạch; A trở lại resume. D2: Use Cloud không hủy account intents; restore local-only không upload, có thông tin source/time/impact trước xác nhận. D3: có đường mở bản local còn records chưa tương thích. Dialog keyboard/focus hợp lệ, không chồng conflict dialog; scope change unmount/reset private speech state trước render.

**Data flow:** user choice → coordinator operation → verified scope transition → reader/UI events. Không direct Supabase call từ dialog.

**Error/compatibility:** cancel giữ dữ liệu và không upload; cloud error retry; restore error không báo success. Giữ Continue/BookDetail update không cần reload của baseline.

**Dependencies:** CP4.

**Verification:** `npx playwright test tests/e2e/anonymous-data-migration.spec.ts --config playwright.phase6b5e.config.ts`.

**PASS:** mỗi choice qua reload; Keep Local writes không mutation/network sync; A/B isolation cả list backups; Use Cloud archive và anonymous sạch; restore không upload; source mới nhất được Merge sau defer; focus/accessibility và callback route không bị chặn. **FAIL:** anonymous chung chứa dữ liệu đã claim, transient account data lóe lên, private speech còn chạy sau scope change.

### CP6 — Verification cuối và handoff

**Objective:** bằng chứng đủ cho Codex audit, phân biệt local automated/manual/online deferred.

**Files:** sửa `tests/e2e/auth-sync-real.spec.ts`, `tests/e2e/auth-sync.spec.ts` (chỉ thêm case account-switch liên quan), `docs/codex-handoff-current-state.md`; NEW FILE `docs/phase-6b6-verification-report.md`.

**Reuse:** Supabase Local harness, existing regression config, pgTAP suite, production scanner rules trong scripts/verify-phase6b5e.mjs.

**Exact changes:** real local test anonymous Merge → cloud → second context converge, account A/B denial và Keep Local/restore không upload. Fixtures disposable chỉ cho developer tests. Không dùng mock để kết luận RLS PASS. Report exact commands, commit/diff, counts, failures/skips, manual result và preservation matrix. Handoff sửa phần trạng thái liên quan, không rewrite lịch sử không liên quan.

**Dependencies:** CP1–CP5.

**Commands đã có:**

```powershell
npm run test:unit
npm run test:e2e:regression
npm run test:e2e:sync:real
npm run test:db
npm run lint
npm run build
git diff --check
```

Real tests cần Supabase Local và VITE_SUPABASE_URL/VITE_SUPABASE_PUBLISHABLE_KEY đúng local; REQUIRE_REAL_SYNC_E2E=1 để thiếu môi trường phải fail, không SKIP thành PASS. Lấy cấu hình bằng cách của harness hiện có, không log secret. Không reset DB/volume. Cleanup chỉ account/rows disposable do test tạo.

Production scan: sau build, dùng cùng forbidden rules hiện có (__E2E_MODE__, __E2E_SYNC_TRANSPORT__, mock/fake tokens, service-role, value-shaped sb_secret_); đọc dist bằng công cụ read-only. Scanner hiện là hàm nội bộ trong script aggregate, không giả có standalone npm command. Không chạy cả aggregate chỉ để scan; thực hiện kiểm tra tương đương và ghi evidence trong report.

**PASS:** các gate liên quan PASS, real local không skip, không file ngoài allowlist bị đổi, không test hooks/secret trong production bundle. **FAIL:** chỉ mock security, xóa/reset dữ liệu thật, skipped required gate hoặc baseline regression.

## 8. Test strategy và acceptance matrix

Planning không chạy test. AG chỉ chạy focused test tại checkpoint, cuối task một lượt tổng hợp; không lặp các suite đã pass nếu không có code mới/failure/concern. Không dùng test:phase6b5e làm gate mặc định vì nó kéo Publisher không thuộc phạm vi.

### Developer/unit/integration

| Setup → action | Expected/PASS | FAIL |
|---|---|---|
| Legacy + anonymous + account pending → inspect/plan | Mỗi nguồn/disposition rõ, không overwrite | Bỏ nguồn target-conflict hoặc nhập lại legacy |
| Reading/speech/chapter/bookmarks/history/settings → Merge | Domain policy đúng, IDs/timestamps preserved | Rewind, lost note, resurrection, defaults upload |
| Invalid UUID/fingerprint thiếu → Merge | Local-only có lý do, raw còn truy cập được | Silent drop, fabricated value |
| Catalog unavailable → reconnect | Durable unresolved rồi một intent hợp lệ | Lost record/duplicate intent |
| Quota/read-back failure → backup/commit/restore | Dừng an toàn hoặc recovery có journal | Ghi tiếp dù backup lỗi |
| Kill/reload từng stage | Resume/rollback verified, IDs stable | Duplicate hoặc missing data |
| Hai tabs/hai accounts + delayed response | Một owner, guards chặn late apply | Cross-account claim/apply |
| Dataset vượt queue cap | Batches/backpressure, mọi record accounted | Truncation hoặc vô hạn tight loop |
| Crafted backup key/owner/schema | Reject, không mutate target | Arbitrary key write hoặc B đọc A |
| Source write giữa preflight/rotation | Replan hoặc giữ nguồn, không mất mới | Xóa write mới của tab khác |

### User acceptance — không thay bằng fixtures/service calls

1. Tạo progress, speech, bookmark/note, history và settings qua Reader khi guest.
2. Login, chọn Merge; kiểm tra Continue/bookmarks/settings và trạng thái record chờ; context thứ hai thấy phần đã sync.
3. Với dataset mới, chọn Keep Local; tiếp tục đọc/ghi, reload, logout/login lại; nội dung mới còn, sync tạm dừng. Chọn Merge sau đó nhập đúng bản mới nhất.
4. Với dataset mới, chọn Use Cloud; không upload guest, có archive, logout dùng anonymous sạch.
5. Mở restore UI; restore tạo local copy dùng được, cloud không đổi. B không thấy bản của A.
6. Offline/reconnect, cancel/retry và keyboard focus; UI không báo success giả, reading/speech độc lập.

Manual verification required cho thao tác nghiệm thu người dùng trực tiếp; report tách khỏi Playwright kết quả tự động.

### Regression

- test:unit và test:e2e:regression cuối task bao phủ existing Phase 1–6A/account/conflict.
- Giữ reading/speech key, updatedAt, percent conversion và Continue link update không reload.
- RLS kiểm chứng bằng test:db trên Supabase Local thật; đây không phải chứng nhận hosted.
- Không rerun Publisher/no-rebuild nếu code/data của chúng giữ nguyên và không phát hiện liên hệ mới.

### Deferred — online deployment acceptance

Email confirmation/reset thật; hosted URLs/redirect/callback; hai thiết bị vật lý; hosted conflict và recovery/restore behavior. Ghi `DEFERRED — ONLINE ACCEPTANCE`, không tự báo PASS, không chặn hoàn tất đợt local này chỉ vì chưa triển khai online.

## 9. Risks, safeguards và rollback

| Risk | Prevention → detection → recovery |
|---|---|
| Partial writes/data loss | Before snapshots + journal + read-back → inject failure từng stage → rollback batch chưa publish hoặc recovery giữ journal. |
| Server nhận một phần | Stable mutation IDs/ledger → đối soát server outcome → resume/reconcile; không dùng local restore để giả rollback server. |
| ID instability/duplicate | Không đổi source IDs; intent ID persistent → retry tests → giữ source/needs-attention nếu không chứng minh result. |
| Stale source/concurrency | Dataset lock, account lock order, version checks → multi-tab races → replan/không rotate khi không an toàn. |
| Quota/memory/large data | Byte estimate, paginated cloud read, bounded batches, index một lần thay vì scan toàn queue cho từng record → boundary tests → backpressure hoặc safe stop. |
| Wrong account restore | UID/dataset ownership + allowlisted key validation → service-level attack tests → reject không write. |
| Corrupt/future schema | Validate raw + manifest → no silent filtering tests → giữ source và recovery/local read-only. |
| Backup pruning | Bảo vệ active references/unresolved archive → retention tests → từ chối operation nếu không đủ chỗ. |
| Baseline regression | Chỉ allowlist, giữ canonical normalization/events → regression/real context → forward-fix hoặc rollback có kiểm soát. |

Rollback local tự động chỉ áp dụng phạm vi batch/journal chưa publish; exact read-back và không đè writes mới hơn. Khi RPC đã nhận, resume và conflict handling là đường mặc định, không xóa rows để hoàn tác.

Rollback code về 8db4aaf không tự rollback persisted state: baseline không hiểu local dataset ownership/manifest mới. Trước rollback phải dừng migration/sync, bảo toàn archives/manifest, giải quyết operation chuyển tiếp và xác minh account/anonymous routing. Ưu tiên forward-fix. Không checkout baseline rồi mở app nếu unresolved operation có thể gây lộ/mất dữ liệu. Không xóa toàn localStorage/DB.

Rollback success: từng source/target raw đối soát được; outbox/metadata/conflict không bị mất; A/B isolation và reader mở đúng scope; server partial effects được báo rõ.

## 10. File impact allowlist hợp nhất

Các đường dẫn dưới đây tương đối với repository `C:\a05`. Existing files đã được xác minh tồn tại trong planning. NEW FILE là đề xuất chưa có ở baseline.

### Existing files dự kiến sửa

- `src/services/storageScope.ts` — local scope/key builders.
- `src/services/accountStorageMigration.ts` — provenance/legacy conflict integration.
- `src/services/syncDomainAdapters.ts` — pure payload reuse và speech canonical key.
- `src/services/syncUnresolved.ts` — migration provenance/idempotent retry/canonical payload.
- `src/services/syncTransaction.ts` — migration batch journal.
- `src/services/syncEngine.ts` — operation gate tại runtime boundaries.
- `src/context/SyncProvider.tsx` — gate/lifecycle.
- `src/context/PersistenceScopeProvider.tsx` — owned local routing/recovery.
- `src/App.tsx` — provider integration.
- `src/components/AccountMenu.tsx` — reopen choice/restore entry.
- `package.json` — đăng ký unit test mới, không thêm dependency.
- `tests/unit/account-storage-migration.test.ts`.
- `tests/unit/sync-domains.test.ts`.
- `tests/unit/sync-transaction.test.ts`.
- `tests/unit/sync-engine.test.ts`.
- `tests/e2e/auth-sync-real.spec.ts`.
- `tests/e2e/auth-sync.spec.ts` — chỉ bổ sung regression liên quan nếu cần.
- `docs/codex-handoff-current-state.md` — trạng thái 6B.6/online deferred.

### NEW FILES

- `src/services/anonymousDataMigration.ts`.
- `src/services/anonymousDataBackup.ts`.
- `src/services/anonymousDataMerge.ts`.
- `src/context/AnonymousDataMigrationProvider.tsx`.
- `src/components/LocalDataMigrationDialog.tsx`.
- `src/components/AnonymousBackupRestore.tsx`.
- `src/components/LocalDataMigration.css`.
- `tests/unit/anonymous-data-migration.test.ts`.
- `tests/unit/anonymous-data-backup.test.ts`.
- `tests/unit/anonymous-data-merge.test.ts`.
- `tests/e2e/anonymous-data-migration.spec.ts`.
- `docs/phase-6b6-verification-report.md`.

Tài liệu plan này được tạo bởi Codex theo yêu cầu người dùng. AG không sửa nội dung scope/acceptance để làm cho implementation thiếu đạt PASS.

### Files not expected to change

Mọi file ngoài allowlist, đặc biệt: package-lock.json; src/services/storage.ts; src/services/syncLocalApply.ts; syncReconciler.ts; syncOutbox.ts; syncWriteLock.ts; supabaseSyncTransport.ts; conflict resolver/store; Auth callback/email implementation; BookDetailPage.tsx; ReaderPage.tsx; useReadingPosition.ts; SpeechReaderProvider.tsx; src/data/repository.ts; models/catalog; supabase/migrations và tests SQL hiện có; Publisher; novel content; baseline report; scripts/verify-phase6b5e.mjs; Playwright configs; a01 và toàn bộ untracked đã liệt kê.

Nếu bằng chứng implementation cho thấy phải sửa ngoài allowlist (ví dụ một write path không thể bảo vệ rotation qua integration hiện tại), AG phải báo exact file/symbol, vấn đề, proposed minimal diff và tác động trước khi mở scope. Không tự sửa rộng hoặc che failure bằng test yếu hơn.

## 11. Final plan verification và deliverables

Codex đã thực hiện lượt đọc code thứ hai trong planning: đối chiếu domain validators/types, speech write path, transaction/outbox API, cap, transport pagination, scope/provider tree, normalization, metadata, latest null-safe SQL overrides liên quan và package scripts/test configs. Existing symbols nêu là verified; proposed APIs luôn ghi là mới. Không tìm thấy implementation anonymous ownership/onboarding/restore trùng với phần đề xuất. Checkpoint dependencies đã đối chiếu; D1–D3 đã chốt với người dùng.

Không tuyên bố runtime/acceptance mới PASS trước khi AG implement và chạy kiểm chứng. UNKNOWN về dữ liệu user thật và browser locking giữ nguyên như mục 5, xử lý bằng runtime checks/fail-closed.

AG bàn giao:

1. Diff chỉ trong allowlist, ghi rõ file nào thực tế thay đổi.
2. Verification report gồm commands/results, setup local, failures/skips, manual UAT và online deferred.
3. Preservation matrix theo domain/disposition; evidence crash/quota/isolation/restore và queue cap.
4. Giải thích state ownership, lock order/gates, rollback boundary và phần server đã nhận không thể rollback local.
5. Các hạn chế còn lại; không gọi local-only legacy là synced.

Codex audit cuối kiểm tra code và evidence, đặc biệt D1–D3, không chỉ dựa trên báo cáo AG.
