import { test, expect } from "@playwright/test";

test.describe("Device speech reader", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      class MockUtterance {
        text: string;
        lang = "";
        rate = 1;
        voice: SpeechSynthesisVoice | null = null;
        onend: (() => void) | null = null;
        onerror: ((event: { error: string }) => void) | null = null;
        constructor(text: string) { this.text = text; }
      }
      const voice = { name: "Vietnamese Test", lang: "vi-VN", voiceURI: "vi-test", default: true, localService: true };
      const synth = {
        paused: false,
        pending: false,
        speaking: false,
        getVoices: () => [voice],
        speak: (utterance: MockUtterance) => {
          (window as unknown as { __speechUtterance: MockUtterance }).__speechUtterance = utterance;
          synth.speaking = true;
        },
        cancel: () => { synth.speaking = false; },
        pause: () => { synth.paused = true; },
        resume: () => { synth.paused = false; },
        addEventListener: () => undefined,
        removeEventListener: () => undefined
      };
      Object.defineProperty(window, "SpeechSynthesisUtterance", { configurable: true, value: MockUtterance });
      Object.defineProperty(window, "speechSynthesis", { configurable: true, value: synth });
    });
  });

  test("starts from Reader, advances a paragraph and restores saved position", async ({ page }) => {
    await page.goto("/truyen/nguoi-giu-nhung-vi-sao/chuong-1");
    await page.getByRole("button", { name: /Đọc bằng giọng thiết bị/ }).click();
    await expect(page.locator(".speech-player")).toBeVisible();
    await expect(page.locator('[data-paragraph-index="0"]')).toHaveClass(/speech-current/);

    await page.evaluate(() => {
      const utterance = (window as unknown as { __speechUtterance: { onend: (() => void) | null } }).__speechUtterance;
      utterance.onend?.();
    });
    await expect(page.locator('[data-paragraph-index="1"]')).toHaveClass(/speech-current/);

    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("novel-reader:anonymous:speech-progress:v1") || "{}"));
    expect(saved.stars.chapterNumber).toBe(1);
    expect(saved.stars.paragraphIndex).toBe(1);

    await page.reload();
    await page.getByRole("button", { name: /Tiếp tục bằng giọng thiết bị/ }).click();
    await expect(page.locator('[data-paragraph-index="1"]')).toHaveClass(/speech-current/);
  });

  test("auto next opens and starts the next chapter without reloading the app", async ({ page }) => {
    await page.goto("/truyen/nguoi-giu-nhung-vi-sao/chuong-1");
    await page.getByRole("button", { name: /Đọc bằng giọng thiết bị/ }).click();
    const paragraphCount = await page.locator(".story-text [data-paragraph-index]").count();

    for (let index = 0; index < paragraphCount; index += 1) {
      await page.evaluate(() => {
        const utterance = (window as unknown as { __speechUtterance: { onend: (() => void) | null } }).__speechUtterance;
        utterance.onend?.();
      });
    }

    await expect(page).toHaveURL(/\/chuong-2\?speech=1$/);
    await expect(page.locator(".reader-book strong")).toContainText("Chương 2");
    await expect(page.locator('[data-paragraph-index="0"]')).toHaveClass(/speech-current/);
    await expect(page.locator(".speech-player .speech-title")).toContainText("Chương 2");
  });

  test("keeps the mobile reader compact and exposes advanced controls in a sheet", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/truyen/nguoi-giu-nhung-vi-sao/chuong-1");
    await page.getByRole("button", { name: /Đọc bằng giọng thiết bị/ }).click();

    const player = page.locator(".speech-player");
    await expect(player).toBeVisible();
    const box = await player.boundingBox();
    expect(box?.height).toBeLessThanOrEqual(70);

    await player.locator(".speech-title").click();
    await expect(page.locator(".speech-sheet")).toBeVisible();
    await expect(page.locator(".speech-sheet")).toContainText("Tự chuyển chương");
    await expect(page.locator(".speech-sheet")).toContainText("Giọng tiếng Việt");
  });

  test("sets and cancels a sleep timer without enlarging the mini player", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/truyen/nguoi-giu-nhung-vi-sao/chuong-1");
    await page.getByRole("button", { name: /Đọc bằng giọng thiết bị/ }).click();
    await page.locator(".speech-player .speech-title").click();

    const timer = page.getByLabel("Hẹn giờ dừng nghe");
    await timer.selectOption("15");
    await expect(timer).toHaveValue("active");
    await expect(page.locator(".speech-player .speech-title")).toContainText(/Ngủ sau 1[45]:/);

    await timer.selectOption("off");
    await expect(timer).toHaveValue("off");
    await expect(page.locator(".speech-player .speech-title")).not.toContainText("Ngủ sau");

    await timer.selectOption("15");
    await page.evaluate(() => {
      const now = Date.now();
      Date.now = () => now + 16 * 60 * 1000;
    });
    await expect(page.locator(".speech-player")).toHaveAttribute("data-status", "idle", { timeout: 2500 });
    await expect(page.locator(".speech-player .speech-title")).toContainText("Đã dừng theo hẹn giờ ngủ");
    const box = await page.locator(".speech-player").boundingBox();
    expect(box?.height).toBeLessThanOrEqual(70);
  });
});
