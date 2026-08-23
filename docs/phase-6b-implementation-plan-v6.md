# Phase 6B — Multi-Account Authentication & Multi-Device Sync

## Trạng thái tài liệu

- Phiên bản: V6
- Phạm vi: kế hoạch triển khai, chưa triển khai code
- Nền tảng: Supabase Auth + PostgreSQL
- Kiểu đăng nhập: email và mật khẩu, có xác nhận email
- Nguyên tắc: local-first, nhiều tài khoản, nhiều thiết bị, không làm mất dữ liệu Phase 1–6A

Tài liệu này thay thế toàn bộ các bản plan Phase 6B trước đó.

---

## A. Executive Summary

Phase 6B bổ sung tài khoản và đồng bộ dữ liệu cá nhân giữa laptop, iPhone và Android.

Các mục tiêu chính:

1. Đăng ký, xác nhận email, đăng nhập, đăng xuất và đặt lại mật khẩu.
2. Mỗi tài khoản chỉ truy cập được dữ liệu cá nhân của chính mình.
3. Reader tiếp tục lưu dữ liệu local ngay cả khi Supabase hoặc mạng gặp lỗi.
4. Đồng bộ độc lập:
   - vị trí đọc;
   - vị trí Browser TTS;
   - chương đã đọc;
   - bookmark;
   - lịch sử;
   - thiết lập Reader và TTS có tính di động.
5. Không đồng bộ sleep timer, hàng đợi phát hiện tại hoặc `voiceURI` đặc thù thiết bị.
6. Không đưa dữ liệu truyện dùng chung vào bảng dữ liệu cá nhân.
7. Chuẩn bị danh tính Admin cho Phase 6C, nhưng chưa xây giao diện xuất bản.
8. Không bắt đầu Phase 7 và không sửa app a01.

Phase 6B không cam kết đọc toàn bộ truyện khi offline. Chỉ nội dung chương đang còn trong bộ nhớ ứng dụng có thể tiếp tục hiển thị. Offline content hoàn chỉnh cần một phase riêng.

---

## B. Current Persistence Audit

Nguồn audit bắt buộc:

- `src/services/storage.ts`
- `src/types/models.ts`
- `src/main.tsx`
- `src/hooks/useReadingPosition.ts`
- `src/components/SpeechReaderProvider.tsx`
- `src/components/AudioPlayer.tsx`
- `src/pages/ReaderPage.tsx`
- `src/pages/LibraryPage.tsx`
- `src/pages/BookDetailPage.tsx`
- `src/themes/registry.ts`
- `src/data/repository.ts`

Các domain local hiện tại:

| Domain | Key hiện tại | Xử lý trong Phase 6B |
|---|---|---|
| Reading progress | `novel-reader:reading-progress:v2` | Đồng bộ |
| Audio progress mock | `novel-reader:audio-progress:v1` | Giữ local, chưa đồng bộ |
| Browser TTS progress | `novel-reader:speech-progress:v1` | Đồng bộ, bỏ `voiceURI` khỏi cloud |
| Reader settings | `novel-reader:reader-settings:v1` | Đồng bộ theo từng thuộc tính |
| Player settings | `novel-reader:player-settings:v1` | Chỉ đồng bộ thuộc tính portable |
| Bookmarks | `novel-reader:bookmarks:v1` | Đồng bộ từng bookmark |
| Reading history | `novel-reader:reading-history:v1` | Đồng bộ và giới hạn 200 mục |
| Chapter states | `novel-reader:chapter-states:v1` | Đồng bộ đơn điệu |
| Theme | `novel-reader:theme:v1` | Hợp nhất vào user settings |
| Schema versions | `novel-reader:schema-versions:v1` | Device-local meta |
| Migration journal | `novel-reader:migration-journal:v1` | Device-local meta |

Không đồng bộ:

- sleep timer;
- drawer/modal state;
- TTS utterance queue;
- trạng thái play/pause tức thời;
- token hoặc dữ liệu chẩn đoán nhạy cảm;
- `voiceURI` của Windows/iOS/Android.

---

## C. Data Ownership

### Shared novel data

Tiếp tục do Phase 6A quản lý:

- book metadata;
- chapter catalog/content;
- cover;
- manifest/index;
- stable Book ID và Chapter ID.

Không đưa dữ liệu này vào bảng user sync.

### Private account data

- reading progress;
- Browser TTS progress;
- chapter states;
- bookmarks;
- history;
- settings;
- profile display name.

### Device-local data

- Supabase session cache do SDK quản lý;
- local user cache;
- persistent sync outbox;
- device ID ngẫu nhiên;
- backup/migration journal;
- sleep timer và `voiceURI`.

---

## D. Authentication Architecture

Sử dụng `@supabase/supabase-js` với:

```text
VITE_SUPABASE_URL
VITE_SUPABASE_PUBLISHABLE_KEY
```

Không sử dụng trong frontend:

- service-role key;
- secret key;
- database password.

### Auth flows

1. Sign up bằng email/mật khẩu.
2. Xác nhận email thật.
3. PKCE callback tại `/auth/callback`.
4. Sign in bằng email/mật khẩu.
5. Session restore khi reload.
6. Sign out và chuyển UI về anonymous namespace.
7. Forgot password qua `resetPasswordForEmail`.
8. Recovery callback trao đổi code PKCE.
9. Chỉ mở `/auth/reset-password` khi có recovery session hợp lệ.
10. Sau khi đổi mật khẩu thành công, kết thúc recovery state và quay lại login.

AuthProvider phải có các trạng thái:

- resolving;
- authenticated;
- anonymous;
- recovery;
- expired;
- offline-cached;
- error.

Trong lúc `resolving`, không render dữ liệu riêng của tài khoản trước để tránh flash dữ liệu sai người.

Nếu thiết bị chưa từng đăng nhập và đang offline, không thể đăng nhập mới. Nếu đã có cache/session trước đó, Reader local vẫn dùng được nhưng cloud sync tạm dừng cho tới khi session được xác nhận lại.

---

## E. Admin Authorization

Nguồn quyền duy nhất:

```text
auth.users.raw_app_meta_data.role
```

Quy tắc:

- Không có `profiles.role`.
- Không dùng `user_metadata` để phân quyền.
- Browser không được phép tự cấp Admin.
- Việc cấp/thu quyền chỉ thực hiện qua Dashboard hoặc trusted server-side mechanism.
- Sau khi đổi quyền, session/JWT phải refresh.
- Phase 6B chỉ chuẩn bị claim và kiểm thử; Phase 6C mới sử dụng quyền publish.

Policy có thể đọc trực tiếp claim từ `auth.jwt()` hoặc dùng helper `SECURITY INVOKER`, `STABLE`, `search_path = ''`. Không dùng helper `SECURITY DEFINER` nếu không có lý do bắt buộc.

---

## F. Proposed Database Schema

Tất cả bảng private:

- bật RLS;
- `user_id NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE`;
- không nhận `user_id` từ RPC client;
- RPC tự lấy `auth.uid()`.

### 1. `profiles`

- `id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE`
- `display_name text NULL`
- `created_at timestamptz NOT NULL DEFAULT now()`
- `updated_at timestamptz NOT NULL DEFAULT now()`

Profile được tạo bằng trigger sau signup. Trigger phải:

- schema-qualify mọi object;
- dùng `search_path = ''`;
- thu hồi quyền execute không cần thiết;
- có test signup thật để bảo đảm trigger không làm hỏng Auth.

### 2. `reading_progress`

Một row cho mỗi `(user_id, book_id)`:

- stable `book_id`;
- stable `chapter_id`;
- `chapter_number`;
- `progress_percent`;
- `paragraph_index`;
- `paragraph_offset`;
- `paragraph_fingerprint`;
- `server_revision bigint NOT NULL DEFAULT 1`;
- `last_mutation_id uuid NOT NULL`;
- `client_device_id uuid NOT NULL`;
- `client_mutated_at timestamptz` chỉ để chẩn đoán;
- `updated_at timestamptz` do server đặt.

### 3. `speech_progress`

Một row cho mỗi `(user_id, book_id)`:

- stable `book_id`, `chapter_id`;
- `chapter_number`;
- `paragraph_index`, `paragraph_count`;
- `playback_rate`, `auto_next`;
- `voice_locale`, không có `voice_uri`;
- revision/mutation/device/server timestamps tương tự reading progress.

### 4. `chapter_states`

Một row cho mỗi `(user_id, book_id, chapter_id)`:

- `status IN ('reading', 'completed')`;
- `server_revision`;
- `last_mutation_id`;
- `updated_at` server-side.

Phase 6B chưa có explicit Mark Unread. Thiết bị cũ không được hạ `completed` về `reading`.

### 5. `bookmarks`

- `id uuid` do client sinh;
- `user_id`, stable book/chapter IDs;
- paragraph index, note;
- `created_at`, `updated_at`, `deleted_at`;
- `server_revision`, `last_mutation_id`.

Bookmark delete là tombstone. Phase 6B chưa tự động xóa tombstone để tránh bookmark sống lại từ thiết bị offline lâu ngày. Cleanup chỉ được bổ sung sau khi có device acknowledgement/watermark an toàn.

### 6. `reading_history`

Một row cho mỗi `(user_id, book_id)`:

- stable book/chapter IDs;
- snapshot title/cover/author để hiển thị khi metadata chưa tải được;
- chapter/progress;
- `visited_at_client` được giới hạn không vượt server time;
- `updated_at` server-side;
- `last_mutation_id`.

RPC giữ tối đa 200 row gần nhất của mỗi user. Cleanup phải nằm trong cùng transaction hoặc routine có test.

### 7. `user_settings`

Một row cho mỗi `(user_id, setting_key)`:

- `setting_key` thuộc whitelist;
- `setting_value jsonb`;
- `server_revision`;
- `last_mutation_id`;
- `updated_at` server-side.

Giá trị được validate bằng RPC/`CASE` theo key, không cast text trong một biểu thức `OR` không kiểm soát.

Whitelist ban đầu:

- `theme`;
- `fontSize`;
- `width`;
- `ttsPlaybackRate`;
- `ttsAutoNext`;
- `preferredVoiceLocale`;
- các player preference portable đã được xác nhận.

---

## G. RLS Model

Mỗi bảng private có policy riêng cho `authenticated`:

- SELECT: `auth.uid() = user_id`
- INSERT: `WITH CHECK (auth.uid() = user_id)`
- UPDATE: cả `USING` và `WITH CHECK`
- DELETE: `USING (auth.uid() = user_id)`

Không dùng một policy placeholder chưa kiểm thử cho tất cả bảng trong migration cuối.

`profiles`:

- user đọc profile của chính mình;
- user cập nhật `display_name` của chính mình;
- quyền Admin tương lai đọc/quản lý theo app claim nếu Phase 6C thực sự cần.

RLS không thay thế quyền EXECUTE của RPC. Mỗi RPC phải:

- `SECURITY INVOKER`;
- `SET search_path = ''`;
- schema-qualify object;
- `REVOKE EXECUTE ... FROM PUBLIC, anon`;
- `GRANT EXECUTE ... TO authenticated` bằng đầy đủ function signature.

---

## H. Persistent Local Cache and Outbox

### Namespaces

Anonymous:

```text
novel-reader:anonymous:<domain>:<version>
```

Account:

```text
novel-reader:user:<uid>:<domain>:<version>
```

Không dùng dữ liệu User A khi User B đăng nhập.

### Persistent outbox

Mỗi tài khoản có:

```text
novel-reader:user:<uid>:sync-outbox:v1
```

Mỗi mutation gồm:

- `mutationId` UUID;
- `domain`;
- `entityKey`;
- `operation`;
- `payload`;
- `baseServerRevision`;
- `explicitIntent` nếu có;
- `createdAt`;
- `retryCount`;
- `nextRetryAt`;
- `status: pending | syncing | conflict`;
- `lastErrorCode` đã được làm sạch.

Quy tắc:

1. Repository ghi domain data local trước.
2. Repository ghi mutation vào outbox bằng thao tác có rollback nếu bước hai thất bại.
3. UI cập nhật ngay, không chờ mạng.
4. Sync Engine đọc outbox khi online/session hợp lệ.
5. Retry dùng exponential backoff có jitter.
6. Reload/crash không làm mất mutation.
7. Sau server acknowledgement, cập nhật local row/revision rồi mới xóa mutation.
8. `last_mutation_id` giúp retry idempotent, không tăng revision hoặc tạo duplicate lần hai.
9. Lỗi một domain không chặn lưu local hoặc retry domain khác.

Không chỉ dựa vào sự kiện `window.online`; mỗi request vẫn phải xử lý lỗi mạng thực tế.

---

## I. Atomic Sync RPC Contract

Không đưa một đoạn SQL minh họa chưa chạy vào plan như thể đã hợp lệ. Migration triển khai phải chứng minh compile và chạy trên PostgreSQL/Supabase thật.

Mỗi RPC trả contract:

```json
{
  "status": "applied | duplicate | unchanged | conflict",
  "current": {},
  "serverRevision": 1
}
```

### Reading/Speech progress

RPC sử dụng một câu:

```text
INSERT ... ON CONFLICT ... DO UPDATE ... WHERE ... RETURNING
```

Điều kiện được đánh giá trên row bị conflict tại thời điểm PostgreSQL khóa row:

- mutation trùng `last_mutation_id` → `duplicate`;
- tiến lên đơn điệu → `applied`, kể cả base revision cũ;
- explicit rewind chỉ được áp dụng khi `base_revision = current.server_revision`;
- explicit rewind có base revision cũ → `conflict`;
- stale non-explicit backward mutation → `unchanged`.

Không thực hiện `SELECT → quyết định → UPDATE` ở PL/pgSQL vì tạo race condition.

Sau UPSERT:

- dùng `RETURNING` để biết có áp dụng hay không;
- nếu không áp dụng, đọc row hiện tại sau câu lệnh;
- xác định conflict dựa trên row hiện tại, không dùng snapshot đọc trước UPSERT.

### Conflict confirmation

Khi nhận `conflict`:

- chỉ tạm dừng queue của đúng entity/domain;
- mutation mới vẫn được lưu local;
- UI hiển thị vị trí cloud và thiết bị;
- “Giữ Cloud”: cập nhật local bằng cloud, kết thúc mutation conflict;
- “Dùng thiết bị này”: tạo mutation xác nhận mới dựa trên revision vừa nhận;
- không tái sử dụng mutation ID/base revision cũ;
- test không tạo vòng lặp conflict.

### Other domains

- Chapter state: `completed` thắng `reading`; mutation trùng idempotent.
- Bookmark: create/update/delete qua RPC; tombstone thắng stale update.
- History: upsert theo book, bounded retention.
- Settings: merge theo key; stale mutation cùng key không ghi đè revision mới nếu không được xác nhận.

Mỗi RPC phải có test concurrency và idempotency nếu có khả năng ghi đồng thời.

---

## J. Conflict Resolution Matrix

| Domain | Quy tắc |
|---|---|
| Reading progress | Forward monotonic; rewind cần matching revision |
| Reading position cùng chương | So sánh paragraph index/offset; percentage chỉ là fallback |
| Speech progress | Forward monotonic; manual backward seek cần matching revision |
| Chapter state | `completed` không bị stale `reading` hạ cấp |
| Bookmark | Merge theo ID; delete tombstone thắng stale update |
| History | Merge theo book; server giữ tối đa 200 |
| Settings khác key | Độc lập |
| Settings cùng key | Revision-aware; cloud giữ bản mới nếu client stale |

Client clock không phải nguồn quyết định duy nhất. `updated_at` và revision do server quản lý.

---

## K. Stable ID Migration

Dữ liệu local hiện có `bookId + chapterNumber` phải được ánh xạ sang stable `chapter_id`:

1. Đọc catalog Phase 6A theo stable `bookId`.
2. Tìm chapter bằng số chương hiện tại.
3. Lấy `chapter.id` từ catalog.
4. Không sinh ID mới từ chapter number.
5. Nếu catalog chưa có/offline, đưa record vào unresolved queue.
6. Retry sau khi catalog tải thành công.
7. Không upload record chưa có stable ID.
8. Migration có backup, journal, read-back validation và rollback theo Phase 4.
9. Test bookmark/progress/history/speech/chapter state đều giữ nguyên sau migration.

---

## L. First Login and Anonymous Data

Anonymous dataset có metadata riêng:

- `datasetId`;
- `createdAt`;
- `claimedByUserId` nullable;
- `claimedAt` nullable;
- `status: active | imported | archived`.

Khi login:

### Cloud empty, local anonymous có dữ liệu

- Đề nghị Merge.
- Không tự upload nếu chưa được đồng ý.

### Cloud có dữ liệu, local empty

- Tải cloud vào namespace tài khoản.

### Cả hai có dữ liệu

- Cho chọn Merge, Use Cloud hoặc Keep Local Temporarily.

### Privacy rule

- Dataset đã `claimedByUserId = A` không được đề nghị import cho User B.
- Sau khi import thành công, archive anonymous dataset và tạo anonymous namespace sạch.
- Deferred onboarding key phải namespace theo UID và dataset ID.

### Backup

Trước thao tác có thể ghi đè:

1. Tính kích thước dự kiến.
2. Prune backup hết hạn/cũ.
3. Ghi backup.
4. Đọc lại và validate.
5. Chỉ tiếp tục nếu backup hợp lệ.
6. Nếu quota lỗi, dừng và giữ nguyên dữ liệu.

Tối đa ba backup, hết hạn sau 30 ngày. Giới hạn số lượng không được coi là bảo đảm dung lượng; phải xử lý quota thực tế.

---

## M. Logout and Shared Browser

Logout:

- xóa session hiện hành qua Supabase;
- hủy subscription/timer sync;
- xóa private state khỏi React memory;
- chuyển repository sang anonymous namespace;
- không mặc định xóa cache namespaced của account;
- UI logged-out không được đọc cache account cũ.

User B đăng nhập sau User A:

- Auth resolving block UI;
- repository đổi namespace trước khi render private state;
- không import cache hoặc anonymous dataset đã thuộc User A.

LocalStorage namespacing là cách ly trong ứng dụng, không phải mã hóa hoặc bảo vệ tuyệt đối trên máy dùng chung.

---

## N. Sync Status UX

Header/account menu hiển thị nhỏ gọn:

- Synced;
- Syncing;
- Offline;
- Sync error;
- Sign-in required.

Không toast mỗi lần lưu progress.

Khi lỗi:

- có “Đồng bộ lại”;
- retry không chạy tight loop;
- lỗi bookmark không làm Reader progress ngừng lưu local;
- không hiển thị token, SQL hoặc dữ liệu nhạy cảm trong thông báo/log.

Conflict dialog chỉ xuất hiện khi cần quyết định của người dùng.

---

## O. Account Deletion

`ON DELETE CASCADE` chỉ xóa private rows sau khi `auth.users` đã được xóa. Frontend publishable key không được tự quản trị Auth users.

Phase 6B:

- schema phải hỗ trợ cascade;
- tài liệu ghi rõ account deletion cần trusted Edge Function/server-side mechanism;
- không đưa service-role key vào browser;
- nếu chưa xây Edge Function/UI trong Phase 6B, đánh dấu deferred, không tuyên bố account deletion đã hoàn tất.

Shared novels không bị xóa khi xóa tài khoản.

---

## P. Database Migration and Recovery

- Mọi SQL nằm trong `supabase/migrations/`.
- Không chỉnh remote database thủ công mà không có migration tương ứng.
- Ưu tiên additive migration.
- Không reset database.
- Không destructive seed.
- Migrations chạy được từ database sạch và database đã có dữ liệu test.
- Mỗi migration có precondition, postcondition và verification query.
- Rollback ưu tiên forward-fix; destructive rollback chỉ khi đã backup và được duyệt.
- RLS, grants, function signatures và triggers được kiểm thử trong cùng thay đổi.

Giai đoạn đầu có thể dùng remote Supabase Free project, nhưng migration vẫn phải nằm trong Git. Nếu dùng Supabase CLI local, không bắt buộc mọi frontend unit test phụ thuộc Docker/Supabase đang chạy.

---

## Q. File Impact Map

### Existing files expected to modify

- `.gitignore`
- `.env.example`
- `package.json`
- `package-lock.json`
- `src/main.tsx`
- `src/App.tsx`
- `src/types/models.ts`
- `src/services/storage.ts`
- `src/components/Header.tsx`
- `src/components/SpeechReaderProvider.tsx` chỉ nếu repository contract cần dữ liệu bổ sung; không gọi Supabase trực tiếp
- `src/hooks/useReadingPosition.ts` chỉ nếu repository contract cần dữ liệu bổ sung; không gọi Supabase trực tiếp
- `src/pages/ReaderPage.tsx` để render conflict/onboarding state qua abstraction
- các test migration/storage hiện có

### Expected new files

- `src/services/supabaseClient.ts`
- `src/context/AuthContext.tsx`
- `src/services/userStateRepository.ts`
- `src/services/localUserStateRepository.ts`
- `src/services/syncEngine.ts`
- `src/services/syncOutbox.ts`
- `src/services/syncValidators.ts`
- `src/pages/AuthPage.tsx`
- `src/pages/AuthCallbackPage.tsx`
- `src/pages/ResetPasswordPage.tsx`
- `src/components/AccountMenu.tsx`
- `src/components/SyncStatus.tsx`
- `src/components/ConflictResolutionDialog.tsx`
- `src/components/LocalDataMigrationDialog.tsx`
- `src/components/AnonymousBackupRestore.tsx`
- `supabase/migrations/<timestamp>_phase6b_schema.sql`
- `supabase/tests/phase6b_rls.sql` hoặc equivalent integration tests
- `tests/unit/sync-outbox.test.ts`
- `tests/unit/sync-conflicts.test.ts`
- `tests/unit/account-storage-migration.test.ts`
- `tests/e2e/auth.spec.ts`
- `tests/e2e/auth-sync.spec.ts`

Tên file có thể điều chỉnh sau audit triển khai, nhưng plan/walkthrough phải giải thích mọi khác biệt.

---

## R. Implementation Subphases

### 6B.1 — Schema, RLS and RPC contract

- migrations;
- tables/constraints/indexes;
- RLS/grants;
- profile trigger;
- atomic/idempotent RPCs;
- SQL compile/integration tests.

Checkpoint: database contract chạy được trên Supabase test, chưa nối UI.

### 6B.2 — Auth foundation

- Supabase client;
- AuthProvider;
- signup/confirmation/signin/signout;
- forgot/reset;
- session restore/loading/error states.

Checkpoint: Auth flows hoạt động với email thật, chưa sync user-state.

### 6B.3 — Namespaced local persistence

- anonymous/account namespaces;
- repository abstraction;
- stable-ID migration;
- backup/journal/rollback;
- shared-browser isolation.

Checkpoint: User A/B không nhìn thấy local data của nhau; cloud sync vẫn tắt.

### 6B.4 — Persistent outbox and sync engine

- durable outbox;
- retry/backoff/idempotency;
- domain isolation;
- reconnect/manual retry;
- sync status.

Checkpoint: offline mutation sống qua reload và đồng bộ sau reconnect.

### 6B.5 — Domain sync and conflicts

- reading;
- speech;
- chapter states;
- bookmarks/tombstones;
- history retention;
- settings;
- conflict dialog.

Checkpoint: hai context cùng user đồng bộ đúng, stale device không kéo lùi.

### 6B.6 — First-login migration UX

- Merge/Use Cloud/Keep Local;
- anonymous ownership;
- verified backups;
- restore UI.

Checkpoint: dữ liệu Phase 1–6A được giữ qua mọi lựa chọn.

### 6B.7 — Security and regression verification

- real RLS tests;
- auth/email tests;
- multi-context/offline tests;
- full Phase 1–6A regression;
- documentation and final audit.

---

## S. Test Plan

### Unit tests

- namespace routing;
- User A/User B local isolation;
- outbox survives reload;
- retry/backoff;
- mutation idempotency;
- conflict state machine;
- stable ID migration and unresolved retry;
- backup quota failure/validation/restore;
- settings validation;
- clock skew handling.

### SQL/integration tests against real PostgreSQL/Supabase

- migrations compile from clean database;
- signup trigger creates profile;
- every table has RLS;
- function execute grants are exact;
- anonymous cannot access tables/RPCs;
- A can access A;
- A cannot SELECT/INSERT/UPDATE/DELETE B;
- A cannot pass B's user ID because RPC does not accept it;
- normal user cannot become Admin through user metadata;
- JWT refresh reflects trusted Admin role changes;
- concurrent reading/speech RPCs;
- stale explicit rewind returns conflict;
- duplicate mutation does not increase revision;
- bookmark delete defeats stale update;
- chapter completed does not regress;
- history remains bounded;
- invalid settings are rejected.

### Auth tests

- signup;
- real email confirmation manual/integration check;
- invalid credentials;
- unconfirmed email;
- sign in/sign out;
- session restore;
- expired/revoked session;
- PKCE callback error;
- forgot/reset password;
- offline limitation.

### Playwright multi-context tests

- same user on two devices;
- different users isolated;
- A advances, stale B cannot regress;
- explicit rewind conflict and both resolution choices;
- TTS position sync;
- bookmarks merge/delete;
- settings different-key merge;
- User A logout → User B login without flash;
- anonymous migration cases A/B/C;
- offline mutation → reload offline → reconnect → second context sees result.

### Regression

- full unit suite;
- full Playwright suite Phase 1–6A;
- build;
- ESLint;
- `git diff --check`;
- Publisher 5,000→5,001 and no-rebuild scenario remain functional.

Mocks không được dùng để tuyên bố RLS/Auth đã đạt. Trước khi đóng Phase 6B phải có kiểm thử với Supabase project thật.

---

## T. Acceptance Criteria

Phase 6B chỉ hoàn tất khi tất cả điều kiện sau đạt:

1. Email/password signup, confirmation, signin, signout và reset hoạt động.
2. Session restore không làm lóe dữ liệu account khác.
3. Mỗi user chỉ truy cập private rows của mình trên Supabase thật.
4. Anonymous không truy cập private tables/RPCs.
5. Frontend không chứa secret/service-role key.
6. Reader luôn lưu local trước và không chờ network.
7. Offline mutations sống qua reload và sync sau reconnect.
8. Reading và Speech progress đồng bộ độc lập.
9. Stale device không kéo progress lùi ngoài ý muốn.
10. Explicit rewind conflict có thể được người dùng giải quyết rõ ràng.
11. Retry không tạo duplicate hoặc tăng revision sai.
12. Bookmark hai thiết bị được merge; deletion không sống lại từ stale device.
13. Chapter completed không bị hạ cấp.
14. History tối đa 200 mục mỗi user.
15. Settings merge theo từng key và từ chối giá trị sai.
16. `voiceURI` và sleep timer không được sync.
17. Dữ liệu local cũ được ánh xạ sang stable chapter ID hoặc giữ unresolved an toàn.
18. First login không silently overwrite dữ liệu.
19. User A data không được import/hiển thị cho User B.
20. Backup thất bại thì thao tác overwrite phải dừng.
21. Sync lỗi không làm Reader crash hoặc mất local save.
22. Toàn bộ hồi quy Phase 1–6A đạt.

---

## U. Risks and Explicitly Deferred Scope

### Risks

- Supabase Free limits/email rate limits có thể thay đổi.
- LocalStorage quota khác nhau theo browser.
- Browser TTS voice availability khác nhau theo thiết bị.
- JWT Admin claim không đổi cho tới khi refresh.
- Conflict logic cần kiểm thử đồng thời thật, không chỉ unit mock.

### Deferred

- Offline novel content/PWA download;
- real audio storage/progress cloud nếu audio riêng được triển khai;
- Phase 6C Admin publishing UI;
- Phase 7 a01 integration;
- payment/VIP;
- production deployment;
- account deletion Edge Function nếu chưa được phê duyệt trong Phase 6B;
- tombstone cleanup cho tới khi có safe device acknowledgement.

---

## V. Recommended Checkpoints and Commits

1. `feat: add phase 6b database contract and rls`
2. `feat: add email password authentication flows`
3. `refactor: namespace local user persistence`
4. `feat: add durable cloud sync outbox`
5. `feat: sync reading speech and user state`
6. `feat: add first login migration and conflict ux`
7. `test: verify phase 6b security and multi-device sync`

Không gộp toàn bộ Phase 6B vào một commit duy nhất. Mỗi checkpoint chỉ commit sau khi test tương ứng đạt.

---

## W. Stop Condition for Planning Task

Ở task lập kế hoạch:

- không cài dependency;
- không tạo Supabase table;
- không chạy migration remote;
- không sửa React UI;
- không implement Auth/Sync;
- không bắt đầu Phase 6C/7.

Sau khi plan này được duyệt, implementation phải bắt đầu từ 6B.1 và dừng ở từng checkpoint để audit.
