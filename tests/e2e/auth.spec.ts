import { test, expect } from '@playwright/test';

const mockJwtKey = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1vY2siLCJyb2xlIjoiYW5vbiIsImlhdCI6MTc2MDAwMDAwMCwiZXhwIjoyMDgwMDAwMDAwfQ.signature';

test.describe('Auth Foundation E2E - Config Unavailable Mode', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { window.__MOCK_SUPABASE_DISABLED__ = true; });
  });
  test('Should show configuration warnings on login, signup, and forgot-password if environment variables are missing', async ({ page }) => {
    // 1. Visit Login page
    await page.goto('/dang-nhap');
    await expect(page.locator('.auth-alert')).toContainText('Chế độ đăng nhập chưa được cấu hình');

    // 2. Visit Signup page
    await page.goto('/dang-ky');
    await expect(page.locator('.auth-alert')).toContainText('Chế độ đăng ký chưa được cấu hình');

    // 3. Visit Forgot Password page
    await page.goto('/quen-mat-khau');
    await expect(page.locator('.auth-alert')).toContainText('Chế độ khôi phục mật khẩu chưa được cấu hình');
  });

  test('Should block Reset Password page when accessed directly without recovery session', async ({ page }) => {
    await page.goto('/dat-lai-mat-khau');
    await expect(page.locator('h2')).toContainText('Liên kết không hợp lệ');
    const requestNewLinkBtn = page.locator('a:has-text("Yêu cầu liên kết mới")');
    await expect(requestNewLinkBtn).toBeVisible();
    await expect(requestNewLinkBtn).toHaveAttribute('href', '/quen-mat-khau');
  });
});

test.describe('Auth Foundation E2E - Configured Mode (Mocked Network Boundary)', () => {
  test.beforeEach(async ({ page }) => {
    // Inject mock config variables before page scripts evaluate (F-05)
    await page.addInitScript((jwt) => {
      (window as any).__MOCK_SUPABASE_URL__ = 'https://mock.supabase.co';
      (window as any).__MOCK_SUPABASE_KEY__ = jwt;
    }, mockJwtKey);

    // Mock initial user/session fetch to prevent DNS hanging on initialize (F-05)
    await page.route('**/auth/v1/user*', async route => {
      if (route.request().headers()['authorization'] === 'Bearer fake-access-token') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ id: 'user-123', email: 'test@gmail.com', user_metadata: { display_name: 'Minh Thư' } }),
        });
        return;
      }
      await route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'no session' })
      });
    });
  });

  test('Should sign in successfully, display AccountMenu, support Escape to close dropdown, and sign out without erasing history', async ({ page }) => {
    // Mock sign in API
    await page.route('**/auth/v1/token*', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          access_token: 'fake-access-token',
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'fake-refresh-token',
          user: { id: 'user-123', email: 'test@gmail.com', user_metadata: { display_name: 'Minh Thư' } }
        })
      });
    });

    // Mock logout API
    await page.route('**/auth/v1/logout*', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    // Set mock local storage reading history (should NOT be deleted on sign out)
    await page.addInitScript(() => {
      window.localStorage.setItem('novel-reader:reading-history:v1', JSON.stringify([{ id: 'truyen-123', title: 'Truyện test' }]));
    });

    await page.goto('/dang-nhap');
    await expect(page.locator('h2')).toContainText('Đăng nhập');

    // Fill form
    await page.fill('#email', 'test@gmail.com');
    await page.fill('#password', 'correctpassword');

    // Submit form
    await page.click('button[type="submit"]');

    // Wait for redirect to home
    await expect(page).toHaveURL('/');

    // Check account menu trigger button is visible instead of "Đăng nhập" link
    const triggerBtn = page.locator('button.account-menu-trigger');
    await expect(triggerBtn).toBeVisible();
    await expect(triggerBtn).toContainText('M'); // First initial of Minh Thư

    // Open dropdown
    await triggerBtn.click();
    await expect(page.locator('.account-dropdown')).toBeVisible();
    await expect(page.locator('.account-dropdown-name')).toContainText('Minh Thư');

    // Reload proves the persisted Supabase session is restored.
    await page.reload();
    await expect(page.locator('button.account-menu-trigger')).toContainText('M');

    // Close dropdown using Escape key and check focus returned to trigger (F-07 Accessibility)
    await page.locator('button.account-menu-trigger').click();
    await page.keyboard.press('Escape');
    await expect(page.locator('.account-dropdown')).not.toBeVisible();
    await expect(triggerBtn).toBeFocused();

    // Reopen and Sign Out
    await triggerBtn.click();
    const logoutBtn = page.locator('.account-dropdown-signout');
    await expect(logoutBtn).toBeVisible();
    await logoutBtn.click();

    // Verify back to "Đăng nhập" button
    const loginLink = page.locator('header.topbar .header-actions').getByText('Đăng nhập');
    await expect(loginLink).toBeVisible();

    // Check that reading history was NOT deleted on signout
    const history = await page.evaluate(() => window.localStorage.getItem('novel-reader:reading-history:v1'));
    expect(history).toContain('Truyện test');
  });

  test('Account page shows identity, changes password, and uploads a private avatar', async ({ page }) => {
    const user = { id: 'user-123', email: 'test@gmail.com', created_at: '2026-01-02T00:00:00Z', user_metadata: { display_name: 'Minh Thư' } };
    await page.route('**/auth/v1/token*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      access_token: 'fake-access-token', token_type: 'bearer', expires_in: 3600, refresh_token: 'fake-refresh-token', user,
    }) }));
    let passwordUpdated = false;
    let avatarMetadataUpdated = false;
    await page.route('**/auth/v1/user*', async route => {
      if (route.request().method() === 'PUT') {
        const body = route.request().postDataJSON() as { password?: string; data?: { avatar_path?: string } };
        passwordUpdated ||= body.password === 'newpassword123';
        avatarMetadataUpdated ||= body.data?.avatar_path?.startsWith('user-123/') === true;
        const updated = body.data ? { ...user, user_metadata: { ...user.user_metadata, ...body.data } } : user;
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: updated }) });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(user) });
    });
    await page.route('**/storage/v1/object/**', async route => {
      if (route.request().url().includes('/object/sign/')) {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ signedURL: '/storage/v1/object/sign/avatars/user-123/avatar.png?token=signed' }) });
      } else {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ Key: 'user-123/avatar.png' }) });
      }
    });

    await page.goto('/dang-nhap');
    await page.fill('#email', user.email);
    await page.fill('#password', 'correctpassword');
    await page.click('button[type="submit"]');
    await page.locator('button.account-menu-trigger').click();
    await page.getByRole('menuitem', { name: 'Thông tin tài khoản' }).click();
    await expect(page).toHaveURL('/tai-khoan');
    await expect(page.getByText(user.email, { exact: true })).toBeVisible();
    await expect(page.getByText('Minh Thư', { exact: true })).toBeVisible();

    await page.fill('#account-new-password', 'newpassword123');
    await page.fill('#account-confirm-password', 'newpassword123');
    await page.getByRole('button', { name: 'Đổi mật khẩu' }).click();
    await expect(page.getByText('Đã đổi mật khẩu.')).toBeVisible();

    await page.locator('input[type="file"]').setInputFiles({ name: 'avatar.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z7xkAAAAASUVORK5CYII=', 'base64') });
    await expect(page.getByText('Đã cập nhật ảnh đại diện.')).toBeVisible();
    expect(passwordUpdated).toBe(true);
    expect(avatarMetadataUpdated).toBe(true);
  });
  test('Should handle sign in credentials failure correctly with translated error', async ({ page }) => {
    // Mock sign in failure
    await page.route('**/auth/v1/token*', async route => {
      await route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'invalid_grant', message: 'Invalid login credentials' })
      });
    });

    await page.goto('/dang-nhap');
    await page.fill('#email', 'test@gmail.com');
    await page.fill('#password', 'wrongpassword');
    await page.click('button[type="submit"]');

    // Confirm localized message is displayed (F-06)
    await expect(page.locator('.auth-alert-danger')).toContainText('Email hoặc mật khẩu không chính xác');
  });

  test('Should sign up and show the neutral email-confirmation screen', async ({ page }) => {
    await page.route('**/auth/v1/signup*', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'new-user', email: 'new@example.com',
          user_metadata: { display_name: 'Bạn đọc mới' },
          identities: [],
        }),
      });
    });
    await page.goto('/dang-ky');
    await page.fill('#email', 'new@example.com');
    await page.fill('#displayName', 'Bạn đọc mới');
    await page.fill('#password', 'password123');
    await page.fill('#confirmPassword', 'password123');
    await page.click('button[type="submit"]');
    await expect(page.locator('.auth-alert-success')).toContainText('Một thư xác nhận đã được gửi');
  });

  test('Should support keyboard password show/hide toggle toggling input types', async ({ page }) => {
    await page.goto('/dang-nhap');

    const passwordInput = page.locator('#password');
    const toggleBtn = page.locator('.password-toggle-btn');

    await expect(passwordInput).toHaveAttribute('type', 'password');

    // Focus and click using Keyboard Enter/Space (F-07 Tab Index / Accessibility)
    await toggleBtn.focus();
    await page.keyboard.press('Space');
    await expect(passwordInput).toHaveAttribute('type', 'text');

    await page.keyboard.press('Enter');
    await expect(passwordInput).toHaveAttribute('type', 'password');
  });

  test('Should verify OTP callback, clean URL tokens, and redirect correctly', async ({ page }) => {
    // Mock verify OTP API
    let verifyCallCount = 0;
    await page.route('**/auth/v1/verify*', async route => {
      verifyCallCount += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          access_token: 'verified-access-token',
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'verified-refresh-token',
          user: { id: 'user-123', email: 'verified@gmail.com' }
        })
      });
    });
    await page.route('**/auth/v1/user*', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ id: 'user-123', email: 'verified@gmail.com' }),
      });
    });

    // Navigate to Auth Callback with query params (Confirm signup flow)
    await page.goto('/auth/callback?token_hash=otp_token_123&type=signup');

    // Check that URL gets cleaned up (token_hash and type parameters removed from URL) (F-04)
    await expect(page).toHaveURL(/\/$/); // Redirected to home page /

    // Confirm that the verify OTP endpoint was called
    expect(verifyCallCount).toBe(1);

    // Verify success banner is shown in Home state
    await expect(page.locator('.auth-success-toast')).toContainText('Xác nhận tài khoản thành công');
  });

  test('Should reject a direct callback visit without callback intent', async ({ page }) => {
    await page.goto('/auth/callback');
    await expect(page.locator('.auth-alert-danger')).toContainText('Không tìm thấy mã xác thực');
  });

  test('Should complete a recovery callback and update the password', async ({ page }) => {
    let verifyCallCount = 0;
    await page.route('**/auth/v1/verify*', async route => {
      verifyCallCount += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          access_token: 'recovery-access-token', token_type: 'bearer', expires_in: 3600,
          refresh_token: 'recovery-refresh-token',
          user: { id: 'user-123', email: 'verified@gmail.com' },
        }),
      });
    });
    await page.route('**/auth/v1/user*', async route => {
      if (route.request().method() === 'PUT') {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'user-123' }) });
      } else {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ id: 'user-123', email: 'verified@gmail.com' }),
        });
      }
    });

    await page.goto('/auth/callback?token_hash=recovery_token&type=recovery');
    await expect(page).toHaveURL('/dat-lai-mat-khau');
    expect(verifyCallCount).toBe(1);
    await page.fill('#password', 'newpassword123');
    await page.fill('#confirmPassword', 'newpassword123');
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL('/');
    await expect(page.locator('.auth-success-toast')).toContainText('Đổi mật khẩu thành công');
  });

  test('Should block invalid OTP callback types and not hit verifyOtp endpoint', async ({ page }) => {
    let verifyCalled = false;
    await page.route('**/auth/v1/verify*', async route => {
      verifyCalled = true;
      await route.fulfill({ status: 200, body: '{}' });
    });

    // Navigate with unsupported callback type (F-04 & P2)
    await page.goto('/auth/callback?token_hash=token123&type=email_change');

    // Expect configuration warning and verification NOT hit
    await expect(page.locator('.auth-alert-danger')).toContainText('Loại xác thực không được hỗ trợ');
    expect(verifyCalled).toBe(false);
  });

  test('Should fail on reset password network error', async ({ page }) => {
    await page.route('**/auth/v1/recover*', async route => {
      await route.abort('failed'); // Simulates network failure
    });

    await page.goto('/quen-mat-khau');
    await page.fill('#email', 'network@gmail.com');
    await page.click('button[type="submit"]');

    await expect(page.locator('.auth-alert-danger')).toContainText('Không thể kết nối');
  });

  test('Should report success on reset password user not found (neutral security response)', async ({ page }) => {
    await page.route('**/auth/v1/recover*', async route => {
      await route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'user_not_found', message: 'User not found' })
      });
    });

    await page.goto('/quen-mat-khau');
    await page.fill('#email', 'nonexistent@gmail.com');
    await page.click('button[type="submit"]');

    // Neutral success message displayed instead of database error to prevent email scanning
    await expect(page.locator('.auth-form')).toContainText('Nếu email');
  });

  test('Should expose a safe failure for unknown reset-password server errors', async ({ page }) => {
    await page.route('**/auth/v1/recover*', async route => {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Internal database detail must stay private' }),
      });
    });
    await page.goto('/quen-mat-khau');
    await page.fill('#email', 'reader@example.com');
    await page.click('button[type="submit"]');
    const alert = page.locator('.auth-alert-danger');
    await expect(alert).toContainText('lỗi không xác định');
    await expect(alert).not.toContainText('Internal database');
  });

  test('Auth form does not overflow an iPhone-sized viewport', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/dang-nhap');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(overflow).toBe(false);
  });
});
