import { chromium, devices } from "@playwright/test";
import fs from "fs";
import path from "path";
import http from "http";

const SCREENSHOT_DIR = process.env.NOVEL_READER_SCREENSHOT_DIR || path.join(process.cwd(), "artifacts", "screenshots");
const BASE_URL = process.env.NOVEL_READER_BASE_URL || "http://127.0.0.1:3005";

if (!fs.existsSync(SCREENSHOT_DIR)) {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
}

function checkServer(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      resolve(true); // Server responded, so it's running
    });
    req.on("error", () => {
      resolve(false);
    });
    req.setTimeout(2000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

(async () => {
  console.log(`Checking if local server is running at ${BASE_URL}...`);
  const isRunning = await checkServer(BASE_URL);
  if (!isRunning) {
    console.error(`Error: Local dev server is NOT running at ${BASE_URL}.`);
    console.error("Please run the server first (e.g. 'npm run dev' or configure NOVEL_READER_BASE_URL) before capturing screenshots.");
    process.exit(1);
  }

  try {
    const browser = await chromium.launch({ headless: true });
    const desktopContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const mobileContext = await browser.newContext({
      ...devices["iPhone 13"],
      isMobile: true,
      hasTouch: true
    });

    const dPage = await desktopContext.newPage();
    const mPage = await mobileContext.newPage();

    // Helper to set theme
    async function setTheme(page, themeId) {
      await page.evaluate((t) => {
        localStorage.setItem("novel-reader:theme:v1", JSON.stringify({ themeId: t }));
        document.documentElement.setAttribute("data-theme", t);
      }, themeId);
      await page.waitForTimeout(100);
    }

    console.log("Taking screenshots...");

    // 1. Home Light
    await dPage.goto(`${BASE_URL}/`);
    await setTheme(dPage, "light");
    await dPage.screenshot({ path: path.join(SCREENSHOT_DIR, "home_light.png") });

    // 2. Home Midnight
    await setTheme(dPage, "midnight");
    await dPage.screenshot({ path: path.join(SCREENSHOT_DIR, "home_midnight.png") });

    // 3. Book Detail Light
    await dPage.goto(`${BASE_URL}/truyen/nguoi-giu-nhung-vi-sao`);
    await setTheme(dPage, "light");
    await dPage.screenshot({ path: path.join(SCREENSHOT_DIR, "book_detail_light.png") });

    // 4. Book Detail Midnight
    await setTheme(dPage, "midnight");
    await dPage.screenshot({ path: path.join(SCREENSHOT_DIR, "book_detail_midnight.png") });

    // 5. Reader Light
    await dPage.goto(`${BASE_URL}/truyen/nguoi-giu-nhung-vi-sao/chuong-1`);
    await dPage.waitForSelector(".story-text");
    await setTheme(dPage, "light");
    await dPage.screenshot({ path: path.join(SCREENSHOT_DIR, "reader_light.png") });

    // 6. Reader Warm
    await setTheme(dPage, "warm");
    await dPage.screenshot({ path: path.join(SCREENSHOT_DIR, "reader_warm.png") });

    // 7. Reader Dark
    await setTheme(dPage, "dark");
    await dPage.screenshot({ path: path.join(SCREENSHOT_DIR, "reader_dark.png") });

    // 8. Reader Midnight
    await setTheme(dPage, "midnight");
    await dPage.screenshot({ path: path.join(SCREENSHOT_DIR, "reader_midnight.png") });

    // 9. Drawer Bookmarks (Midnight)
    await dPage.click("button[aria-label='Mở mục lục']");
    await dPage.waitForSelector(".chapter-drawer");
    await dPage.screenshot({ path: path.join(SCREENSHOT_DIR, "drawer_bookmarks_midnight.png") });

    // 10. Drawer Bookmarks (Light)
    await setTheme(dPage, "light");
    await dPage.screenshot({ path: path.join(SCREENSHOT_DIR, "drawer_bookmarks_light.png") });

    // 11. Audio Player compact & expanded (Light)
    await dPage.goto(`${BASE_URL}/truyen/nguoi-giu-nhung-vi-sao/chuong-1`);
    await dPage.waitForSelector(".story-text");
    await setTheme(dPage, "light");
    // Click listen button
    await dPage.click("button:has-text('Nghe chương này')");
    await dPage.waitForSelector(".audio-player");
    await dPage.screenshot({ path: path.join(SCREENSHOT_DIR, "audio_player_compact_light.png") });

    // 12. Mobile Midnight Reader
    await mPage.goto(`${BASE_URL}/truyen/nguoi-giu-nhung-vi-sao/chuong-1`);
    await mPage.waitForSelector(".story-text");
    await setTheme(mPage, "midnight");
    await mPage.screenshot({ path: path.join(SCREENSHOT_DIR, "mobile_midnight_reader.png") });

    // 13. Mobile Midnight Audio Sheet
    await mPage.click("button:has-text('Nghe chương này')");
    await mPage.waitForSelector(".final-player");
    // Expand audio sheet
    await mPage.click(".final-player .audio-title");
    await mPage.waitForSelector(".audio-sheet");
    await mPage.screenshot({ path: path.join(SCREENSHOT_DIR, "mobile_midnight_audiosheet.png") });

    console.log("Screenshots captured successfully in:", SCREENSHOT_DIR);
    await browser.close();
    process.exit(0);
  } catch (error) {
    console.error("Error capturing screenshots:", error);
    process.exit(1);
  }
})();
