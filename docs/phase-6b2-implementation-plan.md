# Implementation Plan — Phase 6B.2: Auth Foundation

## 1. Mục tiêu

Phase 6B.2 bổ sung nền tảng tài khoản bằng Supabase Auth cho website Novel Reader:

- đăng ký bằng email và mật khẩu;
- xác nhận email;
- đăng nhập, đăng xuất;
- khôi phục phiên đăng nhập sau khi tải lại trang;
- quên mật khẩu và đặt mật khẩu mới;
- hiển thị trạng thái tài khoản ở Header;
- xử lý đầy đủ loading, thành công, lỗi, mất mạng và cấu hình Supabase bị thiếu.

Checkpoint của phase: người dùng có thể hoàn thành toàn bộ vòng đời đăng nhập bằng email thật. Dữ liệu đọc vẫn dùng vùng lưu trữ local hiện tại và **chưa đồng bộ lên cloud**.

## 2. Phạm vi bắt buộc

### Trong phạm vi

1. Cài `@supabase/supabase-js` và tạo một Supabase browser client duy nhất.
2. Tạo `AuthProvider` và hook `useAuth` làm nguồn trạng thái tài khoản duy nhất cho UI.
3. Tạo các màn hình/route:
   - `/dang-nhap`;
   - `/dang-ky`;
   - `/quen-mat-khau`;
   - `/auth/callback`;
   - `/dat-lai-mat-khau`.
4. Cập nhật Header để avatar mở menu tài khoản hoặc dẫn tới đăng nhập.
5. Giữ nguyên toàn bộ design language, theme và responsive hiện tại.
6. Unit test, Playwright UI test và checklist kiểm thử email thật.
7. Tài liệu cấu hình Supabase Dashboard và biến môi trường.

### Ngoài phạm vi — tuyệt đối không làm trong 6B.2

- Không sửa schema/RLS/RPC đã chốt ở 6B.1 nếu không tìm thấy lỗi blocking có bằng chứng.
- Không đọc hoặc ghi các bảng `reading_progress`, `speech_progress`, `chapter_states`, `bookmarks`, `reading_history`, `user_settings` từ frontend.
- Không namespace lại localStorage; việc đó thuộc 6B.3.
- Không tạo outbox, retry engine, realtime hoặc đồng bộ dữ liệu; thuộc 6B.4–6B.5.
- Không hiện hộp thoại Merge/Use Cloud/Keep Local; thuộc 6B.6.
- Không làm Admin UI, xuất bản truyện, Phase 7 hoặc sửa app a01.
- Không thêm OAuth, magic link, social login hoặc MFA.
- Không deploy và không đưa service-role key vào frontend.

## 3. Các quyết định kiến trúc đã chốt

### 3.1 Supabase client

Tạo `src/lib/supabase.ts`:

- đọc `VITE_SUPABASE_URL` và `VITE_SUPABASE_PUBLISHABLE_KEY`;
- chấp nhận tên cũ `VITE_SUPABASE_ANON_KEY` chỉ như fallback có ghi chú chuyển đổi;
- validate URL và key không rỗng;
- export trạng thái cấu hình và singleton client;
- dùng `persistSession: true`, `autoRefreshToken: true`, `detectSessionInUrl: true`;
- không crash toàn bộ Reader khi thiếu cấu hình: Auth UI hiển thị “Đăng nhập chưa được cấu hình”, còn chế độ đọc ẩn danh vẫn hoạt động.

Chỉ publishable/anon key được phép có tiền tố `VITE_`. Service-role key không được xuất hiện trong `.env`, source, test fixture, log hoặc bundle.

### 3.2 Auth state machine

`AuthProvider` phải công khai tối thiểu:

```ts
type AuthStatus =
  | "config-unavailable"
  | "initializing"
  | "anonymous"
  | "authenticated"
  | "error";

interface AuthContextValue {
  status: AuthStatus;
  session: Session | null;
  user: User | null;
  profile: { displayName: string } | null;
  error: AuthUiError | null;
  signUp(input: SignUpInput): Promise<AuthActionResult>;
  signIn(input: SignInInput): Promise<AuthActionResult>;
  signOut(): Promise<AuthActionResult>;
  requestPasswordReset(email: string): Promise<AuthActionResult>;
  updatePassword(password: string): Promise<AuthActionResult>;
  clearError(): void;
}
```

Quy tắc:

- gọi `getSession()` đúng một lần khi khởi tạo;
- đăng ký `onAuthStateChange` và hủy subscription khi unmount;
- không gọi chuỗi tác vụ Supabase bất đồng bộ nặng bên trong callback auth listener;
- React StrictMode không được tạo nhiều listener còn sống;
- `initializing` phải kết thúc cả khi Supabase lỗi hoặc mất mạng;
- anonymous user vẫn truy cập Home, Detail và Reader bình thường;
- 6B.2 chỉ đọc `display_name` của profile sau khi authenticated; lỗi profile không được đăng xuất người dùng;
- không tự suy ra quyền Admin từ `profiles` hoặc `user_metadata`.

### 3.3 Email confirmation và callback

Sử dụng callback do ứng dụng sở hữu:

```text
/auth/callback?token_hash=...&type=email
/auth/callback?token_hash=...&type=recovery
```

`AuthCallbackPage`:

1. Chỉ chấp nhận các `type` Supabase hợp lệ cần cho phase này.
2. Gọi `verifyOtp({ token_hash, type })` đúng một lần.
3. Với xác nhận đăng ký thành công: chuyển tới `/` và hiện thông báo thành công.
4. Với recovery thành công: chuyển tới `/dat-lai-mat-khau`.
5. Token thiếu, hết hạn, đã dùng hoặc URL lỗi phải có màn hình lỗi và action gửi lại/đăng nhập.
6. Xóa token/error nhạy cảm khỏi address bar bằng `navigate(..., { replace: true })` hoặc `history.replaceState` sau khi xử lý.
7. Không hỗ trợ tham số redirect tùy ý từ bên ngoài; chỉ điều hướng tới allowlist route nội bộ để tránh open redirect.

### 3.4 Password reset

- “Quên mật khẩu” gọi `resetPasswordForEmail` với redirect URL tuyệt đối tới `/auth/callback` hoặc flow recovery đã cấu hình thống nhất.
- Luôn hiển thị thông báo trung tính kiểu “Nếu email tồn tại, hướng dẫn đã được gửi”, không tiết lộ tài khoản có tồn tại hay không.
- Trang đặt lại mật khẩu chỉ hoạt động khi có recovery session hợp lệ.
- Mật khẩu mới nhập hai lần, tối thiểu 8 ký tự ở UI; Supabase vẫn là nơi kiểm tra cuối cùng.
- Sau `updateUser({ password })` thành công, điều hướng về thư viện và hiển thị xác nhận.
- Refresh trực tiếp `/dat-lai-mat-khau` không có recovery session phải đưa ra hướng dẫn xin liên kết mới, không treo loading.

## 4. UX và layout

### 4.1 Auth shell

- Trang sáng/tối theo theme hiện tại.
- Form nằm trong vùng đọc hẹp, typography và khoảng trắng đồng nhất với Reader.
- Không dùng layout dashboard hoặc hình minh họa lớn.
- Desktop tối đa khoảng 420–480px; mobile có padding an toàn và hỗ trợ Safari/iPhone.
- Input cao tối thiểu 44px; label luôn nhìn thấy, không chỉ dùng placeholder.
- Có show/hide password, trạng thái caps-lock nếu hợp lý, autocomplete chuẩn:
  - email: `email`;
  - đăng nhập: `current-password`;
  - đăng ký/reset: `new-password`.
- Submit bị khóa khi đang gửi; không gửi hai lần.
- Lỗi đặt gần trường liên quan và có vùng `aria-live` cho lỗi chung.
- Focus chuyển tới lỗi đầu tiên; sử dụng bàn phím hoàn chỉnh.

### 4.2 Header/account menu

Khi chưa đăng nhập:

- avatar hiện tại trở thành action “Đăng nhập” rõ ràng;
- không làm Reader mất diện tích.

Khi đang khôi phục session:

- hiển thị skeleton/placeholder nhỏ, không nhấp nháy từ “Đăng nhập” sang avatar.

Khi đã đăng nhập:

- avatar lấy chữ cái đầu từ `display_name`, fallback sang email;
- menu gồm email, tên hiển thị và “Đăng xuất”;
- chưa hiển thị “Đồng bộ xong”, vì sync chưa tồn tại;
- sau đăng xuất, dữ liệu local hiện tại không bị xóa hoặc đổi namespace trong phase này.

## 5. Error model

Tạo mapper lỗi riêng, không rải so sánh chuỗi lỗi trong component:

```ts
type AuthErrorCode =
  | "invalid-credentials"
  | "email-not-confirmed"
  | "email-already-registered"
  | "weak-password"
  | "rate-limited"
  | "expired-link"
  | "network"
  | "configuration"
  | "unknown";
```

- Người dùng nhận thông báo tiếng Việt dễ hiểu.
- Production không hiển thị stack trace, access token, refresh token, token hash hoặc raw Supabase response.
- Không ghi email/mật khẩu/token vào console.
- Lỗi mạng cho phép thử lại nhưng không tự lặp vô hạn.

## 6. File impact map dự kiến

### File mới

- `src/lib/supabase.ts`
- `src/auth/AuthProvider.tsx`
- `src/auth/useAuth.ts`
- `src/auth/authErrors.ts`
- `src/components/AuthShell.tsx`
- `src/components/AccountMenu.tsx`
- `src/pages/SignInPage.tsx`
- `src/pages/SignUpPage.tsx`
- `src/pages/ForgotPasswordPage.tsx`
- `src/pages/AuthCallbackPage.tsx`
- `src/pages/ResetPasswordPage.tsx`
- `tests/unit/auth.test.ts`
- `tests/e2e/auth.spec.ts`
- `.env.example`
- `docs/phase-6b2-supabase-setup.md`

### File được sửa

- `package.json`
- `package-lock.json`
- `src/App.tsx`
- `src/components/Header.tsx`
- `src/styles/globals.css`
- `src/vite-env.d.ts`

Chỉ sửa `src/main.tsx` nếu `AuthProvider` thật sự cần nằm ngoài `App`; ưu tiên đặt provider trong `App` để giữ bootstrap/recovery của Phase 4 nguyên vẹn.

Nếu triển khai khác danh sách trên, walkthrough phải giải thích lý do. Không được sửa `src/services/storage.ts` trong 6B.2.

## 7. Trình tự triển khai

1. Cài Supabase JS và bổ sung typed env.
2. Tạo client singleton có chế độ thiếu cấu hình an toàn.
3. Tạo error mapper và AuthProvider; unit test state restore/listener/error trước.
4. Bọc route tree bằng AuthProvider mà không thay đổi SpeechReaderProvider hoặc ErrorBoundary semantics.
5. Tạo AuthShell và năm trang auth.
6. Tạo callback confirmation/recovery có xử lý một lần và xóa token khỏi URL.
7. Nối Header/account menu; kiểm tra sign-out không xóa local data.
8. Bổ sung CSS responsive và accessibility.
9. Thêm Playwright tests bằng network mocking có kiểm soát; không phụ thuộc email thật cho CI mặc định.
10. Chạy test tự động, sau đó thực hiện acceptance email thật trên Supabase test project.

## 8. Test plan

### Unit tests bắt buộc

- thiếu env không crash Reader;
- restore session thành công, không session, lỗi mạng;
- auth listener cập nhật đúng sign-in/sign-out và cleanup đúng;
- StrictMode không để listener trùng;
- signup gửi `display_name` trong user metadata và redirect URL đúng;
- sign-in map invalid credentials/email unconfirmed;
- forgot password luôn trả thông báo trung tính;
- callback chỉ verify một lần;
- callback loại bỏ token khỏi URL;
- recovery session mới được đổi password;
- error mapper không làm lộ token/raw payload.

### Playwright bắt buộc

- anonymous vẫn mở Home, Detail và Reader;
- Header anonymous dẫn tới đăng nhập;
- chuyển qua lại đăng nhập/đăng ký/quên mật khẩu;
- validation form desktop và mobile;
- loading ngăn double submit;
- mocked signup success hiển thị yêu cầu kiểm tra email;
- mocked sign-in success đưa về URL trước đó hợp lệ;
- refresh với mocked persisted session không nhấp nháy sai trạng thái;
- sign-out trở về anonymous nhưng dữ liệu đọc local còn nguyên;
- callback success/error/reused token;
- reset password success và không có recovery session;
- keyboard, focus, accessible name và mobile Safari viewport.

### Acceptance với Supabase thật

Các test này không được ghi “pass” nếu chỉ mock hoặc skip:

1. Đăng ký bằng email có thể nhận thư.
2. Profile được trigger 6B.1 tạo tự động.
3. Trước xác nhận, đăng nhập bị xử lý đúng theo cấu hình project.
4. Link xác nhận đưa về đúng callback, tạo session và URL sạch token.
5. Reload và mở tab mới khôi phục session.
6. Đăng xuất làm mất session trên tab hiện tại.
7. Quên mật khẩu gửi email với thông báo chống dò tài khoản.
8. Link recovery mở đúng trang và đổi mật khẩu thành công.
9. Link hết hạn/đã dùng có thông báo và đường xin lại link.
10. Mất mạng không làm app treo ở `initializing`.

Nếu chưa có Supabase project/env/email, báo `BLOCKED — real auth acceptance not run`; không đổi thành pass và không dùng tài khoản giả để thay thế.

## 9. Cấu hình thủ công Supabase

Tài liệu setup phải hướng dẫn, nhưng không tự deploy:

1. Bật Email/Password và email confirmation.
2. Khai báo Site URL cho môi trường production sau này.
3. Thêm redirect URL local thực tế của Vite (`http://localhost:3005/**`) và URL production khi có.
4. Sửa Confirm Signup và Reset Password email template để dùng callback `token_hash` phù hợp.
5. Dùng publishable key trong `.env.local`; không commit `.env.local`.
6. Ghi rõ email mặc định của Supabase chỉ phù hợp thử nghiệm; không cấu hình SMTP trả phí trong phase này.

Các callback/template phải làm theo một flow duy nhất đã test; không trộn implicit fragment, PKCE code và token-hash theo các nhánh không thống nhất.

## 10. Definition of Done

6B.2 chỉ hoàn tất khi:

- build, lint, unit và Playwright regression đều đạt;
- năm route auth hoạt động và responsive;
- anonymous Reader không bị chặn;
- session restore không nhấp nháy hoặc treo;
- signup/confirmation/signin/signout/forgot/reset đã kiểm tra bằng Supabase thật, hoặc được báo blocked trung thực;
- không có service-role key hoặc token trong source/log/screenshot;
- không có code sync hoặc thay đổi namespace localStorage;
- walkthrough liệt kê file mới, file sửa, git diff summary, test đã chạy và test còn blocked.

Sau checkpoint này phải dừng để audit. Không bắt đầu 6B.3 nếu chưa được người dùng duyệt.
