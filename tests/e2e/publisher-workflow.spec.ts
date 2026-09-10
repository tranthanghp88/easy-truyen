import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import type { Server } from "node:http";
import { LocalNovelStorageProvider } from "../../publisher/storage";
import { createPublisherServer } from "../../publisher/server";

const adminPayload = {
  iss: "supabase",
  ref: "mock",
  role: "authenticated",
  iat: 1760000000,
  exp: 2080000000,
  app_metadata: { role: "admin" },
  user_metadata: { display_name: "Quản trị viên" }
};
const mockAdminJwtKey = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9." + 
  Buffer.from(JSON.stringify(adminPayload)).toString("base64url") + 
  ".signature";

test.describe("Publisher UI Workflow E2E", () => {
  let tempStorageDir: string;
  let tempIdempotencyDir: string;
  let tempJournalDir: string;
  let tempLocksDir: string;
  let publisherServer: Server;

  test.beforeAll(async () => {
    // 1. Create a clean temporary storage for novels
    tempStorageDir = fs.mkdtempSync(path.join(os.tmpdir(), "novel-e2e-publisher-"));
    tempIdempotencyDir = fs.mkdtempSync(path.join(os.tmpdir(), "novel-e2e-idempotency-"));
    tempJournalDir = fs.mkdtempSync(path.join(os.tmpdir(), "novel-e2e-journals-"));
    tempLocksDir = fs.mkdtempSync(path.join(os.tmpdir(), "novel-e2e-locks-"));

    // Initialize clean index.json
    fs.writeFileSync(
      path.join(tempStorageDir, "index.json"),
      JSON.stringify({ schemaVersion: "1.0.0", books: [] }, null, 2),
      "utf-8"
    );

    publisherServer = createPublisherServer({
      storage: new LocalNovelStorageProvider(tempStorageDir),
      allowedOrigins: ["http://127.0.0.1:3005"],
      bridgeOptions: {
        idempotencyDir: tempIdempotencyDir,
        journalDir: tempJournalDir,
        locksDir: tempLocksDir
      },
      verifyToken: async (token: string) => token === mockAdminJwtKey
        ? { isAuthenticated: true, isAdmin: true, userId: "admin-123" }
        : { isAuthenticated: false, isAdmin: false, error: "Invalid token" }
    });
    await new Promise<void>((resolve, reject) => {
      publisherServer.once("error", reject);
      publisherServer.listen(3006, "127.0.0.1", () => {
        publisherServer.off("error", reject);
        resolve();
      });
    });
  });

  test.afterAll(async () => {
    await new Promise<void>((resolve) => publisherServer.close(() => resolve()));
    for (const dir of [tempStorageDir, tempIdempotencyDir, tempJournalDir, tempLocksDir]) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test.beforeEach(async ({ page }) => {
    page.on("console", msg => console.log("PAGE LOG:", msg.text()));
    page.on("pageerror", err => console.log("PAGE ERROR:", err.message));

    // Inject mock config and intercept auth requests on frontend
    await page.addInitScript((jwt) => {
      (window as any).__MOCK_SUPABASE_URL__ = "https://mock.supabase.co";
      (window as any).__MOCK_SUPABASE_KEY__ = jwt;
    }, mockAdminJwtKey);

    // Mock initial session and login responses
    await page.route("**/auth/v1/user*", async (route) => {
      if (route.request().headers()["authorization"] === `Bearer ${mockAdminJwtKey}`) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            id: "admin-123",
            email: "admin@gmail.com",
            user_metadata: { display_name: "Quản trị viên" },
            app_metadata: { role: "admin" }
          })
        });
      } else {
        await route.fulfill({ status: 400, body: "{}" });
      }
    });

    await page.route("**/auth/v1/token*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          access_token: mockAdminJwtKey,
          token_type: "bearer",
          expires_in: 3600,
          refresh_token: "fake-refresh-token",
          user: {
            id: "admin-123",
            email: "admin@gmail.com",
            user_metadata: { display_name: "Quản trị viên" },
            app_metadata: { role: "admin" }
          }
        })
      });
    });

    // Intercept novels/ data requests to load from our temporary storage folder
    await page.route("**/index.json", async (route) => {
      const content = fs.readFileSync(path.join(tempStorageDir, "index.json"), "utf-8");
      await route.fulfill({ status: 200, contentType: "application/json", body: content });
    });

    await page.route("**/nam-quoc-son-ha/manifest.json", async (route) => {
      const manifestPath = path.join(tempStorageDir, "nam-quoc-son-ha", "manifest.json");
      if (fs.existsSync(manifestPath)) {
        const content = fs.readFileSync(manifestPath, "utf-8");
        await route.fulfill({ status: 200, contentType: "application/json", body: content });
      } else {
        await route.fulfill({ status: 404, body: "{}" });
      }
    });

    await page.route("**/nam-quoc-son-ha/catalog/*.json", async (route) => {
      const url = route.request().url();
      const filename = url.substring(url.lastIndexOf("/") + 1);
      const filePath = path.join(tempStorageDir, "nam-quoc-son-ha", "catalog", filename);
      if (fs.existsSync(filePath)) {
        const content = fs.readFileSync(filePath, "utf-8");
        await route.fulfill({ status: 200, contentType: "application/json", body: content });
      } else {
        await route.fulfill({ status: 404, body: "{}" });
      }
    });

    await page.route("**/nam-quoc-son-ha/chapters/*.json", async (route) => {
      const url = route.request().url();
      const filename = url.substring(url.lastIndexOf("/") + 1);
      const filePath = path.join(tempStorageDir, "nam-quoc-son-ha", "chapters", filename);
      if (fs.existsSync(filePath)) {
        const content = fs.readFileSync(filePath, "utf-8");
        await route.fulfill({ status: 200, contentType: "application/json", body: content });
      } else {
        await route.fulfill({ status: 404, body: "{}" });
      }
    });
  });

  test("Should login as admin, access /dang-truyen, fill form, publish novel, and read it in Reader", async ({ page }) => {
    // 1. Log in admin
    await page.goto("/dang-nhap");
    await page.fill("#email", "admin@gmail.com");
    await page.fill("#password", "adminpassword");
    await page.click('button[type="submit"]');

    // Wait for redirect to Home
    await expect(page).toHaveURL("/");

    // 2. Admin publisher entry remains directly visible on a mobile viewport
    await page.setViewportSize({ width: 390, height: 844 });
    const mobilePublisherLink = page.locator("a.publisher-mobile-link");
    await expect(mobilePublisherLink).toBeVisible();
    await mobilePublisherLink.click();
    await expect(page).toHaveURL("/dang-truyen");
    await page.setViewportSize({ width: 1280, height: 900 });

    // 3. Fill in book metadata
    await page.fill("#title", "Nam Quốc Sơn Hà");
    await page.fill("#author", "Lý Thường Kiệt");
    await page.fill("#description", "Bài thơ thần khẳng định chủ quyền dân tộc.");
    await page.fill("#tags", "Lịch sử, Trung đại");

    // Upload cover image
    const fileChooserPromise = page.waitForEvent("filechooser");
    await page.click("text=Nhấn để chọn tập tin ảnh bìa...");
    const fileChooser = await fileChooserPromise;
    // Write a dummy PNG buffer
    const dummyPng = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x01]);
    const tempCoverPath = path.join(tempStorageDir, "e2e-cover.png");
    fs.writeFileSync(tempCoverPath, dummyPng);

    await fileChooser.setFiles(tempCoverPath);

    // Fill in chapter details
    await page.fill('input[placeholder*="Chương 1: Khởi đầu"]', "Tuyên ngôn độc lập");
    await page.fill('textarea[placeholder*="Dán nội dung chương truyện vào đây"]', "Nam quốc sơn hà nam đế cư\nTiệt nhiên định phận tại thiên thư");

    // 4. Submit form
    const publishResponsePromise = page.waitForResponse((response) =>
      response.url().includes("/api/publisher/publish") &&
      response.request().method() === "POST"
    );
    await page.click('button:has-text("Xuất bản ngay")');
    const publishResponse = await Promise.race([
      publishResponsePromise,
      page.locator(".pub-alert-danger").waitFor().then(async () => {
        const message = await page.locator(".pub-alert-danger").textContent();
        throw new Error(`Publish UI error: ${message}`);
      })
    ]);
    const publishBody = await publishResponse.json();
    expect(publishResponse.status(), JSON.stringify(publishBody)).toBe(200);

    // Verify success message
    await expect(page.locator(".pub-alert-success")).toContainText("Xuất bản thành công!");

    // 5. Navigate to the novel details page
    await page.click('button:has-text("Đọc truyện vừa đăng")');
    await expect(page).toHaveURL("/truyen/nam-quoc-son-ha");

    // Verify metadata shown
    await expect(page.locator("h1")).toContainText("Nam Quốc Sơn Hà");
    await expect(page.locator(".author")).toContainText("Lý Thường Kiệt");

    // 6. Go to reader page and read chapter content
    await page.click('strong:has-text("Tuyên ngôn độc lập")');
    await expect(page).toHaveURL("/truyen/nam-quoc-son-ha/chuong-1");
    await expect(page.locator(".story-text")).toContainText("Nam quốc sơn hà nam đế cư");
  });
});
