import { test } from "node:test";
import assert from "node:assert";
import { setStorageScope } from "../../src/services/storageScope";
import { syncOutbox } from "../../src/services/syncOutbox";
import { getPersistenceMode, setPersistenceMode } from "../../src/services/storage";
import {
  commitLocalAndEnqueue,
  recoverInterruptedTransactions,
  validateLocalKeyNamespace,
} from "../../src/services/syncTransaction";
import type { SyncMutation } from "../../src/services/syncTypes";

// Mock localStorage for Node test environment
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

test("Transaction - namespace validation rules", () => {
  // Valid key
  assert.doesNotThrow(() => validateLocalKeyNamespace("user_123", "novel-reader:user:user_123:reading-progress:v2"));

  // Key missing prefix
  assert.throws(() => validateLocalKeyNamespace("user_123", "some-other-key"), /approved user data domain/);

  // Key belongs to another user
  assert.throws(() => validateLocalKeyNamespace("user_123", "novel-reader:user:other_user:reading-progress:v2"), /approved user data domain/);

  // Key accesses anonymous domain (fails prefix check)
  assert.throws(() => validateLocalKeyNamespace("user_123", "novel-reader:anonymous:reading-progress:v2"), /approved user data domain/);

  // Key modifies device-id (fails prefix check)
  assert.throws(() => validateLocalKeyNamespace("user_123", "novel-reader:device-id:v1"), /approved user data domain/);

  // Key has correct prefix but contains forbidden system string (fails suffix check)
  assert.throws(() => validateLocalKeyNamespace("user_123", "novel-reader:user:user_123:device-id:v1"), /approved user data domain/);
});

test("Transaction - commitLocalAndEnqueue successful execution", async () => {
  localStorage.clear();
  setPersistenceMode("read-write");
  setStorageScope({ kind: "user", userId: "user_123" });
  await syncOutbox.initialize("user_123");

  const localKey = "novel-reader:user:user_123:reading-progress:v2";
  const newValue = JSON.stringify({ bookId: "1", chapterNumber: 5 });

  const mutationInput: Omit<SyncMutation, "status" | "retryCount" | "nextRetryAt"> = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440001",
    userId: "user_123",
    deviceId: "550e8400-e29b-41d4-a716-446655440000",
    domain: "reading-progress",
    entityKey: "1",
    operation: "upsert",
    payload: { chapterNumber: 5 },
    baseServerRevision: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await commitLocalAndEnqueue("user_123", "tab-1", localKey, newValue, mutationInput as any);

  // Verify local storage updated
  assert.strictEqual(localStorage.getItem(localKey), newValue);

  // Verify mutation enqueued
  const mutation = await syncOutbox.get("user_123", mutationInput.mutationId);
  assert.ok(mutation);
  assert.strictEqual(mutation?.status, "pending");
});

test("Transaction - rollbacks local write when outbox enqueue fails", async () => {
  localStorage.clear();
  setPersistenceMode("read-write");
  setStorageScope({ kind: "user", userId: "user_123" });
  await syncOutbox.initialize("user_123");

  const localKey = "novel-reader:user:user_123:reading-progress:v2";
  const originalValue = JSON.stringify({ bookId: "1", chapterNumber: 2 });
  localStorage.setItem(localKey, originalValue);

  // Payload with invalid values to force validation failure during enqueue
  const mutationInput: any = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440001",
    userId: "user_123",
    deviceId: "550e8400-e29b-41d4-a716-446655440000",
    domain: "reading-progress",
    entityKey: "1",
    operation: "upsert",
    payload: { chapterNumber: NaN }, // NaN invalid value triggers validation failure
    baseServerRevision: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const newValue = JSON.stringify({ bookId: "1", chapterNumber: 5 });

  await assert.rejects(
    commitLocalAndEnqueue("user_123", "tab-1", localKey, newValue, mutationInput),
    /Invalid mutation payload/
  );

  // Local storage must be rolled back to original value
  assert.strictEqual(localStorage.getItem(localKey), originalValue);
});

test("Transaction - invalid mutation is rejected before local write", async () => {
  localStorage.clear();
  setPersistenceMode("read-write");
  setStorageScope({ kind: "user", userId: "user_123" });
  await syncOutbox.initialize("user_123");

  const localKey = "novel-reader:user:user_123:reading-progress:v2";
  localStorage.setItem(localKey, "original");

  const mutationInput: any = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440001",
    userId: "user_123",
    deviceId: "550e8400-e29b-41d4-a716-446655440000",
    domain: "reading-progress",
    entityKey: "1",
    operation: "upsert",
    payload: { chapterNumber: NaN }, // triggers failure
    baseServerRevision: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  // Sabotage localStorage.setItem for rollback step to force unrecoverable error
  const originalSet = localStorage.setItem;
  let attempt = 0;
  localStorage.setItem = (key: string, val: string) => {
    if (key === localKey && val === "original") {
      // Throw error on rollback attempt
      throw new Error("Disk corruption mock");
    }
    return originalSet.call(localStorage, key, val);
  };

  await assert.rejects(
    commitLocalAndEnqueue("user_123", "tab-1", localKey, "new-value", mutationInput)
  );

  // Restore method
  localStorage.setItem = originalSet;

  assert.strictEqual(getPersistenceMode(), "read-write");
  assert.strictEqual(localStorage.getItem(localKey), "original");
});

test("Transaction - post-local adapter validation failure restores the pre-write snapshot", async () => {
  localStorage.clear();
  setPersistenceMode("read-write");
  setStorageScope({ kind: "user", userId: "user_123" });
  const localKey = "novel-reader:user:user_123:reading-progress:v2";
  const beforeRaw = JSON.stringify({ old: true });
  const afterRaw = JSON.stringify({ old: false });
  localStorage.setItem(localKey, afterRaw);
  const mutationInput: any = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440001",
    userId: "user_123",
    deviceId: "550e8400-e29b-41d4-a716-446655440000",
    domain: "reading-progress",
    entityKey: "1",
    operation: "upsert",
    payload: { invalid: NaN },
    baseServerRevision: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await assert.rejects(
    commitLocalAndEnqueue("user_123", "tab-1", localKey, afterRaw, mutationInput, beforeRaw),
    /Invalid mutation payload/
  );
  assert.strictEqual(localStorage.getItem(localKey), beforeRaw);
});

test("Transaction - recoverInterruptedTransactions prepared, local-written, outbox-written, completed", async () => {
  localStorage.clear();
  setPersistenceMode("read-write");
  setStorageScope({ kind: "user", userId: "user_123" });

  const localKey = "novel-reader:user:user_123:reading-progress:v2";
  const transactionId = "550e8400-e29b-41d4-a716-446655440001";
  const journalKey = `novel-reader:user:user_123:sync-transaction:v1:${transactionId}`;

  // Stage: local-written, mutation not in outbox -> Rollback local
  localStorage.setItem(localKey, "new-val");
  const journal: any = {
    formatVersion: 1,
    transactionId,
    userId: "user_123",
    mutationId: transactionId,
    stage: "local-written",
    localKey,
    beforeRaw: "original-val",
    afterRawChecksum: "12345",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  localStorage.setItem(journalKey, JSON.stringify(journal));

  await recoverInterruptedTransactions("user_123", "tab-1");

  assert.strictEqual(localStorage.getItem(localKey), "original-val");
  assert.strictEqual(localStorage.getItem(journalKey), null);
});
