import { expect, test } from "@playwright/test";

test.use({
  userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
  viewport: { width: 390, height: 844 },
});

test.beforeEach(async ({ page }) => {
  await page.route(/\/novels\/nguoi-giu-nhung-vi-sao\/(manifest|catalog\/\d+|chapters\/\d+)\.json$/, route => {
    const pathname = new URL(route.request().url()).pathname;
    return route.fulfill({ path: `public${pathname}` });
  });
});

test("Safari iPhone preloads the target range before opening a fresh reader document", async ({ page }) => {
  await page.goto("/truyen/nguoi-giu-nhung-vi-sao/chuong-1");
  await expect(page.locator(".story-text")).toBeVisible();
  const article = page.getByRole("article");
  await expect(article).toHaveAttribute("lang", "vi");
  await expect(article.locator(".chapter-end, nav, button")).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Chuyển nhóm chương phía dưới" })).toBeVisible();

  await page.getByRole("button", { name: "Cài đặt Reader" }).click();
  await page.getByRole("button", { name: "Tùy chọn" }).click();
  const countInput = page.locator(".chapter-count-custom input");
  await countInput.fill("2");
  await countInput.blur();
  await expect(page.locator(".reader-chapter-block")).toHaveCount(2);

  await page.evaluate(() => {
    localStorage.setItem("novel-reader:scope-migration:v1", JSON.stringify({
      migrationId: "forced-safari-reload-failure",
      status: "failed",
      backupKey: "unused",
      backupChecksum: "unused",
      startedAt: new Date().toISOString(),
    }));
  });

  await page.locator(".mobile-chapter-nav a").last().click();
  await expect(page).toHaveURL(/\/chuong-3\?reader-range=3-4$/);
  await expect(page.locator('.reader-chapter-block[data-reader-chapter="3"]')).toBeVisible();
  await expect(page.locator(".reader-chapter-block")).toHaveCount(2);

  await page.locator(".mobile-chapter-nav a").last().click();
  await expect(page).toHaveURL(/\/chuong-5\?reader-range=5-5$/);
  await expect(page.locator('.reader-chapter-block[data-reader-chapter="5"]')).toBeVisible();
  await expect(page.getByRole("heading", { name: "Không thể mở dữ liệu an toàn" })).toHaveCount(0);
});

test("Reader remains available when local persistence recovery fails", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("novel-reader:scope-migration:v1", JSON.stringify({
      migrationId: "forced-direct-reader-failure",
      status: "failed",
      backupKey: "unused",
      backupChecksum: "unused",
      startedAt: new Date().toISOString(),
    }));
  });

  await page.goto("/truyen/nguoi-giu-nhung-vi-sao/chuong-1");
  await expect(page.locator('.reader-chapter-block[data-reader-chapter="1"]')).toBeVisible();
  await expect(page.getByRole("heading", { name: "Không thể mở dữ liệu an toàn" })).toHaveCount(0);
});
