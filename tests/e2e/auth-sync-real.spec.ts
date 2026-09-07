import {
  expect,
  test,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import path from "node:path";

const supabaseUrl = process.env.VITE_SUPABASE_URL ?? "";
const supabaseKey = process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "";
const realSyncConfigured =
  /^http:\/\/127\.0\.0\.1:\d+$/.test(supabaseUrl) &&
  supabaseKey.length > 20 &&
  !supabaseUrl.includes("mock");
const requireRealSync = process.env.REQUIRE_REAL_SYNC_E2E === "1";

const fixtureRoot = path.resolve(
  "tests",
  "fixtures",
  "a01-compatible"
);

async function routeNovelFixture(context: BrowserContext): Promise<void> {
  const routes: Array<[string, string]> = [
    ["**/novels/index.json", path.join(fixtureRoot, "index.json")],
    [
      "**/novels/truyen-a01-export/manifest.json",
      path.join(fixtureRoot, "truyen-a01-export", "manifest.json"),
    ],
    [
      "**/novels/truyen-a01-export/catalog/1.json",
      path.join(fixtureRoot, "truyen-a01-export", "catalog", "1.json"),
    ],
    [
      "**/novels/truyen-a01-export/chapters/1.json",
      path.join(fixtureRoot, "truyen-a01-export", "chapters", "1.json"),
    ],
  ];

  for (const [url, fixturePath] of routes) {
    await context.route(url, (route) => route.fulfill({ path: fixturePath }));
  }
}

async function openFixtureReaderThroughUi(page: Page): Promise<void> {
  const bookLink = page.locator(
    'a[href="/truyen/truyen-a01-export"]'
  ).first();
  await expect(bookLink).toBeVisible();
  await bookLink.click();
  await expect(page).toHaveURL("/truyen/truyen-a01-export");

  const chapterLink = page.locator(
    'a[href="/truyen/truyen-a01-export/chuong-1"]'
  ).first();
  await expect(chapterLink).toBeVisible();
  await chapterLink.click();
  await expect(page).toHaveURL("/truyen/truyen-a01-export/chuong-1");
}

async function openFixtureBookThroughUi(page: Page): Promise<void> {
  const bookLink = page.locator(
    'a[href="/truyen/truyen-a01-export"]'
  ).first();
  await expect(bookLink).toBeVisible();
  await bookLink.click();
  await expect(page).toHaveURL("/truyen/truyen-a01-export");
}

test.describe("Real Supabase Local cross-device sync", () => {
  test.setTimeout(120_000);
  test.skip(
    !realSyncConfigured && !requireRealSync,
    "Set local VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY to run real sync E2E."
  );

  test("reading progress, reader settings and bookmarks converge between isolated browser contexts", async ({
    browser,
  }) => {
    expect(
      realSyncConfigured,
      "Real sync E2E was required but local Supabase frontend variables are missing."
    ).toBe(true);

    const unique = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const email = `sync-e2e-${unique}@example.com`;
    const password = "SyncE2e!12345";
      const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    await routeNovelFixture(contextA);
    await routeNovelFixture(contextB);

    try {
      const pageA = await contextA.newPage();
      await pageA.goto("/dang-ky");
      await pageA.fill("#email", email);
      await pageA.fill("#displayName", "Real Sync E2E");
      await pageA.fill("#password", password);
      await pageA.fill("#confirmPassword", password);
      await pageA.click('button[type="submit"]');
      await expect(pageA).toHaveURL("/", { timeout: 15_000 });

      await pageA.waitForFunction(() => {
        return Array.from(
          { length: localStorage.length },
          (_, index) => localStorage.key(index)
        ).some((key) =>
          /^novel-reader:user:[^:]+:sync-outbox:v1$/.test(key ?? "")
        );
      });
      const userId = await pageA.evaluate(() => {
        const metadataKey = Array.from(
          { length: localStorage.length },
          (_, index) => localStorage.key(index)
        ).find((key) =>
          /^novel-reader:user:[^:]+:sync-outbox:v1$/.test(key ?? "")
        );
        return metadataKey?.match(
          /^novel-reader:user:([^:]+):sync-outbox:v1$/
        )?.[1] ?? null;
      });
      expect(userId).toBeTruthy();

      const pageB = await contextB.newPage();
      await pageB.goto("/dang-nhap");
      await pageB.fill("#email", email);
      await pageB.fill("#password", password);
      await pageB.click('button[type="submit"]');
      await expect(pageB).toHaveURL("/", { timeout: 15_000 });
      await openFixtureBookThroughUi(pageB);
      await expect(pageB.locator(".resume-card.reading h3")).toHaveText("Chương 1");

      const leaseKey = `novel-reader:user:${userId}:sync-lease:v1`;
      await pageA.waitForFunction(
        (key) => localStorage.getItem(key) !== null,
        leaseKey
      );
      const initialLease = await pageA.evaluate(
        (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
        leaseKey
      );
      await pageA.waitForTimeout(5_500);
      const heartbeatingLease = await pageA.evaluate(
        (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
        leaseKey
      );
      expect(heartbeatingLease?.leaseToken).toBe(initialLease?.leaseToken);
      expect(Date.parse(heartbeatingLease?.heartbeatAt)).toBeGreaterThan(
        Date.parse(initialLease?.heartbeatAt)
      );

      await openFixtureReaderThroughUi(pageA);
      await expect(pageA.locator(".story-text")).toBeVisible();
      await pageA.goto("/truyen/truyen-a01-export/chuong-2");
      await expect(pageA.locator(".story-text")).toContainText("Đoạn văn duy nhất của chương hai.");

      try {
        await expect(pageB.locator(".resume-card.reading h3")).toHaveText(
          "Chương 2",
          { timeout: 45_000 }
        );
      } catch (error) {
        const browserBState = await pageB.evaluate((expectedUserId) =>
          Object.fromEntries(
            Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
              .filter((key): key is string => Boolean(key?.startsWith(`novel-reader:user:${expectedUserId}:`)))
              .map((key) => [key, localStorage.getItem(key)])
          ), userId
        );
        throw new Error(
          `Browser B did not converge reading progress: ${JSON.stringify(browserBState)}`,
          { cause: error }
        );
      }
      await expect(pageB.locator(".resume-card.reading .primary-button")).toContainText(
        "Đọc tiếp từ chương 2"
      );

      await pageA.getByRole("button", { name: "Cài đặt Reader" }).click();
      await pageA
        .locator(".reader-settings-panel")
        .getByRole("button", { name: "Midnight" })
        .click();
      await expect(pageA.locator("main.production-reader")).toHaveClass(
        /theme-midnight/
      );

      pageA.once("dialog", async (dialog) => {
        expect(dialog.message()).toContain("Đã lưu dấu trang");
        await dialog.accept();
      });
      await pageA.getByRole("button", { name: "Đánh dấu trang" }).click();

      const metadataKey =
        `novel-reader:user:${userId}:sync-metadata:v1`;
      const outboxPrefix =
        `novel-reader:user:${userId}:sync-outbox:v1:mutation:`;
      try {
        await pageA.waitForFunction(
          ({ metadataKey: key, outboxPrefix: prefix }) => {
            const raw = localStorage.getItem(key);
            if (!raw) return false;
            const metadata = JSON.parse(raw);
            const theme = metadata["user-setting:theme"];
            const bookmarkAcknowledged = Object.entries(metadata).some(
              ([key, value]) => key.startsWith("bookmark:") &&
                typeof value === "object" && value !== null &&
                Number((value as { serverRevision?: number }).serverRevision) >= 1
            );
            if (!theme || theme.serverRevision < 1 || !bookmarkAcknowledged) return false;
            return Array.from(
              { length: localStorage.length },
              (_, index) => localStorage.key(index)
            ).every((storageKey) => !storageKey?.startsWith(prefix));
          },
          { metadataKey, outboxPrefix },
          { timeout: 20_000 }
        );
      } catch (error) {
        const syncState = await pageA.evaluate((expectedUserId) =>
          Object.fromEntries(
            Array.from(
              { length: localStorage.length },
              (_, index) => localStorage.key(index)
            )
              .filter((key): key is string =>
                Boolean(key?.startsWith(`novel-reader:user:${expectedUserId}:`))
              )
              .map((key) => [key, localStorage.getItem(key)])
          )
        , userId);
        throw new Error(
          `Real sync did not acknowledge reader settings: ${JSON.stringify(syncState)}`,
          { cause: error }
        );
      }

      await pageB.locator(".resume-card.reading .primary-button").click();
      await expect(pageB).toHaveURL("/truyen/truyen-a01-export/chuong-2");
      await expect(pageB.locator(".story-text")).toBeVisible();
      await expect(pageB.locator("main.production-reader")).toHaveClass(
        /theme-midnight/,
        { timeout: 20_000 }
      );
      await pageB.getByRole("button", { name: "Mở mục lục" }).click();
      await pageB.getByRole("button", { name: /DẤU TRANG/ }).click();
      await expect(pageB.locator(".drawer-bookmark-row")).toHaveCount(1, {
        timeout: 20_000,
      });

      const accountInitializedB = await pageB.evaluate((expectedUserId) =>
        localStorage.getItem(
          `novel-reader:user:${expectedUserId}:sync-outbox:v1`
        )
      , userId);
      expect(accountInitializedB).toBeTruthy();
    } finally {
      await contextA.close();
      await contextB.close();
    }
  });
});
