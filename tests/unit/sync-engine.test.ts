import { test } from "node:test";
import assert from "node:assert";
import { setStorageScope } from "../../src/services/storageScope";
import { SyncLeaseManager } from "../../src/services/syncLease";
import { syncOutbox } from "../../src/services/syncOutbox";
import { SyncEngine } from "../../src/services/syncEngine";
import { SyncTransportError } from "../../src/services/supabaseSyncTransport";
import type { SyncMutation, SyncTransport, SyncTransportResult } from "../../src/services/syncTypes";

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

// Mock window events
global.window = {
  addEventListener: () => {},
  removeEventListener: () => {},
} as any;

class MockTransport implements SyncTransport {
  public response: SyncTransportResult = { status: "applied", serverRevision: 1, current: {} };
  public shouldFail = false;
  public failStatus: number | string = 500;
  public failHeaders = new Map();
  public sentMutations: SyncMutation[] = [];

  public supports(domain: string): boolean {
    return true;
  }

  public async send(mutation: SyncMutation, signal: AbortSignal): Promise<SyncTransportResult> {
    this.sentMutations.push(mutation);
    if (this.shouldFail) {
      const err: any = new Error("Mock Transport Error");
      err.status = this.failStatus;
      err.headers = this.failHeaders;
      throw err;
    }
    return this.response;
  }
}

class PullFailingTransport extends MockTransport {
  public constructor(private readonly pullError: SyncTransportError) {
    super();
  }

  public async getSnapshotCutoff(_signal: AbortSignal): Promise<string> {
    throw this.pullError;
  }

  public async listDomainPage(): Promise<never> {
    throw new Error("unreachable");
  }

  public async getReadingHistorySnapshot(): Promise<unknown[]> {
    return [];
  }
}

test("Engine - processes mutation successfully", async (t) => {
  localStorage.clear();
  setStorageScope({ kind: "user", userId: "user_123" });
  await syncOutbox.initialize("user_123");

  const lease = new SyncLeaseManager("user_123", "tab-1");
  let engine: SyncEngine | null = null;

  t.after(() => {
    if (engine) engine.stop();
    lease.release();
  });

  await lease.acquire();

  const transport = new MockTransport();

  const mutation: Omit<SyncMutation, "status" | "retryCount" | "nextRetryAt"> = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440001",
    userId: "user_123",
    deviceId: "550e8400-e29b-41d4-a716-446655440000",
    domain: "bookmark",
    entityKey: "book1",
    operation: "upsert",
    payload: {
      bookmarkId: "b1",
      bookId: "book1",
      chapterId: "c1",
      chapterNumber: 1,
      paragraphIndex: 0,
      note: "some note",
      createdAt: new Date().toISOString(),
      isDeleted: false,
    },
    baseServerRevision: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await syncOutbox.enqueue("user_123", "tab-1", mutation as any);

  let statusHistory: string[] = [];
  engine = new SyncEngine({
    userId: "user_123",
    tabId: "tab-1",
    outbox: syncOutbox,
    lease,
    transport,
    scheduler: {
      setTimeout: (cb: () => void) => {
        return setTimeout(cb, 0);
      },
      clearTimeout: (timer: any) => {
        clearTimeout(timer);
      },
    },
    statusListener: (status) => {
      statusHistory.push(status);
    },
  });

  await engine.start();

  // Wait for the asynchronous engine loop to execute
  await new Promise((resolve) => setTimeout(resolve, 20));

  // Verify transport received mutation
  assert.strictEqual(transport.sentMutations.length, 1);
  assert.strictEqual(transport.sentMutations[0].mutationId, mutation.mutationId);

  // Outbox should be acknowledged and cleared
  const cleared = await syncOutbox.get("user_123", mutation.mutationId);
  assert.strictEqual(cleared, undefined);
});

test("Engine - schedules retry on transient server error", async (t) => {
  localStorage.clear();
  setStorageScope({ kind: "user", userId: "user_123" });
  await syncOutbox.initialize("user_123");

  const lease = new SyncLeaseManager("user_123", "tab-1");
  let engine: SyncEngine | null = null;

  t.after(() => {
    if (engine) engine.stop();
    lease.release();
  });

  await lease.acquire();

  const transport = new MockTransport();
  transport.shouldFail = true;
  transport.failStatus = 502; // Transient

  const mutation: Omit<SyncMutation, "status" | "retryCount" | "nextRetryAt"> = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440001",
    userId: "user_123",
    deviceId: "550e8400-e29b-41d4-a716-446655440000",
    domain: "bookmark",
    entityKey: "book1",
    operation: "upsert",
    payload: {
      bookmarkId: "b1",
      bookId: "book1",
      chapterId: "c1",
      chapterNumber: 1,
      paragraphIndex: 0,
      note: "",
      createdAt: new Date().toISOString(),
      isDeleted: false,
    },
    baseServerRevision: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await syncOutbox.enqueue("user_123", "tab-1", mutation as any);

  let nextRetryDelayMs = 0;
  engine = new SyncEngine({
    userId: "user_123",
    tabId: "tab-1",
    outbox: syncOutbox,
    lease,
    transport,
    random: () => 0.5, // Predictable jitter
    scheduler: {
      setTimeout: (cb: () => void, ms: number) => {
        if (ms === 0) {
          return setTimeout(cb, 0);
        } else {
          nextRetryDelayMs = ms;
          return 1 as any;
        }
      },
      clearTimeout: (timer: any) => {
        clearTimeout(timer);
      },
    },
  });

  await engine.start();

  // Wait for the asynchronous engine loop to execute and retry to be scheduled
  await new Promise((resolve) => setTimeout(resolve, 20));

  // Verify mutation is still in queue, status returned to pending, retryCount incremented
  const retrying = await syncOutbox.get("user_123", mutation.mutationId);
  assert.ok(retrying);
  assert.strictEqual(retrying?.status, "pending");
  assert.strictEqual(retrying?.retryCount, 1);
  assert.ok(retrying?.nextRetryAt);

  // Validate backoff delay
  assert.ok(nextRetryDelayMs > 0);
});

test("Engine - blocks mutation and isolates on permanent error", async (t) => {
  localStorage.clear();
  setStorageScope({ kind: "user", userId: "user_123" });
  await syncOutbox.initialize("user_123");

  const lease = new SyncLeaseManager("user_123", "tab-1");
  let engine: SyncEngine | null = null;

  t.after(() => {
    if (engine) engine.stop();
    lease.release();
  });

  await lease.acquire();

  const transport = new MockTransport();
  transport.shouldFail = true;
  transport.failStatus = 400; // Permanent error code

  const mutation: Omit<SyncMutation, "status" | "retryCount" | "nextRetryAt"> = {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440001",
    userId: "user_123",
    deviceId: "550e8400-e29b-41d4-a716-446655440000",
    domain: "bookmark",
    entityKey: "book1",
    operation: "upsert",
    payload: {
      bookmarkId: "b1",
      bookId: "book1",
      chapterId: "c1",
      chapterNumber: 1,
      paragraphIndex: 0,
      note: "",
      createdAt: new Date().toISOString(),
      isDeleted: false,
    },
    baseServerRevision: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await syncOutbox.enqueue("user_123", "tab-1", mutation as any);

  engine = new SyncEngine({
    userId: "user_123",
    tabId: "tab-1",
    outbox: syncOutbox,
    lease,
    transport,
    scheduler: {
      setTimeout: (cb: () => void) => {
        return setTimeout(cb, 0);
      },
      clearTimeout: (timer: any) => {
        clearTimeout(timer);
      },
    },
  });

  await engine.start();

  // Wait for the asynchronous engine loop to execute
  await new Promise((resolve) => setTimeout(resolve, 20));

  // Verify mutation is blocked
  const blocked = await syncOutbox.get("user_123", mutation.mutationId);
  assert.ok(blocked);
  assert.strictEqual(blocked?.status, "blocked");
  assert.strictEqual(blocked?.blockedReason, "permanent-error");
});

test("Engine - schedules retry and exposes retry-wait on transient pull failure", async (t) => {
  localStorage.clear();
  const userId = "user_123";
  const tabId = "tab-pull-transient";
  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);

  const lease = new SyncLeaseManager(userId, tabId);
  let engine: SyncEngine | null = null;
  t.after(() => {
    engine?.stop();
    lease.release();
  });
  await lease.acquire();

  const statuses: string[] = [];
  const scheduledDelays: number[] = [];
  engine = new SyncEngine({
    userId,
    tabId,
    outbox: syncOutbox,
    lease,
    transport: new PullFailingTransport(
      new SyncTransportError("transient", "temporary pull failure", 503)
    ),
    scheduler: {
      setTimeout: (cb: () => void, ms: number) => {
        scheduledDelays.push(ms);
        if (ms === 0) return setTimeout(cb, 0);
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
    },
    statusListener: (status) => statuses.push(status),
  });

  await engine.start();
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.ok(statuses.includes("retry-wait"));
  assert.ok(scheduledDelays.includes(10_000));
});

test("Engine - fails closed on pull contract failure", async (t) => {
  localStorage.clear();
  const userId = "user_123";
  const tabId = "tab-pull-contract";
  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);

  const lease = new SyncLeaseManager(userId, tabId);
  let engine: SyncEngine | null = null;
  t.after(() => {
    engine?.stop();
    lease.release();
  });
  await lease.acquire();

  const statuses: string[] = [];
  const scheduledDelays: number[] = [];
  engine = new SyncEngine({
    userId,
    tabId,
    outbox: syncOutbox,
    lease,
    transport: new PullFailingTransport(
      new SyncTransportError("contract", "invalid pull response", 502)
    ),
    scheduler: {
      setTimeout: (cb: () => void, ms: number) => {
        scheduledDelays.push(ms);
        if (ms === 0) return setTimeout(cb, 0);
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
    },
    statusListener: (status) => statuses.push(status),
  });

  await engine.start();
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.strictEqual(statuses.at(-1), "error");
  assert.ok(!scheduledDelays.includes(10_000));
});
