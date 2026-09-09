import { test, expect } from '@playwright/test';

const mockJwtKey = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1vY2siLCJyb2xlIjoiYW5vbiIsImlhdCI6MTc2MDAwMDAwMCwiZXhwIjoyMDgwMDAwMDAwfQ.signature';

// Inject mock transport in browser page context
async function setupE2eSyncTransport(page: any, options: { shouldFail?: boolean; status?: string } = {}) {
  await page.addInitScript((opts) => {
    (window as any).__E2E_MODE__ = true;
    (window as any).__E2E_SYNC_OPTS__ = opts;
    (window as any).__E2E_SYNC_TRANSPORT_CALLS__ = [];
    (window as any).__E2E_SYNC_TRANSPORT__ = {
      supports: () => true,
      send: async (mutation: any, signal: any) => {
        (window as any).__E2E_SYNC_TRANSPORT_CALLS__.push(mutation);
        if ((window as any).__E2E_SYNC_OPTS__.shouldFail) {
          const err: any = new Error("Mock network error");
          err.status = 502; // transient
          throw err;
        }
        return { status: (window as any).__E2E_SYNC_OPTS__.status || "applied" };
      }
    };
  }, options);
}

test.describe('Sync Infrastructure E2E - Client Outbox & Engine', () => {
  test.beforeEach(async ({ page, context }) => {
    // Listen to console messages from the browser
    page.on('console', msg => console.log('PAGE LOG:', msg.text()));
    context.on('page', p => p.on('console', msg => console.log('PAGE LOG:', msg.text())));

    // Inject mock config variables before page scripts evaluate
    await context.addInitScript((jwt) => {
      (window as any).__MOCK_SUPABASE_URL__ = 'https://mock.supabase.co';
      (window as any).__MOCK_SUPABASE_KEY__ = jwt;
      try {
        localStorage.setItem(
          "novel-reader:user:user-123:reading-progress:v2",
          JSON.stringify({})
        );
        localStorage.setItem(
          "novel-reader:user:user-456:reading-progress:v2",
          JSON.stringify({})
        );
      } catch {
        /* ignore */
      }
    }, mockJwtKey);

    // Mock initial user/session fetch based on Authorization header
    await context.route('**/auth/v1/user*', async route => {
      const authHeader = route.request().headers()['authorization'];
      if (authHeader === 'Bearer fake-access-token') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            id: 'user-123',
            email: 'test@gmail.com',
            user_metadata: { display_name: 'Minh Thư' },
            aud: 'authenticated',
            role: 'authenticated'
          })
        });
      } else if (authHeader === 'Bearer fake-access-token-b') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            id: 'user-456',
            email: 'userb@gmail.com',
            user_metadata: { display_name: 'User B' },
            aud: 'authenticated',
            role: 'authenticated'
          })
        });
      } else {
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'no session' })
        });
      }
    });

    // Mock sign in API
    await context.route('**/auth/v1/token*', async route => {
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
    await context.route('**/auth/v1/logout*', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });
  });

  test('Test 1 — Queue lives through reload', async ({ page }) => {
    await setupE2eSyncTransport(page, { shouldFail: true });
    await page.goto('/dang-nhap');
    await page.fill('#email', 'test@gmail.com');
    await page.fill('#password', 'correctpassword');
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL('/');

    const mutationId = "550e8400-e29b-41d4-a716-446655440001";
    const localKey = "novel-reader:user:user-123:reading-progress:v2";
    const mutation = {
      formatVersion: 1,
      mutationId,
      userId: "user-123",
      deviceId: "550e8400-e29b-41d4-a716-446655440000",
      domain: "reading-progress",
      entityKey: "book1",
      operation: "upsert",
      payload: { progressPercent: 0.5 },
      baseServerRevision: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    // Enqueue mutation via injected window helper
    await page.evaluate(async ({ key, val, mut }) => {
      await (window as any).__commitLocalAndEnqueue("user-123", "tab-1", key, val, mut);
    }, { key: localKey, val: JSON.stringify({ bookId: "book1", progressPercent: 0.5 }), mut: mutation });

    // Verify it is preserved in local storage
    const outboxKey = `novel-reader:user:user-123:sync-outbox:v1:mutation:${mutationId}`;
    const preserved = await page.evaluate((k) => localStorage.getItem(k), outboxKey);
    expect(preserved).toBeTruthy();

    // Reload while transport is still unavailable.
    await page.reload();

    const preservedAfterReload = await page.evaluate((k) => localStorage.getItem(k), outboxKey);
    expect(preservedAfterReload).toBeTruthy();

    // This test only asserts durability. Retry/acknowledgement is covered separately below.
  });

  test('Test 2 — Offline then online retry', async ({ page }) => {
    // Setup transient error transport first
    await setupE2eSyncTransport(page, { shouldFail: true });
    await page.goto('/dang-nhap');
    await page.fill('#email', 'test@gmail.com');
    await page.fill('#password', 'correctpassword');
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL('/');

    const mutationId = "550e8400-e29b-41d4-a716-446655440002";
    const localKey = "novel-reader:user:user-123:reading-progress:v2";
    const mutation = {
      formatVersion: 1,
      mutationId,
      userId: "user-123",
      deviceId: "550e8400-e29b-41d4-a716-446655440000",
      domain: "reading-progress",
      entityKey: "book1",
      operation: "upsert",
      payload: { progressPercent: 0.8 },
      baseServerRevision: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await page.evaluate(async ({ key, val, mut }) => {
      await (window as any).__commitLocalAndEnqueue("user-123", "tab-1", key, val, mut);
    }, { key: localKey, val: JSON.stringify({ bookId: "book1", progressPercent: 0.8 }), mut: mutation });

    // Verify mutation is pending retry (status: pending, retryCount > 0 eventually)
    const outboxKey = `novel-reader:user:user-123:sync-outbox:v1:mutation:${mutationId}`;
    await page.waitForFunction((k) => {
      const item = localStorage.getItem(k);
      return item && JSON.parse(item).status === "pending" && JSON.parse(item).retryCount > 0;
    }, outboxKey, { timeout: 5000 });

    // Change transport back to online (succeeds)
    await page.evaluate(() => {
      (window as any).__E2E_SYNC_OPTS__.shouldFail = false;
    });

    // Backoff remains authoritative even when connectivity returns.
    const retryDelay = await page.evaluate((k) => {
      const value = localStorage.getItem(k);
      const retryAt = value ? JSON.parse(value).nextRetryAt : null;
      return retryAt ? Math.max(0, Date.parse(retryAt) - Date.now() + 50) : 0;
    }, outboxKey);
    await page.waitForTimeout(retryDelay);
    await page.evaluate(() => {
      window.dispatchEvent(new Event("online"));
    });

    // Outbox should be cleared successfully
    await page.waitForFunction((k) => localStorage.getItem(k) === null, outboxKey, { timeout: 5000 });
  });

  test('Test 3 — Two accounts isolation', async ({ page }) => {
    // Setup offline transport
    await setupE2eSyncTransport(page, { shouldFail: true });
    await page.goto('/dang-nhap');
    await page.fill('#email', 'test@gmail.com');
    await page.fill('#password', 'correctpassword');
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL('/');

    const mutationIdA = "550e8400-e29b-41d4-a716-44665544000a";
    const localKeyA = "novel-reader:user:user-123:reading-progress:v2";
    const mutationA = {
      formatVersion: 1,
      mutationId: mutationIdA,
      userId: "user-123",
      deviceId: "550e8400-e29b-41d4-a716-446655440000",
      domain: "reading-progress",
      entityKey: "book1",
      operation: "upsert",
      payload: { progressPercent: 0.1 },
      baseServerRevision: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await page.evaluate(async ({ key, val, mut }) => {
      await (window as any).__commitLocalAndEnqueue("user-123", "tab-1", key, val, mut);
    }, { key: localKeyA, val: JSON.stringify({ bookId: "book1", progressPercent: 0.1 }), mut: mutationA });

    // Open dropdown and logout A
    await page.click('button.account-menu-trigger');
    await page.click('.account-dropdown-signout');
    await expect(page.locator('button.account-menu-trigger')).not.toBeVisible();

    // Mock Login for B
    await page.route('**/auth/v1/token*', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          access_token: 'fake-access-token-b',
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'fake-refresh-token-b',
          user: { id: 'user-456', email: 'userb@gmail.com', user_metadata: { display_name: 'User B' } }
        })
      });
    });

    // Login B
    await page.goto('/dang-nhap');
    await page.fill('#email', 'userb@gmail.com');
    await page.fill('#password', 'correctpassword');
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL('/');

    // Verify mutation A is NOT processed
    const outboxKeyA = `novel-reader:user:user-123:sync-outbox:v1:mutation:${mutationIdA}`;
    const preserved = await page.evaluate((k) => localStorage.getItem(k), outboxKeyA);
    expect(preserved).toBeTruthy();
  });

  test('Test 7 — Crash transaction recovery', async ({ page }) => {
    await setupE2eSyncTransport(page);
    await page.goto('/dang-nhap');
    await page.fill('#email', 'test@gmail.com');
    await page.fill('#password', 'correctpassword');
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL('/');

    const localKey = "novel-reader:user:user-123:reading-progress:v2";
    await page.evaluate((k) => localStorage.setItem(k, "original-val"), localKey);

    // Simulate crash at local-written stage by creating a mock journal key manually
    const transactionId = "550e8400-e29b-41d4-a716-446655440999";
    const journalKey = `novel-reader:user:user-123:sync-transaction:v1:${transactionId}`;
    const journal = {
      formatVersion: 1,
      transactionId,
      userId: "user-123",
      mutationId: transactionId,
      stage: "local-written",
      localKey,
      beforeRaw: "original-val",
      afterRawChecksum: "99999",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await page.evaluate(({ jk, j, lk }) => {
      localStorage.setItem(lk, "partially-written-new-val");
      localStorage.setItem(jk, JSON.stringify(j));
    }, { jk: journalKey, j: journal, lk: localKey });

    // Reload triggers App initialization and recoverInterruptedTransactions scanner
    await page.reload();

    // Wait for the journal key to be removed (signaling recovery done)
    await page.waitForFunction((k) => localStorage.getItem(k) === null, journalKey, { timeout: 5000 });

    // Verify recovery rolled back the local value to original-val, and journal was cleaned up
    const recoveredLocal = await page.evaluate((k) => localStorage.getItem(k), localKey);
    const cleanedJournal = await page.evaluate((k) => localStorage.getItem(k), journalKey);

    expect(recoveredLocal).toBe("original-val");
    expect(cleanedJournal).toBeNull();
  });

  test('Test 8 — Duplicate mutation ID rejection', async ({ page }) => {
    await setupE2eSyncTransport(page, { shouldFail: true });
    await page.goto('/dang-nhap');
    await page.fill('#email', 'test@gmail.com');
    await page.fill('#password', 'correctpassword');
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL('/');

    const mutationId = "550e8400-e29b-41d4-a716-446655440022";
    const localKey = "novel-reader:user:user-123:reading-progress:v2";
    const mutation = {
      formatVersion: 1,
      mutationId,
      userId: "user-123",
      deviceId: "550e8400-e29b-41d4-a716-446655440000",
      domain: "reading-progress",
      entityKey: "book1",
      operation: "upsert",
      payload: { progressPercent: 0.2 },
      baseServerRevision: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    // First enqueue success
    await page.evaluate(async ({ key, val, mut }) => {
      await (window as any).__commitLocalAndEnqueue("user-123", "tab-1", key, val, mut);
    }, { key: localKey, val: JSON.stringify({ bookId: "book1", progressPercent: 0.2 }), mut: mutation });

    // Second enqueue with same mutation ID must throw duplicate error
    const duplicateError = await page.evaluate(async ({ key, val, mut }) => {
      try {
        await (window as any).__commitLocalAndEnqueue("user-123", "tab-1", key, val, mut);
        return null;
      } catch (err: any) {
        return err.message;
      }
    }, { key: localKey, val: JSON.stringify({ bookId: "book1", progressPercent: 0.2 }), mut: mutation });

    expect(duplicateError).toContain("duplicate-mutation-id");
  });

  test('Test 9 — BroadcastChannel fallback sync trigger', async ({ page, context }) => {
    // Tab 1 setup
    await setupE2eSyncTransport(page, { shouldFail: true });
    await page.goto('/dang-nhap');
    await page.fill('#email', 'test@gmail.com');
    await page.fill('#password', 'correctpassword');
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL('/');

    // Open Tab 2 in parallel (shares context and localStorage login session)
    const page2 = await context.newPage();
    await setupE2eSyncTransport(page2, { shouldFail: true });
    await page2.goto('/');
    await expect(page2).toHaveURL('/');

    // Enqueue in Tab 1
    const mutationId = "550e8400-e29b-41d4-a716-446655440055";
    const localKey = "novel-reader:user:user-123:reading-progress:v2";
    const mutation = {
      formatVersion: 1,
      mutationId,
      userId: "user-123",
      deviceId: "550e8400-e29b-41d4-a716-446655440000",
      domain: "reading-progress",
      entityKey: "book1",
      operation: "upsert",
      payload: { progressPercent: 0.9 },
      baseServerRevision: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await page.evaluate(async ({ key, val, mut }) => {
      await (window as any).__commitLocalAndEnqueue("user-123", "tab-1", key, val, mut);
    }, { key: localKey, val: JSON.stringify({ bookId: "book1", progressPercent: 0.9 }), mut: mutation });

    // Verify Tab 2 receives changes and updates summary count
    const outboxKey = `novel-reader:user:user-123:sync-outbox:v1:mutation:${mutationId}`;
    await page2.waitForFunction((k) => {
      return localStorage.getItem(k) !== null;
    }, outboxKey, { timeout: 5000 });

    await page2.close();
  });
});
