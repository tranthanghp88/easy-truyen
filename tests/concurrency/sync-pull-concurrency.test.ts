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
import { syncOutbox, getAllMutationsForUser } from "../../src/services/syncOutbox";
import { SyncPullCoordinator } from "../../src/services/syncPullCoordinator";
import { reconcilePulledEntity } from "../../src/services/syncReconciler";
import { generateUuid } from "../../src/services/syncDevice";
import { getAuthGeneration } from "../../src/services/syncTab";
import type { SyncMutation, SyncTransport } from "../../src/services/syncTypes";

const VALID_DEV_UUID = "550e8400-e29b-41d4-a716-446655440000";

test("Pull Concurrency - outbox fencing prevents pull from overwriting concurrent pending mutation", async () => {
  localStorage.clear();
  const userId = "user-conc-pull-1";
  const tabId1 = "tab-pull-1";
  const tabId2 = "tab-user-intent-2";

  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);

  // Tab 2 creates a new user progress mutation concurrently while Tab 1 is performing a pull cycle
  const mutation: SyncMutation = {
    formatVersion: 1,
    mutationId: generateUuid(),
    userId,
    deviceId: VALID_DEV_UUID,
    domain: "reading-progress",
    entityKey: "book-concurrent",
    operation: "upsert",
    payload: {
      chapterId: generateUuid(),
      chapterNumber: 10,
      progressPercent: 0.99,
      paragraphIndex: 20,
      paragraphOffset: 0.1,
      paragraphFingerprint: "fp-concurrent-tab2",
      clientMutatedAt: new Date().toISOString(),
    },
    baseServerRevision: 2,
    status: "pending",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    retryCount: 0,
    nextRetryAt: null,
  };

  await syncOutbox.enqueue(userId, tabId2, mutation);

  // Tab 1 attempts to reconcile pulled cloud entity with serverRevision 3 (which is older than Tab 2's local intent)
  const cloudVal = {
    bookId: "book-concurrent",
    chapterNumber: 5,
    progressPercent: 0.5,
    paragraphIndex: 10,
    paragraphOffset: 0,
    paragraphFingerprint: "fp-cloud-stale",
    updatedAt: "2026-08-01T00:00:00.000Z",
  };

  const res = await reconcilePulledEntity(userId, "reading-progress", "book-concurrent", 3, cloudVal);

  // Fencing check: reconcilePulledEntity must skip local apply because Tab 2 has pending outbox intent
  assert.strictEqual(res.applied, false);
  assert.strictEqual(res.skipped, true);
  assert.strictEqual(res.reason, "has-pending-local-intent");
});

test("Pull Concurrency - concurrent pull cycle and push cycle on separate domains", async () => {
  localStorage.clear();
  const userId = "user-conc-pull-2";
  const tabId = "tab-conc-pull-2";

  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);

  // Enqueue a speech mutation
  const speechMutation: SyncMutation = {
    formatVersion: 1,
    mutationId: generateUuid(),
    userId,
    deviceId: VALID_DEV_UUID,
    domain: "speech-progress",
    entityKey: "book-speech",
    operation: "upsert",
    payload: {
      chapterId: generateUuid(),
      chapterNumber: 1,
      paragraphIndex: 0,
      paragraphCount: 10,
      playbackRate: 1.0,
      autoNext: true,
      voiceLocale: "vi-VN",
      clientMutatedAt: new Date().toISOString(),
    },
    baseServerRevision: null,
    status: "pending",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    retryCount: 0,
    nextRetryAt: null,
  };
  await syncOutbox.enqueue(userId, tabId, speechMutation);

  // Mock transport
  const mockTransport: SyncTransport = {
    supports: () => true,
    send: async () => ({ status: "applied", serverRevision: 1, current: null }),
    getSnapshotCutoff: async () => "2026-09-01T15:00:00.000Z",
    listDomainPage: async (domain) => {
      if (domain === "reading-progress") {
        return {
          items: [
            { domain: "reading-progress", entityKey: "book-reading", serverRevision: 5, current: { bookId: "book-reading", chapterNumber: 4, progressPercent: 0.4, paragraphIndex: 2, paragraphOffset: 0, paragraphFingerprint: "fp", updatedAt: "2026-09-01T14:00:00.000Z" }, updatedAt: "2026-09-01T14:00:00.000Z", id: "id-reading" }
          ],
          nextCursor: null,
          hasMore: false,
        };
      }
      return { items: [], nextCursor: null, hasMore: false };
    },
    getReadingHistorySnapshot: async () => [],
  };

  const coordinator = new SyncPullCoordinator({
    userId,
    tabId,
    transport: mockTransport,
    leaseToken: "lease-conc",
    authGeneration: getAuthGeneration(),
  });

  // Execute pull cycle while speech mutation is in outbox
  const res = await coordinator.runPullCycle(new AbortController().signal);
  assert.strictEqual(res.appliedCount, 1);

  // Speech mutation remains safely in outbox for push pass
  const outboxMutations = getAllMutationsForUser(userId);
  assert.strictEqual(outboxMutations.length, 1);
  assert.strictEqual(outboxMutations[0].domain, "speech-progress");
});
