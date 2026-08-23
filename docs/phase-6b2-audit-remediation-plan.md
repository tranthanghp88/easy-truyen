# Remediation Plan — Phase 6B.2 Auth Foundation

## 1. Mục tiêu

Sửa các finding của vòng audit Phase 6B.2 và bổ sung bằng chứng kiểm thử còn thiếu. Đây là vòng hoàn thiện 6B.2, không phải thiết kế lại và không được bắt đầu 6B.3.

Sau vòng này hệ thống phải:

- không ghi token/session hoặc dữ liệu xác thực nhạy cảm ra log;
- phân biệt lỗi mạng với phản hồi trung tính chống dò email;
- commit được `.env.example`;
- callback chỉ chấp nhận đúng loại token thuộc phạm vi;
- không thể rơi vào trạng thái “configured nhưng client là null”;
- không đưa raw Supabase error ra giao diện production;
- các điều khiển auth sử dụng được bằng bàn phím;
- có test thật sự cho AuthProvider và các auth flow quan trọng;
- ghi trung thực trạng thái acceptance với Supabase/email thật.

## 2. Giới hạn phạm vi

### Được phép sửa

- `.gitignore`
- `.env.example`
- `src/lib/supabase.ts`
- `src/auth/AuthProvider.tsx`
- `src/auth/authErrors.ts`
- `src/auth/useAuth.ts` nếu type context cần thay đổi
- `src/pages/AuthCallbackPage.tsx`
- `src/pages/ResetPasswordPage.tsx`
- các trang form auth nếu cần sửa accessibility
- `src/components/AccountMenu.tsx`
- `src/components/AuthShell.tsx`
- CSS auth liên quan trong `src/styles/globals.css`
- `tests/unit/auth.test.ts`
- `tests/e2e/auth.spec.ts`
- các helper/fixture test auth mới nằm trong `tests/`
- `docs/phase-6b2-supabase-setup.md`
- `package.json`/`package-lock.json` chỉ khi test cần script hoặc dependency thật sự cần thiết

### Không được phép

- Không sửa `src/services/storage.ts`.
- Không sửa schema, migration, RLS hoặc RPC Phase 6B.1 trừ khi phát hiện lỗi blocking mới và dừng để báo audit.
- Không namespace localStorage.
- Không tạo sync engine, outbox, realtime hoặc gọi các bảng dữ liệu đọc.
- Không xóa dữ liệu local khi đăng xuất.
- Không bắt đầu 6B.3.
- Không redesign website hoặc Auth UI.
- Không deploy và không đưa service-role key vào frontend.

## 3. Finding và phương án sửa bắt buộc

### F-01 — Xóa hoàn toàn log token/session

File chính: `src/pages/AuthCallbackPage.tsx`.

1. Xóa log chứa `tokenHash`.
2. Tìm toàn repository các log chứa:
   - `token_hash`;
   - `access_token`;
   - `refresh_token`;
   - session object;
   - password;
   - Authorization header.
3. Không thay bằng log đã che một phần nếu log đó không cần thiết.
4. Các lỗi callback chỉ được đi qua error mapper đã làm sạch.

Lệnh audit tối thiểu:

```powershell
rg -n "token_hash|access_token|refresh_token|Authorization|password|console\.(log|error|warn)" src tests
```

Kết quả `rg` phải được review thủ công; không được kết luận chỉ dựa vào việc lệnh có/không có output.

### F-02 — Password reset phải phân biệt lỗi vận chuyển

File chính: `src/auth/AuthProvider.tsx`.

Quy tắc cho `requestPasswordReset`:

- Supabase trả thành công: trả thông báo trung tính.
- Phản hồi cho biết tài khoản không tồn tại nhưng cần chống dò email: vẫn trả thông báo trung tính.
- Network/fetch/timeout: `success: false`, code `network`, cho phép thử lại.
- Rate limit: `success: false`, code `rate-limited`.
- Thiếu cấu hình/client: `success: false`, code `configuration`.
- Lỗi hệ thống/unknown: `success: false`, thông báo chung đã làm sạch.

Không được dùng `catch => success: true` cho mọi lỗi ngoài rate limit.

### F-03 — `.env.example` phải được Git theo dõi

File: `.gitignore`, `.env.example`.

Thêm ngoại lệ sau quy tắc `.env*`:

```gitignore
!.env.example
```

Kiểm tra:

```powershell
git check-ignore -v .env.example
git status --short .env.example
```

Tiêu chí:

- `.env.example` không còn bị ignore;
- chỉ chứa placeholder;
- không chứa project URL/key thật;
- `.env.local` vẫn bị ignore.

### F-04 — Callback có allowlist type thật

File: `src/pages/AuthCallbackPage.tsx`.

Trong 6B.2 chỉ hỗ trợ:

- `signup` hoặc alias `email` cho xác nhận đăng ký;
- `recovery` cho đặt lại mật khẩu.

Yêu cầu:

1. Parse `type` bằng type guard, không dùng ép kiểu trực tiếp từ chuỗi URL.
2. Thiếu type hoặc type ngoài allowlist phải dừng ngay, xóa query nhạy cảm và hiển thị lỗi chung.
3. `verifyOtp` chỉ chạy một lần cho một callback.
4. Token phải được loại khỏi address bar cả khi thành công lẫn thất bại.
5. Không nhận redirect URL tùy ý từ query string.
6. Không log token.
7. Effect async không cập nhật state/navigate sau khi component đã unmount.

### F-05 — Supabase client phải nullable một cách trung thực

File: `src/lib/supabase.ts` và nơi sử dụng.

Không được dùng:

```ts
supabaseInstance as SupabaseClient
```

nếu instance có thể là `null`.

Thiết kế yêu cầu:

- export client dưới dạng `SupabaseClient | null`, hoặc cung cấp getter trả kết quả có type rõ ràng;
- `isSupabaseConfigured/isSupabaseAvailable` chỉ true khi env hợp lệ **và** client đã khởi tạo thành công;
- AuthProvider/callback kiểm tra client trước khi gọi `.auth`;
- createClient thất bại đưa hệ thống về `config-unavailable`, Reader anonymous vẫn hoạt động;
- validate URL bằng URL parser và chỉ chấp nhận `http:`/`https:`;
- không log raw key hoặc raw initialization payload.

### F-06 — Error mapper không hiển thị raw response

File: `src/auth/authErrors.ts`.

- Ưu tiên code/status ổn định của Supabase; message matching chỉ là fallback.
- `unknown` luôn trả câu tiếng Việt chung, không trả `err.message` lên UI.
- Production và test không xuất raw payload/token.
- Có thể giữ chi tiết đã làm sạch cho diagnostics riêng nếu thật sự cần, nhưng không đặt trong `AuthUiError.message`.
- Phân loại riêng `expired-link`, `network`, `rate-limited`, `configuration` và `unknown`.

### F-07 — Accessibility của form/account menu

Các file form auth và `AccountMenu.tsx`.

- Bỏ `tabIndex={-1}` khỏi nút Hiện/Ẩn mật khẩu.
- Nút có accessible name rõ ràng và `aria-pressed`.
- Submit bằng Enter hoạt động.
- Focus chuyển đến lỗi đầu tiên hoặc alert phù hợp sau validation thất bại.
- Alert dùng `role="alert"`/`aria-live` phù hợp.
- Account menu đóng bằng Escape và trả focus về trigger.
- Menu không tạo keyboard trap.
- Không thay đổi design language.

### F-08 — Thống nhất email redirect/template

Files: `AuthProvider.tsx`, `docs/phase-6b2-supabase-setup.md`.

Chọn một token-hash flow duy nhất:

1. Source truyền callback URL tuyệt đối đã nằm trong Supabase redirect allowlist.
2. Email template sử dụng `{{ .RedirectTo }}` khi cần tôn trọng local/staging/production URL, thay vì khóa cứng `{{ .SiteURL }}`.
3. Không tạo lặp `/auth/callback/auth/callback`.
4. Confirm Signup sinh link có `token_hash` và `type=signup`.
5. Reset Password sinh link có `token_hash` và `type=recovery`.
6. Tài liệu phải đưa ví dụ chính xác cho:
   - local `http://localhost:3005`;
   - production placeholder;
   - danh sách Redirect URLs;
   - template Confirm Signup;
   - template Reset Password.

AG phải đối chiếu flow với Supabase Auth hiện hành và chứng minh URL cuối cùng bằng test, không chỉ kiểm tra chuỗi source.

## 4. Thiết kế test bắt buộc

### 4.1 Tách code để test được

Không unit test bằng cách import singleton rồi chỉ kiểm tra một boolean. Tách phần có thể kiểm thử:

- hàm đọc/validate config thuần;
- factory tạo client có thể inject/mock;
- auth adapter/interface nhỏ quanh các method Supabase;
- callback parser/type guard thuần;
- error mapper thuần.

Không cần thêm framework test nặng nếu Node test runner hiện tại đáp ứng được.

### 4.2 Unit/component tests

Tối thiểu phải có các nhóm sau:

1. Config:
   - thiếu URL/key;
   - URL sai protocol;
   - createClient throw;
   - client hợp lệ;
   - không lộ key trong error.
2. Auth initialization:
   - restore session thành công;
   - không có session;
   - getSession lỗi mạng vẫn kết thúc initializing;
   - listener cập nhật sign-in/sign-out;
   - cleanup unsubscribe;
   - StrictMode subscribe/unsubscribe cân bằng;
   - tác vụ hoàn thành sau unmount không set state.
3. Password reset:
   - success trung tính;
   - nonexistent account trung tính nếu Supabase trả kiểu đó;
   - network failure;
   - rate limit;
   - configuration failure;
   - unknown server failure.
4. Callback parser:
   - signup;
   - alias email;
   - recovery;
   - thiếu type;
   - type không hỗ trợ;
   - thiếu token;
   - token hết hạn;
   - callback chỉ verify một lần;
   - URL được làm sạch.
5. Error mapper:
   - mọi code đã định nghĩa;
   - unknown không chứa raw message/token.

### 4.3 Playwright với Supabase mocked ở network boundary

Không chỉ kiểm tra chế độ thiếu env. Tạo cấu hình test riêng bằng placeholder URL/key và mock các request `/auth/v1/*`.

Test tối thiểu:

- anonymous vẫn mở Home/Detail/Reader;
- đăng ký thành công hiện yêu cầu kiểm tra email;
- đăng nhập thành công và Header chuyển thành account menu;
- invalid credentials hiển thị lỗi Việt hóa;
- persisted session được khôi phục sau reload, không nhấp nháy sai trạng thái lâu;
- đăng xuất không xóa các key localStorage dữ liệu đọc;
- forgot password network failure không báo đã gửi;
- forgot password success dùng thông báo trung tính;
- callback signup success và token biến mất khỏi URL;
- callback recovery chuyển đến trang đổi mật khẩu;
- callback type không hợp lệ không gọi verify endpoint;
- truy cập/reset refresh không có recovery proof hiển thị “Yêu cầu liên kết mới”;
- show/hide password dùng được bằng Tab + Enter/Space;
- account menu dùng Escape được;
- mobile viewport của các form chính không tràn ngang.

Mock test không được gọi là acceptance Supabase thật.

### 4.4 Acceptance với Supabase thật

Phải có checklist và kết quả riêng:

- đăng ký bằng email thật;
- nhận email và xác nhận;
- trigger tạo `profiles`;
- đăng nhập, reload, mở tab mới;
- đăng xuất;
- gửi email recovery;
- callback recovery;
- đổi mật khẩu;
- link đã dùng/hết hạn;
- mất mạng.

Nếu chưa có project/env/email:

```text
BLOCKED — real Supabase/email acceptance not run
```

Không được ghi Phase 6B.2 “hoàn tất hoàn chỉnh” chỉ dựa vào mock/config-unavailable tests.

## 5. Trình tự thực hiện

1. Sửa F-01 và chạy secret/log scan ngay.
2. Sửa `.gitignore`/`.env.example`.
3. Refactor Supabase client nullable/config state.
4. Sửa error mapper.
5. Sửa password reset error policy.
6. Sửa callback parser, cleanup và recovery flow.
7. Thống nhất source với email template documentation.
8. Sửa accessibility nhưng giữ nguyên UI.
9. Bổ sung unit tests.
10. Bổ sung Playwright mocked-flow tests.
11. Chạy regression đầy đủ.
12. Nếu có Supabase test project, chạy acceptance thật; nếu không, ghi blocked.
13. Dừng để audit, không bắt đầu 6B.3.

## 6. Lệnh kiểm tra tối thiểu

```powershell
npm run build
npm run lint
npm run test:unit
npx playwright test tests/e2e/auth.spec.ts
npm run test:e2e
npm run test:publisher
git diff --check
git status --short
```

Nếu full E2E hoặc Supabase thật không chạy được vì môi trường, walkthrough phải ghi chính xác lệnh, lỗi và trạng thái blocked.

## 7. Deliverables AG phải gửi

1. Danh sách file mới.
2. Danh sách file sửa.
3. Mapping từng finding F-01 đến F-08 với đoạn thay đổi tương ứng.
4. Git diff summary.
5. Toàn bộ lệnh test và số pass/fail/skip.
6. Kết quả secret/log scan.
7. Kết quả kiểm tra `.env.example` được Git theo dõi.
8. Kết quả mocked auth flows.
9. Kết quả Supabase/email thật hoặc dòng BLOCKED chuẩn.
10. Xác nhận không sửa `storage.ts`, database contract và không bắt đầu 6B.3.

## 8. Definition of Done

Vòng sửa chỉ được coi là đạt khi:

- F-01 đến F-08 đều có code/test hoặc tài liệu chứng minh;
- không còn token/session/password trong log;
- password reset không báo thành công khi mất mạng;
- `.env.example` xuất hiện trong Git changes;
- client null không thể bị sử dụng như client hợp lệ;
- callback có allowlist và không verify hai lần;
- unknown error không lộ raw message;
- keyboard accessibility đạt;
- unit và mocked Playwright bao phủ các flow chính;
- regression Phase 1–6A vẫn đạt;
- acceptance thật được pass hoặc báo blocked trung thực;
- AG dừng ở checkpoint 6B.2.
