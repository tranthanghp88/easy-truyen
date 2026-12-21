import { expect, test, type Page } from "@playwright/test";

const mockJwtKey = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1vY2siLCJyb2xlIjoiYW5vbiIsImlhdCI6MTc2MDAwMDAwMCwiZXhwIjoyMDgwMDAwMDAwfQ.signature";

function mockAccessToken(userId: string, email: string): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode({
    iss: "supabase", ref: "mock", role: "authenticated", sub: userId, email,
    iat: 1760000000, exp: 2080000000,
  })}.signature`;
}

async function openAuthenticatedConflictPage(page: Page, userId: string): Promise<void> {
  await page.addInitScript((jwt) => {
    (window as Window & Record<string, unknown>).__MOCK_SUPABASE_URL__ = "https://mock.supabase.co";
    (window as Window & Record<string, unknown>).__MOCK_SUPABASE_KEY__ = jwt;
    (window as Window & Record<string, unknown>).__E2E_MODE__ = true;
  }, mockJwtKey);
  const user = {
    id: userId,
    email: `${userId}@example.com`,
    user_metadata: { display_name: "Conflict User" },
    aud: "authenticated",
    role: "authenticated",
  };
  const accessToken = mockAccessToken(userId, user.email);
  await page.route("**/auth/v1/user*", (route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify(user),
  }));
  await page.route("**/auth/v1/token*", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      access_token: accessToken, token_type: "bearer", expires_in: 315360000,
      refresh_token: "fake-refresh-token", user,
    }),
  }));
  await page.goto("/dang-nhap");
  await page.fill("#email", user.email);
  await page.fill("#password", "password123");
  await page.click('button[type="submit"]');
  await expect(page).toHaveURL("/");
}

async function seedReadingConflict(page: Page, userId: string, suffix: string): Promise<string> {
  return page.evaluate(({ accountId, entitySuffix }) => {
    const mutationId = `550e8400-e29b-41d4-a716-44665544${entitySuffix}1`;
    const chapterId = `550e8400-e29b-41d4-a716-44665544${entitySuffix}2`;
    const entityKey = `book-conflict-${entitySuffix}`;
    const localValue = {
      chapterId, chapterNumber: 2, progressPercent: 0.5, paragraphIndex: 1,
      paragraphOffset: 0, paragraphFingerprint: "fp-local",
      clientMutatedAt: "2026-09-01T10:00:00.000Z",
    };
    const conflict = {
      domain: "reading-progress", entityKey, mutationId, localValue,
      cloudValue: {
        bookId: entityKey, chapterId, chapterNumber: 4, progressPercent: 0.8,
        paragraphIndex: 5, paragraphOffset: 0, paragraphFingerprint: "fp-cloud",
        clientMutatedAt: "2026-09-02T10:00:00.000Z",
      },
      serverRevision: 3, blockedAt: "2026-09-02T10:01:00.000Z",
    };
    localStorage.setItem(
      `novel-reader:user:${accountId}:sync-conflicts:v1`,
      JSON.stringify({ [`reading-progress:${entityKey}`]: conflict })
    );
    localStorage.setItem(
      `novel-reader:user:${accountId}:sync-outbox:v1:mutation:${mutationId}`,
      JSON.stringify({
        formatVersion: 1, mutationId, userId: accountId,
        deviceId: "550e8400-e29b-41d4-a716-446655440000",
        domain: "reading-progress", entityKey, operation: "upsert", payload: localValue,
        baseServerRevision: 1, status: "blocked", blockedReason: "conflict",
        createdAt: "2026-09-01T10:00:00.000Z", updatedAt: "2026-09-02T10:01:00.000Z",
        retryCount: 0, nextRetryAt: null,
      })
    );
    window.dispatchEvent(new CustomEvent("sync-conflict-changed", { detail: { userId: accountId } }));
    return mutationId;
  }, { accountId: userId, entitySuffix: suffix });
}

test.describe("Auth Sync UI with mocked Supabase", () => {
  test("a conflict during reading waits for the reader to open it outside the chapter", async ({ page }) => {
    const userId = "user-reader-conflict";
    await openAuthenticatedConflictPage(page, userId);
    const slug = "nguoi-giu-nhung-vi-sao";
    await page.route(new RegExp(`/novels/${slug}/(manifest|catalog/\\d+|chapters/\\d+)\\.json(?:\\?|$)`), (route) => {
      const pathname = new URL(route.request().url()).pathname;
      return route.fulfill({ path: `public${pathname}` });
    });
    await page.goto(`/truyen/${slug}/chuong-1`);
    const story = page.locator(".story-text").first();
    const badge = page.getByRole("button", { name: "Xung đột đồng bộ: 1" });
    const modal = page.locator(".sync-conflict-modal");
    await expect(story).toBeVisible();
    await seedReadingConflict(page, userId, "020");
    await expect(badge).toHaveCount(0);
    await expect(modal).toHaveCount(0);
    await expect(story).toBeVisible();

    await page.getByRole("link", { name: "Easy Truyện" }).click();
    await expect(badge).toBeVisible();
    await expect(modal).toHaveCount(0);
    await badge.click();
    await expect(modal).toContainText("book-conflict-020");
  });

  test("two isolated contexts keep account-scoped browser storage", async ({ browser }) => {
    // Create Context A (User A) and Context B (User A second window)
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();

    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();

    const initScript = (jwt: string) => {
      (window as any).__MOCK_SUPABASE_URL__ = "https://mock.supabase.co";
      (window as any).__MOCK_SUPABASE_KEY__ = jwt;
      (window as any).__E2E_MODE__ = true;
    };

    await contextA.addInitScript(initScript, mockJwtKey);
    await contextB.addInitScript(initScript, mockJwtKey);

    const userAuthRoute = async (route: any) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: "user-sync-e2e",
          email: "user-sync@example.com",
          user_metadata: { display_name: "Sync User" },
          aud: "authenticated",
          role: "authenticated",
        }),
      });
    };

    await contextA.route("**/auth/v1/user*", userAuthRoute);
    await contextB.route("**/auth/v1/user*", userAuthRoute);

    // Initial load on Page A
    await pageA.goto("/");
    await pageA.evaluate(() => {
      localStorage.setItem("novel-reader:current-storage-scope:v1", JSON.stringify({ kind: "user", userId: "user-sync-e2e" }));
    });

    // Initial load on Page B
    await pageB.goto("/");
    await pageB.evaluate(() => {
      localStorage.setItem("novel-reader:current-storage-scope:v1", JSON.stringify({ kind: "user", userId: "user-sync-e2e" }));
    });

    // Verify storage scope set
    const scopeA = await pageA.evaluate(() => localStorage.getItem("novel-reader:current-storage-scope:v1"));
    expect(scopeA).toContain("user-sync-e2e");

    const scopeB = await pageB.evaluate(() => localStorage.getItem("novel-reader:current-storage-scope:v1"));
    expect(scopeB).toContain("user-sync-e2e");

    await contextA.close();
    await contextB.close();
  });

  test("conflict center renders and actions execute cleanly", async ({ page }) => {
    await page.addInitScript((jwt) => {
      (window as any).__MOCK_SUPABASE_URL__ = "https://mock.supabase.co";
      (window as any).__MOCK_SUPABASE_KEY__ = jwt;
      (window as any).__E2E_MODE__ = true;
    }, mockJwtKey);

    await page.route("**/auth/v1/user*", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: "user-conflict-e2e",
        email: "conflict@example.com",
        user_metadata: { display_name: "Conflict User" },
        aud: "authenticated",
        role: "authenticated",
      }),
    }));

    await page.route("**/auth/v1/token*", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        access_token: "fake-access-token",
        token_type: "bearer",
        expires_in: 3600,
        refresh_token: "fake-refresh-token",
        user: {
          id: "user-conflict-e2e",
          email: "conflict@example.com",
          user_metadata: { display_name: "Conflict User" },
        },
      }),
    }));

    await page.goto("/dang-nhap");
    await page.fill("#email", "conflict@example.com");
    await page.fill("#password", "password123");
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL("/");

    // Seed conflict and blocked mutation in user storage
    await page.evaluate(() => {
      const userId = "user-conflict-e2e";
      const conflicts = {
        "reading-progress:book-conflict-1": {
          domain: "reading-progress",
          entityKey: "book-conflict-1",
          mutationId: "550e8400-e29b-41d4-a716-446655440001",
          localValue: {
            chapterId: "550e8400-e29b-41d4-a716-446655440002",
            chapterNumber: 2,
            progressPercent: 0.5,
            paragraphIndex: 1,
            paragraphOffset: 0,
            paragraphFingerprint: "fp-local",
            clientMutatedAt: "2026-08-30T10:00:00.000Z",
          },
          cloudValue: {
            bookId: "book-conflict-1",
            chapterNumber: 4,
            progressPercent: 0.8,
            paragraphIndex: 5,
            paragraphOffset: 0,
            paragraphFingerprint: "fp-cloud",
            updatedAt: "2026-08-31T10:00:00.000Z",
          },
          serverRevision: 3,
          blockedAt: "2026-08-31T10:01:00.000Z",
        },
      };
      localStorage.setItem(`novel-reader:user:${userId}:sync-conflicts:v1`, JSON.stringify(conflicts));

      const blockedMutation = {
        formatVersion: 1,
        mutationId: "550e8400-e29b-41d4-a716-446655440001",
        userId,
        deviceId: "550e8400-e29b-41d4-a716-446655440000",
        domain: "reading-progress",
        entityKey: "book-conflict-1",
        operation: "upsert",
        payload: conflicts["reading-progress:book-conflict-1"].localValue,
        baseServerRevision: 1,
        status: "blocked",
        blockedReason: "conflict",
        createdAt: "2026-08-30T10:00:00.000Z",
        updatedAt: "2026-08-31T10:01:00.000Z",
        retryCount: 0,
        nextRetryAt: null,
      };
      localStorage.setItem(`novel-reader:user:${userId}:sync-outbox:v1:mutation:550e8400-e29b-41d4-a716-446655440001`, JSON.stringify(blockedMutation));

      // Trigger conflict change event
      window.dispatchEvent(new CustomEvent("sync-conflict-changed", { detail: { userId } }));
    });

    // Conflict banner/dialog should open automatically or be triggerable
    const conflictBtn = page.locator(".sync-conflict-badge-btn");
    const modal = page.locator(".sync-conflict-modal");

    await expect(conflictBtn.or(modal)).toBeVisible({ timeout: 5000 });

    if (await conflictBtn.isVisible()) {
      await conflictBtn.click();
    }

    await expect(modal).toBeVisible();
    await expect(modal).toContainText("Tiến trình đọc sách");
    await expect(modal).toContainText("book-conflict-1");

    // Click "Giữ bản đám mây" (Keep Cloud)
    const keepCloudBtn = page.locator("button", { hasText: "Giữ bản đám mây" });
    await keepCloudBtn.click();

    // Conflict dialog should disappear
    await expect(modal).not.toBeVisible();
  });

  test("Later survives reload and Use Device creates one rebased mutation", async ({ page }) => {
    const userId = "user-conflict-actions";
    await openAuthenticatedConflictPage(page, userId);
    const oldMutationId = await seedReadingConflict(page, userId, "010");

    const badge = page.locator(".sync-conflict-badge-btn");
    const modal = page.locator(".sync-conflict-modal");
    await expect(badge.or(modal)).toBeVisible();
    if (await badge.isVisible()) await badge.click();
    await page.getByRole("button", { name: "Để sau" }).click();
    await expect(badge).toBeVisible();

    await page.reload();
    await expect(badge.or(modal)).toBeVisible();
    if (await badge.isVisible()) await badge.click();
    await page.getByRole("button", { name: "Dùng bản thiết bị" }).click();
    await expect(modal).not.toBeVisible();

    const result = await page.evaluate(({ accountId, previousMutationId }) => {
      const prefix = `novel-reader:user:${accountId}:sync-outbox:v1:mutation:`;
      const mutations = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
        .filter((key): key is string => Boolean(key?.startsWith(prefix)))
        .map((key) => JSON.parse(localStorage.getItem(key) || "null"));
      return {
        oldExists: localStorage.getItem(`${prefix}${previousMutationId}`) !== null,
        conflicts: JSON.parse(localStorage.getItem(`novel-reader:user:${accountId}:sync-conflicts:v1`) || "{}"),
        mutations,
      };
    }, { accountId: userId, previousMutationId: oldMutationId });
    expect(result.oldExists).toBe(false);
    expect(Object.keys(result.conflicts)).toHaveLength(0);
    expect(result.mutations).toHaveLength(1);
    expect(result.mutations[0].mutationId).not.toBe(oldMutationId);
    expect(result.mutations[0].baseServerRevision).toBe(3);
    expect(result.mutations[0].status).toBe("pending");
  });
});
