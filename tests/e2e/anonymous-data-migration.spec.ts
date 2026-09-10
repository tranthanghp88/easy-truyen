import { expect, test } from "@playwright/test";

const mockJwtKey = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1vY2siLCJyb2xlIjoiYW5vbiIsImlhdCI6MTc2MDAwMDAwMCwiZXhwIjoyMDgwMDAwMDAwfQ.signature";

function mockAccessToken(userId: string, email: string): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode({
    iss: "supabase", ref: "mock", role: "authenticated", sub: userId, email,
    iat: 1760000000, exp: 2080000000,
  })}.signature`;
}

test("guest reading data migrates automatically after sign-in without technical dialog", async ({ page, context }) => {
  page.on("console", (msg) => {
    if (msg.type() === "error") console.log("PAGE ERROR:", msg.text());
  });

  await context.addInitScript((jwt) => {
    (window as Window & Record<string, unknown>).__MOCK_SUPABASE_URL__ = "https://mock.supabase.co";
    (window as Window & Record<string, unknown>).__MOCK_SUPABASE_KEY__ = jwt;
    const target = window as Window & Record<string, unknown>;
    target.__E2E_MODE__ = true;
    target.__E2E_SYNC_TRANSPORT__ = {
      supports: () => true,
      send: async (mutation: { payload: unknown }) => ({ status: "applied", serverRevision: 1, current: mutation.payload }),
      getSnapshotCutoff: async () => "2026-09-12T00:00:00.000Z",
      getReadingHistorySnapshot: async () => [],
      listDomainPage: async () => ({ items: [], hasMore: false, nextCursor: null }),
    };
    localStorage.setItem("novel-reader:dataset-id", "ds-auto-e2e");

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

  await expect(page.locator("#migration-dialog-title")).toHaveCount(0);
  await expect.poll(async () => page.evaluate(() => {
    const raw = localStorage.getItem("novel-reader:migration-manifest:user-migration-e2e:ds-auto-e2e");
    if (!raw) return false;
    return ["pending-sync", "completed"].includes(JSON.parse(raw).status);
  }), { timeout: 15_000 }).toBe(true);
  const state = await page.evaluate(() => ({
    guest: localStorage.getItem("novel-reader:anonymous:reading-progress:v2"),
    archived: localStorage.getItem("novel-reader:local:user-migration-e2e:ds-auto-e2e:reading-progress:v2"),
    queued: Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
      .some((key) => key?.startsWith("novel-reader:user:user-migration-e2e:sync-outbox:v1:mutation:")),
  }));
  expect(state.guest).toBeNull();
  expect(state.archived).toContain("book-e2e");
  expect(state.queued).toBe(true);
});

// These cases execute the production service with controlled network responses in
// an isolated Playwright context. They do not write the personal catalog or DB.
test("executor merges both guest sources after complete cloud pagination", async ({ page }) => {
  await page.goto("/favicon.svg");
  const result = await page.evaluate(async () => {
    const migrationUrl = "/src/services/anonymousDataMigration.ts";
    const scopeUrl = "/src/services/storageScope.ts";
    const { executeAnonymousDataMigration } = await import(migrationUrl);
    const { setStorageScope } = await import(scopeUrl);
    const userId = "migration-paged";
    const datasetId = "ds-paged";
    localStorage.clear();
    setStorageScope({ kind: "user", userId });
    localStorage.setItem("novel-reader:dataset-id", datasetId);
    const legacy = JSON.stringify({ book: { 1: { chapterId: "chapter-one", status: "reading" } } });
    const anonymous = JSON.stringify({ book: { 2: { chapterId: "chapter-two", status: "completed" } } });
    localStorage.setItem("novel-reader:chapter-states:v1", legacy);
    localStorage.setItem("novel-reader:anonymous:chapter-states:v1", anonymous);
    let pageCount = 0;
    const transport = {
      supports: () => true,
      send: async () => { throw new Error("executor must not send directly"); },
      getSnapshotCutoff: async () => "2026-09-11T00:00:00Z",
      getReadingHistorySnapshot: async () => [],
      listDomainPage: async (domain: string, _window: unknown, cursor: unknown) => {
        if (domain !== "chapter-state") return { items: [], hasMore: false, nextCursor: null };
        pageCount++;
        const id = cursor ? "row-two" : "row-one";
        const date = cursor ? "2026-09-10T02:00:00Z" : "2026-09-10T01:00:00Z";
        return { items: [{ domain, entityKey: cursor ? "book:chapter-one" : "other:chapter",
          id, serverRevision: 3, updatedAt: date,
          current: { chapterId: cursor ? "chapter-one" : "chapter", chapterNumber: 1, status: "completed" } }],
          hasMore: !cursor, nextCursor: cursor ? null : { id, updatedAt: date } };
      },
    };
    const manifest = await executeAnonymousDataMigration(userId, datasetId, "merge", { transport, tabId: "executor-paged" });
    const archive = JSON.parse(localStorage.getItem(`novel-reader:local:${userId}:${datasetId}:chapter-states:v1`)!);
    const backup = JSON.parse(localStorage.getItem(`novel-reader:dataset-backup:${userId}:${manifest.backupReference}`)!);
    const replay = await executeAnonymousDataMigration(userId, datasetId, "merge", { transport, tabId: "executor-paged" });
    return { pageCount, status: manifest.status, ids: manifest.intents.map((m: { mutationId: string }) => m.mutationId),
      replayIds: replay.intents.map((m: { mutationId: string }) => m.mutationId),
      entities: manifest.intents.map((m: { entityKey: string }) => m.entityKey), archive,
      checksumMatches: manifest.sourceChecksum === backup.checksum,
      legacyPreserved: backup.sourceEntries["novel-reader:chapter-states:v1"] === legacy,
      anonymousPreserved: backup.sourceEntries["novel-reader:anonymous:chapter-states:v1"] === anonymous };
  });
  expect(result.pageCount).toBe(2);
  expect(result.status).toBe("pending-sync");
  expect(result.entities).toContain("book:chapter-two");
  expect(result.entities).not.toContain("book:chapter-one");
  expect(result.replayIds).toEqual(result.ids);
  expect(Object.keys(result.archive.book).sort()).toEqual(["1", "2"]);
  expect(result.checksumMatches && result.legacyPreserved && result.anonymousPreserved).toBe(true);
});

test("executor page-two failure preserves guest and retries without replacing operation", async ({ page }) => {
  await page.goto("/favicon.svg");
  const result = await page.evaluate(async () => {
    const url = "/src/services/anonymousDataMigration.ts";
    const { executeAnonymousDataMigration } = await import(url);
    localStorage.clear();
    const datasetId = "ds-page-failure", userId = "migration-failure";
    localStorage.setItem("novel-reader:dataset-id", datasetId);
    const key = "novel-reader:anonymous:chapter-states:v1";
    const source = JSON.stringify({ book: { 1: { chapterId: "chapter", status: "completed" } } });
    localStorage.setItem(key, source);
    let fail = true;
    const transport = {
      supports: () => true, send: async () => { throw new Error("unexpected send"); },
      getSnapshotCutoff: async () => "2026-09-11T00:00:00Z", getReadingHistorySnapshot: async () => [],
      listDomainPage: async (domain: string, _window: unknown, cursor: unknown) => {
        if (domain !== "chapter-state") return { items: [], hasMore: false, nextCursor: null };
        if (cursor) { if (fail) throw new Error("page-two-network-failure"); return { items: [], hasMore: false, nextCursor: null }; }
        return { items: [{ domain, id: "one", entityKey: "other:chapter", serverRevision: 1, updatedAt: "2026-09-10T01:00:00Z",
          current: { chapterId: "chapter", chapterNumber: 1, status: "reading" } }],
          hasMore: true, nextCursor: { id: "one", updatedAt: "2026-09-10T01:00:00Z" } };
      },
    };
    let error = "";
    try { await executeAnonymousDataMigration(userId, datasetId, "merge", { transport }); } catch (caught) { error = String(caught); }
    const manifestKey = `novel-reader:migration-manifest:${userId}:${datasetId}`;
    const first = JSON.parse(localStorage.getItem(manifestKey)!);
    const preserved = localStorage.getItem(key) === source;
    const queueBefore = Object.keys(localStorage).filter((k) => k.includes(":sync-outbox:v1:mutation:")).length;
    fail = false;
    const second = await executeAnonymousDataMigration(userId, datasetId, "merge", { transport });
    return { error, preserved, queueBefore, sameOperation: first.operationId === second.operationId,
      sameBackup: first.backupReference === second.backupReference, status: second.status };
  });
  expect(result.error).toContain("page-two-network-failure");
  expect(result.preserved).toBe(true);
  expect(result.queueBefore).toBe(0);
  expect(result.sameOperation && result.sameBackup).toBe(true);
  expect(result.status).toBe("pending-sync");
});

test("executor handoff interrupted after archive write recovers on reload", async ({ page }) => {
  await page.goto("/favicon.svg");
  await page.evaluate(async () => {
    const url = "/src/services/anonymousDataMigration.ts";
    const { executeAnonymousDataMigration } = await import(url);
    localStorage.clear();
    localStorage.setItem("novel-reader:dataset-id", "ds-interrupted");
    localStorage.setItem("novel-reader:anonymous:chapter-states:v1", JSON.stringify({ book: { 1: { chapterId: "chapter", status: "completed" } } }));
    const set = Storage.prototype.setItem;
    const remove = Storage.prototype.removeItem;
    let interrupted = false;
    Storage.prototype.setItem = function(key: string, value: string) {
      if (interrupted) throw new Error("storage unavailable after simulated interruption");
      set.call(this, key, value);
      if (key === "novel-reader:local:migration-crash:ds-interrupted:chapter-states:v1") {
        interrupted = true;
        throw new Error("interrupted after archive write");
      }
    };
    Storage.prototype.removeItem = function(key: string) {
      if (interrupted) throw new Error("storage unavailable after simulated interruption");
      remove.call(this, key);
    };
    try { await executeAnonymousDataMigration("migration-crash", "ds-interrupted", "keep-local"); } catch { /* page reload restores storage API */ }
  });
  await page.goto("/");
  await expect.poll(() => page.evaluate(() =>
    Object.keys(localStorage).filter((key) => key.startsWith("novel-reader:durable-writes:")).length)).toBe(0);
  const state = await page.evaluate(() => ({
    source: localStorage.getItem("novel-reader:anonymous:chapter-states:v1"),
    archive: localStorage.getItem("novel-reader:local:migration-crash:ds-interrupted:chapter-states:v1"),
    pointer: localStorage.getItem("novel-reader:active-local-dataset:migration-crash"),
    dataset: localStorage.getItem("novel-reader:dataset-id"),
  }));
  expect(JSON.parse(state.source!).book[1].status).toBe("completed");
  expect(state.archive).toBeNull();
  expect(state.pointer).toBeNull();
  expect(state.dataset).toBe("ds-interrupted");
});
