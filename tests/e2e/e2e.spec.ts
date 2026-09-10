import { test, expect } from "@playwright/test";

test.describe("Novel Reader E2E Regression Suite", () => {

  test("1. Home page loads and shows demo novels list", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("h1")).toContainText("Những câu chuyện");
    const count = await page.locator(".dense-book-card").count();
    expect(count).toBeGreaterThan(0);
    await expect(page.locator(".continue-section")).toHaveCount(0);
  });

  test("2. Navigation and chapter reader flow", async ({ page }) => {
    await page.goto("/");
    // Click on the first book card
    await page.click(".dense-book-card:first-child");
    await expect(page).toHaveURL(/\/truyen\/[a-z0-9-]+/);

    // Check chapter catalog loads
    await expect(page.locator(".chapter-list")).toBeVisible();

    // Click first chapter link
    await page.click(".chapter-list .chapter-row:first-child");
    await expect(page).toHaveURL(/\/truyen\/[a-z0-9-]+\/chuong-1/);

    // Wait for story text to load
    await expect(page.locator(".story-text")).toBeVisible();

    // Reader container must display paragraphs
    const paragraphsCount = await page.locator(".story-text p").count();
    expect(paragraphsCount).toBeGreaterThan(0);
  });

  test("3. Route parameters validation and NaN error protection", async ({ page }) => {
    // Navigate directly to an invalid chapter URL
    await page.goto("/truyen/nguoi-giu-nhung-vi-sao/chuong-abc");

    // Should show friendly 404/not found error message instead of crashing
    await expect(page.locator("h1")).toContainText("Không tìm thấy chương");

    // Navigate directly to non-existent boundary chapters
    await page.goto("/truyen/nguoi-giu-nhung-vi-sao/chuong-5001");
    await expect(page.locator("h1")).toContainText("Không tìm thấy chương");
  });

  test("4. Chapter Drawer page positioning and page resets", async ({ page }) => {
    // Navigate to chapter 5 directly
    await page.goto("/truyen/nguoi-giu-nhung-vi-sao/chuong-5");

    // Open chapter drawer
    await page.click("button[aria-label='Mở mục lục']");
    await expect(page.locator(".chapter-drawer")).toBeVisible();

    // Active chapter 5 must be highlighted
    const activeItem = page.locator(".drawer-list button.current");
    await expect(activeItem).toBeVisible();
    await expect(activeItem.locator("small")).toContainText("Vị trí đọc hiện tại");
  });

  test("5. Audio URL synchronization and Back/Forward compatibility", async ({ page }) => {
    await page.goto("/truyen/nguoi-giu-nhung-vi-sao/chuong-1?audio=1");

    // Audio Player should be active and visible
    await expect(page.locator(".audio-player")).toBeVisible();

    // Clicking next chapter preserves ?audio=1
    await page.click(".end-actions button:last-child");
    await expect(page).toHaveURL(/\/truyen\/nguoi-giu-nhung-vi-sao\/chuong-2\?audio=1/);

    // Back navigation preserves state
    await page.goBack();
    await expect(page).toHaveURL(/\/truyen\/nguoi-giu-nhung-vi-sao\/chuong-1\?audio=1/);
  });

  test("6. Book Detail Page - Jump input validation", async ({ page }) => {
    await page.goto("/truyen/nguoi-giu-nhung-vi-sao");

    const jumpInput = page.locator(".chapter-jump input");
    const jumpButton = page.locator(".chapter-jump button");

    // Invalid letter input -> button must be disabled
    await jumpInput.fill("abc");
    await expect(jumpButton).toBeDisabled();

    // Invalid negative number -> button must be disabled
    await jumpInput.fill("-1");
    await expect(jumpButton).toBeDisabled();

    // Invalid out-of-range number -> button must be disabled
    await jumpInput.fill("9999");
    await expect(jumpButton).toBeDisabled();

    // Valid chapter number -> button enabled
    await jumpInput.fill("3");
    await expect(jumpButton).not.toBeDisabled();
  });

  test("7. Audio Player - manual seek, replay, and autoNext regression", async ({ page }) => {
    await page.goto("/truyen/nguoi-giu-nhung-vi-sao/chuong-1?audio=1");
    await expect(page.locator(".audio-player")).toBeVisible();

    await page.evaluate(() => {
      const slider = document.querySelector(".real-audio-seek") as HTMLInputElement;
      if (slider) {
        slider.value = "975";
        slider.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });

    // Manual seek to the end -> should NOT trigger Auto Next navigation
    await expect(page).toHaveURL(/\/truyen\/nguoi-giu-nhung-vi-sao\/chuong-1\?audio=1/);

    // Replay behavior: click play/pause button while ended
    // This should reset currentTime to 0 and start playing again
    const playBtn = page.locator(".audio-player button.play");
    await playBtn.click();
    await expect(page.locator(".audio-player .time").first()).toHaveText(/0:0[0-9]/);
  });
});
