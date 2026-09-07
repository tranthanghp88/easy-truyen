import test from "node:test";
import assert from "node:assert/strict";

// Setup global mock localStorage for Node test runner environment
const mockLocalStorage: Record<string, string> = {};
global.localStorage = {
  length: 0,
  clear: () => {
    for (const key of Object.keys(mockLocalStorage)) delete mockLocalStorage[key];
    (global.localStorage as any).length = 0;
  },
  getItem: (key: string) => mockLocalStorage[key] || null,
  key: (index: number) => Object.keys(mockLocalStorage)[index] || null,
  removeItem: (key: string) => {
    delete mockLocalStorage[key];
    (global.localStorage as any).length = Object.keys(mockLocalStorage).length;
  },
  setItem: (key: string, value: string) => {
    mockLocalStorage[key] = value;
    (global.localStorage as any).length = Object.keys(mockLocalStorage).length;
  },
} as any;

import { setStorageScope } from "../../src/services/storageScope";
import { getPullState, savePullState, advancePullCutoff } from "../../src/services/syncPullState";
import { reconcilePulledEntity, reconcileReadingHistorySnapshot } from "../../src/services/syncReconciler";
import { SyncPullCoordinator } from "../../src/services/syncPullCoordinator";
import { SyncLeaseManager } from "../../src/services/syncLease";
import { syncOutbox } from "../../src/services/syncOutbox";
import { getDomainMetadata } from "../../src/services/syncMetadata";
import { generateUuid } from "../../src/services/syncDevice";
import { getAuthGeneration } from "../../src/services/syncTab";
import type { SyncMutation, SyncTransport } from "../../src/services/syncTypes";
import { progressStorage } from "../../src/services/storage";

const VALID_DEV_UUID = "550e8400-e29b-41d4-a716-446655440000";

test("Pull State - save, load, advance and corrupt recovery", () => {
  localStorage.clear();
  const userId = "user-pull-1";
  setStorageScope({ kind: "user", userId });

  // Initial pull state
  const initial = getPullState(userId);
  assert.strictEqual(initial.version, 1);
  assert.strictEqual(initial.lastCompletedCutoff, null);

  // Advance cutoff
  const cutoff = new Date().toISOString();
  advancePullCutoff(userId, cutoff);
  const updated = getPullState(userId);
  assert.strictEqual(updated.lastCompletedCutoff, cutoff);

  // Corrupt pull state recovery (fail closed)
  const key = `novel-reader:user:${userId}:sync-pull-state:v1`;
  localStorage.setItem(key, "{ invalid json");
  assert.throws(() => getPullState(userId), /corrupt-pull-state/);
});

test("Reconciler - applies higher server revision when no pending outbox mutation", async () => {
  localStorage.clear();
  const userId = "user-pull-2";
  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);

  const serverVal = {
    bookId: "book-100",
    chapterNumber: 5,
    progressPercent: 0.8,
    paragraphIndex: 4,
    paragraphOffset: 0.2,
    paragraphFingerprint: "fingerprint-100",
    updatedAt: new Date().toISOString(),
  };

  const res = await reconcilePulledEntity(userId, "reading-progress", "book-100", 3, serverVal);
  assert.strictEqual(res.applied, true);

  const meta = getDomainMetadata(userId, "reading-progress", "book-100");
  assert.strictEqual(meta?.serverRevision, 3);
});

test("Reconciler - normalizes pulled clientMutatedAt into validator-compatible local progress", async () => {
  localStorage.clear();
  const userId = "user-pull-local-timestamp";
  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);
  const timestamp = "2026-09-04T12:00:00.000Z";

  await reconcilePulledEntity(userId, "reading-progress", "book-reading", 1, {
    bookId: "book-reading",
    chapterId: "chapter-reading-2",
    chapterNumber: 2,
    progressPercent: 0.16,
    paragraphIndex: 4,
    paragraphOffset: 0.25,
    paragraphFingerprint: "reading-fingerprint",
    clientMutatedAt: timestamp,
  });
  assert.deepStrictEqual(progressStorage.getReading("book-reading"), {
    bookId: "book-reading",
    chapterNumber: 2,
    progressPercent: 16,
    updatedAt: timestamp,
    paragraphIndex: 4,
    paragraphOffset: 0.25,
    paragraphFingerprint: "reading-fingerprint",
  });

  await reconcilePulledEntity(userId, "speech-progress", "book-speech", 1, {
    bookId: "book-speech",
    chapterId: "chapter-speech-3",
    chapterNumber: 3,
    paragraphIndex: 2,
    paragraphCount: 8,
    playbackRate: 1.25,
    autoNext: true,
    voiceLocale: "vi-VN",
    clientMutatedAt: timestamp,
  });
  assert.equal(progressStorage.getSpeech("book-speech")?.updatedAt, timestamp);
});

test("Reconciler - skips cloud apply if entity has pending outbox mutation", async () => {
  localStorage.clear();
  const userId = "user-pull-3";
  const tabId = "tab-pull-3";
  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);

  const mutation: SyncMutation = {
    formatVersion: 1,
    mutationId: generateUuid(),
    userId,
    deviceId: VALID_DEV_UUID,
    domain: "reading-progress",
    entityKey: "book-200",
    operation: "upsert",
    payload: {
      chapterId: generateUuid(),
      chapterNumber: 2,
      progressPercent: 0.5,
      paragraphIndex: 1,
      paragraphOffset: 0,
      paragraphFingerprint: "fp",
      clientMutatedAt: new Date().toISOString(),
    },
    baseServerRevision: 1,
    status: "pending",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    retryCount: 0,
    nextRetryAt: null,
  };

  await syncOutbox.enqueue(userId, tabId, mutation);

  const serverVal = {
    bookId: "book-200",
    chapterNumber: 3,
    progressPercent: 0.9,
    paragraphIndex: 5,
    paragraphOffset: 0.5,
    paragraphFingerprint: "fp-cloud",
    updatedAt: new Date().toISOString(),
  };

  const res = await reconcilePulledEntity(userId, "reading-progress", "book-200", 2, serverVal);
  assert.strictEqual(res.applied, false);
  assert.strictEqual(res.skipped, true);
  assert.strictEqual(res.reason, "has-pending-local-intent");
});

test("Reconciler - throws error on stale server revision lower than local metadata", async () => {
  localStorage.clear();
  const userId = "user-pull-4";
  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);

  // Set local metadata to revision 5
  await reconcilePulledEntity(userId, "reading-progress", "book-300", 5, {
    bookId: "book-300",
    chapterNumber: 1,
    progressPercent: 0.1,
    paragraphIndex: 0,
    paragraphOffset: 0,
    paragraphFingerprint: "fp",
    updatedAt: new Date().toISOString(),
  });

  // Reconcile with stale revision 3
  await assert.rejects(
    async () => {
      await reconcilePulledEntity(userId, "reading-progress", "book-300", 3, {
        bookId: "book-300",
        chapterNumber: 1,
        progressPercent: 0.1,
        paragraphIndex: 0,
        paragraphOffset: 0,
        paragraphFingerprint: "fp",
        updatedAt: new Date().toISOString(),
      });
    },
    /stale-server-revision/
  );
});

test("Reading History - merges server snapshot preserving pending outbox entries", async () => {
  localStorage.clear();
  const userId = "user-pull-5";
  const tabId = "tab-pull-5";
  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);

  // Set local history
  const localKey = `novel-reader:user:${userId}:reading-history:v1`;
  const initialLocal = [
    { bookId: "book-old", bookTitle: "Old Book", bookCover: "", bookAuthor: "", chapterNumber: 1, progressPercent: 0.1, visitedAt: "2026-01-01T00:00:00.000Z" },
    { bookId: "book-pending", bookTitle: "Pending Book", bookCover: "", bookAuthor: "", chapterNumber: 2, progressPercent: 0.5, visitedAt: "2026-08-30T00:00:00.000Z" },
  ];
  localStorage.setItem(localKey, JSON.stringify(initialLocal));

  // Add pending outbox mutation for book-pending
  const mutation: SyncMutation = {
    formatVersion: 1,
    mutationId: generateUuid(),
    userId,
    deviceId: VALID_DEV_UUID,
    domain: "reading-history",
    entityKey: "book-pending",
    operation: "upsert",
    payload: {
      bookTitle: "Pending Book",
      bookCover: "",
      bookAuthor: "",
      chapterId: generateUuid(),
      chapterNumber: 2,
      progressPercent: 0.5,
      visitedAt: "2026-08-30T00:00:00.000Z",
    },
    baseServerRevision: null,
    status: "pending",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    retryCount: 0,
    nextRetryAt: null,
  };
  await syncOutbox.enqueue(userId, tabId, mutation);

  // Reconcile server snapshot (which replaces non-pending book-old but keeps pending book-pending)
  const serverSnapshot = [
    { bookId: "book-server", bookTitle: "Server Book", bookCover: "", bookAuthor: "", chapterNumber: 3, progressPercent: 0.7, visitedAt: "2026-08-31T00:00:00.000Z" },
    { bookId: "book-pending", bookTitle: "Server Stale Pending Book", bookCover: "", bookAuthor: "", chapterNumber: 1, progressPercent: 0.2, visitedAt: "2026-08-01T00:00:00.000Z" },
  ];

  await reconcileReadingHistorySnapshot(userId, serverSnapshot);

  const finalRaw = localStorage.getItem(localKey);
  assert.ok(finalRaw);
  const final = JSON.parse(finalRaw);
  assert.strictEqual(final.length, 2);
  // book-server and book-pending should be present
  assert.strictEqual(final[0].bookId, "book-server");
  assert.strictEqual(final[1].bookId, "book-pending");
  assert.strictEqual(final[1].visitedAt, "2026-08-30T00:00:00.000Z"); // Preserved local pending timestamp
});

test("SyncPullCoordinator - full multi-page pull cycle and watermark advance", async () => {
  localStorage.clear();
  const userId = "user-pull-6";
  const tabId = "tab-pull-6";
  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);

  const mockCutoff = "2026-09-01T12:00:00.000Z";

  // Mock pull transport
  const mockTransport: SyncTransport = {
    supports: () => true,
    send: async () => ({ status: "applied", serverRevision: 1, current: null }),
    getSnapshotCutoff: async () => mockCutoff,
    listDomainPage: async (domain, window, cursor, limit) => {
      if (domain === "reading-progress") {
        if (!cursor) {
          return {
            items: [
              { domain: "reading-progress", entityKey: "book-1", serverRevision: 1, current: { bookId: "book-1", chapterNumber: 1, progressPercent: 0.5, paragraphIndex: 0, paragraphOffset: 0, paragraphFingerprint: "fp", updatedAt: "2026-09-01T10:00:00.000Z" }, updatedAt: "2026-09-01T10:00:00.000Z", id: "id-1" }
            ],
            nextCursor: null,
            hasMore: false,
          };
        }
      }
      return { items: [], nextCursor: null, hasMore: false };
    },
    getReadingHistorySnapshot: async () => [],
  };

  const leaseManager = new SyncLeaseManager(userId, tabId);
  await leaseManager.acquire();

  const coordinator = new SyncPullCoordinator({
    userId,
    tabId,
    transport: mockTransport,
    leaseToken: leaseManager.getCurrentToken() || "lease-123",
    authGeneration: getAuthGeneration(),
    leaseManager,
  });

  const res = await coordinator.runPullCycle(new AbortController().signal);
  assert.strictEqual(res.cutoff, mockCutoff);
  assert.strictEqual(res.appliedCount, 1);

  // Watermark advanced to cutoff
  const pullState = getPullState(userId);
  assert.strictEqual(pullState.lastCompletedCutoff, mockCutoff);
  leaseManager.release();
});

test("SyncPullCoordinator - rolls back an entire page and preserves watermark when an item fails", async () => {
  localStorage.clear();
  const userId = "user-pull-page-rollback";
  const tabId = "tab-pull-page-rollback";
  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);
  await reconcilePulledEntity(userId, "reading-progress", "book-existing", 5, {
    bookId: "book-existing", chapterNumber: 5, progressPercent: 0.5,
    paragraphIndex: 2, paragraphOffset: 0, paragraphFingerprint: "existing",
    updatedAt: "2026-09-01T09:00:00.000Z",
  });
  const localKey = `novel-reader:user:${userId}:reading-progress:v2`;
  const metadataKey = `novel-reader:user:${userId}:sync-metadata:v1`;
  const beforeLocal = localStorage.getItem(localKey);
  const beforeMetadata = localStorage.getItem(metadataKey);
  const cutoff = "2026-09-01T12:00:00.000Z";
  const transport: SyncTransport = {
    supports: () => true,
    send: async () => ({ status: "applied", serverRevision: 1, current: null }),
    getSnapshotCutoff: async () => cutoff,
    listDomainPage: async (domain) => domain === "reading-progress" ? {
      items: [
        { domain, entityKey: "book-new", serverRevision: 1, current: { bookId: "book-new", chapterNumber: 1, progressPercent: 0.1, paragraphIndex: 0, paragraphOffset: 0, paragraphFingerprint: "new", updatedAt: "2026-09-01T10:00:00.000Z" }, updatedAt: "2026-09-01T10:00:00.000Z", id: "id-new" },
        { domain, entityKey: "book-existing", serverRevision: 3, current: { bookId: "book-existing", chapterNumber: 3, progressPercent: 0.3, paragraphIndex: 1, paragraphOffset: 0, paragraphFingerprint: "stale", updatedAt: "2026-09-01T11:00:00.000Z" }, updatedAt: "2026-09-01T11:00:00.000Z", id: "id-existing" },
      ],
      nextCursor: null,
      hasMore: false,
    } : { items: [], nextCursor: null, hasMore: false },
    getReadingHistorySnapshot: async () => [],
  };
  const leaseManager = new SyncLeaseManager(userId, tabId);
  await leaseManager.acquire();
  try {
    const coordinator = new SyncPullCoordinator({
      userId, tabId, transport,
      leaseToken: leaseManager.getCurrentToken() || "missing-token",
      authGeneration: getAuthGeneration(), leaseManager,
    });
    await assert.rejects(
      coordinator.runPullCycle(new AbortController().signal),
      /stale-server-revision/
    );
  } finally {
    leaseManager.release();
  }
  assert.strictEqual(localStorage.getItem(localKey), beforeLocal);
  assert.strictEqual(localStorage.getItem(metadataKey), beforeMetadata);
  assert.strictEqual(getPullState(userId).lastCompletedCutoff, null);
});

test("SyncPullCoordinator - keyset pagination advances without gaps or duplicates", async () => {
  localStorage.clear();
  const userId = "user-pull-keyset";
  const tabId = "tab-pull-keyset";
  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);
  const cutoff = "2026-09-02T12:00:00.000Z";
  const seenCursors: Array<string | null> = [];
  const transport: SyncTransport = {
    supports: () => true,
    send: async () => ({ status: "applied", serverRevision: 1, current: null }),
    getSnapshotCutoff: async () => cutoff,
    listDomainPage: async (domain, _window, cursor) => {
      if (domain !== "reading-progress") return { items: [], nextCursor: null, hasMore: false };
      seenCursors.push(cursor ? `${cursor.updatedAt}:${cursor.id}` : null);
      if (!cursor) {
        return {
          items: [{
            domain, entityKey: "book-page-1", serverRevision: 1,
            current: { bookId: "book-page-1", chapterNumber: 1, progressPercent: 0.1, paragraphIndex: 0, paragraphOffset: 0, paragraphFingerprint: "p1", updatedAt: "2026-09-02T10:00:00.000Z" },
            updatedAt: "2026-09-02T10:00:00.000Z", id: "row-1",
          }],
          nextCursor: { updatedAt: "2026-09-02T10:00:00.000Z", id: "row-1" }, hasMore: true,
        };
      }
      return {
        items: [{
          domain, entityKey: "book-page-2", serverRevision: 1,
          current: { bookId: "book-page-2", chapterNumber: 1, progressPercent: 0.2, paragraphIndex: 1, paragraphOffset: 0, paragraphFingerprint: "p2", updatedAt: "2026-09-02T10:00:01.000Z" },
          updatedAt: "2026-09-02T10:00:01.000Z", id: "row-2",
        }],
        nextCursor: null, hasMore: false,
      };
    },
    getReadingHistorySnapshot: async () => [],
  };
  const leaseManager = new SyncLeaseManager(userId, tabId);
  await leaseManager.acquire();
  try {
    const coordinator = new SyncPullCoordinator({
      userId, tabId, transport,
      leaseToken: leaseManager.getCurrentToken() || "missing-token",
      authGeneration: getAuthGeneration(), leaseManager,
    });
    const result = await coordinator.runPullCycle(new AbortController().signal);
    assert.strictEqual(result.appliedCount, 2);
  } finally {
    leaseManager.release();
  }

  assert.deepStrictEqual(seenCursors, [null, "2026-09-02T10:00:00.000Z:row-1"]);
  const local = JSON.parse(localStorage.getItem(`novel-reader:user:${userId}:reading-progress:v2`) || "{}");
  assert.deepStrictEqual(Object.keys(local).sort(), ["book-page-1", "book-page-2"]);
  assert.strictEqual(getPullState(userId).lastCompletedCutoff, cutoff);
});
