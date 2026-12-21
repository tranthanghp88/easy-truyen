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
import { saveConflict, getConflict, listConflicts } from "../../src/services/syncConflictStore";
import { resolveKeepCloud, resolveUseDevice } from "../../src/services/syncConflictResolver";
import { syncOutbox } from "../../src/services/syncOutbox";
import { getDomainMetadata } from "../../src/services/syncMetadata";
import { generateUuid } from "../../src/services/syncDevice";
import type { SyncMutation } from "../../src/services/syncTypes";

const VALID_DEV_UUID = "550e8400-e29b-41d4-a716-446655440000";

test("Conflict Resolver - Keep Cloud applies a stored push snapshot and clears outbox/conflict", async () => {
  localStorage.clear();
  const userId = "user-conflict-1";
  const tabId = "tab-conflict-1";
  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);

  const mutationId = generateUuid();
  const blockedMutation: SyncMutation = {
    formatVersion: 1,
    mutationId,
    userId,
    deviceId: VALID_DEV_UUID,
    domain: "reading-progress",
    entityKey: "book-keep",
    operation: "upsert",
    payload: {
      chapterId: generateUuid(),
      chapterNumber: 2,
      progressPercent: 0.5,
      paragraphIndex: 2,
      paragraphOffset: 0,
      paragraphFingerprint: "fp-local",
      clientMutatedAt: new Date().toISOString(),
    },
    baseServerRevision: 1,
    status: "blocked",
    blockedReason: "conflict",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    retryCount: 0,
    nextRetryAt: null,
  };

  const key = `novel-reader:user:${userId}:sync-outbox:v1:mutation:${mutationId}`;
  localStorage.setItem(key, JSON.stringify(blockedMutation));

  const cloudVal = {
    bookId: "book-keep",
    chapterNumber: 186,
    progressPercent: 0.013,
    paragraphIndex: 2,
    paragraphOffset: 0.5,
    paragraphFingerprint: "fp-cloud",
    updatedAt: new Date().toISOString(),
  };

  const snapshot = {
    domain: "reading-progress" as const,
    entityKey: "book-keep",
    mutationId,
    localValue: blockedMutation.payload,
    cloudValue: cloudVal,
    serverRevision: 4,
    blockedAt: new Date().toISOString(),
  };
  const target = { domain: snapshot.domain, entityKey: snapshot.entityKey, mutationId, serverRevision: 4 };
  await saveConflict(userId, { ...snapshot, cloudValue: { ...cloudVal, bookId: "another-book" } });
  await assert.rejects(resolveKeepCloud(userId, tabId, target), /cloud-value-invalid/);
  assert.strictEqual(localStorage.getItem(key), JSON.stringify(blockedMutation));
  assert.strictEqual(listConflicts(userId).length, 1);

  await saveConflict(userId, snapshot);
  const conflictsBefore = listConflicts(userId);
  assert.strictEqual(conflictsBefore.length, 1);

  const res = await resolveKeepCloud(userId, tabId, target);
  assert.strictEqual(res.resolved, true);
  assert.strictEqual(res.action, "keep-cloud");

  // Conflict store cleared
  const conflictsAfter = listConflicts(userId);
  assert.strictEqual(conflictsAfter.length, 0);

  // Outbox mutation removed
  assert.strictEqual(localStorage.getItem(key), null);

  // Server metadata updated
  const meta = getDomainMetadata(userId, "reading-progress", "book-keep");
  assert.strictEqual(meta?.serverRevision, 4);

  // Local storage progress updated
  const localProgressKey = `novel-reader:user:${userId}:reading-progress:v2`;
  const rawProgress = localStorage.getItem(localProgressKey);
  assert.ok(rawProgress);
  const parsedProgress = JSON.parse(rawProgress);
  assert.deepStrictEqual(parsedProgress["book-keep"], { ...cloudVal, progressPercent: cloudVal.progressPercent * 100 });
});

test("Conflict Resolver - resolveUseDevice rebases mutation and clears conflict record", async () => {
  localStorage.clear();
  const userId = "user-conflict-2";
  const tabId = "tab-conflict-2";
  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);

  const oldMutationId = generateUuid();
  const blockedMutation: SyncMutation = {
    formatVersion: 1,
    mutationId: oldMutationId,
    userId,
    deviceId: VALID_DEV_UUID,
    domain: "reading-progress",
    entityKey: "book-device",
    operation: "upsert",
    payload: {
      chapterId: generateUuid(),
      chapterNumber: 2,
      progressPercent: 0.5,
      paragraphIndex: 2,
      paragraphOffset: 0,
      paragraphFingerprint: "fp-local",
      clientMutatedAt: new Date().toISOString(),
    },
    baseServerRevision: 1,
    status: "blocked",
    blockedReason: "conflict",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    retryCount: 0,
    nextRetryAt: null,
  };

  const oldKey = `novel-reader:user:${userId}:sync-outbox:v1:mutation:${oldMutationId}`;
  localStorage.setItem(oldKey, JSON.stringify(blockedMutation));

  await saveConflict(userId, {
    domain: "reading-progress",
    entityKey: "book-device",
    mutationId: oldMutationId,
    localValue: blockedMutation.payload,
    cloudValue: { bookId: "book-device", chapterNumber: 3 },
    serverRevision: 7,
    blockedAt: new Date().toISOString(),
  });

  const res = await resolveUseDevice(userId, tabId, {
    domain: "reading-progress",
    entityKey: "book-device",
    mutationId: oldMutationId,
    serverRevision: 7,
  });
  assert.strictEqual(res.resolved, true);
  assert.strictEqual(res.action, "use-device");
  assert.ok(res.newMutationId);
  assert.notStrictEqual(res.newMutationId, oldMutationId);

  // Old mutation removed
  assert.strictEqual(localStorage.getItem(oldKey), null);

  // New rebased mutation enqueued in pending state with baseServerRevision = 7
  const newKey = `novel-reader:user:${userId}:sync-outbox:v1:mutation:${res.newMutationId}`;
  const newRaw = localStorage.getItem(newKey);
  assert.ok(newRaw);
  const newMutation = JSON.parse(newRaw);
  assert.strictEqual(newMutation.status, "pending");
  assert.strictEqual(newMutation.baseServerRevision, 7);

  // Conflict store cleared
  assert.strictEqual(getConflict(userId, "reading-progress", "book-device"), null);
});

test("Conflict Resolver - Keep Cloud restores local, metadata, outbox and conflict when delete fails", async () => {
  localStorage.clear();
  const userId = "user-conflict-rollback-cloud";
  const tabId = "tab-conflict-rollback-cloud";
  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);
  const mutationId = generateUuid();
  const chapterId = generateUuid();
  const mutation: SyncMutation = {
    formatVersion: 1, mutationId, userId, deviceId: VALID_DEV_UUID,
    domain: "reading-progress", entityKey: "book-rollback", operation: "upsert",
    payload: { chapterId, chapterNumber: 2, progressPercent: 0.2, paragraphIndex: 1, paragraphOffset: 0, paragraphFingerprint: "local", clientMutatedAt: new Date().toISOString() },
    baseServerRevision: 1, status: "blocked", blockedReason: "conflict",
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), retryCount: 0, nextRetryAt: null,
  };
  const mutationKey = `novel-reader:user:${userId}:sync-outbox:v1:mutation:${mutationId}`;
  const localKey = `novel-reader:user:${userId}:reading-progress:v2`;
  const metadataKey = `novel-reader:user:${userId}:sync-metadata:v1`;
  localStorage.setItem(mutationKey, JSON.stringify(mutation));
  localStorage.setItem(localKey, JSON.stringify({ "book-rollback": { chapterNumber: 2, progressPercent: 20 } }));
  await saveConflict(userId, {
    domain: "reading-progress", entityKey: "book-rollback", mutationId,
    localValue: mutation.payload,
    cloudValue: { bookId: "book-rollback", chapterId: generateUuid(), chapterNumber: 8, progressPercent: 0.8, paragraphIndex: 3, paragraphOffset: 0, paragraphFingerprint: "cloud", clientMutatedAt: new Date().toISOString() },
    serverRevision: 5, blockedAt: new Date().toISOString(),
  });
  const before = {
    local: localStorage.getItem(localKey), metadata: localStorage.getItem(metadataKey),
    mutation: localStorage.getItem(mutationKey), conflicts: JSON.stringify(listConflicts(userId)),
  };
  const originalRemoveItem = localStorage.removeItem.bind(localStorage);
  let blockedDelete = false;
  localStorage.removeItem = ((key: string) => {
    if (key === mutationKey && !blockedDelete) { blockedDelete = true; return; }
    originalRemoveItem(key);
  }) as typeof localStorage.removeItem;
  try {
    await assert.rejects(resolveKeepCloud(userId, tabId, {
      domain: "reading-progress", entityKey: "book-rollback", mutationId, serverRevision: 5,
    }), /Outbox delete verification failed/);
  } finally {
    localStorage.removeItem = originalRemoveItem;
  }
  assert.strictEqual(localStorage.getItem(localKey), before.local);
  assert.strictEqual(localStorage.getItem(metadataKey), before.metadata);
  assert.strictEqual(localStorage.getItem(mutationKey), before.mutation);
  assert.strictEqual(JSON.stringify(listConflicts(userId)), before.conflicts);
});

test("Conflict Resolver - Use Device restores old mutation and conflict when compare-delete fails", async () => {
  localStorage.clear();
  const userId = "user-conflict-rollback-device";
  const tabId = "tab-conflict-rollback-device";
  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);
  const mutationId = generateUuid();
  const mutation: SyncMutation = {
    formatVersion: 1, mutationId, userId, deviceId: VALID_DEV_UUID,
    domain: "reading-progress", entityKey: "book-device-rollback", operation: "upsert",
    payload: { chapterId: generateUuid(), chapterNumber: 2, progressPercent: 0.2, paragraphIndex: 1, paragraphOffset: 0, paragraphFingerprint: "local", clientMutatedAt: new Date().toISOString() },
    baseServerRevision: 1, status: "blocked", blockedReason: "conflict",
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), retryCount: 0, nextRetryAt: null,
  };
  const mutationKey = `novel-reader:user:${userId}:sync-outbox:v1:mutation:${mutationId}`;
  localStorage.setItem(mutationKey, JSON.stringify(mutation));
  await saveConflict(userId, {
    domain: "reading-progress", entityKey: "book-device-rollback", mutationId,
    localValue: mutation.payload, cloudValue: mutation.payload, serverRevision: 9, blockedAt: new Date().toISOString(),
  });
  const conflictBefore = JSON.stringify(listConflicts(userId));
  const originalRemoveItem = localStorage.removeItem.bind(localStorage);
  let blockedDelete = false;
  localStorage.removeItem = ((key: string) => {
    if (key === mutationKey && !blockedDelete) { blockedDelete = true; return; }
    originalRemoveItem(key);
  }) as typeof localStorage.removeItem;
  try {
    await assert.rejects(resolveUseDevice(userId, tabId, {
      domain: "reading-progress", entityKey: "book-device-rollback", mutationId, serverRevision: 9,
    }), /Outbox delete verification failed/);
  } finally {
    localStorage.removeItem = originalRemoveItem;
  }
  assert.strictEqual(localStorage.getItem(mutationKey), JSON.stringify(mutation));
  assert.strictEqual(JSON.stringify(listConflicts(userId)), conflictBefore);
  const mutations = await syncOutbox.listReady(userId, new Date());
  assert.strictEqual(mutations.length, 0);
});

test("Conflict store - Later survives reload and one entity does not replace another", async () => {
  localStorage.clear();
  const userId = "user-conflict-later";
  setStorageScope({ kind: "user", userId });
  const firstMutationId = generateUuid();
  const secondMutationId = generateUuid();
  const blockedAt = new Date().toISOString();

  await saveConflict(userId, {
    domain: "reading-progress", entityKey: "book-first", mutationId: firstMutationId,
    localValue: { chapterNumber: 1 }, cloudValue: { chapterNumber: 2 },
    serverRevision: 2, blockedAt,
  });
  await saveConflict(userId, {
    domain: "user-setting", entityKey: "theme", mutationId: secondMutationId,
    localValue: { settingKey: "theme", settingValue: "dark" },
    cloudValue: { settingKey: "theme", settingValue: "light" },
    serverRevision: 4, blockedAt: new Date(Date.parse(blockedAt) + 1).toISOString(),
  });

  const rehydrated = listConflicts(userId);
  assert.strictEqual(rehydrated.length, 2);
  assert.deepStrictEqual(
    rehydrated.map((item) => `${item.domain}:${item.entityKey}`),
    ["reading-progress:book-first", "user-setting:theme"]
  );
});

test("Conflict Resolver - rejects a stale dialog action and preserves the newer conflict", async () => {
  localStorage.clear();
  const userId = "user-conflict-stale-dialog";
  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);
  const oldMutationId = generateUuid();
  const newMutationId = generateUuid();

  await saveConflict(userId, {
    domain: "reading-progress", entityKey: "book-stale-dialog", mutationId: newMutationId,
    localValue: { chapterNumber: 3 }, cloudValue: { chapterNumber: 4 },
    serverRevision: 8, blockedAt: new Date().toISOString(),
  });

  await assert.rejects(
    resolveKeepCloud(userId, "tab-conflict-stale-dialog", {
      domain: "reading-progress", entityKey: "book-stale-dialog",
      mutationId: oldMutationId, serverRevision: 7,
    }),
    /conflict-identity-mismatch/
  );
  assert.strictEqual(
    getConflict(userId, "reading-progress", "book-stale-dialog")?.mutationId,
    newMutationId
  );
});
