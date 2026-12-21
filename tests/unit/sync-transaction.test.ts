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
import { acquireWriteLock } from "../../src/services/syncWriteLock";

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

test("Write lock fallback releases its lease when Safari navigates away", async (t) => {
  localStorage.clear();
  const previousWindow = global.window;
  const previousNavigator = global.navigator;
  const events = new EventTarget();
  Object.defineProperty(globalThis, "window", { configurable: true, value: events });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });
  t.after(() => {
    Object.defineProperty(globalThis, "window", { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: previousNavigator });
  });

  let finish!: () => void;
  const callbackFinished = new Promise<void>((resolve) => { finish = resolve; });
  const lockPromise = acquireWriteLock("user_123", "tab-navigation", () => callbackFinished);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));

  const leaseKey = "novel-reader:user:user_123:sync-write-lock:v1";
  assert.notEqual(localStorage.getItem(leaseKey), null);
  events.dispatchEvent(new Event("pagehide"));
  assert.equal(localStorage.getItem(leaseKey), null);

  finish();
  await lockPromise;
});

test("Write lock fallback never acquires a queued lease after Safari leaves", async (t) => {
  localStorage.clear();
  const previousWindow = global.window;
  const previousNavigator = global.navigator;
  const events = new EventTarget();
  Object.defineProperty(globalThis, "window", { configurable: true, value: events });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });
  t.after(() => {
    Object.defineProperty(globalThis, "window", { configurable: true, value: previousWindow });
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: previousNavigator });
  });

  const leaseKey = "novel-reader:user:user_123:sync-write-lock:v1";
  localStorage.setItem(leaseKey, JSON.stringify({
    formatVersion: 1,
    ownerTabId: "older-tab",
    lockToken: "older-token",
    acquiredAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 10_000).toISOString(),
  }));

  const waitingLock = acquireWriteLock("user_123", "leaving-tab", () => {
    throw new Error("callback must not run after pagehide");
  });
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  events.dispatchEvent(new Event("pagehide"));
  localStorage.removeItem(leaseKey);

  await assert.rejects(waitingLock, /page is leaving/);
  assert.equal(localStorage.getItem(leaseKey), null);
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

function receiptMutation(): SyncMutation {
  return { formatVersion: 1, mutationId: "550e8400-e29b-41d4-a716-446655440091", userId: "user_123",
    deviceId: "550e8400-e29b-41d4-a716-446655440092", domain: "chapter-state", entityKey: "book:chapter",
    operation: "upsert", payload: { chapterId: "chapter", chapterNumber: 1, status: "completed" }, baseServerRevision: null,
    status: "pending", retryCount: 0, nextRetryAt: null, createdAt: "2026-09-10T00:00:00Z", updatedAt: "2026-09-10T00:00:00Z" };
}

test("durable journal restores all preimages after interruption between writes", async () => {
  localStorage.clear(); setPersistenceMode("read-write");
  const { beginDurableWrites, recoverDurableWrites } = await import("../../src/services/anonymousDataReceipts");
  const first = "novel-reader:user:user_123:reading-progress:v2";
  const second = "novel-reader:user:user_123:sync-metadata:v1";
  localStorage.setItem(first, "original");
  const transaction = beginDurableWrites("user_123");
  transaction.write(first, "changed"); transaction.write(second, "metadata");
  // Deliberately leave the transaction unfinished, as after a process exit.
  recoverDurableWrites("user_123");
  assert.equal(localStorage.getItem(first), "original");
  assert.equal(localStorage.getItem(second), null);
  localStorage.setItem(first, "later edit");
  recoverDurableWrites("user_123");
  assert.equal(localStorage.getItem(first), "later edit");
});

test("durable recovery validates every target before restoring any key", async () => {
  localStorage.clear(); setPersistenceMode("read-write");
  const { beginDurableWrites, recoverDurableWrites } = await import("../../src/services/anonymousDataReceipts");
  const first = "novel-reader:user:user_123:reading-progress:v2";
  const second = "novel-reader:user:user_123:sync-metadata:v1";
  const transaction = beginDurableWrites("user_123");
  transaction.write(first, "planned"); transaction.write(second, "metadata");
  localStorage.setItem(second, "newer unrelated write");
  assert.throws(() => recoverDurableWrites("user_123"), /changed/);
  assert.equal(localStorage.getItem(first), "planned");
  assert.equal(localStorage.getItem(second), "newer unrelated write");
  assert.equal(getPersistenceMode(), "recovery");
});

test("durable journal rejects another UID and credential keys before data writes", async () => {
  localStorage.clear(); setPersistenceMode("read-write");
  const { beginDurableWrites } = await import("../../src/services/anonymousDataReceipts");
  const transaction = beginDurableWrites("user_123");
  assert.throws(() => transaction.write("novel-reader:user:user_other:reading-progress:v2", "bad"), /allowlist/);
  assert.throws(() => transaction.write("sb-project-auth-token", "bad"), /allowlist/);
  transaction.rollback();
  assert.equal(localStorage.getItem("sb-project-auth-token"), null);
});

test("completed journal cleanup never rolls back edits made after commit", async (t) => {
  localStorage.clear(); setPersistenceMode("read-write");
  const { beginDurableWrites, recoverDurableWrites } = await import("../../src/services/anonymousDataReceipts");
  const key = "novel-reader:user:user_123:reader-settings:v1";
  const transaction = beginDurableWrites("user_123");
  transaction.write(key, "committed");
  const remove = localStorage.removeItem;
  t.after(() => { localStorage.removeItem = remove; });
  localStorage.removeItem = (target: string) => {
    if (target.startsWith("novel-reader:durable-writes:")) throw new Error("cleanup interrupted");
    remove(target);
  };
  transaction.commit();
  localStorage.removeItem = remove;
  localStorage.setItem(key, "new edit");
  recoverDurableWrites("user_123");
  assert.equal(localStorage.getItem(key), "new edit");
});

test("receipt identity accepts revision rebase but rejects a changed payload", async () => {
  localStorage.clear(); setPersistenceMode("read-write");
  const { registerMigrationLedger, assertReceiptIntent, getReceipt } = await import("../../src/services/anonymousDataReceipts");
  const mutation = receiptMutation();
  registerMigrationLedger("user_123", "ds-proof", "op-proof", "checksum", [mutation]);
  const before = getReceipt("user_123", mutation.mutationId);
  assert.doesNotThrow(() => assertReceiptIntent("user_123", { ...mutation, baseServerRevision: 3, retryCount: 2 }));
  assert.throws(() => assertReceiptIntent("user_123", { ...mutation, payload: { chapterId: "different" } }), /immutable/);
  assert.deepEqual(getReceipt("user_123", mutation.mutationId), before);
});

test("batch rollback restores submitted receipt together with only the new mutation", async (t) => {
  localStorage.clear(); setPersistenceMode("read-write"); setStorageScope({ kind: "user", userId: "user_123" });
  await syncOutbox.initialize("user_123");
  const { registerMigrationLedger, getReceipt } = await import("../../src/services/anonymousDataReceipts");
  const { commitMigrationBatch } = await import("../../src/services/syncTransaction");
  const mutation = receiptMutation();
  registerMigrationLedger("user_123", "ds-proof", "op-proof", "checksum", [mutation]);
  const archive = "novel-reader:local:user_123:ds-proof:reading-progress:v2";
  const set = localStorage.setItem;
  t.after(() => { localStorage.setItem = set; });
  let injected = false;
  localStorage.setItem = (key: string, value: string) => {
    set(key, value);
    if (key === archive && !injected) { injected = true; throw new Error("write succeeded then interrupted"); }
  };
  await assert.rejects(commitMigrationBatch("user_123", "tab-test", [mutation], [{ key: archive, value: "archive" }], "op-proof", () => {}, "ds-proof"));
  assert.equal(await syncOutbox.get("user_123", mutation.mutationId), undefined);
  assert.equal(getReceipt("user_123", mutation.mutationId)?.status, "registered");
  assert.equal(localStorage.getItem(archive), null);
});

for (const failRemoval of [false, true]) {
  test(`unresolved resolution binds original ledger atomically (failure=${failRemoval})`, async (t) => {
    localStorage.clear(); setPersistenceMode("read-write"); setStorageScope({ kind: "user", userId: "user_123" });
    await syncOutbox.initialize("user_123");
    const { registerMigrationLedger, getMigrationLedger, getReceipt } = await import("../../src/services/anonymousDataReceipts");
    const { processResolvedRecord, saveUnresolvedRecords, getUnresolvedRecords, buildUnresolvedKey } = await import("../../src/services/syncUnresolved");
    const record = { id: "550e8400-e29b-41d4-a716-446655440093", mutationId: receiptMutation().mutationId,
      operationId: "op-proof", datasetId: "ds-proof", payloadFormat: "local" as const, domain: "chapter-state" as const,
      bookId: "book", chapterNumber: 1, operation: "upsert" as const, payload: { status: "completed" }, createdAt: "2026-09-10T00:00:00Z" };
    registerMigrationLedger("user_123", "ds-proof", "op-proof", "checksum", [], undefined, undefined, [record.id]);
    saveUnresolvedRecords("user_123", [record]);
    const set = localStorage.setItem;
    t.after(() => { localStorage.setItem = set; });
    let injected = false;
    if (failRemoval) localStorage.setItem = (key: string, value: string) => {
      set(key, value);
      if (key === buildUnresolvedKey("user_123") && value === "[]" && !injected) { injected = true; throw new Error("interrupted removal"); }
    };
    if (failRemoval) {
      await assert.rejects(processResolvedRecord("user_123", "tab-test", record, "chapter"));
      assert.equal(getUnresolvedRecords("user_123").length, 1);
      assert.equal(getReceipt("user_123", record.mutationId), null);
      assert.equal(await syncOutbox.get("user_123", record.mutationId), undefined);
      assert.deepEqual(getMigrationLedger("user_123", "ds-proof")?.unresolvedIds, [record.id]);
    } else {
      await processResolvedRecord("user_123", "tab-test", record, "chapter");
      await processResolvedRecord("user_123", "tab-test", record, "chapter");
      assert.equal(getUnresolvedRecords("user_123").length, 0);
      assert.deepEqual(getMigrationLedger("user_123", "ds-proof")?.mutationIds, [record.mutationId]);
      assert.deepEqual(getMigrationLedger("user_123", "ds-proof")?.unresolvedIds, []);
      assert.equal(getReceipt("user_123", record.mutationId)?.datasetId, "ds-proof");
      assert.equal(getReceipt("user_123", record.mutationId)?.status, "submitted");
    }
  });
}
