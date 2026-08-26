import { test, expect } from "@playwright/test";

test.describe("Reading Progress V2 & Restoration E2E", () => {

  test("Should save paragraph progress and restore it on reload", async ({ page }) => {
    await page.goto("/truyen/nguoi-giu-nhung-vi-sao/chuong-1");
    await expect(page.locator(".story-text")).toBeVisible();
    await page.waitForTimeout(300); // Wait for restore lock to release

    // Inject spacer to make page scrollable
    await page.evaluate(() => {
      const spacer = document.createElement("div");
      spacer.style.height = "2000px";
      document.body.appendChild(spacer);
    });

    // Scroll down explicitly
    await page.evaluate(() => window.scrollTo(0, 400));

    // Wait for the 2-second throttle to cool down
    await page.waitForTimeout(2200);

    // Scroll slightly again to trigger the throttled save
    await page.evaluate(() => window.scrollTo(0, 410));
    await page.waitForTimeout(200);

    // Retrieve storage value from page context
    const storageValue = await page.evaluate(() => {
      return localStorage.getItem("novel-reader:anonymous:reading-progress:v2");
    });
    expect(storageValue).not.toBeNull();

    const progressObj = JSON.parse(storageValue!);
    expect(progressObj["stars"]).toBeDefined();
    expect(progressObj["stars"].chapterNumber).toBe(1);
    expect(progressObj["stars"].paragraphIndex).toBeGreaterThanOrEqual(1);

    // Reload page
    await page.reload();
    await expect(page.locator(".story-text")).toBeVisible();

    // Inject spacer again after reload so the browser can scroll to the restored position
    await page.evaluate(() => {
      const spacer = document.createElement("div");
      spacer.style.height = "2000px";
      document.body.appendChild(spacer);
    });
    await page.waitForTimeout(600); // Wait for async restoration timer

    // The scroll position should be restored near/at paragraph 3
    const scrollY = await page.evaluate(() => window.scrollY);
    expect(scrollY).toBeGreaterThan(0);
  });

  test("Should fallback to V1 progressPercent if fingerprint mismatch occurs", async ({ page }) => {
    await page.goto("/truyen/nguoi-giu-nhung-vi-sao/chuong-1");
    await expect(page.locator(".story-text")).toBeVisible();

    // Clear and set V2 storage directly
    await page.evaluate(() => {
      localStorage.clear();
      localStorage.setItem("novel-reader:anonymous:reading-progress:v2", JSON.stringify({
        stars: {
          bookId: "stars",
          chapterNumber: 1,
          paragraphIndex: 4, // index 4 is blockquote
          paragraphOffset: 0,
          paragraphFingerprint: "completely-different-mismatched-fingerprint",
          progressPercent: 50, // Should fallback to 50%
          updatedAt: new Date().toISOString()
        }
      }));
    });

    // Reload
    await page.reload();
    await expect(page.locator(".story-text")).toBeVisible();
    await page.waitForTimeout(600); // Wait for async restoration timer

    // Should fallback to scroll height * 50%
    const restoredScrollY = await page.evaluate(() => window.scrollY);

    // Relaxed coordinate check to adapt to headless viewport variations
    expect(restoredScrollY).toBeGreaterThan(100);
    expect(restoredScrollY).toBeLessThan(350);
  });
});
