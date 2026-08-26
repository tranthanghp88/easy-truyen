import { test, expect } from "@playwright/test";

test.describe("Theme Registry & Contrast E2E", () => {

  test("Should switch theme to Midnight, verify colors, contrast, and persist on reload", async ({ page }) => {
    await page.goto("/truyen/nguoi-giu-nhung-vi-sao/chuong-1");
    await expect(page.locator(".story-text")).toBeVisible();

    // 1. Open Reader Settings Panel
    await page.click("button[aria-label='Cài đặt Reader']");
    await expect(page.locator(".reader-settings-panel")).toBeVisible();

    // 2. Select Midnight Theme Option
    const midnightBtn = page.locator("button:has-text('Midnight')");
    await midnightBtn.click();

    // 3. Verify html data-theme is updated
    const htmlTheme = await page.getAttribute("html", "data-theme");
    expect(htmlTheme).toBe("midnight");

    // 4. Verify computed backgrounds & text colors in Midnight theme
    await expect(page.locator("body")).toHaveCSS("background-color", "rgb(11, 15, 25)");
    await expect(page.locator(".reader")).toHaveCSS("background-color", "rgb(11, 15, 25)");
    await expect(page.locator(".reader")).toHaveCSS("color", "rgb(226, 232, 240)");

    // Open Chapter Drawer and check background, active item, and resume card contrast
    await page.click("button[aria-label='Mở mục lục']");
    await expect(page.locator(".chapter-drawer")).toBeVisible();
    await expect(page.locator(".chapter-drawer")).toHaveCSS("background-color", "rgb(15, 23, 42)");

    // Check resume panel contrast
    await expect(page.locator(".drawer-resume")).toHaveCSS("background-color", "rgb(30, 41, 59)");
    await expect(page.locator(".drawer-resume")).toHaveCSS("color", "rgb(226, 232, 240)");

    // Check active button contrast
    await expect(page.locator(".chapter-drawer .drawer-list button.current")).toHaveCSS("background-color", "rgb(30, 41, 59)");
    await expect(page.locator(".chapter-drawer .drawer-list button.current")).toHaveCSS("color", "rgb(226, 232, 240)");

    // 5. Verify Home Page components color under Midnight theme
    await page.goto("/");
    await expect(page.locator(".sort-select")).toBeVisible();
    await expect(page.locator(".sort-select")).toHaveCSS("background-color", "rgb(15, 23, 42)");
    await expect(page.locator(".sort-select")).toHaveCSS("color", "rgb(148, 163, 184)");
    await expect(page.locator(".sort-select select")).toHaveCSS("color", "rgb(226, 232, 240)");

    // 6. Verify Book Detail Page components color under Midnight theme
    await page.goto("/truyen/nguoi-giu-nhung-vi-sao");
    await expect(page.locator(".tag")).toBeVisible();
    await expect(page.locator(".tag")).toHaveCSS("background-color", "rgb(30, 41, 59)");
    await expect(page.locator(".tag")).toHaveCSS("color", "rgb(56, 189, 248)");

    await expect(page.locator(".description")).toHaveCSS("color", "rgb(148, 163, 184)");

    await expect(page.locator(".small-search")).toBeVisible();
    await expect(page.locator(".small-search")).toHaveCSS("background-color", "rgb(15, 23, 42)");
    await expect(page.locator(".small-search input")).toHaveCSS("color", "rgb(226, 232, 240)");

    await expect(page.locator(".chapter-jump")).toBeVisible();
    await expect(page.locator(".chapter-jump")).toHaveCSS("background-color", "rgb(15, 23, 42)");
    await expect(page.locator(".chapter-jump input")).toHaveCSS("color", "rgb(226, 232, 240)");

    // 7. Reload page and verify theme persistence
    await page.reload();
    const reloadedHtmlTheme = await page.getAttribute("html", "data-theme");
    expect(reloadedHtmlTheme).toBe("midnight");
  });

  test("Should fallback to Light theme if localStorage contains invalid themeId", async ({ page }) => {
    // Write corrupt themeId directly in localStorage
    await page.goto("/");
    await page.evaluate(() => {
      localStorage.setItem("novel-reader:anonymous:theme:v1", JSON.stringify({ themeId: "invalid-neon-theme" }));
    });

    // Navigate to chapter page
    await page.goto("/truyen/nguoi-giu-nhung-vi-sao/chuong-1");
    await expect(page.locator(".story-text")).toBeVisible();

    // Should fallback to Light
    const htmlTheme = await page.getAttribute("html", "data-theme");
    expect(htmlTheme).toBe("light");
  });

  test("Should render Mobile Audio Sheet correctly in Midnight theme with correct contrast", async ({ page }) => {
    // Emulate Mobile Device Viewport
    await page.setViewportSize({ width: 375, height: 667 });

    // Set theme to Midnight in localStorage
    await page.goto("/");
    await page.evaluate(() => {
      localStorage.setItem("novel-reader:anonymous:theme:v1", JSON.stringify({ themeId: "midnight" }));
    });

    await page.goto("/truyen/nguoi-giu-nhung-vi-sao/chuong-1");
    await expect(page.locator(".story-text")).toBeVisible();

    // Check html data-theme
    const htmlTheme = await page.getAttribute("html", "data-theme");
    expect(htmlTheme).toBe("midnight");

    // Click listen button
    await page.click("button:has-text('Nghe chương này')");
    await expect(page.locator(".final-player")).toBeVisible();

    // Expand mobile player
    await page.click(".final-player .audio-title");
    await expect(page.locator(".audio-sheet")).toBeVisible();

    // Verify Mobile Audio Sheet background & text colors
    await expect(page.locator(".audio-sheet")).toHaveCSS("background-color", "rgb(15, 23, 42)");
    await expect(page.locator(".audio-sheet")).toHaveCSS("color", "rgb(226, 232, 240)");
  });
});
