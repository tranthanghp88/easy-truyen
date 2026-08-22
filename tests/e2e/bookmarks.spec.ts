import { test, expect } from "@playwright/test";

test.describe("Bookmarks E2E Integration", () => {

  test("Should add, view in Drawer, click to navigate, and delete a bookmark", async ({ page }) => {
    // 1. Visit chapter 1
    await page.goto("/truyen/nguoi-giu-nhung-vi-sao/chuong-1");
    await expect(page.locator(".story-text")).toBeVisible();

    // 2. Click Bookmark button in header toolbar
    const bookmarkBtn = page.locator("button[aria-label='Đánh dấu trang']");
    await expect(bookmarkBtn).toBeVisible();

    // Mock alert to prevent dialog hanging E2E runner
    page.on("dialog", async dialog => {
      expect(dialog.message()).toContain("Đã lưu dấu trang");
      await dialog.accept();
    });

    await bookmarkBtn.click();

    // 3. Navigate to Chapter 2
    await page.goto("/truyen/nguoi-giu-nhung-vi-sao/chuong-2");
    await expect(page.locator(".story-text")).toBeVisible();

    // 4. Open Chapter Drawer
    await page.click("button[aria-label='Mở mục lục']");
    await expect(page.locator(".chapter-drawer")).toBeVisible();

    // 5. Switch to Bookmarks tab
    const bookmarksTab = page.locator("button:has-text('DẤU TRANG')");
    await bookmarksTab.click();

    // 6. Verify bookmark entry is listed
    const bookmarkItem = page.locator(".drawer-bookmark-row:has-text('Chương 1 · Đoạn 1')");
    await expect(bookmarkItem).toBeVisible();

    // 7. Click bookmark item to navigate back to Chapter 1
    await bookmarkItem.click();
    await expect(page).toHaveURL(/\/truyen\/nguoi-giu-nhung-vi-sao\/chuong-1/);

    // 8. Open Drawer again and delete the bookmark
    await page.click("button[aria-label='Mở mục lục']");
    await bookmarksTab.click();

    const deleteBtn = page.locator(".drawer-list button[aria-label='Xóa dấu trang']");
    await deleteBtn.click();

    // Verify it is gone
    await expect(page.locator(".drawer-list")).toContainText("Chưa có dấu trang nào");
  });
});
