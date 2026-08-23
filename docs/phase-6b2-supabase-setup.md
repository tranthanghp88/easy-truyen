# Hướng dẫn cấu hình Supabase - Phase 6B.2 (Auth Foundation)

Tài liệu này hướng dẫn cách cấu hình Supabase Dashboard và các tham số cần thiết để hệ thống xác thực của Novel Reader hoạt động chính xác.

---

## 1. Cấu hình Authentication Provider trên Supabase

1. Truy cập vào **Supabase Dashboard** -> Chọn dự án của bạn.
2. Di chuyển tới mục **Authentication** -> **Providers** -> **Email**.
3. Bật cấu hình:
   * **Enable Signup**: `true` (Cho phép đăng ký mới).
   * **Confirm Signup**: `true` (Bắt buộc xác thực Email trước khi đăng nhập).
   * **Secure email change**: `true`.
4. Click **Save** để lưu thay đổi.

---

## 2. Cấu hình Redirect URLs

Để Supabase chuyển hướng người dùng về ứng dụng sau khi xác nhận email hoặc khôi phục mật khẩu thành công:

1. Di chuyển tới **Authentication** -> **URL Configuration**.
2. Thiết lập **Site URL**:
   * URL chính thức của bạn (ví dụ: `https://novel-reader.yourdomain.com`).
3. Thiết lập **Redirect URLs** (Môi trường phát triển cục bộ và staging):
   * Thêm URL: `http://localhost:3005/**` (hoặc cổng Vite thực tế).
   * Thêm URL: `http://localhost:3000/**`.
   * Thêm URL: `https://staging-novel-reader.yourdomain.com/**`.

---

## 3. Cấu hình Email Templates

Thay đổi cấu trúc link trong Email để chuyển hướng đúng về route callback của Novel Reader (`/auth/callback`). Sử dụng biến **`{{ .RedirectTo }}`** thay vì khóa cứng `{{ .SiteURL }}` để tự động tôn trọng và chuyển tiếp về đúng môi trường (local/staging/production) phát sinh yêu cầu.

### 3.1. Template: Confirm Signup (Xác nhận đăng ký)
1. Di chuyển tới **Authentication** -> **Email Templates** -> **Confirm Signup**.
2. Sửa nội dung Email Body, thay đổi link xác thực sử dụng cấu trúc:
   ```html
   <p>Vui lòng click vào liên kết dưới đây để kích hoạt tài khoản của bạn:</p>
   <a href="{{ .RedirectTo }}?token_hash={{ .TokenHash }}&type=signup">Xác nhận tài khoản</a>
   ```

### 3.2. Template: Reset Password (Khôi phục mật khẩu)
1. Di chuyển tới **Authentication** -> **Email Templates** -> **Reset Password**.
2. Sửa nội dung Email Body thành:
   ```html
   <p>Vui lòng click vào liên kết dưới đây để đặt lại mật khẩu mới cho tài khoản:</p>
   <a href="{{ .RedirectTo }}?token_hash={{ .TokenHash }}&type=recovery">Đặt lại mật khẩu</a>
   ```

---

## 4. Thiết lập Biến môi trường

Tạo file `.env.local` ở thư mục gốc dự án (không commit lên Git) và khai báo thông tin dự án:

```bash
VITE_SUPABASE_URL=https://your-project-id.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...
```

`RedirectTo` do frontend truyền vào phải là URL gốc kết thúc bằng `/auth/callback`, không chứa query string. Hai template trên chịu trách nhiệm thêm `token_hash` và `type`; không thêm các tham số này lần thứ hai trong source.
