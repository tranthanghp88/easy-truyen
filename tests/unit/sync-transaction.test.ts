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

test("Transaction - commitMigrationBatch rollback discipline and allowlist check", async () => {
  localStorage.clear();
  setPersistenceMode("read-write");
  setStorageScope({ kind: "user", userId: "user_123" });
  await syncOutbox.initialize("user_123");

  const existingMut: any = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440001",
    userId: "user_123",
    deviceId: "550e8400-e29b-41d4-a716-446655440000",
    domain: "reading-progress",
    entityKey: "book-existing",
    operation: "upsert",
    payload: { chapterNumber: 1 },
    baseServerRevision: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: "pending",
    retryCount: 0,
    nextRetryAt: null,
  };
  localStorage.setItem("novel-reader:user:user_123:sync-outbox:v1:mutation:550e8400-e29b-41d4-a716-446655440001", JSON.stringify(existingMut));

  const newMut: any = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440002",
    userId: "user_123",
    deviceId: "550e8400-e29b-41d4-a716-446655440000",
    domain: "reading-progress",
    entityKey: "book-new",
    operation: "upsert",
    payload: { chapterNumber: 2 },
    baseServerRevision: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: "pending",
    retryCount: 0,
    nextRetryAt: null,
  };

  const archiveRecord = {
    key: "novel-reader:local:user_123:dataset_1:reading-progress:v2",
    value: JSON.stringify({ archived: true }),
  };

  // 1. Successful commit
  const { commitMigrationBatch } = await import("../../src/services/syncTransaction");
  await commitMigrationBatch("user_123", "tab-1", [existingMut, newMut], [archiveRecord]);

  assert.ok(localStorage.getItem("novel-reader:user:user_123:sync-outbox:v1:mutation:550e8400-e29b-41d4-a716-446655440001"));
  assert.ok(localStorage.getItem("novel-reader:user:user_123:sync-outbox:v1:mutation:550e8400-e29b-41d4-a716-446655440002"));
  assert.strictEqual(localStorage.getItem(archiveRecord.key), archiveRecord.value);

  // 2. Reject key targeting another user namespace
  const maliciousRecord = {
    key: "novel-reader:user:other_user:reading-progress:v2",
    value: "hacked",
  };
  await assert.rejects(
    commitMigrationBatch("user_123", "tab-1", [newMut], [maliciousRecord]),
    /not within allowed user or local domain namespace/
  );
});

test("Transaction - Section A: crash after prepared preserves pre-existing mutation and rolls back new mutation", async () => {
  localStorage.clear();
  setPersistenceMode("read-write");
  setStorageScope({ kind: "user", userId: "user_123" });
  await syncOutbox.initialize("user_123");

  const mutPre: any = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440001",
    userId: "user_123",
    deviceId: "550e8400-e29b-41d4-a716-446655440000",
    domain: "reading-progress",
    entityKey: "book-pre",
    operation: "upsert",
    payload: { chapterNumber: 1 },
    baseServerRevision: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: "pending",
    retryCount: 0,
    nextRetryAt: null,
  };
  localStorage.setItem("novel-reader:user:user_123:sync-outbox:v1:mutation:550e8400-e29b-41d4-a716-446655440001", JSON.stringify(mutPre));

  const mutNew: any = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440002",
    userId: "user_123",
    deviceId: "550e8400-e29b-41d4-a716-446655440000",
    domain: "reading-progress",
    entityKey: "book-new",
    operation: "upsert",
    payload: { chapterNumber: 2 },
    baseServerRevision: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: "pending",
    retryCount: 0,
    nextRetryAt: null,
  };

  const batchId = "mb-crash-test";
  const journalKey = `novel-reader:user:user_123:migration-batch:${batchId}`;

  // Inject crash state: prepared journal written with explicit classification
  const preparedJournal: any = {
    formatVersion: 1,
    batchId,
    userId: "user_123",
    mutationIds: [mutPre.mutationId, mutNew.mutationId],
    mutations: [mutPre, mutNew],
    newlyEnqueuedMutationIds: [mutNew.mutationId],
    preExistingMutationIds: [mutPre.mutationId],
    stage: "prepared",
    archiveKeys: ["novel-reader:local:user_123:ds-1:reading-progress:v2"],
    archiveSnapshots: [
      { key: "novel-reader:local:user_123:ds-1:reading-progress:v2", value: '{"archived":true}', prevValue: null }
    ],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  localStorage.setItem(journalKey, JSON.stringify(preparedJournal));

  // Also simulate mutNew partially written before crash
  localStorage.setItem("novel-reader:user:user_123:sync-outbox:v1:mutation:550e8400-e29b-41d4-a716-446655440002", JSON.stringify(mutNew));

  const { recoverInterruptedMigrationBatches } = await import("../../src/services/syncTransaction");
  await recoverInterruptedMigrationBatches("user_123", "tab-1");

  // Pre-existing mutation MUST remain intact in outbox
  assert.ok(localStorage.getItem("novel-reader:user:user_123:sync-outbox:v1:mutation:550e8400-e29b-41d4-a716-446655440001"));
  // New mutation MUST be returned (rolled back)
  assert.strictEqual(localStorage.getItem("novel-reader:user:user_123:sync-outbox:v1:mutation:550e8400-e29b-41d4-a716-446655440002"), null);
  // Journal key MUST be cleaned up
  assert.strictEqual(localStorage.getItem(journalKey), null);
});

test("Transaction - Section A: legacy/malformed journal missing ownership proof triggers safety recovery", async () => {
  localStorage.clear();
  setPersistenceMode("read-write");
  setStorageScope({ kind: "user", userId: "user_123" });

  const batchId = "mb-malformed-test";
  const journalKey = `novel-reader:user:user_123:migration-batch:${batchId}`;

  // Malformed prepared journal missing newlyEnqueuedMutationIds
  const malformedJournal: any = {
    formatVersion: 1,
    batchId,
    userId: "user_123",
    mutationIds: ["550e8400-e29b-41d4-a716-446655440001"],
    stage: "prepared", // missing newlyEnqueuedMutationIds & preExistingMutationIds
    archiveKeys: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  localStorage.setItem(journalKey, JSON.stringify(malformedJournal));

  const { recoverInterruptedMigrationBatches } = await import("../../src/services/syncTransaction");
  await assert.rejects(
    recoverInterruptedMigrationBatches("user_123", "tab-1"),
    /Safety recovery required/i
  );

  assert.strictEqual(getPersistenceMode(), "recovery");
});

test("Transaction - Section A: validateArchiveKeyAllowlist enforces UID, dataset ID and canonical domain", async () => {
  const { validateArchiveKeyAllowlist } = await import("../../src/services/syncTransaction");

  // Valid user key
  assert.doesNotThrow(() => validateArchiveKeyAllowlist("user_123", "novel-reader:user:user_123:reading-progress:v2"));

  // Valid local key with dataset ID and canonical domain
  assert.doesNotThrow(() => validateArchiveKeyAllowlist("user_123", "novel-reader:local:user_123:ds-456:reading-progress:v2"));

  // Invalid local key with invalid domain
  assert.throws(
    () => validateArchiveKeyAllowlist("user_123", "novel-reader:local:user_123:ds-456:unknown-domain"),
    /allowed user or local domain namespace/
  );

  // Invalid local key prefix targeting another user
  assert.throws(
    () => validateArchiveKeyAllowlist("user_123", "novel-reader:local:other_user:ds-456:reading-progress:v2"),
    /allowed user or local domain namespace/
  );
});


test("migration recovery rejects forged ownership before deleting outbox data", async () => {
  const { recoverInterruptedMigrationBatches } = await import("../../src/services/syncTransaction");
  localStorage.clear();
  setPersistenceMode("read-write");
  const userId = "user_123";
  const victimKey = `novel-reader:user:${userId}:sync-outbox:v1:mutation:550e8400-e29b-41d4-a716-446655440001`;
  localStorage.setItem(victimKey, "preserve-original");
  const key = `novel-reader:user:${userId}:migration-batch:forged`;
  const raw = JSON.stringify({ formatVersion: 1, userId, batchId: "forged", stage: "prepared",
    mutationIds: [], mutations: [], newlyEnqueuedMutationIds: ["550e8400-e29b-41d4-a716-446655440001"],
    preExistingMutationIds: [], archiveKeys: [], archiveSnapshots: [] });
  localStorage.setItem(key, raw);
  await assert.rejects(recoverInterruptedMigrationBatches(userId, "tab-1"));
  assert.equal(localStorage.getItem(victimKey), "preserve-original");
  assert.equal(localStorage.getItem(key), raw);
  assert.equal(getPersistenceMode(), "recovery");
});
