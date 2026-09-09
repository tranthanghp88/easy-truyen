import { expect, test } from "@playwright/test";

const mockJwtKey = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1vY2siLCJyb2xlIjoiYW5vbiIsImlhdCI6MTc2MDAwMDAwMCwiZXhwIjoyMDgwMDAwMDAwfQ.signature";

function mockAccessToken(userId: string, email: string): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode({
    iss: "supabase", ref: "mock", role: "authenticated", sub: userId, email,
    iat: 1760000000, exp: 2080000000,
  })}.signature`;
}

test("onboarding dialog appears when anonymous data exists and executes Keep Local choice", async ({ page, context }) => {
  page.on("console", (msg) => {
    if (msg.type() === "error") console.log("PAGE ERROR:", msg.text());
  });

  await context.addInitScript((jwt) => {
    (window as Window & Record<string, unknown>).__MOCK_SUPABASE_URL__ = "https://mock.supabase.co";
    (window as Window & Record<string, unknown>).__MOCK_SUPABASE_KEY__ = jwt;
    (window as Window & Record<string, unknown>).__E2E_MODE__ = true;

    // Pre-populate anonymous reading data
    localStorage.setItem(
      "novel-reader:anonymous:reading-progress:v2",
      JSON.stringify({
        "book-e2e": {
          chapterId: "550e8400-e29b-41d4-a716-446655440000",
          chapterNumber: 2,
          progressPercent: 0.5,
          paragraphIndex: 1,
          paragraphOffset: 0,
          paragraphFingerprint: "fp-e2e",
          clientMutatedAt: "2026-09-08T00:00:00.000Z",
          updatedAt: "2026-09-08T00:00:00.000Z",
        },
      })
    );
  }, mockJwtKey);

  const userId = "user-migration-e2e";
  const email = "migration-e2e@example.com";
  const user = {
    id: userId,
    email,
    user_metadata: { display_name: "Migration E2E User" },
    aud: "authenticated",
    role: "authenticated",
  };
  const accessToken = mockAccessToken(userId, email);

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
  await page.fill("#email", email);
  await page.fill("#password", "password123");
  await page.click('button[type="submit"]');

  await expect(page).toHaveURL("/");

  // Migration modal dialog should appear
  const dialogHeader = page.locator("#migration-dialog-title");
  await expect(dialogHeader).toBeVisible({ timeout: 10_000 });
  await expect(dialogHeader).toHaveText("Nhập dữ liệu trên thiết bị vào tài khoản");

  // Click "Tạm dùng trên thiết bị (Keep Local)"
  const keepLocalBtn = page.getByRole("button", { name: "Tạm dùng trên thiết bị (Keep Local)" });
  await expect(keepLocalBtn).toBeVisible();
  await keepLocalBtn.click();

  // Modal dialog should close
  await expect(dialogHeader).not.toBeVisible();
});
