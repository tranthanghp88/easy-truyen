/* eslint-disable no-empty */
import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { execSync, spawn, type ChildProcess } from "node:child_process";

async function stopChildProcess(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null) return;

  await new Promise<void>((resolve) => {
    const timeout = setTimeout(resolve, 5000);
    child.once("exit", () => {
      clearTimeout(timeout);
      resolve();
    });
    child.kill();
  });
}

// Helper to compute sha256 hash of a file
function getFileHash(filePath: string): string {
  const content = fs.readFileSync(filePath);
  return crypto.createHash("sha256").update(content).digest("hex");
}

test.describe("Publisher E2E No-Rebuild & Refresh Suite", () => {
  let tempStorageDir: string;
  let localServerProcess: ChildProcess;
  let previewProcess: ChildProcess;
  let tempBookInput: string;
  const configJsonPath = path.resolve("public/config.json");
  const originalConfigExist = fs.existsSync(configJsonPath);
  const originalConfigContent = originalConfigExist ? fs.readFileSync(configJsonPath, "utf-8") : null;
  
  const baselineHashes: Record<string, string> = {};

  test.beforeAll(async () => {
    // Set longer timeout because we compile during setup
    test.setTimeout(90000);

    // 1. Create temporary storage folder
    tempStorageDir = fs.mkdtempSync(path.join(os.tmpdir(), "novel-e2e-storage-"));

    // 2. Write runtime config.json before build
    fs.writeFileSync(configJsonPath, JSON.stringify({ novelDataBaseUrl: "http://localhost:3001" }), "utf-8");

    // 3. Compile Production Bundle
    console.log("Building production dist bundle...");
    execSync("npm run build", { stdio: "ignore" });

    // 4. Record baseline JS/CSS hashes in dist/assets
    const assetsDir = path.resolve("dist/assets");
    if (fs.existsSync(assetsDir)) {
      const files = fs.readdirSync(assetsDir);
      for (const file of files) {
        if (file.endsWith(".js") || file.endsWith(".css")) {
          baselineHashes[file] = getFileHash(path.join(assetsDir, file));
        }
      }
    }
    console.log("Baseline production assets hashed:", Object.keys(baselineHashes).length);

    // 5. Start Production Preview Server on port 3006
    console.log("Starting production preview server on port 3006...");
    previewProcess = spawn(
      process.execPath,
      [path.resolve("node_modules/vite/bin/vite.js"), "preview", "--host", "127.0.0.1", "--port", "3006"],
    );
    
    // Poll until preview server is ready
    let previewReady = false;
    for (let i = 0; i < 30; i++) {
      try {
        const res = await fetch("http://127.0.0.1:3006");
        if (res.ok) {
          previewReady = true;
          break;
        }
      } catch {}
      await new Promise(r => setTimeout(r, 200));
    }
    if (!previewReady) {
      throw new Error("Production preview server failed to start on port 3006");
    }

    // 6. Start local data server on port 3001
    console.log("Starting local data server on port 3001...");
    localServerProcess = spawn(process.execPath, ["scripts/local-data-server.js"], {
      env: {
        ...process.env,
        NOVEL_LOCAL_STORAGE_PATH: tempStorageDir
      }
    });

    let dataReady = false;
    for (let i = 0; i < 30; i++) {
      try {
        const res = await fetch("http://127.0.0.1:3001/index.json");
        if (res.status === 404 || res.ok) {
          dataReady = true;
          break;
        }
      } catch {}
      await new Promise(r => setTimeout(r, 200));
    }
    if (!dataReady) {
      throw new Error("Data server failed to start on port 3001");
    }

    // 7. Create raw book input folder
    tempBookInput = fs.mkdtempSync(path.join(os.tmpdir(), "novel-e2e-input-"));
    const bookMeta = {
      slug: "vinh-hang-e2e",
      title: "Vĩnh Hằng Chi Môn E2E",
      author: "Vy Nhan E2E",
      description: "Mo ta ngan gon ve truyen vinh hang.",
      cover: "cover.jpg",
      status: "ongoing",
      tags: ["Fantasy", "Cultivation"],
      color: "#4e7860",
      catalogChunkSize: 10,
      contentChunkSize: 2
    };
    fs.writeFileSync(path.join(tempBookInput, "book.json"), JSON.stringify(bookMeta, null, 2), "utf-8");
    fs.writeFileSync(path.join(tempBookInput, "cover.jpg"), "fake cover file binary data");
    
    fs.mkdirSync(path.join(tempBookInput, "chapters"));
    fs.writeFileSync(path.join(tempBookInput, "chapters", "1.txt"), "Chương 1: Khoi Dau\nPara 1 de bat dau.", "utf-8");
  });

  test.afterAll(async () => {
    // Terminate processes
    await stopChildProcess(previewProcess);
    await stopChildProcess(localServerProcess);

    // Restore or remove config.json
    try {
      if (originalConfigExist && originalConfigContent !== null) {
        fs.writeFileSync(configJsonPath, originalConfigContent, "utf-8");
      } else if (fs.existsSync(configJsonPath)) {
        fs.unlinkSync(configJsonPath);
      }
    } catch {}

    // Cleanup directories
    try {
      if (tempStorageDir && fs.existsSync(tempStorageDir)) {
        fs.rmSync(tempStorageDir, { recursive: true, force: true });
      }
    } catch {}
    try {
      if (tempBookInput && fs.existsSync(tempBookInput)) {
        fs.rmSync(tempBookInput, { recursive: true, force: true });
      }
    } catch {}
  });

  test("runs local publishing, updates chapters dynamically without frontend rebuild", async ({ page }) => {
    test.setTimeout(90000);

    // 1. Publish Book with Chapter 1
    execSync(`npx tsx publisher/cli.ts publish ${tempBookInput} --target local`, {
      env: {
        ...process.env,
        NOVEL_LOCAL_STORAGE_PATH: tempStorageDir
      }
    });

    // 2. Load UI and verify book exists on preview server (port 3006)
    await page.goto("http://127.0.0.1:3006/");
    await expect(page.locator("h1")).toContainText("Những câu chuyện");
    await expect(page.locator(".dense-book-card")).toContainText("Vĩnh Hằng Chi Môn E2E");

    // Navigate to book detail
    await page.click(".dense-book-card");
    await expect(page).toHaveURL(/\/truyen\/vinh-hang-e2e$/);
    await expect(page.locator(".chapter-list")).toBeVisible();
    
    // Start reading chapter 1
    await page.click(".chapter-row:first-child");

    await expect(page).toHaveURL(/\/truyen\/vinh-hang-e2e\/chuong-1$/);
    await expect(page.locator(".story-text")).toContainText("Para 1 de bat dau.");

    // 3. Add Chapter 2 to input and publish it incrementally (No Rebuild!)
    fs.writeFileSync(path.join(tempBookInput, "chapters", "2.txt"), "Chương 2: Buoc Ngoat\nPara 2 noi dung chuong 2.", "utf-8");
    execSync(`npx tsx publisher/cli.ts publish ${tempBookInput} --target local`, {
      env: {
        ...process.env,
        NOVEL_LOCAL_STORAGE_PATH: tempStorageDir
      }
    });

    // Verify Chapter 2 is shown after reloading the page on preview
    await page.reload();
    await page.click("button[aria-label='Mở mục lục']");
    await expect(page.locator(".drawer-list")).toContainText("Chương 2: Buoc Ngoat");
    
    await page.click("text=Chương 2: Buoc Ngoat");
    await expect(page).toHaveURL(/\/truyen\/vinh-hang-e2e\/chuong-2$/);
    await expect(page.locator(".story-text")).toContainText("Para 2 noi dung chuong 2.");

    // 4. Verify absolute JS/CSS hashes in dist/assets have NOT changed
    const assetsDir = path.resolve("dist/assets");
    const currentFiles = fs.readdirSync(assetsDir);
    let matchedCount = 0;

    for (const file of currentFiles) {
      if (file.endsWith(".js") || file.endsWith(".css")) {
        const baselineHash = baselineHashes[file];
        expect(baselineHash).toBeDefined();
        const currentHash = getFileHash(path.join(assetsDir, file));
        expect(currentHash).toBe(baselineHash);
        matchedCount++;
      }
    }
    expect(matchedCount).toBe(Object.keys(baselineHashes).length);
    console.log(`Verified no-rebuild successfully: all ${matchedCount} assets are identical.`);
  });
});
