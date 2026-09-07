// Set mock env variables before any imports to initialize Supabase client
process.env.VITE_SUPABASE_URL = "https://mock-supabase-url.supabase.co";
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = "mock-anon-key";

import { test } from "node:test";
import assert from "node:assert";
import { setStorageScope } from "../../src/services/storageScope";
import { syncOutbox } from "../../src/services/syncOutbox";
import { getAuthGeneration, incrementAuthGeneration } from "../../src/services/syncTab";
import { SupabaseSyncTransport, SyncTransportError } from "../../src/services/supabaseSyncTransport";
import { saveDomainMetadata, getDomainMetadata } from "../../src/services/syncMetadata";
import { SyncLeaseManager } from "../../src/services/syncLease";
import { SyncEngine } from "../../src/services/syncEngine";
import { saveConflict, getConflict } from "../../src/services/syncConflictStore";
import { supabase, setSupabaseInstance } from "../../src/lib/supabase";
import type { SyncMutation, SyncLease } from "../../src/services/syncTypes";

const VALID_DEV_UUID = "550e8400-e29b-41d4-a716-446655440000";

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

// Helper to set mock lease in localStorage
function setMockLease(userId: string, tabId: string, leaseToken: string, expiresAt: string) {
  const leaseKey = `novel-reader:user:${userId}:sync-lease:v1`;
  const lease: SyncLease = {
    formatVersion: 1,
    ownerTabId: tabId,
    leaseToken,
    acquiredAt: new Date().toISOString(),
    heartbeatAt: new Date().toISOString(),
    expiresAt,
  };
  localStorage.setItem(leaseKey, JSON.stringify(lease));
}

// Mock supabase.rpc handler
let mockRpcHandler: (fnName: string, args: any) => { data: any; error: any; status: number } = () => {
  return { data: null, error: null, status: 200 };
};

let lastAbortedSignal: AbortSignal | null = null;

const mockSupabase = {
  rpc: (fnName: string, args: any) => {
    const builder = {
      then: (onfulfilled: any) => {
        const res = mockRpcHandler(fnName, args);
        return Promise.resolve(onfulfilled(res));
      },
      abortSignal: (signal: AbortSignal) => {
        lastAbortedSignal = signal;
        return builder;
      }
    };
    return builder as any;
  }
};
setSupabaseInstance(mockSupabase);

test("Supabase Sync Transport - Value Mapping & Normalization", async () => {
  const transport = new SupabaseSyncTransport();

  const mutation: SyncMutation = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440101",
    userId: "user-1",
    deviceId: VALID_DEV_UUID,
    domain: "reading-progress",
    entityKey: "book-1",
    operation: "upsert",
    payload: {
      chapterId: "550e8400-e29b-41d4-a716-446655449999",
      chapterNumber: 2,
      progressPercent: 0.65,
      paragraphIndex: 4,
      paragraphOffset: 0.2,
      paragraphFingerprint: "fingerprint-1",
      clientMutatedAt: new Date().toISOString(),
    },
    baseServerRevision: 10,
    status: "syncing",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    retryCount: 0,
    nextRetryAt: null,
  };

  mockRpcHandler = () => ({
    status: 200,
    error: null,
    data: {
      status: "applied",
      server_revision: 11,
      current: {
        book_id: "book-1",
        chapter_id: "550e8400-e29b-41d4-a716-446655449999",
        chapter_number: 2,
        progress_percent: 65,
        paragraph_index: 4,
        paragraph_offset: 0.2,
        paragraph_fingerprint: "fingerprint-1",
        client_mutated_at: new Date().toISOString(),
        server_revision: 11,
      },
    },
  });

  const signal = new AbortController().signal;
  const result = await transport.send(mutation, signal);
  assert.strictEqual(result.status, "applied");
  assert.strictEqual(result.serverRevision, 11);
  assert.strictEqual((result.current as any).progressPercent, 0.65);
});

test("Supabase Sync Transport - Speech Rate Validation", async () => {
  const transport = new SupabaseSyncTransport();
  const invalidMutation: SyncMutation = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440102",
    userId: "user-1",
    deviceId: VALID_DEV_UUID,
    domain: "speech-progress",
    entityKey: "book-1",
    operation: "upsert",
    payload: {
      chapterId: "550e8400-e29b-41d4-a716-446655449999",
      chapterNumber: 2,
      paragraphIndex: 1,
      paragraphCount: 10,
      playbackRate: 2.5, // Invalid: exceeds 2.0 limit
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

  const signal = new AbortController().signal;
  await assert.rejects(
    transport.send(invalidMutation, signal),
    /Invalid mutation payload/
  );
});

test("Outbox acknowledgeAttempt - Fencing Validations", async () => {
  localStorage.clear();
  const userId = "user-123";
  const tabId = "tab-abc";
  const attemptId = "attempt-999";
  const leaseToken = "token-111";
  
  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);

  const mutation: SyncMutation = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440123",
    userId,
    deviceId: VALID_DEV_UUID,
    domain: "reading-progress",
    entityKey: "book-1",
    operation: "upsert",
    payload: {
      chapterId: "550e8400-e29b-41d4-a716-446655449999",
      chapterNumber: 2,
      progressPercent: 0.5,
      paragraphIndex: 2,
      paragraphOffset: 0.1,
      paragraphFingerprint: "fingerprint-1",
      clientMutatedAt: new Date().toISOString(),
    },
    baseServerRevision: null,
    status: "syncing",
    processingAttemptId: attemptId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    retryCount: 0,
    nextRetryAt: null,
  };

  const key = `novel-reader:user:${userId}:sync-outbox:v1:mutation:${mutation.mutationId}`;
  localStorage.setItem(key, JSON.stringify(mutation));

  const expiresAt = new Date(Date.now() + 10000).toISOString();
  setMockLease(userId, tabId, leaseToken, expiresAt);

  const currentVal = {
    bookId: "book-1",
    chapterNumber: 2,
    progressPercent: 0.5,
    paragraphIndex: 2,
    paragraphOffset: 0.1,
    paragraphFingerprint: "fingerprint-1",
    updatedAt: new Date().toISOString(),
  };

  const signal = new AbortController().signal;
  const authGen = getAuthGeneration();

  incrementAuthGeneration();
  await assert.rejects(
    syncOutbox.acknowledgeAttempt(userId, tabId, mutation.mutationId, attemptId, leaseToken, authGen, "applied", 1, currentVal, signal),
    /auth-generation-mismatch/
  );

  const activeAuthGen = getAuthGeneration();

  await assert.rejects(
    syncOutbox.acknowledgeAttempt(userId, tabId, mutation.mutationId, attemptId, "stale-token", activeAuthGen, "applied", 1, currentVal, signal),
    /lease-token-mismatch/
  );

  await assert.rejects(
    syncOutbox.acknowledgeAttempt(userId, tabId, mutation.mutationId, "stale-attempt", leaseToken, activeAuthGen, "applied", 1, currentVal, signal),
    /attempt-mismatch/
  );

  await syncOutbox.acknowledgeAttempt(userId, tabId, mutation.mutationId, attemptId, leaseToken, activeAuthGen, "applied", 5, currentVal, signal);

  assert.strictEqual(localStorage.getItem(key), null);
  const localKey = `novel-reader:user:${userId}:reading-progress:v2`;
  const appliedLocal = JSON.parse(localStorage.getItem(localKey) || "{}");
  // Transport current is canonical 0..1; local reader storage remains 0..100.
  assert.deepStrictEqual(appliedLocal["book-1"].progressPercent, 50);
});

test("Outbox acknowledgeAttempt - skips overwrite if newer intent exists", async () => {
  localStorage.clear();
  const userId = "user-123";
  const tabId = "tab-abc";
  const attemptId = "attempt-999";
  const leaseToken = "token-111";
  
  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);

  const oldMutation: SyncMutation = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440201",
    userId,
    deviceId: VALID_DEV_UUID,
    domain: "reading-progress",
    entityKey: "book-1",
    operation: "upsert",
    payload: {
      chapterId: "550e8400-e29b-41d4-a716-446655449999",
      chapterNumber: 2,
      progressPercent: 0.3,
      paragraphIndex: 2,
      paragraphOffset: 0.1,
      paragraphFingerprint: "fingerprint-1",
      clientMutatedAt: new Date(Date.now() - 5000).toISOString(),
    },
    baseServerRevision: null,
    status: "syncing",
    processingAttemptId: attemptId,
    createdAt: new Date(Date.now() - 5000).toISOString(),
    updatedAt: new Date(Date.now() - 5000).toISOString(),
    retryCount: 0,
    nextRetryAt: null,
  };

  const newMutation: SyncMutation = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440202",
    userId,
    deviceId: VALID_DEV_UUID,
    domain: "reading-progress",
    entityKey: "book-1",
    operation: "upsert",
    payload: {
      chapterId: "550e8400-e29b-41d4-a716-446655449999",
      chapterNumber: 2,
      progressPercent: 0.8,
      paragraphIndex: 6,
      paragraphOffset: 0.3,
      paragraphFingerprint: "fingerprint-2",
      clientMutatedAt: new Date().toISOString(),
    },
    baseServerRevision: null,
    status: "pending",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    retryCount: 0,
    nextRetryAt: null,
  };

  const oldKey = `novel-reader:user:${userId}:sync-outbox:v1:mutation:${oldMutation.mutationId}`;
  const newKey = `novel-reader:user:${userId}:sync-outbox:v1:mutation:${newMutation.mutationId}`;
  localStorage.setItem(oldKey, JSON.stringify(oldMutation));
  localStorage.setItem(newKey, JSON.stringify(newMutation));

  const localKey = `novel-reader:user:${userId}:reading-progress:v2`;
  const existingLocal = {
    "book-1": {
      bookId: "book-1",
      chapterNumber: 2,
      progressPercent: 0.8,
      paragraphIndex: 6,
      paragraphOffset: 0.3,
      paragraphFingerprint: "fingerprint-2",
      updatedAt: new Date().toISOString(),
    }
  };
  localStorage.setItem(localKey, JSON.stringify(existingLocal));

  const expiresAt = new Date(Date.now() + 10000).toISOString();
  setMockLease(userId, tabId, leaseToken, expiresAt);

  const serverVal = {
    bookId: "book-1",
    chapterNumber: 2,
    progressPercent: 0.3,
    paragraphIndex: 2,
    paragraphOffset: 0.1,
    paragraphFingerprint: "fingerprint-1",
    updatedAt: new Date(Date.now() - 5000).toISOString(),
  };

  const signal = new AbortController().signal;
  const activeAuthGen = getAuthGeneration();

  await syncOutbox.acknowledgeAttempt(userId, tabId, oldMutation.mutationId, attemptId, leaseToken, activeAuthGen, "applied", 2, serverVal, signal);

  assert.strictEqual(localStorage.getItem(oldKey), null);
  const afterLocal = JSON.parse(localStorage.getItem(localKey) || "{}");
  assert.strictEqual(afterLocal["book-1"].progressPercent, 0.8);
});

test("P0 - Auth Token Refresh and Auth Error Handling", async (t) => {
  localStorage.clear();
  const userId = "user-123";
  const tabId = "tab-1";
  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);

  const lease = new SyncLeaseManager(userId, tabId);
  await lease.acquire();

  const m: SyncMutation = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440301",
    userId,
    deviceId: VALID_DEV_UUID,
    domain: "reading-progress",
    entityKey: "book-1",
    operation: "upsert",
    payload: {
      chapterId: "550e8400-e29b-41d4-a716-446655449999",
      chapterNumber: 2,
      progressPercent: 0.5,
      paragraphIndex: 1,
      paragraphOffset: 0,
      paragraphFingerprint: "fp",
      clientMutatedAt: new Date().toISOString(),
    },
    baseServerRevision: null,
    status: "pending",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    retryCount: 0,
    nextRetryAt: null,
  };

  await syncOutbox.enqueue(userId, tabId, m);

  // Mock RPC to throw 401 auth error
  mockRpcHandler = () => ({
    status: 401,
    error: { message: "Invalid token", code: "PGRST301" },
    data: null,
  });

  const transport = new SupabaseSyncTransport();
  let engine: SyncEngine | null = new SyncEngine({
    userId,
    tabId,
    outbox: syncOutbox,
    lease,
    transport,
    scheduler: {
      setTimeout: (cb) => setTimeout(cb, 0),
      clearTimeout: (timer) => clearTimeout(timer),
    },
  });

  t.after(() => {
    if (engine) engine.stop();
    lease.release();
  });

  await engine.start();
  
  // Poll until engine stops active loop
  for (let i = 0; i < 50; i++) {
    if (!(engine as any).active) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  // Verify engine stopped and status became auth-required
  assert.strictEqual((engine as any).active, false);

  // Verify mutation returned to pending state in outbox (not stuck in syncing)
  const mutationAfter = await syncOutbox.get(userId, m.mutationId);
  assert.strictEqual(mutationAfter?.status, "pending");
  assert.strictEqual(mutationAfter?.processingAttemptId, undefined);
});

test("P0 - Old Lease Cleanup does not release New Lease", async () => {
  localStorage.clear();
  const userId = "user-123";
  const lease1 = new SyncLeaseManager(userId, "tab-1");
  const lease2 = new SyncLeaseManager(userId, "tab-1"); // same tab, e.g. remounted context

  await lease1.acquire();
  const token1 = lease1.getCurrentToken();
  assert.ok(token1);

  // A duplicate manager cannot rotate a live token, even in the same tab.
  assert.strictEqual(await lease2.acquire(), false);
  assert.strictEqual(lease2.getCurrentToken(), null);

  // Once the original owner releases, the replacement manager can acquire.
  lease1.release();
  assert.strictEqual(await lease2.acquire(), true);
  const token2 = lease2.getCurrentToken();
  assert.ok(token2);
  assert.notStrictEqual(token1, token2);

  // A stale repeated cleanup from the old manager must not remove the new lease.
  lease1.release();

  // Verify that the active lease of lease2 was NOT removed from localStorage
  const key = `novel-reader:user:${userId}:sync-lease:v1`;
  const activeLeaseRaw = localStorage.getItem(key);
  assert.ok(activeLeaseRaw);
  const activeLease = JSON.parse(activeLeaseRaw);
  assert.strictEqual(activeLease.leaseToken, token2);
});

test("P0 - Response current validation on database rows", async () => {
  const transport = new SupabaseSyncTransport();

  // Test Case 1: Bookmark non-UUID bookmarkId
  const m1: SyncMutation = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440401",
    userId: "user-1",
    deviceId: VALID_DEV_UUID,
    domain: "bookmark",
    entityKey: "book-1",
    operation: "upsert",
    payload: {
      bookmarkId: "non-uuid-bookmark-id", // Malformed bookmark ID
      bookId: "book-1",
      chapterId: "550e8400-e29b-41d4-a716-446655449999",
      chapterNumber: 1,
      paragraphIndex: 0,
      note: "",
      createdAt: new Date().toISOString(),
      isDeleted: false,
    },
    baseServerRevision: null,
    status: "pending",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    retryCount: 0,
    nextRetryAt: null,
  };

  const signal = new AbortController().signal;
  await assert.rejects(
    transport.send(m1, signal),
    /Invalid mutation payload/
  );

  // Test Case 2: Missing current on response
  const m2: SyncMutation = {
    ...m1,
    payload: {
      ...m1.payload,
      bookmarkId: "550e8400-e29b-41d4-a716-446655441111",
    }
  };

  mockRpcHandler = () => ({
    status: 200,
    error: null,
    data: {
      status: "applied",
      current: null, // missing current
      server_revision: 5
    }
  });

  await assert.rejects(
    transport.send(m2, signal),
    /Response is missing current state snapshot/
  );
});

test("P0 - Atomic apply-and-ack rollback on write failures", async () => {
  localStorage.clear();
  const userId = "user-123";
  const tabId = "tab-abc";
  const attemptId = "attempt-999";
  const leaseToken = "token-111";

  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);

  const mutation: SyncMutation = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440501",
    userId,
    deviceId: VALID_DEV_UUID,
    domain: "reading-progress",
    entityKey: "book-1",
    operation: "upsert",
    payload: {
      chapterId: "550e8400-e29b-41d4-a716-446655449999",
      chapterNumber: 2,
      progressPercent: 0.5,
      paragraphIndex: 2,
      paragraphOffset: 0.1,
      paragraphFingerprint: "fingerprint-1",
      clientMutatedAt: new Date().toISOString(),
    },
    baseServerRevision: null,
    status: "syncing",
    processingAttemptId: attemptId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    retryCount: 0,
    nextRetryAt: null,
  };

  const key = `novel-reader:user:${userId}:sync-outbox:v1:mutation:${mutation.mutationId}`;
  localStorage.setItem(key, JSON.stringify(mutation));

  const expiresAt = new Date(Date.now() + 10000).toISOString();
  setMockLease(userId, tabId, leaseToken, expiresAt);

  const serverVal = {
    bookId: "book-1",
    chapterNumber: 2,
    progressPercent: 0.5,
    paragraphIndex: 2,
    paragraphOffset: 0.1,
    paragraphFingerprint: "fingerprint-1",
    updatedAt: new Date().toISOString(),
  };

  const signal = new AbortController().signal;
  const activeAuthGen = getAuthGeneration();

  // Setup local storage setItem failure simulation
  const originalSetItem = localStorage.setItem;
  localStorage.setItem = (k: string, v: string) => {
    if (k.includes("sync-metadata")) {
      throw new Error("Quota exceeded during metadata write");
    }
    originalSetItem.call(localStorage, k, v);
  };

  try {
    await assert.rejects(
      syncOutbox.acknowledgeAttempt(userId, tabId, mutation.mutationId, attemptId, leaseToken, activeAuthGen, "applied", 5, serverVal, signal),
      /Quota exceeded/
    );
  } finally {
    localStorage.setItem = originalSetItem;
  }

  // Verify rollback: mutation remains in outbox and progress local storage was not updated
  const localKey = `novel-reader:user:${userId}:reading-progress:v2`;
  assert.strictEqual(localStorage.getItem(localKey), null);
  assert.ok(localStorage.getItem(key));

  // A failure after the domain apply (compare-and-delete) must roll back every
  // owner, not only the outbox record.
  const metadataKey = `novel-reader:user:${userId}:sync-metadata:v1`;
  const originalRemoveItem = localStorage.removeItem;
  let ignoredDelete = false;
  localStorage.removeItem = (candidateKey: string) => {
    if (candidateKey === key && !ignoredDelete) {
      ignoredDelete = true;
      return;
    }
    originalRemoveItem.call(localStorage, candidateKey);
  };

  try {
    await assert.rejects(
      syncOutbox.acknowledgeAttempt(
        userId,
        tabId,
        mutation.mutationId,
        attemptId,
        leaseToken,
        activeAuthGen,
        "applied",
        5,
        serverVal,
        signal
      ),
      /Outbox delete verification failed/
    );
  } finally {
    localStorage.removeItem = originalRemoveItem;
  }

  assert.strictEqual(localStorage.getItem(localKey), null);
  assert.strictEqual(localStorage.getItem(metadataKey), null);
  assert.strictEqual(localStorage.getItem(key), JSON.stringify(mutation));
});

test("P0 - Conflict snapshot persistence", async (t) => {
  localStorage.clear();
  const userId = "user-123";
  const tabId = "tab-1";
  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);

  const lease = new SyncLeaseManager(userId, tabId);
  await lease.acquire();

  const m: SyncMutation = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440601",
    userId,
    deviceId: VALID_DEV_UUID,
    domain: "reading-progress",
    entityKey: "book-1",
    operation: "upsert",
    payload: {
      chapterId: "550e8400-e29b-41d4-a716-446655449999",
      chapterNumber: 2,
      progressPercent: 0.5,
      paragraphIndex: 1,
      paragraphOffset: 0,
      paragraphFingerprint: "fp",
      clientMutatedAt: new Date().toISOString(),
    },
    baseServerRevision: null,
    status: "pending",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    retryCount: 0,
    nextRetryAt: null,
  };

  await syncOutbox.enqueue(userId, tabId, m);

  // Mock Conflict RPC Response
  mockRpcHandler = () => ({
    status: 200,
    error: null,
    data: {
      status: "conflict",
      server_revision: 15,
      current: {
        book_id: "book-1",
        chapter_id: "550e8400-e29b-41d4-a716-446655449999",
        chapter_number: 2,
        progress_percent: 80,
        paragraph_index: 3,
        paragraph_offset: 0,
        paragraph_fingerprint: "cloud-fp",
        client_mutated_at: new Date().toISOString(),
        server_revision: 15,
      },
    },
  });

  const transport = new SupabaseSyncTransport();
  let engine: SyncEngine | null = new SyncEngine({
    userId,
    tabId,
    outbox: syncOutbox,
    lease,
    transport,
    scheduler: {
      setTimeout: (cb) => setTimeout(cb, 0),
      clearTimeout: (timer) => clearTimeout(timer),
    },
  });

  t.after(() => {
    if (engine) engine.stop();
    lease.release();
  });

  await engine.start();
  // Poll until mutation is blocked
  for (let i = 0; i < 50; i++) {
    const mut = await syncOutbox.get(userId, m.mutationId);
    if (mut?.status === "blocked") break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  // Verify conflict snapshot is stored in syncConflictStore
  const conflict = getConflict(userId, "reading-progress", "book-1");
  assert.ok(conflict);
  assert.strictEqual(conflict.serverRevision, 15);
  assert.strictEqual((conflict.cloudValue as any).progressPercent, 0.8);
  assert.strictEqual((conflict.localValue as any).progressPercent, 0.5);
});

test("P1 - Timeout Aborts Supabase Query", async () => {
  const transport = new SupabaseSyncTransport();
  const mutation: SyncMutation = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440701",
    userId: "user-1",
    deviceId: VALID_DEV_UUID,
    domain: "reading-progress",
    entityKey: "book-1",
    operation: "upsert",
    payload: {
      chapterId: "550e8400-e29b-41d4-a716-446655449999",
      chapterNumber: 2,
      progressPercent: 0.5,
      paragraphIndex: 2,
      paragraphOffset: 0,
      paragraphFingerprint: "fp",
      clientMutatedAt: new Date().toISOString(),
    },
    baseServerRevision: null,
    status: "pending",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    retryCount: 0,
    nextRetryAt: null,
  };

  // Mock slow RPC
  mockRpcHandler = () => {
    return new Promise((resolve) => {
      setTimeout(() => resolve({ status: 200, error: null, data: {} }), 100);
    }) as any;
  };

  const signal = new AbortController().signal;

  // Temporarily adjust timeout limit inside transport using prototype mapping or local binding
  const originalTimeout = global.setTimeout;
  (global as any).setTimeout = (cb: any, ms: number) => {
    // Force timeout to fire after 5ms for testing
    return originalTimeout(cb, ms === 15000 ? 5 : ms);
  };

  try {
    await assert.rejects(
      transport.send(mutation, signal),
      (err: any) => err.kind === "timeout"
    );
    // Verify that the internal AbortSignal passed to Postgrest Request Builder was aborted
    assert.ok(lastAbortedSignal);
    assert.strictEqual(lastAbortedSignal.aborted, true);
  } finally {
    global.setTimeout = originalTimeout;
  }
});

test("P1 - Speech progress voiceURI preservation", async () => {
  localStorage.clear();
  const userId = "user-123";
  const tabId = "tab-abc";
  const attemptId = "attempt-999";
  const leaseToken = "token-111";

  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);

  const mutation: SyncMutation = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440801",
    userId,
    deviceId: VALID_DEV_UUID,
    domain: "speech-progress",
    entityKey: "book-1",
    operation: "upsert",
    payload: {
      chapterId: "550e8400-e29b-41d4-a716-446655449999",
      chapterNumber: 2,
      paragraphIndex: 4,
      paragraphCount: 10,
      playbackRate: 1.0,
      autoNext: true,
      voiceLocale: "vi-VN",
      clientMutatedAt: new Date().toISOString(),
    },
    baseServerRevision: null,
    status: "syncing",
    processingAttemptId: attemptId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    retryCount: 0,
    nextRetryAt: null,
  };

  const key = `novel-reader:user:${userId}:sync-outbox:v1:mutation:${mutation.mutationId}`;
  localStorage.setItem(key, JSON.stringify(mutation));

  // Initialize local speech state with voiceURI (which is device specific)
  const localKey = `novel-reader:user:${userId}:speech-progress:v1`;
  const initialLocal = {
    "book-1": {
      bookId: "book-1",
      chapterNumber: 2,
      paragraphIndex: 1,
      paragraphCount: 10,
      playbackRate: 1.0,
      autoNext: true,
      voiceURI: "Microsoft Anvi - Vietnamese (Local)", // device specific
      updatedAt: new Date(Date.now() - 10000).toISOString(),
    }
  };
  localStorage.setItem(localKey, JSON.stringify(initialLocal));

  const expiresAt = new Date(Date.now() + 10000).toISOString();
  setMockLease(userId, tabId, leaseToken, expiresAt);

  const serverVal = {
    bookId: "book-1",
    chapterNumber: 2,
    paragraphIndex: 4,
    paragraphCount: 10,
    playbackRate: 1.5,
    autoNext: true,
    updatedAt: new Date().toISOString(),
  };

  const signal = new AbortController().signal;
  const activeAuthGen = getAuthGeneration();

  await syncOutbox.acknowledgeAttempt(userId, tabId, mutation.mutationId, attemptId, leaseToken, activeAuthGen, "applied", 5, serverVal, signal);

  // Verify voiceURI is preserved while server changes (playbackRate) are merged
  const appliedLocal = JSON.parse(localStorage.getItem(localKey) || "{}");
  assert.strictEqual(appliedLocal["book-1"].voiceURI, "Microsoft Anvi - Vietnamese (Local)");
  assert.strictEqual(appliedLocal["book-1"].playbackRate, 1.5);
  assert.strictEqual(appliedLocal["book-1"].paragraphIndex, 4);
});

test("P1 - Reading History applied_and_pruned", async () => {
  localStorage.clear();
  const userId = "user-123";
  const tabId = "tab-abc";
  const attemptId = "attempt-999";
  const leaseToken = "token-111";

  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);

  const mutation: SyncMutation = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440901",
    userId,
    deviceId: VALID_DEV_UUID,
    domain: "reading-history",
    entityKey: "book-1",
    operation: "upsert",
    payload: {
      bookTitle: "Book One",
      bookCover: "",
      bookAuthor: "Author",
      chapterId: "550e8400-e29b-41d4-a716-446655449999",
      chapterNumber: 1,
      progressPercent: 0.5,
      visitedAt: new Date().toISOString(),
    },
    baseServerRevision: null,
    status: "syncing",
    processingAttemptId: attemptId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    retryCount: 0,
    nextRetryAt: null,
  };

  const key = `novel-reader:user:${userId}:sync-outbox:v1:mutation:${mutation.mutationId}`;
  localStorage.setItem(key, JSON.stringify(mutation));

  // Initialize history in local storage
  const localKey = `novel-reader:user:${userId}:reading-history:v1`;
  const initialLocal = [
    {
      bookId: "book-1",
      bookTitle: "Book One",
      progressPercent: 0.5,
      visitedAt: new Date().toISOString(),
    }
  ];
  localStorage.setItem(localKey, JSON.stringify(initialLocal));

  const expiresAt = new Date(Date.now() + 10000).toISOString();
  setMockLease(userId, tabId, leaseToken, expiresAt);

  const signal = new AbortController().signal;
  const activeAuthGen = getAuthGeneration();

  // Acknowledge with applied_and_pruned
  await syncOutbox.acknowledgeAttempt(userId, tabId, mutation.mutationId, attemptId, leaseToken, activeAuthGen, "applied_and_pruned", null, null, signal);

  // Verify book-1 is removed from local history list
  const historyList = JSON.parse(localStorage.getItem(localKey) || "[]");
  assert.strictEqual(historyList.length, 0);
});

test("P2 - Error taxonomy and Retry-After parsing", async () => {
  const transport = new SupabaseSyncTransport();
  const mutation: SyncMutation = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655441001",
    userId: "user-1",
    deviceId: VALID_DEV_UUID,
    domain: "reading-progress",
    entityKey: "book-1",
    operation: "upsert",
    payload: {
      chapterId: "550e8400-e29b-41d4-a716-446655449999",
      chapterNumber: 2,
      progressPercent: 0.5,
      paragraphIndex: 2,
      paragraphOffset: 0,
      paragraphFingerprint: "fp",
      clientMutatedAt: new Date().toISOString(),
    },
    baseServerRevision: null,
    status: "pending",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    retryCount: 0,
    nextRetryAt: null,
  };

  const signal = new AbortController().signal;

  // Test Case 1: 429 Rate Limit + Retry-After parsing
  mockRpcHandler = () => ({
    status: 429,
    error: { message: "Too many requests", details: "retry-after: 30" },
    data: null,
  });

  try {
    await transport.send(mutation, signal);
    assert.fail("Should have thrown");
  } catch (err: any) {
    assert.strictEqual(err.kind, "rate-limit");
    assert.strictEqual(err.status, 429);
    assert.strictEqual(err.headers?.["retry-after"], "30");
  }

  // Test Case 2: 503 Transient error
  mockRpcHandler = () => ({
    status: 503,
    error: { message: "Service Unavailable" },
    data: null,
  });

  try {
    await transport.send(mutation, signal);
    assert.fail("Should have thrown");
  } catch (err: any) {
    assert.strictEqual(err.kind, "transient");
  }

  // Test Case 3: Postgres Constraint Check Violation (23514)
  mockRpcHandler = () => ({
    status: 400,
    error: { message: "Check constraint violation", code: "23514" },
    data: null,
  });

  try {
    await transport.send(mutation, signal);
    assert.fail("Should have thrown");
  } catch (err: any) {
    assert.strictEqual(err.kind, "contract");
  }
});

test("P1 - response rejects wrong entity and non-integer revision", async () => {
  const transport = new SupabaseSyncTransport();
  const mutation: SyncMutation = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655441101",
    userId: "user-1",
    deviceId: VALID_DEV_UUID,
    domain: "reading-progress",
    entityKey: "book-1",
    operation: "upsert",
    payload: {
      chapterId: "chapter-1",
      chapterNumber: 2,
      progressPercent: 0.5,
      paragraphIndex: 2,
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
  const current = {
    book_id: "wrong-book",
    chapter_id: "chapter-1",
    chapter_number: 2,
    progress_percent: 50,
    paragraph_index: 2,
    paragraph_offset: 0,
    paragraph_fingerprint: "fp",
    client_mutated_at: new Date().toISOString(),
    server_revision: 2,
  };

  mockRpcHandler = () => ({
    status: 200,
    error: null,
    data: { status: "applied", server_revision: 2, current },
  });
  await assert.rejects(
    transport.send(mutation, new AbortController().signal),
    (error: unknown) => error instanceof SyncTransportError && error.kind === "contract"
  );

  mockRpcHandler = () => ({
    status: 200,
    error: null,
    data: {
      status: "applied",
      server_revision: 2.5,
      current: { ...current, book_id: "book-1", server_revision: 2.5 },
    },
  });
  await assert.rejects(
    transport.send(mutation, new AbortController().signal),
    (error: unknown) => error instanceof SyncTransportError && error.kind === "contract"
  );
});

test("P1 - speech response applies server locale while preserving device voice URI", async () => {
  const transport = new SupabaseSyncTransport();
  const mutation: SyncMutation = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655441102",
    userId: "user-1",
    deviceId: VALID_DEV_UUID,
    domain: "speech-progress",
    entityKey: "book-1",
    operation: "upsert",
    payload: {
      chapterId: "chapter-1",
      chapterNumber: 2,
      paragraphIndex: 2,
      paragraphCount: 10,
      playbackRate: 1.25,
      autoNext: true,
      voiceLocale: "vi-VN",
      clientMutatedAt: new Date().toISOString(),
    },
    baseServerRevision: 1,
    status: "pending",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    retryCount: 0,
    nextRetryAt: null,
  };

  mockRpcHandler = () => ({
    status: 200,
    error: null,
    data: {
      status: "applied",
      server_revision: 2,
      current: {
        book_id: "book-1",
        chapter_id: "chapter-1",
        chapter_number: 2,
        paragraph_index: 2,
        paragraph_count: 10,
        playback_rate: 1.25,
        auto_next: true,
        voice_locale: "en-US",
        client_mutated_at: new Date().toISOString(),
        server_revision: 2,
      },
    },
  });

  const result = await transport.send(mutation, new AbortController().signal);
  assert.strictEqual((result.current as { voiceLocale: string }).voiceLocale, "en-US");
});

test("P1 - corrupt conflict records are preserved and enter recovery", () => {
  localStorage.clear();
  const userId = "user-corrupt";
  setStorageScope({ kind: "user", userId });
  const key = "novel-reader:user:" + userId + ":sync-conflicts:v1";
  localStorage.setItem(key, "{invalid-json");

  assert.throws(
    () => getConflict(userId, "reading-progress", "book-1"),
    /Corrupt conflict store preserved/
  );
  assert.strictEqual(localStorage.getItem(key), "{invalid-json");
  assert.ok(localStorage.getItem("novel-reader:sync-recovery:v1"));
});
