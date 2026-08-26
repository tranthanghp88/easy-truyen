import { expect, test } from "@playwright/test";

const mockJwtKey = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1vY2siLCJyb2xlIjoiYW5vbiIsImlhdCI6MTc2MDAwMDAwMCwiZXhwIjoyMDgwMDAwMDAwfQ.signature";

test("anonymous, user A, and user B keep isolated local reading state", async ({ page }) => {
  await page.addInitScript((jwt) => {
    window.__MOCK_SUPABASE_URL__ = "https://mock.supabase.co";
    window.__MOCK_SUPABASE_KEY__ = jwt;
    const entry = (bookId: string, title: string) => [{
      bookId, bookTitle: title, bookCover: "/cover.svg", bookAuthor: "Tác giả",
      chapterNumber: 1, progressPercent: 10, visitedAt: "2026-08-24T10:00:00.000Z",
    }];
    localStorage.setItem("novel-reader:anonymous:reading-history:v1", JSON.stringify(entry("rain", "Mưa qua miền ký ức")));
    localStorage.setItem("novel-reader:user:user-a:reading-history:v1", JSON.stringify(entry("stars", "Người giữ những vì sao")));
    localStorage.setItem("novel-reader:user:user-b:reading-history:v1", JSON.stringify(entry("rain", "Mưa qua miền ký ức")));
  }, mockJwtKey);

  await page.route("**/auth/v1/user*", (route) => route.fulfill({ status: 400, contentType: "application/json", body: "{}" }));
  await page.route("**/auth/v1/token*", async (route) => {
    const body = route.request().postData() || "";
    const isB = body.includes("reader-b%40example.com") || body.includes("reader-b@example.com");
    const id = isB ? "user-b" : "user-a";
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        access_token: `token-${id}`, token_type: "bearer", expires_in: 3600,
        refresh_token: `refresh-${id}`,
        user: { id, email: `reader-${isB ? "b" : "a"}@example.com`, user_metadata: { display_name: id } },
      }),
    });
  });
  await page.route("**/auth/v1/logout*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));

  await page.goto("/");
  await expect(page.locator(".continue-main h2")).toContainText("Mưa qua miền ký ức");

  await page.goto("/dang-nhap");
  await page.fill("#email", "reader-a@example.com");
  await page.fill("#password", "password123");
  await page.click('button[type="submit"]');
  await expect(page.locator(".continue-main h2")).toContainText("Người giữ những vì sao");

  await page.locator("button.account-menu-trigger").click();
  await page.locator(".account-dropdown-signout").click();
  await expect(page.locator(".continue-main h2")).toContainText("Mưa qua miền ký ức");

  await page.goto("/dang-nhap");
  await page.fill("#email", "reader-b@example.com");
  await page.fill("#password", "password123");
  await page.click('button[type="submit"]');
  await expect(page.locator(".continue-main h2")).toContainText("Mưa qua miền ký ức");

  const namespaces = await page.evaluate(() => ({
    anonymous: localStorage.getItem("novel-reader:anonymous:reading-history:v1"),
    userA: localStorage.getItem("novel-reader:user:user-a:reading-history:v1"),
    userB: localStorage.getItem("novel-reader:user:user-b:reading-history:v1"),
  }));
  expect(namespaces.userA).toContain("stars");
  expect(namespaces.userB).toContain("rain");
  expect(namespaces.anonymous).toContain("rain");
});
