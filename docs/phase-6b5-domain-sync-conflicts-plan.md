# Implementation Plan — Phase 6B.5: Domain Sync and Conflicts

## 1. Mục tiêu và stop condition

Phase 6B.5 nối dữ liệu local-first đã namespace ở 6B.3 với outbox/engine của 6B.4 và RPC Phase 6B.1 cho sáu domain:

- reading progress;
- Browser TTS progress;
- chapter states;
- bookmarks/tombstones;
- reading history;
- portable user settings.

Checkpoint hoàn tất: hai browser context của cùng user hội tụ đúng dữ liệu, mutation offline sống qua reload, stale device không kéo tiến độ lùi, và explicit rewind conflict giải quyết được theo cả hai lựa chọn.

Task implementation phải dừng sau audit 6B.5. Không bắt đầu 6B.6, không tự import anonymous data, không xây Phase 6C/7, không thêm offline novel download, không sync `voiceURI`, sleep timer, audio-progress mock hoặc transient player state.

## 2. Preconditions bắt buộc

Trước khi sửa domain code:

1. Lấy `368acc1 feat: add resilient client sync infrastructure` cùng remediation `eae0fbe fix(sync): harden phase 6b4 infrastructure` làm baseline 6B.4 đã chốt. Remediation đã đạt unit 18/18, full unit 70/70, Sync E2E 6/6, lint/build/diff check và production-bundle scan.
2. Unit Sync phải tiếp tục tự thoát bình thường; không dùng forced exit để che timer/open handle. `syncWriteLock` phải giữ browser guard để Node 22 không dùng nhầm `navigator.locks`.
3. Auth callback code đã commit tại `6e90509`; email recovery thật còn `NEEDS MANUAL TEST` vì rate limit Supabase. Đây phải được ghi là known verification pending, không được diễn giải thành Auth code chưa triển khai hoặc email flow đã PASS.
4. Khi bắt đầu implementation, chạy smoke verification của baseline và xác nhận working tree chỉ có file plan/handoff dự kiến; không sửa lại commit 6B.4 trong commit 6B.5.
5. Xác nhận migration `20260823000000_phase6b_schema.sql`, RPC signatures, grants và tests đang là contract remote thực tế. Nếu cần đổi contract, tạo additive migration mới; không sửa lịch sử migration đã apply.
6. Xác nhận `book.id` và `chapter.id` từ catalog Phase 6A là stable. Record không resolve được chapter ID phải ở local/unresolved, không upload và không bị xóa.
7. Không dùng mock để tuyên bố RLS, concurrency hoặc multi-device remote PASS.

## 3. Audit gap hiện tại

- `SyncProvider` chỉ có DEV/E2E transport; production chưa gửi RPC.
- `SyncTransportResult` chỉ trả revision, chưa mang `current` row cần để cập nhật local hoặc hiển thị conflict.
- `SyncEngine` acknowledge ngay sau `applied/duplicate/unchanged`; chưa có bước apply server acknowledgement vào local trước khi xóa mutation.
- `progressStorage` vẫn ghi trực tiếp; chưa có domain adapter tạo validated mutation và gọi `commitLocalAndEnqueue`.
- Chưa có initial pull/reconcile hoặc realtime/poll invalidation để context thứ hai nhận thay đổi.
- Conflict chỉ block entity trong memory/outbox; chưa persist snapshot cloud có kiểm chứng và chưa có resolution API/UI.
- Payload hiện chỉ có validator chung, chưa có schema validator/normalizer riêng cho từng domain.
- Chưa có test domain/conflict và multi-context remote end-to-end.

### 3.1 Database contract gaps phải được giải quyết có chủ đích

Audit migration hiện tại phát hiện các khác biệt không được che trong transport:

1. Các RPC sync đang là `SECURITY DEFINER`, trong khi Phase 6B V6 yêu cầu `SECURITY INVOKER`. Trước 6B.5B phải chạy real RLS/grant tests và quyết định bằng bằng chứng. Nếu không chứng minh được contract an toàn/đúng plan, tạo additive migration đổi function security; không sửa migration đã apply.
2. `reading_history` không có `server_revision`, RPC không nhận base revision và có status `applied_and_pruned` ngoài union bốn status. 6B.5A phải dùng metadata domain-specific (`serverRevision: null` cho history) và 6B.5B phải hoặc chuẩn hóa RPC bằng additive migration, hoặc định nghĩa typed handling rõ cho `applied_and_pruned` với `current: null`. Không ép history vào revision contract giả.
3. `sync_reading_history` hiện update khi mutation ID khác mà không chặn `visited_at` stale. Trước khi bật production push phải có concurrency test; nếu stale history có thể ghi lùi, bổ sung atomic `WHERE`/server rule bằng additive migration.
4. `sync_user_settings` hiện chỉ whitelist `theme`, `fontSize`, `width`, `preferredVoiceLocale`; chưa có default playback rate/auto-next. Không gửi key chưa được RPC hỗ trợ. Nếu Phase 6B.5 vẫn yêu cầu hai preference này, additive migration phải thêm key/range và SQL tests trước khi frontend enqueue.
5. `chapter_states` và `bookmarks` trả revision trong `current.server_revision` nhưng không có top-level `server_revision`; transport normalizer phải đọc đúng shape và reject response thiếu/không hợp lệ.

6B.5A có thể triển khai local contracts/adapters khi các gap này đã được encode thành typed domain rules. 6B.5B không được kết nối production transport cho domain còn contract blocker.

## 4. Kiến trúc được chọn

### 4.1 Domain adapter boundary

Tạo adapter riêng cho từng domain. UI/repository gọi adapter thay vì tự dựng RPC payload. Adapter chịu trách nhiệm:

- validate/normalize local value;
- resolve stable chapter ID;
- đọc base server revision từ sync metadata local;
- phân loại `forward`, `rewind`, `seek`, `delete`;
- tạo UUID mutation/device/entity key chuẩn;
- gọi `commitLocalAndEnqueue` để local write và outbox có transaction journal;
- giữ nguyên hành vi local-first khi offline hoặc transport lỗi.

Không nhét sync network trực tiếp vào React components/hooks.

### 4.2 Local sync metadata

Giữ domain value tương thích Reader, nhưng lưu metadata server riêng theo user/domain/entity:

- `serverRevision` cho domain có revision; `null` có chủ đích cho history contract hiện tại;
- `lastMutationId`;
- server/current snapshot tối thiểu cần cho conflict;
- `lastPulledAt`/cursor nếu cơ chế pull cần;
- unresolved stable-ID state.

Metadata phải được validate, namespace theo UID và không chứa email/token. Cloud apply phải qua write lock và phát đúng domain event để UI refresh.

### 4.3 Supabase transport

Tạo production `SupabaseSyncTransport` map domain → RPC signature Phase 6B.1. Transport:

- không gửi `user_id`; RPC lấy `auth.uid()`;
- validate payload trước request và response sau request;
- map canonical `applied | duplicate | unchanged | conflict`; status ngoài canonical như history `applied_and_pruned` phải được typed-normalize hoặc bị từ chối theo contract đã duyệt;
- trả `current` normalized cùng `serverRevision` nullable theo domain;
- map 401/403, 429/5xx/network và invalid contract theo classification của engine;
- không log payload riêng tư, session, SQL hoặc raw server diagnostics.

Mở rộng `SyncTransportResult` để field `current` luôn hiện diện cho acknowledgement/conflict, nhưng chỉ được nullable trong trường hợp domain/status đã định nghĩa rõ như history bị prune. Engine chỉ acknowledge sau khi callback apply-result đã ghi và read-back local metadata thành công. Apply local lỗi phải giữ mutation để recovery/retry, không silently delete.

Transport response normalizer phải xử lý shape theo domain, không giả định mọi RPC giống nhau. `applied_and_pruned` của history chỉ được coi là acknowledgement hợp lệ khi typed contract xác nhận `current` có thể null và local retention/revision metadata được reconcile tương ứng; nếu không, response bị coi là contract error và mutation được giữ lại.

### 4.4 Pull và cross-context convergence

Push outbox một chiều không đủ checkpoint hai context. Thêm một pull coordinator có bounded lifecycle:

- initial pull sau khi auth + storage scope ổn định;
- pull khi local tab nhận sync channel notification;
- pull khi reconnect/focus hoặc manual retry;
- realtime invalidation có thể dùng để trigger pull, nhưng payload realtime không được áp thẳng nếu chưa validate;
- unsubscribe/abort khi logout, UID đổi hoặc provider unmount;
- late response của User A không được ghi vào namespace User B.

Pull theo từng domain, merge dưới write lock, không overwrite entity đang có conflict/pending intent mà chưa qua rule domain. Không dùng client clock làm nguồn quyết định duy nhất.

Thuật toán reconciliation bắt buộc:

1. Chụp UID, auth generation, storage scope và snapshot pending/blocked entities.
2. Pull từng domain theo trang ổn định.
3. Validate mọi row và response metadata trước khi đụng local state.
4. Không apply cloud lên entity có pending mutation hoặc conflict trong snapshot; mutation mới xuất hiện trong lúc pull cũng phải được kiểm tra lại trước apply.
5. Tạo backup có read-back validation cho tập local sắp thay đổi.
6. Apply cloud và revision dưới write lock; đọc lại và validate kết quả.
7. Trước mỗi apply, xác nhận UID, generation, scope và AbortSignal vẫn hợp lệ.
8. Nếu apply giữa chừng lỗi, restore verified backup; restore lỗi chuyển persistence sang recovery/read-only.
9. Refresh pending snapshot, chạy outbox cho mutation phát sinh trong lúc pull và cập nhật summary/status.

Pagination:

- chapter states và bookmarks bắt buộc phân trang; các domain khác cũng dùng cùng abstraction khi có thể;
- page size mặc định 200, cấu hình trong khoảng 200–500;
- chụp server/cycle cutoff trước trang đầu; chỉ đọc row `updated_at <= cutoff` trong cycle đó;
- ordering phải deterministic bằng stable tuple (`updated_at`, primary key) hoặc cursor contract tương đương;
- không dùng offset đơn thuần nếu concurrent writes có thể tạo gap/duplicate;
- deduplicate theo primary key + revision và có test mutation xuất hiện ở page boundary.

### 4.5 Sync orchestration cycle

Mỗi cycle chạy theo thứ tự:

1. xác nhận auth/scope/generation;
2. resolve stable IDs và retry unresolved records;
3. push pending mutations;
4. pull cloud theo trang;
5. reconcile/apply + revision metadata;
6. push mutation mới phát sinh trong lúc pull;
7. refresh summary/status.

Conflict chỉ chặn đúng entity. Lỗi một domain không ngăn local write hoặc cycle của domain khác.

### 4.6 Operational bounds và rollback

- Mỗi Supabase request timeout mặc định 15 giây và nhận AbortSignal.
- Push xử lý tuần tự theo engine hiện tại hoặc batch tối đa 20–50 mutation nếu contract batch được bổ sung và test; không tạo fan-out không giới hạn.
- Retry/backoff giữ trần tối đa 5 phút và tôn trọng `Retry-After`.
- Tab hidden không chạy tight loop; timer được giảm/tạm dừng có kiểm soát và focus/reconnect trigger lại cycle.
- Push fail: giữ local value và mutation.
- Pull fail trước apply: local không đổi.
- Pull fail giữa apply: restore verified backup.
- Restore fail: chuyển recovery/read-only và không tự xóa record lỗi.
- Corrupt/conflict/unresolved record không được silently delete.

## 5. Domain contracts

### 5.1 Reading progress

- Entity: `bookId`; payload bắt buộc stable `chapterId`, chapter number, percentage, paragraph index/offset/fingerprint.
- Forward được áp đơn điệu; cùng chương ưu tiên paragraph index/offset, percentage chỉ fallback.
- Manual chapter/position backward phải tạo `explicitIntent: rewind` với base revision hiện tại.
- Stale non-explicit backward result `unchanged` và local nhận cloud current nếu không còn pending mutation mới hơn.

### 5.2 Speech progress

- Entity: `bookId`; độc lập hoàn toàn với reading progress.
- Sync chapter/paragraph count/index, rate, auto-next, voice locale.
- Tuyệt đối loại `voiceURI`; backward seek explicit dùng matching revision.

### 5.3 Chapter states

- Entity: `bookId:chapterId`.
- Chỉ `reading | completed`; `completed` thắng stale `reading`.
- Phase này không có Mark Unread và không tạo conflict dialog cho downgrade bị bỏ qua.

### 5.4 Bookmarks

- Entity: bookmark UUID; stable book/chapter IDs.
- Create/update/delete đều qua RPC; delete là tombstone, không hard-delete local metadata đồng bộ.
- Tombstone thắng stale update; chưa cleanup tombstone trong 6B.5.

### 5.5 Reading history

- Entity: `bookId`; merge snapshot hợp lệ, clamp client visited time theo server contract.
- Server retention tối đa 200 row/user; pull phải xóa/ẩn local cloud rows đã bị retention loại mà không ảnh hưởng pending local mutation.
- Contract hiện tại không có revision: dùng `lastMutationId` + validated `visited_at/updated_at` cho idempotency/reconciliation cho tới khi có additive migration. Không tự bịa base revision.
- Stale history không được ghi đè row mới hơn; đây là SQL/concurrency precondition trước production push.

### 5.6 User settings

- Entity: setting key, merge độc lập theo key và revision.
- Whitelist đang có trong RPC: `theme`, `fontSize`, `width`, `preferredVoiceLocale`.
- Default playback rate/auto-next chỉ được enqueue sau additive migration bổ sung exact key, range và SQL tests; không dùng tên key tự suy đoán.
- Validator theo key/type/range.
- Device-local tuyệt đối: volume, system voice/`voiceURI`, player expanded/open state, sleep timer, utterance queue và play/pause tức thời.

## 6. Conflict state machine và UX

Persist conflict record theo UID/domain/entity, gồm mutation ID bị block, validated cloud current và server revision. Không chỉ giữ trong React memory.

`ConflictResolutionDialog` chỉ dùng cho explicit rewind/seek conflict:

- **Giữ Cloud**: apply cloud current dưới write lock, acknowledge/remove mutation conflict, clear conflict metadata, unblock entity và chạy mutation mới hơn nếu có.
- **Dùng thiết bị này**: giữ local desired value, kết thúc mutation cũ, tạo mutation UUID mới với base revision vừa nhận và explicit intent tương ứng; không tái dùng mutation ID/base cũ.
- **Để sau**: persist nguyên conflict và đóng dialog; chỉ entity đó dừng, domain/entity khác tiếp tục sync.
- Đóng dialog tương đương “Để sau”, không làm mất conflict.
- Logout/account switch hủy dialog state trong memory; persisted conflict chỉ đọc lại đúng UID.
- Guard double click/StrictMode; test không tạo conflict loop.

## 7. Trình tự triển khai theo checkpoint

Mỗi checkpoint phải dừng để review và commit riêng. Không triển khai liên tục A→E trong một lượt.

### 6B.5A — Local write integration và stable IDs

- Inventory tất cả write path thật: reading, speech, chapter state, bookmark create/update/delete, history, theme/reader/TTS settings.
- Chốt typed payload validator và entity-key builder cho sáu domain.
- Implement stable-ID resolver từ catalog Phase 6A và persistent unresolved queue; không tự sinh chapter ID.
- Implement metadata bền vững theo entity/key: revision-capable domains lưu `serverRevision`; history lưu revision null có chủ đích cùng mutation/time metadata.
- Chốt typed response/status matrix theo RPC thực tế, bao gồm top-level/nested revision và history `applied_and_pruned`.
- Nối mọi write path qua domain adapter + `commitLocalAndEnqueue` với journal/rollback/read-back validation.
- Unit test local-first/offline, unresolved retry, malformed payload, sensitive fields và device-only exclusion.

Checkpoint: mọi write thật lưu local + enqueue atomically; cloud transport vẫn có thể chưa bật.

### 6B.5B — Supabase push transport

- Mở rộng typed `SyncTransportResult` với validated `current` và revision.
- Implement RPC mapping, timeout/abort, generation guard và error classification.
- Engine chỉ ack sau khi response hợp lệ, lease/mutation còn đúng và revision/current đã apply + read-back thành công.
- Contract tests với mocked network chỉ để chứng minh frontend mapping.
- Chạy SQL/RPC integration trên Supabase/PostgreSQL thật cho response shape, idempotency và concurrency.
- Giải quyết bằng additive migration + tests mọi blocker ở mục 3.1 trước khi bật domain tương ứng; đặc biệt function security, stale history và settings whitelist.

Checkpoint: sáu domain push đúng RPC, retry/idempotency/revision đúng; chưa tuyên bố multi-device convergence nếu pull chưa có.

### 6B.5C — Pull, pagination và reconciliation

- Implement orchestration cycle, initial pull, reconnect/focus/manual retry.
- Pull từng domain có pagination/cursor deterministic, validation và deduplication.
- Snapshot pending/conflict, verified backup, atomic apply, revision update và rerun outbox.
- Guard UID/generation/scope/abort trước mọi apply; late response User A không ghi sang User B.
- Test pagination no-gap/no-duplicate, page-boundary concurrent write, rollback/recovery và two-context convergence không conflict.

Checkpoint: hai context cùng user hội tụ an toàn; pull failure không làm đổi/mất local state.

### 6B.5D — Persistent conflicts và UX

- Persist conflict state và dialog.
- Implement Giữ Cloud/Dùng thiết bị này/Để sau.
- Test refresh while conflict pending, double-action guard, entity isolation, no-loop resolution, bookmark tombstone, chapter completed, history 200 và settings revision rules.

Checkpoint: explicit rewind/seek giải quyết được cả ba nhánh UX và sống qua reload.

### 6B.5E — Real verification và audit stop

- Unit domain/conflict/transport tests.
- Playwright multi-context mock state-machine tests.
- Real Supabase two-session tests cho RLS/RPC/concurrency và convergence.
- Full unit, full Playwright Phase 1–6A, lint, build, `git diff --check`.
- Scan production bundle: không mock bridge ngoài DEV guard, không secret/service-role/test token.
- Báo PASS/FAIL/NEEDS MANUAL TEST theo bằng chứng; dừng để audit, không bắt đầu 6B.6.

Checkpoint: đủ bằng chứng đóng 6B.5; email Auth thật còn pending phải được báo riêng, không che bằng mock.

## 8. File dự kiến

Tên có thể điều chỉnh sau audit, nhưng walkthrough phải giải thích:

- `src/services/syncDomainTypes.ts`
- `src/services/syncDomainValidators.ts`
- `src/services/supabaseSyncTransport.ts`
- `src/services/syncMetadata.ts`
- `src/services/syncPullCoordinator.ts`
- `src/services/syncDomainAdapters.ts` hoặc adapters tách theo domain
- `src/services/syncConflictStore.ts`
- `src/context/SyncProvider.tsx`
- `src/services/syncEngine.ts`, `syncTypes.ts`, `storage.ts`
- các hooks/providers/pages hiện đang gọi `progressStorage.save*`
- `src/components/ConflictResolutionDialog.tsx`
- additive migration mới chỉ nếu contract Phase 6B.1 thực tế thiếu/sai
- `tests/unit/sync-domains.test.ts`
- `tests/unit/sync-conflicts.test.ts`
- `tests/unit/supabase-sync-transport.test.ts`
- `tests/e2e/auth-sync.spec.ts`
- SQL/integration tests bổ sung nếu đổi RPC contract.

## 9. Test matrix tối thiểu

| Case | Expected |
|---|---|
| Offline write → reload → reconnect | Local giữ dữ liệu, mutation sync đúng một lần |
| Duplicate mutation | Không tăng revision/duplicate row |
| A forward, stale B backward | Cloud/local không regress |
| Explicit rewind matching revision | Applied |
| Explicit rewind stale revision | Conflict persisted |
| Keep Cloud | Local nhận cloud, entity unblocked |
| Use This Device | Mutation ID mới + latest revision, hội tụ không loop |
| Later/đóng dialog | Conflict sống qua reload, entity khác vẫn sync |
| Reading và speech cùng book | Sync độc lập |
| Completed + stale reading | Vẫn completed |
| Bookmark delete + stale update | Tombstone thắng |
| History >200 | Server còn đúng 200 gần nhất |
| History stale concurrent write | Row mới hơn không bị mutation cũ ghi lùi |
| History `applied_and_pruned` | Typed handling, không ack mù hoặc crash vì `current: null` |
| Settings khác key | Merge cả hai |
| Settings cùng key stale | Revision mới thắng |
| Unsupported setting key | Không enqueue; RPC/frontend cùng reject |
| RPC security mode/grants | Khớp contract đã duyệt và real RLS tests PASS |
| `voiceURI`/sleep timer | Không xuất hiện trong outbox/RPC/bundle log |
| Logout/switch account khi request đang chạy | Không ghi late response sai namespace |
| Một entity conflict | Entity/domain khác vẫn sync |
| Pull page boundary thay đổi | Không gap, không duplicate, revision mới nhất thắng |
| Pull apply lỗi giữa chừng | Verified backup được restore |
| Restore lỗi | Persistence chuyển recovery/read-only |
| Tab hidden/focus | Không tight loop; focus trigger bounded cycle |

## 10. Sync status policy

UI/provider phải phân biệt tối thiểu:

- `synced`/idle không còn pending;
- syncing;
- offline hoặc retry wait;
- partial error (domain/entity khác vẫn chạy);
- auth required;
- conflict;
- corrupt data/recovery/read-only.

Không toast mỗi progress save và không hiển thị payload, SQL hoặc auth diagnostics nhạy cảm.

## 11. Điều kiện hoàn tất 6B.5

Chỉ hoàn tất khi:

1. Sáu domain local-first đều enqueue atomically và sync qua production transport.
2. Server acknowledgement được validate/apply trước khi mutation bị xóa.
3. Hai context cùng user hội tụ; account khác bị cách ly.
4. Stale reading/speech không kéo lùi; explicit conflict giải quyết được cả hai hướng.
5. Bookmark tombstone, chapter completed, history 200 và settings whitelist đúng contract.
6. Pull/subscription không leak qua logout/UID switch.
7. Offline/reload/retry không mất mutation hoặc tạo duplicate.
8. Test mock và test Supabase thật được phân biệt rõ; security/concurrency không tuyên bố bằng mock.
9. Không sync field/device state ngoài phạm vi và không expose secret.
10. Regression đạt và working tree/commit chỉ chứa phạm vi 6B.5.

Commit đề xuất sau khi từng checkpoint đạt, không commit trước audit checkpoint:

- `feat(sync): integrate domain writes and stable ids`
- `feat(sync): add typed Supabase domain transport`
- `feat(sync): add paginated pull reconciliation`
- `feat(sync): persist and resolve sync conflicts`
- `test(sync): verify phase 6b5 multi-device conflicts`
