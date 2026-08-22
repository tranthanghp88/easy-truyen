import { chromium } from "@playwright/test";
import http from "http";

const BASE_URL = process.env.NOVEL_READER_BASE_URL || "http://127.0.0.1:3005";

function checkServer(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      resolve(true);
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
    process.exit(1);
  }

  try {
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();

    await page.goto(`${BASE_URL}/truyen/nguoi-giu-nhung-vi-sao/chuong-1`);
    await page.waitForSelector(".story-text");

    // Open settings panel and select Midnight
    await page.click("button[aria-label='Cài đặt Reader']");
    await page.waitForSelector(".reader-settings-panel");
    await page.click("button:has-text('Midnight')");

    // Wait 300ms for transition
    await page.waitForTimeout(300);

    // Print computed properties on .reader
    const computed = await page.evaluate(() => {
      const el = document.querySelector(".reader");
      const style = getComputedStyle(el);
      return {
        "background-color": style.backgroundColor,
        "color": style.color,
        "--reader-bg": style.getPropertyValue('--reader-bg').trim()
      };
    });
    console.log("Computed styles on .reader after transition:", computed);

    await browser.close();
    process.exit(0);
  } catch (error) {
    console.error("Error debugging styles:", error);
    process.exit(1);
  }
})();
