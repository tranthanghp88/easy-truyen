import { test } from "node:test";
import assert from "node:assert";
import { isValidUuid, validateMutation } from "../../src/services/syncValidators";
import { syncOutbox } from "../../src/services/syncOutbox";
import { setStorageScope } from "../../src/services/storageScope";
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

test("Validator - validates UUID format correctly", () => {
  assert.strictEqual(isValidUuid("550e8400-e29b-41d4-a716-446655440000"), true);
  assert.strictEqual(isValidUuid("invalid-uuid"), false);
});

test("Validator - checks schema properties and rejects invalid ones", () => {
  const mutation: SyncMutation = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440000",
    userId: "user_123",
    deviceId: "550e8400-e29b-41d4-a716-446655440001",
    domain: "bookmarks",
    entityKey: "book-1",
    operation: "upsert",
    payload: { note: "test note" },
    baseServerRevision: 5,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    retryCount: 0,
    nextRetryAt: null,
    status: "pending",
  } as any;

  // Invalid domain
  const res1 = validateMutation(mutation, "user_123");
  assert.strictEqual(res1.isValid, false);
  assert.match(res1.reason || "", /Invalid domain/);

  // Correct domain
  mutation.domain = "bookmark";
  const res2 = validateMutation(mutation, "user_123");
  assert.strictEqual(res2.isValid, true);

  // User ID mismatch
  const res3 = validateMutation(mutation, "different_user");
  assert.strictEqual(res3.isValid, false);
});

test("Validator - blocks sensitive keys in payload", () => {
  const mutation: SyncMutation = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440000",
    userId: "user_123",
    deviceId: "550e8400-e29b-41d4-a716-446655440001",
    domain: "user-setting",
    entityKey: "reader-theme",
    operation: "upsert",
    payload: { access_token: "sensitive-token-123" },
    baseServerRevision: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    retryCount: 0,
    nextRetryAt: null,
    status: "pending",
  };

  const res = validateMutation(mutation, "user_123");
  assert.strictEqual(res.isValid, false);
  assert.match(res.reason || "", /sensitive keys/);
});

test("Validator - blocks circular reference and invalid values", () => {
  const circular: any = {};
  circular.self = circular;

  const mutation: SyncMutation = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440000",
    userId: "user_123",
    deviceId: "550e8400-e29b-41d4-a716-446655440001",
    domain: "user-setting",
    entityKey: "reader-theme",
    operation: "upsert",
    payload: circular,
    baseServerRevision: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    retryCount: 0,
    nextRetryAt: null,
    status: "pending",
  };

  const res = validateMutation(mutation, "user_123");
  assert.strictEqual(res.isValid, false);
  assert.match(res.reason || "", /circular references/);
});

test("Outbox - enqueues and retrieves record-per-mutation", async () => {
  localStorage.clear();
  setStorageScope({ kind: "user", userId: "user_123" });

  await syncOutbox.initialize("user_123");

  const mutation: Omit<SyncMutation, "status" | "retryCount" | "nextRetryAt"> = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440000",
    userId: "user_123",
    deviceId: "550e8400-e29b-41d4-a716-446655440001",
    domain: "bookmark",
    entityKey: "book-1",
    operation: "upsert",
    payload: { id: "b1", note: "hello" },
    baseServerRevision: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const enqueued = await syncOutbox.enqueue("user_123", "tab-1", mutation as any);
  assert.strictEqual(enqueued.status, "pending");

  const retrieved = await syncOutbox.get("user_123", mutation.mutationId);
  assert.ok(retrieved);
  assert.strictEqual(retrieved.mutationId, mutation.mutationId);
});

test("Outbox - respects capacity soft limit (1MB)", async () => {
  localStorage.clear();
  setStorageScope({ kind: "user", userId: "user_123" });
  await syncOutbox.initialize("user_123");

  const validLargePayload = "x".repeat(30 * 1024); // 30 KB - under individual 32KB limit

  // Enqueue 33 mutations (33 * ~30.5KB = ~1006KB)
  for (let i = 0; i < 33; i += 1) {
    const hex = i.toString(16).padStart(2, "0");
    const m: any = {
      formatVersion: 1,
      mutationId: `550e8400-e29b-41d4-a716-4466554400${hex}`,
      userId: "user_123",
      deviceId: "550e8400-e29b-41d4-a716-446655440001",
      domain: "bookmark",
      entityKey: `book-${i}`,
      operation: "upsert",
      payload: { data: validLargePayload },
      baseServerRevision: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await syncOutbox.enqueue("user_123", "tab-1", m);
  }

  // The 33rd mutation should exceed the 1MB soft limit and throw outbox-capacity-exceeded
  const mExtra: any = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-4466554400ff",
    userId: "user_123",
    deviceId: "550e8400-e29b-41d4-a716-446655440001",
    domain: "bookmark",
    entityKey: "book-extra",
    operation: "upsert",
    payload: { data: validLargePayload },
    baseServerRevision: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await assert.rejects(
    syncOutbox.enqueue("user_123", "tab-1", mExtra),
    /outbox-capacity-exceeded/
  );
});

test("Outbox - listReady, markSyncing, acknowledge, scheduleRetry, block, recoverInterrupted", async () => {
  localStorage.clear();
  setStorageScope({ kind: "user", userId: "user_123" });
  await syncOutbox.initialize("user_123");

  const m1: any = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440001",
    userId: "user_123",
    deviceId: "550e8400-e29b-41d4-a716-446655440000",
    domain: "bookmark",
    entityKey: "book-1",
    operation: "upsert",
    payload: { test: 1 },
    baseServerRevision: null,
    createdAt: new Date(Date.now() - 1000).toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const m2 = {
    ...m1,
    mutationId: "550e8400-e29b-41d4-a716-446655440002",
    createdAt: new Date().toISOString(),
  };

  await syncOutbox.enqueue("user_123", "tab-1", m1);
  await syncOutbox.enqueue("user_123", "tab-1", m2);

  const ready = await syncOutbox.listReady("user_123", new Date());
  assert.strictEqual(ready.length, 2);
  assert.strictEqual(ready[0].mutationId, m1.mutationId); // Chronological sorting

  // Mark syncing
  await syncOutbox.markSyncing("user_123", "tab-1", m1.mutationId);
  const m1Retrieved = await syncOutbox.get("user_123", m1.mutationId);
  assert.strictEqual(m1Retrieved?.status, "syncing");

  // Acknowledge
  await syncOutbox.acknowledge("user_123", "tab-1", m1.mutationId);
  const m1AfterAck = await syncOutbox.get("user_123", m1.mutationId);
  assert.strictEqual(m1AfterAck, undefined);

  // Block mutation
  await syncOutbox.block("user_123", "tab-1", m2.mutationId, "conflict", "some-error");
  const blocked = await syncOutbox.listBlocked("user_123");
  assert.strictEqual(blocked.length, 1);
  assert.strictEqual(blocked[0].mutationId, m2.mutationId);
  assert.strictEqual(blocked[0].status, "blocked");
  assert.strictEqual(blocked[0].blockedReason, "conflict");

  // Recover syncing mutations
  localStorage.clear();
  await syncOutbox.initialize("user_123");
  const m3 = { ...m1, status: "syncing", retryCount: 0, nextRetryAt: null };
  localStorage.setItem(
    `novel-reader:user:user_123:sync-outbox:v1:mutation:${m3.mutationId}`,
    JSON.stringify(m3)
  );

  localStorage.setItem(
    "novel-reader:user:user_123:sync-lease:v1",
    JSON.stringify({
      formatVersion: 1,
      ownerTabId: "tab-2",
      leaseToken: "550e8400-e29b-41d4-a716-446655440099",
      acquiredAt: new Date().toISOString(),
      heartbeatAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 20_000).toISOString(),
    })
  );
  await syncOutbox.recoverInterrupted("user_123", "tab-1");
  const protectedByForeignLease = await syncOutbox.get("user_123", m3.mutationId);
  assert.strictEqual(protectedByForeignLease?.status, "syncing");

  localStorage.removeItem("novel-reader:user:user_123:sync-lease:v1");
  await syncOutbox.recoverInterrupted("user_123", "tab-1");
  const m3Retrieved = await syncOutbox.get("user_123", m3.mutationId);
  assert.strictEqual(m3Retrieved?.status, "pending");
});
