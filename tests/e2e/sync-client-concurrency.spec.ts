import { expect, test } from "@playwright/test";

const mockJwtKey =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1vY2siLCJyb2xlIjoiYW5vbiIsImlhdCI6MTc2MDAwMDAwMCwiZXhwIjoyMDgwMDAwMDAwfQ.signature";

test("a local write committed while pull is in flight is not overwritten", async ({
  page,
  context,
}) => {
  const criticalConsoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") criticalConsoleErrors.push(message.text());
  });
  await context.addInitScript((jwt) => {
    try {
      localStorage.clear();
      sessionStorage.clear();
      localStorage.setItem(
        "novel-reader:user:user-client-concurrency:reading-progress:v2",
        JSON.stringify({})
      );
    } catch {
      /* ignore */
    }
    (window as Window & Record<string, unknown>).__MOCK_SUPABASE_URL__ =
      "https://mock.supabase.co";
    (window as Window & Record<string, unknown>).__MOCK_SUPABASE_KEY__ = jwt;
  }, mockJwtKey);

  await context.route("**/auth/v1/user*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: "user-client-concurrency",
        email: "concurrency@example.com",
        user_metadata: { display_name: "Concurrency User" },
        aud: "authenticated",
        role: "authenticated",
      }),
    })
  );
  await context.route("**/auth/v1/token*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        access_token: "fake-access-token",
        token_type: "bearer",
        expires_in: 3600,
        refresh_token: "fake-refresh-token",
        user: {
          id: "user-client-concurrency",
          email: "concurrency@example.com",
          user_metadata: { display_name: "Concurrency User" },
        },
      }),
    })
  );

  await page.addInitScript(() => {
    const target = window as Window & Record<string, unknown>;
    target.__E2E_MODE__ = true;
    target.__PULL_WAITING__ = false;
    target.__E2E_SYNC_TRANSPORT__ = {
      supports: () => true,
      send: async () => {
        const error = new Error("offline during concurrency test") as Error & {
          status: number;
        };
        error.status = 502;
        throw error;
      },
      getSnapshotCutoff: async () => "2026-09-01T00:00:00.000Z",
      listDomainPage: async (domain: string) => {
        if (domain !== "reading-progress") {
          return { items: [], nextCursor: null, hasMore: false };
        }
        if (target.__PULL_DELIVERED__) {
          return { items: [], nextCursor: null, hasMore: false };
        }
        target.__PULL_WAITING__ = true;
        await new Promise<void>((resolve) => {
          target.__RELEASE_PULL__ = resolve;
        });
        target.__PULL_DELIVERED__ = true;
        return {
          items: [
            {
              domain: "reading-progress",
              entityKey: "concurrency-book",
              serverRevision: 1,
              current: {
                bookId: "concurrency-book",
                chapterId: "550e8400-e29b-41d4-a716-446655449901",
                chapterNumber: 1,
                progressPercent: 0.2,
                paragraphIndex: 1,
                paragraphOffset: 0,
                paragraphFingerprint: "cloud",
                clientMutatedAt: "2026-08-31T00:00:00.000Z",
              },
              updatedAt: "2026-08-31T00:00:00.000Z",
              id: "550e8400-e29b-41d4-a716-446655449902",
            },
          ],
          nextCursor: null,
          hasMore: false,
        };
      },
      getReadingHistorySnapshot: async () => [],
    };
  });

  await page.goto("/dang-nhap");
  await page.fill("#email", "concurrency@example.com");
  await page.fill("#password", "password123");
  await page.click('button[type="submit"]');
  await expect(page).toHaveURL("/");
  await page.waitForFunction(
    () => (window as Window & Record<string, unknown>).__PULL_WAITING__ === true
  );

  const writer = await context.newPage();
  writer.on("console", (message) => {
    if (message.type() === "error") criticalConsoleErrors.push(message.text());
  });
  await writer.addInitScript(() => {
    const target = window as Window & Record<string, unknown>;
    target.__E2E_MODE__ = true;
    target.__E2E_SYNC_TRANSPORT__ = {
      supports: () => true,
      send: async () => {
        const error = new Error("offline during concurrency test") as Error & {
          status: number;
        };
        error.status = 502;
        throw error;
      },
    };
  });
  await writer.goto("/");
  await writer.waitForFunction(
    () =>
      typeof (
        window as Window & Record<string, unknown>
      ).__commitLocalAndEnqueue === "function"
  );

  const mutationId = "550e8400-e29b-41d4-a716-446655449903";
  const localKey =
    "novel-reader:user:user-client-concurrency:reading-progress:v2";
  const outboxKey =
    `novel-reader:user:user-client-concurrency:sync-outbox:v1:mutation:${mutationId}`;

  await writer.evaluate(
    async ({ key, id }) => {
      const now = new Date().toISOString();
      const localMap = {
        "concurrency-book": {
          bookId: "concurrency-book",
          chapterNumber: 1,
          progressPercent: 90,
          paragraphIndex: 8,
          paragraphOffset: 0.5,
          paragraphFingerprint: "local",
          updatedAt: now,
        },
      };
      const mutation = {
        formatVersion: 1,
        mutationId: id,
        userId: "user-client-concurrency",
        deviceId: "550e8400-e29b-41d4-a716-446655449900",
        domain: "reading-progress",
        entityKey: "concurrency-book",
        operation: "upsert",
        payload: {
          chapterId: "550e8400-e29b-41d4-a716-446655449901",
          chapterNumber: 1,
          progressPercent: 0.9,
          paragraphIndex: 8,
          paragraphOffset: 0.5,
          paragraphFingerprint: "local",
          clientMutatedAt: now,
        },
        baseServerRevision: null,
        createdAt: now,
        updatedAt: now,
      };
      const target = window as Window & {
        __syncOutbox?: { initialize: (userId: string) => Promise<void> };
        __commitLocalAndEnqueue: (
          userId: string,
          tabId: string,
          localKey: string,
          value: string,
          mutation: unknown
        ) => Promise<void>;
      };
      if (target.__syncOutbox) {
        await target.__syncOutbox.initialize("user-client-concurrency");
      }
      await target.__commitLocalAndEnqueue(
        "user-client-concurrency",
        "tab-local-writer",
        key,
        JSON.stringify(localMap),
        mutation
      );
    },
    { key: localKey, id: mutationId }
  );

  await expect
    .poll(() => writer.evaluate((key) => localStorage.getItem(key), outboxKey))
    .not.toBeNull();

  await page.evaluate(() => {
    const release = (window as Window & Record<string, unknown>)
      .__RELEASE_PULL__ as (() => void) | undefined;
    release?.();
  });

  await expect
    .poll(() =>
      writer.evaluate((key) => {
        const raw = localStorage.getItem(key);
        return raw
          ? JSON.parse(raw)["concurrency-book"]?.progressPercent
          : null;
      }, localKey)
    )
    .toBe(90);
  await expect
    .poll(() => writer.evaluate((key) => localStorage.getItem(key), outboxKey))
    .not.toBeNull();
  expect(criticalConsoleErrors).toEqual([]);

  await writer.close();
});
