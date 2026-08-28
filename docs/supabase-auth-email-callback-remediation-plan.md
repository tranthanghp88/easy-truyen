# Implementation Plan — Supabase Auth Email Callback Remediation

## 1. Mục tiêu

Điều tra và sửa đúng root cause khiến liên kết xác nhận email hoặc khôi phục mật khẩu quay về Novel Reader nhưng `/auth/callback` báo **“Không tìm thấy mã xác thực trong liên kết.”**

Kết quả cần đạt:

- Xác nhận đăng ký tạo được phiên đăng nhập hợp lệ.
- Password recovery mở đúng màn hình đặt lại mật khẩu và giữ recovery session hợp lệ.
- Login, logout và session restore không regression.
- Link thiếu/sai/hết hạn được báo lỗi có kiểm soát.
- Không giảm bảo mật, không tắt Confirm Email, không cấu hình Custom SMTP và không đưa secret/service-role key vào frontend.

Task này là remediation độc lập của Auth hiện tại. Không bắt đầu Phase 6B.5 và không sửa Reader, publishing hoặc sync trừ cleanup session thật sự bắt buộc khi auth state thay đổi.

---

## 2. Nguyên tắc triển khai

1. **Không đoán từ URL cuối cùng.** URL có thể đã được Supabase client xử lý và làm sạch trước khi React callback đọc nó.
2. **Chỉ một thành phần được quyền consume/exchange callback.** AuthProvider và CallbackPage không được cùng gọi exchange.
3. **Không trộn signup và recovery state.** Hai flow có thể dùng chung bộ parser/processor, nhưng phải có đích điều hướng và điều kiện thành công riêng.
4. **Không tuyên bố email thật PASS bằng mock.** Nếu không mở được email thật, báo `NEEDS MANUAL TEST`.
5. Sửa tối thiểu theo bằng chứng. Không đổi flow PKCE/implicit chỉ để thử vận may.

---

## 3. Phạm vi file cần audit

AG phải tìm và đọc implementation thực tế, tối thiểu gồm:

- Supabase client (`src/lib/supabase.ts` hoặc file tương đương).
- AuthProvider/context và hook Auth.
- Hàm đăng ký và trang đăng ký.
- `src/auth/authCallback.ts` hoặc parser tương đương.
- Trang `/auth/callback`.
- Trang quên mật khẩu và hàm `resetPasswordForEmail`.
- Trang đặt lại mật khẩu và `updateUser({ password })`.
- Route definitions trong `App.tsx`.
- Unit/E2E tests Auth hiện có.
- `package.json` và lockfile để xác nhận chính xác `@supabase/supabase-js` đang dùng; hiện repository dự kiến là `2.112.3`, nhưng phải xác minh từ lockfile.

Không sửa file trước khi hoàn tất bản đồ flow hiện tại.

---

## 4. Checkpoint A — Lập bản đồ và chứng minh root cause

### 4.1 Audit Supabase client

Ghi rõ:

- `flowType` là `pkce`, `implicit` hay đang dùng mặc định của đúng version.
- `detectSessionInUrl`, `persistSession`, `autoRefreshToken` và storage config.
- Client có tự xử lý URL khi module được import/khởi tạo hay không.
- Có nhiều Supabase client instance hay không.

### 4.2 Audit signup

Ghi lại giá trị thực tế được truyền vào:

- `supabase.auth.signUp()`.
- `options.emailRedirectTo`.
- Origin/route được tạo ở localhost.
- Có `next`, `type` hoặc state tự tạo hay không.

Không log email, access token, refresh token, authorization code hoặc toàn bộ confirmation URL.

### 4.3 Audit callback ownership

Lập timeline:

1. Browser vào callback.
2. Module Supabase được khởi tạo.
3. AuthProvider gọi initial session.
4. Callback component mount/effect.
5. `exchangeCodeForSession`, `getSession`, `getUser` và `onAuthStateChange` chạy lúc nào.
6. URL bị làm sạch hoặc navigate lúc nào.

Kiểm tra riêng:

- Query `code`.
- Query `token_hash` và `type`.
- Hash fragment `access_token`, `refresh_token`, `type`.
- Session/auth event đã tồn tại dù URL không còn tham số.
- Exchange bị gọi hai lần.
- StrictMode mount/effect lặp.
- AuthProvider navigate trước CallbackPage.

### 4.4 Audit password recovery

Ghi rõ:

- `resetPasswordForEmail(..., { redirectTo })` dùng URL nào.
- Recovery quay về callback chung hay route reset riêng.
- App xác định recovery bằng URL, auth event hay session marker nào.
- Refresh trang reset có được phép tiếp tục hay phải yêu cầu link mới.
- Recovery state có bị coi nhầm là login/signup success không.

### 4.5 Deliverable của Checkpoint A

Trước khi sửa, AG phải báo ngắn gọn:

- Flow thực tế: PKCE/implicit.
- Thành phần đang consume URL/session.
- Root cause có file + đoạn logic cụ thể.
- Kiến trúc sửa được chọn và lý do.

Không được dùng câu chung chung “Supabase không gửi code”.

---

## 5. Checkpoint B — Chuẩn hóa callback processor

Tạo hoặc chỉnh một processor duy nhất, có API rõ ràng và idempotent. Không để logic exchange rải ở page/provider.

Processor cần trả kết quả phân loại, ví dụ:

- `signup-confirmed`.
- `recovery-ready`.
- `already-authenticated` (URL đã được client xử lý nhưng session/event hợp lệ).
- `invalid-or-expired`.
- `missing-callback-state`.
- `configuration-unavailable`.

### Yêu cầu bắt buộc

- Nếu có PKCE `code`, chỉ exchange đúng một lần.
- Nếu flow implicit hợp lệ, xử lý theo behavior chính thức của version đang dùng; không tự parse rồi lưu token thủ công.
- Nếu Supabase client đã consume URL, processor phải đợi auth initialization có giới hạn rồi kiểm tra session/user hợp lệ thay vì báo thiếu code ngay lập tức.
- Direct visit `/auth/callback` không có callback intent và không có session mới phải báo lỗi có kiểm soát.
- Có guard chống StrictMode/double submit bằng promise hoặc processing state dùng chung, không chỉ boolean nằm trong một component mount.
- Không coi một session cũ bất kỳ là bằng chứng link hiện tại vừa xác nhận thành công. Phải có callback intent/auth event hoặc trạng thái khởi tạo phù hợp.
- Không render token/code vào UI, log hoặc diagnostic.
- Có timeout hữu hạn; không loading vô hạn.

AuthProvider chỉ nên sở hữu lifecycle session và phát auth state. Callback processor sở hữu callback exchange nếu kiến trúc đã chọn là explicit. Nếu giữ auto-detection của client, CallbackPage chỉ quan sát kết quả có kiểm soát và không exchange lần hai.

---

## 6. Checkpoint C — Sửa Confirm Signup

### Expected flow

`Sign Up → email → Supabase verify → redirect callback → callback processor → session/user verified → success → điều hướng hợp lý`

### Quy tắc

- `emailRedirectTo` phải được tạo từ origin hợp lệ và trỏ đúng callback route.
- Không hard-code production origin; localhost giữ `http://localhost:3005` khi chạy development.
- Sau callback, xác nhận bằng `getUser()` hoặc kết quả auth đáng tin cậy, không chỉ kiểm tra chuỗi URL.
- Success message/redirect chỉ xảy ra sau khi xác nhận session/user.
- Navigate chỉ chạy một lần.
- Unmount hoặc đổi tài khoản phải hủy/ignore phản hồi muộn.
- Trang callback refresh sau khi hoàn tất không được crash; có thể redirect về trang phù hợp hoặc báo link đã được xử lý.

Không redesign Auth UI.

---

## 7. Checkpoint D — Sửa Password Recovery

Ưu tiên route recovery riêng, ví dụ `/auth/reset-password`, nếu implementation hiện tại cần tách rõ flow. Không bắt buộc đổi route nếu callback chung đã có state machine rõ ràng.

### Expected flow

`Forgot Password → recovery email → Supabase verify → recovery callback/session → Reset Password form → updateUser → sign-out/clear recovery state phù hợp → login bằng mật khẩu mới`

### Yêu cầu

- `redirectTo` đúng route đã đăng ký.
- Chỉ mở form khi có recovery intent/session hợp lệ.
- Không cho session đăng nhập thông thường tự động được coi là recovery session.
- `updateUser({ password })` chống double submit.
- Thành công phải xóa marker recovery và điều hướng rõ ràng.
- Refresh trước khi hoàn tất:
  - nếu recovery session vẫn hợp lệ, cho tiếp tục;
  - nếu không còn hợp lệ, hiển thị “Liên kết đặt lại mật khẩu đã hết hạn hoặc không hợp lệ” và nút yêu cầu link mới;
  - không loading vô hạn.
- Link hết hạn, dùng lại hoặc sai phải được map sang thông báo an toàn.

---

## 8. Checkpoint E — Redirect và Dashboard

Sau khi code xác định URL thật, đối chiếu Dashboard:

- Authentication → URL Configuration.
- Site URL: `http://localhost:3005`.
- Redirect URLs phải chứa chính xác route code sử dụng, dự kiến:
  - `http://localhost:3005/auth/callback`
  - `http://localhost:3005/auth/reset-password` nếu dùng route riêng.

Wildcard `http://localhost:3005/**` có thể tiếp tục được dùng trong development nếu Supabase chấp nhận và code đúng. Không yêu cầu thay đổi Dashboard nếu không có bằng chứng cần thiết.

AG phải báo một trong hai:

- `Không cần thay đổi Supabase Dashboard`; hoặc
- Menu, field và từng URL chính xác cần thêm/sửa.

---

## 9. Test plan

### 9.1 Unit tests

- Parser nhận đúng PKCE code.
- Parser/processor xử lý đúng dạng callback thực tế đang dùng.
- URL đã được client consume nhưng auth initialization trả session hợp lệ.
- Missing callback state không có session.
- Provider và callback không exchange hai lần.
- StrictMode/double effect vẫn chỉ xử lý một lần.
- Provider initial loading không flash sai authenticated/anonymous.
- Recovery không bị nhận nhầm thành signup/login.
- Expired/invalid link mapping.
- `updateUser` double-submit guard.
- Không có token/code trong error/UI/log.

### 9.2 Playwright có mock

- Signup → callback success → authenticated → redirect.
- Callback processing chậm hơn AuthProvider và ngược lại.
- Callback reload.
- Direct callback visit.
- Invalid/expired callback.
- Forgot password → recovery callback → reset form → update password.
- Login, logout và reload/session restore.
- React StrictMode không gọi exchange/update hai lần.

Mock chỉ chứng minh frontend state machine, không chứng minh email hoặc Supabase thật.

### 9.3 Manual test với Supabase/email thật

Người dùng thực hiện trên account/email mới:

#### Confirm Signup

1. Đăng ký.
2. Nhận email.
3. Mở link trong cùng browser; sau đó thử thêm browser khác nếu cần xác minh giới hạn PKCE.
4. Callback không báo thiếu mã.
5. User/session hợp lệ.
6. Reload giữ session.
7. Logout thành công.

#### Password Reset

1. Yêu cầu reset.
2. Mở recovery email.
3. Form reset hợp lệ.
4. Đổi password.
5. Đăng nhập bằng password mới.
6. Link dùng lại/hết hạn báo lỗi có kiểm soát.

Nếu chưa làm phần này, trạng thái bắt buộc là `NEEDS MANUAL TEST`.

---

## 10. Lệnh kiểm tra tối thiểu

- Lint.
- TypeScript/production build.
- Unit tests Auth liên quan.
- Playwright Auth/callback/recovery liên quan.
- `git diff --check`.
- Scan production bundle để bảo đảm không có mock secret/test bridge ngoài cơ chế DEV đã kiểm soát.

Không cần chạy hoặc sửa test Reader/publishing nếu thay đổi không chạm đến chúng; nhưng phải chạy regression Auth hiện có.

---

## 11. Điều kiện hoàn tất

Chỉ kết luận code remediation hoàn tất khi:

- Root cause được chứng minh bằng implementation/timeline cụ thể.
- Một callback owner duy nhất.
- Confirm signup và recovery có state machine tách biệt.
- Unit, build, lint và Playwright liên quan đạt.
- Không giảm security hoặc expose secret.
- Dashboard instruction rõ ràng.
- Email thật được ghi đúng `PASS`, `NEEDS MANUAL TEST` hoặc `FAIL`.

Task chỉ được tuyên bố hoàn tất toàn phần khi cả confirm signup và password recovery được kiểm tra bằng email thật. Nếu code/test tự động đạt nhưng email thật chưa chạy, kết luận phải là **“Code complete — manual Supabase email verification pending.”**

---

## 12. Báo cáo bắt buộc của AG

1. **Root Cause** — file, logic và timeline chính xác.
2. **Files Modified / Files Created**.
3. **Findings Resolved**.
4. **Before / After**.
5. **Supabase Dashboard Changes Required**.
6. **Tests Run** với số pass/fail thực tế.
7. **Manual Verification Matrix**:
   - signup confirm;
   - password reset;
   - login;
   - logout;
   - session restore;
   - invalid/expired callback.
8. **Known Limitations**.
9. **Git diff summary**.

AG không được commit nếu chưa được người dùng yêu cầu và không được bắt đầu task tiếp theo.

