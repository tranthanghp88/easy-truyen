# Task đang chờ — Audit và sửa Supabase Auth email callback

## Trạng thái

- **Chưa thực hiện.**
- Đây là task sửa lỗi Supabase Auth độc lập, cần xử lý trước khi dùng kiểm thử Auth/Supabase thật làm bằng chứng đóng Phase 6B.
- Không được coi flow xác nhận email hoặc khôi phục mật khẩu là PASS trước khi task này hoàn tất và người dùng kiểm thử email thật.

## Hiện trạng

- Site URL: `http://localhost:3005`
- Redirect allowlist: `http://localhost:3005/**`
- Email Provider: bật.
- Confirm Email: bật.
- Dùng dịch vụ gửi email mặc định của Supabase.
- Không dùng Custom SMTP; template Confirm Signup mặc định không chỉnh Source được.
- Đăng ký gửi email thành công, nhưng sau khi bấm **Confirm email address**, trình duyệt về `http://localhost:3005/auth/callback` và ứng dụng báo: **“Không tìm thấy mã xác thực trong liên kết.”**
- URL cuối không còn `?code=...`, `token_hash` hoặc hash token hiển thị rõ.

## Mục tiêu

Điều tra root cause trong implementation thực tế và sửa tối thiểu để:

1. Confirm signup tạo session hợp lệ và không còn báo thiếu mã.
2. Password reset tạo đúng recovery session, đổi được mật khẩu và đăng nhập lại được.
3. Login, logout và session restore tiếp tục hoạt động.
4. Callback sai/hết hạn hiển thị lỗi có kiểm soát.

## Audit bắt buộc

### Signup và Supabase client

- `supabase.auth.signUp()` và `options.emailRedirectTo`.
- URL redirect thực tế.
- Cấu hình client, `flowType` và phiên bản `@supabase/supabase-js` đang cài.
- Xác định chính xác app dùng PKCE hay implicit và kiểm tra tính nhất quán toàn flow.

### Callback

- Route/component `/auth/callback` đang đọc `code`, `token_hash`, `access_token`, hash fragment hay dữ liệu nào.
- Việc dùng `exchangeCodeForSession()`, `getSession()`, `getUser()` và auth state listener.
- Không kết luận email thiếu code chỉ từ URL cuối; phải kiểm tra client/provider có consume tham số trước callback hay không.

### Auth initialization và race condition

- Auth provider/context, initial session, restore session và `onAuthStateChange`.
- Callback và provider có exchange hai lần không.
- React StrictMode có chạy effect lặp không.
- Có navigate sớm hoặc làm mất query/hash trước khi callback đọc không.

### Password reset

- `resetPasswordForEmail`, `redirectTo`, recovery event/session và reset route.
- `updateUser({ password })`.
- Link recovery sai hoặc hết hạn.
- Không dùng chung signup callback nếu kiến trúc cần route recovery riêng.

## Ràng buộc

- Giữ `http://localhost:3005`.
- Không cấu hình Custom SMTP.
- Không tắt Confirm Email hoặc bỏ qua xác nhận.
- Không hard-code token.
- Không đưa secret/service-role key vào frontend; tiếp tục dùng Publishable Key và RLS hiện tại.
- Không redesign UI, sửa Reader/publishing/sync ngoài phần auth liên quan, hoặc bắt đầu phase khác.
- Nếu cần migration/schema lớn: dừng và báo trước.
- Không tự kết luận wildcard redirect sai nếu chưa chứng minh bằng code/behavior thực tế.

## Flow mong đợi

### Confirm signup

`Sign Up → email xác nhận → click link → Supabase xác minh → Novel Reader nhận session → authenticated → thông báo/redirect thành công`

### Password reset

`Forgot Password → email recovery → click link → recovery session → nhập mật khẩu mới → updateUser → đăng nhập bằng mật khẩu mới`

## Verification

### Tự động

- Parser/callback cho PKCE và các dạng link thực tế được hỗ trợ.
- Không exchange hai lần trong StrictMode.
- Invalid/missing/expired callback được xử lý an toàn.
- Login, logout và session restore không regression.
- Password reset route/session/update password.

### Thủ công với email thật

- Tạo tài khoản mới, nhận email, click confirm, session hợp lệ.
- Nhận email recovery, click link, đổi mật khẩu, đăng nhập bằng mật khẩu mới.
- Reload khôi phục session và logout thành công.

Nếu môi trường thực thi không thể mở email thật, kết quả phải ghi **NEEDS MANUAL TEST**, không được tuyên bố PASS.

## Báo cáo khi hoàn tất

- Root Cause chính xác.
- Files Modified.
- Before / After.
- Supabase Dashboard Changes Required, gồm menu/field/value; hoặc ghi rõ không cần thay đổi.
- Verification: signup confirm, password reset, login, logout, session restore.
- Known Limitations.

