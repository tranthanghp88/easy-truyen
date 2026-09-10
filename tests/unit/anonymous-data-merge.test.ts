import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { buildAnonymousMergePlan } from "../../src/services/anonymousDataMerge";
import { buildScopedKey, setStorageScope, STORAGE_DOMAINS } from "../../src/services/storageScope";

class MemoryStorage implements Storage {
  values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, String(value)); }
}

let storage: MemoryStorage;
beforeEach(() => {
  storage = new MemoryStorage();
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  setStorageScope({ kind: "legacy" });
});

test("buildAnonymousMergePlan generates actions for compatible records and strips voiceURI from valid speech progress (P3)", () => {
  const legacyReading = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.reading);
  const legacySpeech = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.speech);
  const legacyBookmarks = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.bookmarks);

  storage.setItem(legacyReading, JSON.stringify({
    book1: {
      chapterId: "550e8400-e29b-41d4-a716-446655440000",
      chapterNumber: 2,
      progressPercent: 50, // local percent format 0..100
      paragraphIndex: 1,
      paragraphOffset: 0,
      paragraphFingerprint: "fp1",
      clientMutatedAt: "2026-09-08T00:00:00.000Z",
      updatedAt: "2026-09-08T00:00:00.000Z",
    },
  }));

  storage.setItem(legacySpeech, JSON.stringify({
    book1: {
      chapterId: "550e8400-e29b-41d4-a716-446655440000",
      chapterNumber: 1,
      paragraphIndex: 0,
      paragraphCount: 10,
      playbackRate: 1.0,
      autoNext: true,
      voiceLocale: "vi-VN",
      voiceURI: "Google Tieng Viet", // device-only field
      clientMutatedAt: "2026-09-08T00:00:00.000Z",
    },
    bookIncompleteSpeech: {
      chapterId: "ch2",
      chapterNumber: 1,
      // missing paragraphCount, playbackRate etc.
    },
  }));

  storage.setItem(legacyBookmarks, JSON.stringify([
    {
      id: "550e8400-e29b-41d4-a716-846655440001",
      bookId: "book1",
      chapterId: "ch1",
      chapterNumber: 1,
      paragraphIndex: 0,
      note: "My note",
      createdAt: "2026-09-08T00:00:00.000Z",
    },
    {
      id: "non-uuid-bm",
      bookId: "book1",
      chapterId: "ch1",
      chapterNumber: 1,
      paragraphIndex: 0,
      note: "Invalid UUID note",
      createdAt: "2026-09-08T00:00:00.000Z",
    },
  ]));

  const plan = buildAnonymousMergePlan("user-1", "ds-1", { kind: "legacy" });

  // Reading progress, valid speech (without voiceURI) and valid bookmark should be actionsToEnqueue
  assert.equal(plan.actionsToEnqueue.length, 3);
  const speechAction = plan.actionsToEnqueue.find((a) => a.domain === "speech-progress");
  assert.equal(speechAction?.entityKey, "book1");
  assert.equal((speechAction?.payload as any).voiceURI, undefined);

  // Incomplete speech and non-UUID bookmark should be in localOnlyRecords
  assert.equal(plan.localOnlyRecords.length, 2);
  assert.equal(plan.localOnlyRecords.find((r) => r.domain === "speech-progress")?.entityKey, "bookIncompleteSpeech");
  assert.equal(plan.localOnlyRecords.find((r) => r.domain === "bookmark")?.entityKey, "non-uuid-bm");
});

test("buildAnonymousMergePlan places missing chapterId into unresolvedRecords", () => {
  const legacyChapters = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.chapterStates);
  storage.setItem(legacyChapters, JSON.stringify({
    book1: {
      "1": { chapterNumber: 1, status: "completed" }, // missing chapterId
    },
  }));

  const plan = buildAnonymousMergePlan("user-1", "ds-1", { kind: "legacy" });
  assert.equal(plan.unresolvedRecords.length, 1);
  assert.equal(plan.unresolvedRecords[0].bookId, "book1");
  assert.equal(plan.unresolvedRecords[0].chapterNumber, 1);
});

test("buildAnonymousMergePlan converts local progress percent (0..100) to wire progress percent (0..1) unconditionally", () => {
  const testCases = [
    { local: 0, wire: 0 },
    { local: 0.5, wire: 0.005 },
    { local: 1, wire: 0.01 },
    { local: 50, wire: 0.5 },
    { local: 100, wire: 1 },
  ];

  for (const tc of testCases) {
    const mem = new MemoryStorage();
    Object.defineProperty(globalThis, "localStorage", { value: mem, configurable: true });
    const legacyReading = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.reading);
    mem.setItem(legacyReading, JSON.stringify({
      b1: {
        chapterId: "550e8400-e29b-41d4-a716-446655440000",
        chapterNumber: 1,
        progressPercent: tc.local,
        paragraphIndex: 0,
        paragraphOffset: 0,
        paragraphFingerprint: "fp",
        clientMutatedAt: "2026-09-08T00:00:00.000Z",
      },
    }));

    const plan = buildAnonymousMergePlan("user-1", "ds-pct", { kind: "legacy" });
    const action = plan.actionsToEnqueue.find((a) => a.domain === "reading-progress");
    assert.equal((action?.payload as any).progressPercent, tc.wire);
  }
});

test("Section D: buildAnonymousMergePlan resolves stable chapter IDs without requiring UUID v4 format", () => {
  const legacyChapters = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.chapterStates);
  storage.setItem(legacyChapters, JSON.stringify({
    book1: {
      "1": { chapterId: "ch_001", chapterNumber: 1, status: "completed" }, // non-UUID chapterId
      "2": { chapterId: "2", chapterNumber: 2, status: "reading" }, // numeric string chapterId
    },
  }));

  const plan = buildAnonymousMergePlan("user-1", "ds-non-uuid-ch", { kind: "legacy" });
  assert.equal(plan.actionsToEnqueue.length, 2);
  assert.equal(plan.actionsToEnqueue[0].entityKey, "book1:ch_001");
  assert.equal(plan.actionsToEnqueue[1].entityKey, "book1:2");
  assert.equal(plan.unresolvedRecords.length, 0);
});

test("Section D: user settings payloads include valid clientMutatedAt timestamp", () => {
  const legacySettings = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.settings);
  const legacyTheme = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.theme);

  storage.setItem(legacySettings, JSON.stringify({ fontSize: 18 }));
  storage.setItem(legacyTheme, JSON.stringify({ themeId: "dark" }));

  const plan = buildAnonymousMergePlan("user-1", "ds-settings", { kind: "legacy" });
  const fontAction = plan.actionsToEnqueue.find((a) => a.domain === "user-setting" && a.entityKey === "fontSize");
  const themeAction = plan.actionsToEnqueue.find((a) => a.domain === "user-setting" && a.entityKey === "theme");

  assert.ok(fontAction);
  assert.equal(typeof (fontAction?.payload as any).clientMutatedAt, "string");
  assert.ok(themeAction);
  assert.equal(typeof (themeAction?.payload as any).clientMutatedAt, "string");
});

test("Checkpoint P2: buildAnonymousMergePlan respects cloud bookmark tombstone and defers pending mutations", () => {
  const legacyBookmarks = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.bookmarks);
  const bmId = "550e8400-e29b-41d4-a716-846655440001";
  storage.setItem(legacyBookmarks, JSON.stringify([
    {
      id: bmId,
      bookId: "b1",
      chapterId: "ch1",
      chapterNumber: 1,
      paragraphIndex: 0,
      note: "Local bookmark",
      createdAt: "2026-09-08T00:00:00.000Z",
    },
  ]));

  // 1. Cloud has tombstone for this bookmark (current === false)
  const planWithTombstone = buildAnonymousMergePlan("user-1", "ds-bm", { kind: "legacy" }, {
    cloudSnapshot: {
      cutoff: "2026-09-09T00:00:00.000Z",
      itemsByDomain: {
        "reading-progress": [],
        "speech-progress": [],
        "chapter-state": [],
        "bookmark": [
          {
            domain: "bookmark",
            entityKey: bmId,
            serverRevision: 3,
            current: false, // tombstone!
            updatedAt: "2026-09-09T00:00:00.000Z",
          },
        ],
        "reading-history": [],
        "user-setting": [],
      },
      history: [],
      completeness: "complete",
    },
  });

  assert.equal(planWithTombstone.actionsToEnqueue.length, 0);
  assert.equal(planWithTombstone.localOnlyRecords.length, 1);
  assert.match(planWithTombstone.localOnlyRecords[0].reason, /tombstone/i);

  // 2. Local bookmark is pending in outbox
  const planWithPending = buildAnonymousMergePlan("user-1", "ds-bm", { kind: "legacy" }, {
    pendingMutations: [
      {
        formatVersion: 1,
        mutationId: "mut-pending-1",
        userId: "user-1",
        deviceId: "dev-1",
        domain: "bookmark",
        entityKey: bmId,
        operation: "upsert",
        payload: {},
        baseServerRevision: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        status: "pending",
        retryCount: 0,
        nextRetryAt: null,
      },
    ],
  });

  assert.equal(planWithPending.actionsToEnqueue.length, 0);
  assert.equal(planWithPending.localOnlyRecords.length, 1);
  assert.match(planWithPending.localOnlyRecords[0].reason, /pending mutation or active conflict/i);
});

