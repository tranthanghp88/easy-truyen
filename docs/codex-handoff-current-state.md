> **2026-09-10 — ACCOUNT MANAGEMENT READY FOR UAT:** Sau baseline `8e6e9d7`, đã thêm `/tai-khoan`, đổi mật khẩu và avatar private bằng Supabase Storage signed URL. Local verification: 171 unit, 106 pgTAP, 15 Auth E2E, 50 regression, lint/build PASS. Xem [hướng dẫn và UAT](account-management-pre-online.md).

> **2026-09-10 — PHASE 6B.7 LOCAL COMPLETE / ONLINE CHECKS DEFERRED:** Baseline 6B.6 đã commit tại `37daf2f`. Luồng dữ liệu khách đủ điều kiện nay tự Merge sau đăng nhập; UI migration/backup kỹ thuật bị ẩn khỏi production; admin mobile có đường vào Đăng truyện. Local acceptance đạt 171 unit, 99 pgTAP, 1 DB concurrency, 1 real Supabase convergence, 49 regression, 19 publisher tests, lint/build/diff/bundle scan. Email thật và hosted deployment vẫn dành cho rollout online. Xem [báo cáo 6B.7](phase-6b7-verification-report.md).

> **2026-09-10 — PHASE 6B.6 COMPLETE / LOCAL VERIFIED:** Executor patch đã được người dùng phê duyệt và áp dụng. Codex đã chạy unit **171/171 PASS**, E2E regression **49/49 PASS** (gồm 4 migration executor cases), Supabase Local real sync **1/1 PASS**, lint PASS, production build PASS và `git diff --check` PASS. Email thật và hosted deployment vẫn chuyển sang đợt online theo kế hoạch. Xem [báo cáo hoàn tất](phase-6b6-completion-progress-2026-09-10.md).

> **Codex chốt L1–L3 (2026-09-09):** Đã đối chiếu code/tests hiện tại với bản vá bàn giao và kết quả 6 lệnh PASS do AG cung cấp; chấp nhận bản vá lease/abort trong phạm vi đó. Lượt này chỉ sửa tài liệu, không đổi code, không chạy lại test, không commit/push. Xem [hồ sơ chốt bản vá](phase-6b6-lease-abort-audit-handoff.md). Còn 5 nhóm việc của 6B.6 chưa hoàn tất; kết quả gate lịch sử không thay thế nghiệm thu các mục này.

> **Audit & Kiểm thử mới nhất (2026-09-09):** Đã hoàn tất thực thi toàn bộ 6 lệnh kiểm thử cho bản sửa lease/abort (L1–L3) theo `phase-6b6-lease-abort-audit-handoff.md`: 163/163 unit tests PASS, real sync convergence PASS (47.6s), Playwright sync client concurrency & infrastructure PASS (7/7, 19.6s), ESLint PASS, build PASS, diff check PASS. 5 nhóm việc còn mở của Phase 6B.6 (journal recovery, atomic unresolved, durability, payload identity, real executor E2E) vẫn được giữ mở và ghi nhận rõ ràng, không tuyên bố COMPLETE non.

# Novel Reader — Codex Handoff / Current Project Context

> Tài liệu này dùng để bàn giao bối cảnh cho một Codex task mới. Không coi các nội dung mô tả trạng thái là thay thế cho việc kiểm tra `git status`, `git log`, source code và test thực tế.

## 1. Mục tiêu sản phẩm

Novel Reader là website đọc truyện cá nhân, ưu tiên:

- Reader tối giản, dễ đọc lâu.
- Desktop-first nhưng tối ưu Safari/iPhone và Android.
- Reading progress và speech/audio progress độc lập.
- Tiếp tục đọc, tiếp tục nghe và ghi nhớ vị trí.
- Hỗ trợ nhiều tài khoản và đồng bộ giữa nhiều thiết bị.
- Nội dung truyện sau này có thể được đưa từ project a01 sang.

Website hiện chưa được coi là production hoàn chỉnh.

---

## 2. Tóm tắt các phase trước

### Phase 1 — UI prototype

- Home/Library, Book Detail và Reader.
- Reader desktop/mobile, theme, chapter drawer và audio/speech UX.
- Reading progress và listening progress được thiết kế độc lập.

### Phase 2 — Nền tảng dữ liệu đọc

- Cấu trúc truyện/chương và repository phía frontend.
- Chuẩn bị khả năng đọc catalog lớn.
- Không phải phase đồng bộ cloud.

### Phase 3 — Reader behavior

- Hoàn thiện các trạng thái đọc, chương và resume.
- Giữ thiết kế Reader đã duyệt.

### Phase 4 — Persistence/theme/speech reader

- Theme Light, Warm, Dark, Midnight.
- Reader settings và lưu trạng thái local.
- Speech reader dựa trên khả năng đọc của trình duyệt.
- Sleep timer và các UX nghe liên quan.

### Phase 6A — Publishing/data contract

- Chuẩn bị schema/catalog truyện và công cụ nhập/xuất/publishing local.
- Stable `book.id` và `chapter.id` là nguồn định danh cho sync sau này.
- Dữ liệu local cũ có thể chỉ có `bookId + chapterNumber`; không được tự tạo `chapter.id` từ số chương.

### Phase 6B — Multi-account và multi-device sync

- 6B.1: Supabase schema, RLS và RPC contract.
- 6B.2: Supabase Auth foundation.
- 6B.3: Local storage tách theo tài khoản.
- 6B.4: Client-side sync infrastructure.
- 6B.5: Domain sync và conflict — phase tiếp theo cần review/triển khai.
- 6B.6: Hoàn tất và commit tại `37daf2f`; migration, merge, backup/restore, account isolation và durability đã được nghiệm thu local.
- 6B.7: Hoàn tất implementation và verification local; email thật và hosted deployment chờ rollout online.

---

## 3. Các commit quan trọng đã biết

- `90ac895 feat: isolate local data by account`
  - Phase 6B.3: tách dữ liệu local theo user/anonymous.

- `368acc1 feat: add resilient client sync infrastructure`
  - Phase 6B.4.
  - 24 file, gồm outbox, transaction journal, lease, retry/backoff, SyncProvider, test unit và Playwright.

Task mới phải chạy `git log --oneline`, `git status --short` và xem diff để xác nhận có commit/thay đổi mới hơn. Không giả định working tree đang sạch.

---

## 4. Trạng thái Phase 6B.4 đã được chốt

Mục tiêu 6B.4 là nền móng đồng bộ phía trình duyệt, chưa phải đồng bộ cloud hoàn chỉnh:

- Record-per-mutation outbox.
- Mutation validation và giới hạn dung lượng.
- Transaction journal để lưu local + enqueue an toàn.
- Retry/backoff, Retry-After và xử lý offline.
- Processing lease để tránh nhiều tab cùng xử lý.
- Broadcast/inter-tab wake-up.
- Account isolation.
- Crash/interrupted transaction recovery.
- Trạng thái sync cơ bản.
- Test bridge chỉ dành cho DEV/E2E, không được lọt vào production bundle.

Kết quả kiểm tra tại thời điểm commit `368acc1`:

- ESLint: PASS.
- Production build: PASS.
- Unit tests: 69/69 PASS.
- Playwright `sync-infrastructure.spec.ts`: 4/4 PASS tại thời điểm đó.
- Production bundle scan không chứa E2E bridge identifiers.

Lưu ý: sau commit, AG có thể đã tạo thêm thay đổi chưa commit liên quan cả Auth và sync remediation. Task mới phải audit, không mặc nhiên coi báo cáo AG là đúng.

---

## 5. Supabase schema/RPC hiện có

Migration chính được biết:

- `supabase/migrations/20260823000000_phase6b_schema.sql`

Các domain/RPC dự kiến:

- Reading progress.
- Speech progress.
- Chapter states.
- Bookmarks/tombstones.
- Reading history.
- User settings.

Nguyên tắc đã chốt:

- Frontend không gửi/trust `user_id`; RPC lấy `auth.uid()`.
- Không có service-role key trong browser.
- RLS và grants phải được kiểm tra trên Supabase/PostgreSQL thật.
- Mutation phải idempotent qua UUID.
- Server revision là nguồn xử lý stale write/conflict.
- Client clock không phải nguồn quyết định duy nhất.
- Reading/speech tiến về trước có thể tự hợp nhất; explicit rewind/seek cần revision phù hợp.
- `completed` không bị stale `reading` hạ cấp.
- Bookmark delete dùng tombstone và thắng stale update.
- History tối đa 200 record/user.
- Settings merge theo từng key và revision.

Không được tuyên bố RLS/RPC PASS chỉ bằng mock.

---

## 6. Task Supabase Auth email callback đang chờ nghiệm thu

Tài liệu liên quan:

- `docs/pending-supabase-auth-email-callback.md`
- `docs/supabase-auth-email-callback-remediation-plan.md`

Lỗi thực tế ban đầu:

- Supabase gửi confirm email.
- Click **Confirm email address** về `http://localhost:3005/auth/callback`.
- UI báo “Không tìm thấy mã xác thực trong liên kết.”
- URL cuối không còn code/token rõ ràng.

Ràng buộc:

- Không tắt Confirm Email.
- Không cấu hình Custom SMTP.
- Không giảm security.
- Giữ localhost:3005.
- Phải audit PKCE/implicit, client auto-detection, callback, AuthProvider và recovery flow.
- Email thật chưa test phải ghi `NEEDS MANUAL TEST`.

AG từng báo đã sửa các file:

- `src/lib/supabase.ts`
- `src/auth/AuthProvider.tsx`
- `src/auth/authCallback.ts`
- `src/pages/AuthCallbackPage.tsx`
- Một số file `sync*` và test sync.

Các rủi ro audit chưa được đóng:

1. AG dùng Promise lock trong `useRef`; `useRef` không tồn tại qua StrictMode unmount/remount, nên chưa đủ ngăn double exchange.
2. “Hybrid callback” vừa chờ auto session vừa tự PKCE/OTP có nguy cơ hai callback owners.
3. Recovery marker trong `sessionStorage` không được dùng như bằng chứng recovery hợp lệ; nó chỉ hỗ trợ UX và phải được ràng buộc/xóa đúng lifecycle.
4. URL cache phải allowlist field, không giữ token/URL thô, không log và phải xóa sau xử lý.
5. Báo cáo chưa có Auth unit/Playwright evidence đầy đủ.
6. Chưa có verification matrix cho email thật.

Do đó phần Auth remediation chưa được duyệt/commit theo bối cảnh của task cũ. Task mới phải inspect code/diff thực tế trước khi kết luận.

---

## 7. Phase 6B.5 — Mục tiêu

File plan cần review:

- `docs/phase-6b5-domain-sync-conflicts-plan.md`

Mục tiêu 6B.5:

- Nối các thao tác lưu thật của website với outbox 6B.4.
- Push mutation lên Supabase qua đúng RPC.
- Pull dữ liệu cloud về local.
- Hợp nhất dữ liệu an toàn giữa nhiều thiết bị.
- Lưu và xử lý conflict bền vững.
- Không để thiết bị cũ kéo lùi tiến độ.

6B.5 không bao gồm:

- Đẩy nội dung truyện từ a01.
- Upload/generate file audio.
- First-login merge anonymous data (thuộc 6B.6).
- Realtime bắt buộc; phiên bản đầu có thể pull khi login, reconnect, focus và manual retry.

---

## 8. Tiêu chí bắt buộc khi review plan 6B.5

### 8.1 Nối write path thật vào outbox

Plan phải liệt kê và tích hợp mọi điểm ghi:

- Reading progress.
- Speech progress của trình đọc trình duyệt.
- Chapter state.
- Bookmark create/update/delete.
- Reading history.
- User/Reader settings.

Mỗi thao tác phải dùng mô hình atomic:

`local write + enqueue mutation`, có journal/rollback/read-back validation.

### 8.2 Stable ID resolver

- Resolve `chapter.id` từ catalog Phase 6A bằng stable `book.id + chapterNumber`.
- Không tự sinh chapter ID.
- Thiếu catalog/ID: vẫn lưu local, đưa vào unresolved queue, retry sau.
- Không upload record chưa resolve được stable ID.

### 8.3 Payload contract theo domain

Plan phải có schema/validator cụ thể cho từng domain, không dùng payload mơ hồ.

- Reading: book/chapter ID, chapter number, paragraph index/offset/fingerprint, percent, explicit forward/rewind.
- Speech: book/chapter ID, chapter number, paragraph index/count, rate, Auto Next, locale.
- Chapter state: book/chapter ID, chapter number, state.
- Bookmark: bookmark ID, book/chapter ID, paragraph, note, tombstone/delete intent.
- History: stable IDs và display metadata cần thiết.
- Setting: allowlisted key và validated value.

### 8.4 Revision local

- Lưu `serverRevision` cho từng entity/key.
- Mutation mới lấy revision hiện biết làm `baseServerRevision`.
- Cập nhật revision sau applied/duplicate/unchanged/pull.
- Không mất revision qua reload.

### 8.5 Push transport

- Một `SupabaseSyncTransport` ánh xạ domain → RPC.
- Không gửi user ID.
- Xử lý applied/duplicate/unchanged/conflict.
- Phân loại auth, transient, rate-limit, permanent error.
- Timeout hữu hạn, AbortSignal và account-generation guard.
- Chỉ ack khi response hợp lệ, lease và mutation vẫn còn đúng.

### 8.6 Pull/reconciliation

Plan phải mô tả thuật toán cụ thể:

1. Chụp local pending/blocked mutations.
2. Pull từng domain.
3. Validate mọi row.
4. Không ghi đè entity có local mutation đang chờ/conflict.
5. Áp dụng cloud bằng transaction có backup.
6. Cập nhật revision.
7. Chạy lại outbox cho mutation phát sinh trong lúc pull.

Không chỉ ghi chung chung “tải cloud về”.

### 8.7 Pagination

- Chapter states và bookmarks có thể lớn.
- Pull phải phân trang ổn định; không dựa vào một request không giới hạn.
- Xử lý default row limit của Supabase.
- Có test no-gap/no-duplicate khi page boundary thay đổi.

### 8.8 Account switch và late response

Trước mỗi local apply/ack phải xác nhận:

- User ID hiện tại.
- Auth generation hiện tại.
- Storage scope hiện tại.
- Request chưa abort.
- Lease/mutation vẫn hợp lệ.

Response của User A tuyệt đối không được ghi sau khi User B đăng nhập.

### 8.9 Persistent conflict

Conflict phải sống qua reload và chứa:

- Domain/entity.
- Local value/mutation.
- Cloud current value.
- Current server revision.

UI options:

- Giữ Cloud: apply cloud, kết thúc blocked mutation, cập nhật revision.
- Dùng thiết bị này: mutation ID mới + base revision mới.
- Để sau: chỉ block đúng entity, các entity khác tiếp tục sync.

Không tái sử dụng mutation ID cũ và không tạo conflict loop.

### 8.10 Settings policy

Nên sync:

- Theme.
- Font size.
- Reader width.
- Default speech rate.
- Auto Next.

Giữ theo thiết bị:

- Volume.
- System voice cụ thể.
- Player expanded/open state.
- Sleep timer đang chạy.

### 8.11 Sync orchestration

Thứ tự đề xuất:

1. Xác nhận auth/scope.
2. Resolve stable IDs.
3. Push pending mutations.
4. Pull cloud.
5. Reconcile/apply.
6. Push mutation mới phát sinh.
7. Refresh summary/status.

Conflict chỉ chặn đúng entity.

### 8.12 Limits và trạng thái

Plan cần quy định:

- Request timeout khoảng 15 giây.
- Batch nhỏ khoảng 20–50 mutation hoặc xử lý tuần tự có giới hạn.
- Pull page 200–500 row.
- Retry cap/backoff tối đa hiện có 5 phút.
- Không chạy vô hạn khi tab hidden.

Trạng thái UI:

- synced;
- syncing;
- offline/retry wait;
- partial error;
- auth required;
- conflict;
- corrupt data/recovery.

### 8.13 Rollback semantics

- Push fail: giữ local + mutation.
- Pull fail trước apply: local không đổi.
- Pull fail giữa apply: restore verified backup.
- Restore fail: chuyển recovery/read-only.
- Không tự xóa corrupt/conflict record.

---

## 9. Cách chia checkpoint 6B.5

Khuyến nghị không code cả phase trong một lượt:

### 6B.5A — Local write integration và stable IDs

- Inventory write paths.
- Domain payloads/validators.
- `commitLocalAndEnqueue` integration.
- Stable ID resolver + unresolved queue.
- Local revision metadata.

### 6B.5B — Supabase push transport

- RPC adapters.
- Result validation.
- Auth/transient/permanent handling.
- Revision update và idempotency.

### 6B.5C — Pull và reconciliation

- Paginated fetch.
- Validation.
- Atomic local apply.
- Account generation/late-response protection.

### 6B.5D — Conflict persistence và UI

- Persistent conflict store.
- Keep Cloud / Use This Device / Later.
- Entity isolation.

### 6B.5E — Real verification và audit

- Unit, Playwright, multi-context tests.
- Real Supabase RLS/RPC/concurrency tests.
- Full regression.

Mỗi checkpoint audit và commit riêng. Không cho AG triển khai liên tục A→E mà không review.

---

## 10. Verification bắt buộc cho 6B.5

### Unit/integration

- Mỗi domain adapter/validator.
- Stable/unresolved ID.
- Revision persistence.
- Idempotent mutation.
- Retry/backoff/Retry-After.
- Pagination no-gap/no-duplicate.
- Account switch và late response.
- Conflict state machine qua reload.
- Tombstone và completed monotonicity.
- History retention 200.
- Settings allowlist/device-only exclusion.
- Backup/rollback/recovery.

### Playwright

- Hai browser contexts cùng user.
- Hai tabs tranh lease.
- Offline/reconnect/reload.
- Thiết bị cũ không kéo lùi.
- Conflict UI cả ba lựa chọn.
- User A → logout → User B, không rò dữ liệu.

### Supabase thật

- Migration compile từ clean DB.
- RLS/grants chính xác.
- Anonymous bị chặn.
- A không đọc/ghi B.
- RPC lấy `auth.uid()`.
- Concurrent reading/speech writes.
- Duplicate mutation không tăng revision.
- Stale rewind conflict.
- Bookmark tombstone thắng stale update.
- Chapter completed không regression.
- History bounded.
- Invalid setting bị reject.

Mock không đủ để đóng 6B.5.

---

## 11. Điều kiện dừng/escalate

Dừng và báo người dùng trước nếu:

- RPC/migration không compile hoặc contract khác source plan.
- Cần destructive schema migration.
- Không resolve được stable IDs từ catalog.
- Cần service-role/secret trong frontend.
- Thay đổi vượt sang 6B.6/a01/audio hosting.
- Không có Supabase thật nhưng được yêu cầu tuyên bố security PASS.

---

## 12. Yêu cầu dành cho Codex task mới

1. Đọc file handoff này.
2. Chạy `git status`, `git log`, xem toàn bộ diff chưa commit.
3. Đọc đầy đủ `docs/phase-6b5-domain-sync-conflicts-plan.md`.
4. Đối chiếu plan với code 6B.4 và migration/RPC thực tế.
5. Chỉ review plan; không sửa code nếu người dùng chưa yêu cầu.
6. Trả findings theo mức P0/P1/P2, nêu cụ thể phần thiếu/mâu thuẫn.
7. Kết luận phần trăm hoàn thiện và có đủ giao AG code checkpoint 6B.5A hay chưa.
