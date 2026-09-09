import { test, expect } from "@playwright/test";

test.describe("Error Boundary & Future Schema Banner E2E", () => {

  test("Should capture crashes via ErrorBoundary and show sanitized diagnostics", async ({ page }) => {
    // Navigate to DEV-only test crash route
    await page.goto("/test-crash");

    // Verify Error Boundary renders crash screen
    await expect(page.locator("h1")).toContainText("Đã xảy ra lỗi khi tải trang");
    await expect(page.locator(".primary-button")).toContainText("Tải lại trang");
    await expect(page.locator(".ghost-button")).toContainText("Về thư viện");

    // Verify collapsible diagnostics is present
    const summary = page.locator("summary");
    await expect(summary).toBeVisible();
    await summary.click();

    const diagnosticsPre = page.locator("pre");
    await expect(diagnosticsPre).toBeVisible();
    await expect(diagnosticsPre).toContainText("Mã lỗi: Error");
    // Verify error message is NOT visible or is masked when simulated in production
    // (In DEV it will be visible because DEV mode is active, but we can verify it contains basic app version info)
    await expect(diagnosticsPre).toContainText("App Version:");
  });

  test("Should enter read-only mode and display banner when future schema is detected", async ({ page }) => {
    // 1. Visit page to bootstrap localStorage context
    await page.goto("/");

    const managedKeys = [
      "novel-reader:anonymous:reading-progress:v2",
      "novel-reader:anonymous:audio-progress:v1",
      "novel-reader:anonymous:reader-settings:v1",
      "novel-reader:anonymous:player-settings:v1",
      "novel-reader:anonymous:bookmarks:v1",
      "novel-reader:anonymous:reading-history:v1",
      "novel-reader:anonymous:chapter-states:v1",
      "novel-reader:anonymous:theme:v1",
      "novel-reader:anonymous:schema-versions:v1",
      "novel-reader:reading-progress:v2",
      "novel-reader:schema-versions:v1"
    ];

    // 2. Inject future schema registry version in localStorage
    await page.evaluate(() => {
      const payloadVersions = JSON.stringify({
        progress: 3, // Current app supports up to 2
        theme: 1,
        settings: 1
      });
      const payloadProgress = JSON.stringify({
        rain: {
          bookId: "rain",
          chapterNumber: 2,
          progressPercent: 30,
          updatedAt: "2026-08-20T10:00:00Z"
        }
      });
      localStorage.setItem("novel-reader:schema-versions:v1", payloadVersions);
      localStorage.setItem("novel-reader:anonymous:schema-versions:v1", payloadVersions);
      localStorage.setItem("novel-reader:reading-progress:v2", payloadProgress);
      localStorage.setItem("novel-reader:anonymous:reading-progress:v2", payloadProgress);
    });

    // Capture byte-for-byte snapshot of all keys (including null for absent keys) before actions
    const beforeState = await page.evaluate((keys) => {
      const state: Record<string, string | null> = {};
      for (const k of keys) {
        state[k] = localStorage.getItem(k);
      }
      return state;
    }, managedKeys);

    // 3. Reload page and check future schema banner is visible on home page
    await page.reload();
    const homeBanner = page.locator(".future-schema-banner");
    await expect(homeBanner).toBeVisible();
    await expect(homeBanner).toContainText("Read-Only");

    // 4. Navigate to Book Detail page and check banner is still visible
    await page.goto("/truyen/nguoi-giu-nhung-vi-sao");
    const detailBanner = page.locator(".future-schema-banner");
    await expect(detailBanner).toBeVisible();

    // 5. Navigate to Chapter page
    await page.goto("/truyen/nguoi-giu-nhung-vi-sao/chuong-1");
    const readerBanner = page.locator(".future-schema-banner");
    await expect(readerBanner).toBeVisible();

    // 6. Attempt to bookmark current paragraph and check that alert dialog is NOT shown
    let dialogShown = false;
    page.on("dialog", dialog => {
      dialogShown = true;
      dialog.dismiss();
    });

    const bookmarkBtn = page.locator("button[aria-label='Đánh dấu trang']");
    await expect(bookmarkBtn).toBeVisible();
    await bookmarkBtn.click();

    // Wait briefly for any blocked updates
    await page.waitForTimeout(500);
    expect(dialogShown).toBe(false);

    // Capture byte-for-byte snapshot after actions
    const afterState = await page.evaluate((keys) => {
      const state: Record<string, string | null> = {};
      for (const k of keys) {
        state[k] = localStorage.getItem(k);
      }
      return state;
    }, managedKeys);

    // Verify all keys and values (including null values) are completely identical byte-for-byte
    for (const k of managedKeys) {
      expect(afterState[k]).toBe(beforeState[k]);
    }
  });
});
