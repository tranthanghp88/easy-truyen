import { test } from "node:test";
import assert from "node:assert";
import { buildProcessingLeaseKey, setStorageScope } from "../../src/services/storageScope";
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

// Manual scheduling keeps navigation/retry tests independent of real timer races.
function controlledScheduler() {
  let sequence = 0;
  const jobs = new Map<number, { callback: () => void; delay: number }>();
  return {
    setTimeout(callback: () => void, delay: number) {
      const id = ++sequence;
      jobs.set(id, { callback, delay });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout(timer: ReturnType<typeof setTimeout>) {
      jobs.delete(timer as unknown as number);
    },
    delays: () => [...jobs.values()].map((job) => job.delay),
    async runNext() {
      const next = jobs.entries().next().value;
      assert.ok(next, "Engine must schedule its own next loop");
      jobs.delete(next[0]);
      next[1].callback();
      // All non-network work completes through microtasks before this turn.
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
  };
}

function navigationMutation(): Omit<SyncMutation, "status" | "retryCount" | "nextRetryAt"> {
  const timestamp = new Date().toISOString();
  return {
    formatVersion: 1,
    mutationId: "550e8400-e29b-41d4-a716-446655440011",
    userId: "user_123",
    deviceId: "550e8400-e29b-41d4-a716-446655440010",
    domain: "bookmark",
    entityKey: "550e8400-e29b-41d4-a716-446655440012",
    operation: "upsert",
    payload: {
      bookmarkId: "550e8400-e29b-41d4-a716-446655440012",
      bookId: "550e8400-e29b-41d4-a716-446655440013",
      chapterId: "550e8400-e29b-41d4-a716-446655440014",
      chapterNumber: 1,
      paragraphIndex: 0,
      note: "navigation recovery",
      createdAt: timestamp,
      isDeleted: false,
    },
    baseServerRevision: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

test("Engine - recovers a foreign syncing attempt after acquiring the expired lease", async (t) => {
  localStorage.clear();
  const userId = "user_123";
  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);
  const mutation = navigationMutation();
  await syncOutbox.enqueue(userId, "old-tab", mutation);
  await syncOutbox.markSyncing(userId, "old-tab", mutation.mutationId, "old-attempt");
  const oldLease = new SyncLeaseManager(userId, "old-tab");
  const lease = new SyncLeaseManager(userId, "new-tab");
  const scheduler = controlledScheduler();
  const transport = new MockTransport();
  transport.response = { status: "applied", serverRevision: 1, current: mutation.payload };
  const engine = new SyncEngine({ userId, tabId: "new-tab", outbox: syncOutbox, lease, transport, scheduler });
  t.after(() => { engine.stop(); oldLease.release(); lease.release(); });
  await oldLease.acquire();
  await engine.start();
  await scheduler.runNext();
  assert.strictEqual((await syncOutbox.get(userId, mutation.mutationId))?.status, "syncing");
  assert.strictEqual(transport.sentMutations.length, 0);
  assert.deepStrictEqual(scheduler.delays(), [5000]);

  const key = buildProcessingLeaseKey(userId);
  const previousLease = JSON.parse(localStorage.getItem(key)!);
  localStorage.setItem(key, JSON.stringify({ ...previousLease, expiresAt: new Date(Date.now() - 1).toISOString() }));
  await scheduler.runNext();
  assert.strictEqual(transport.sentMutations.length, 1);
  assert.strictEqual(transport.sentMutations[0].mutationId, mutation.mutationId);
  assert.strictEqual(await syncOutbox.get(userId, mutation.mutationId), undefined);
});

test("Engine - stops without sending or retaining its lease if acquisition recovery fails", async (t) => {
  localStorage.clear();
  const userId = "user_123";
  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);
  const mutation = navigationMutation();
  await syncOutbox.enqueue(userId, "tab-1", mutation);
  const before = await syncOutbox.get(userId, mutation.mutationId);
  let recoveries = 0;
  let readyReads = 0;
  const outbox = {
    ...syncOutbox,
    async recoverInterrupted(uid: string, tabId: string) {
      if (++recoveries === 2) throw new Error("injected recovery read-back failure");
      return syncOutbox.recoverInterrupted(uid, tabId);
    },
    async listReady(uid: string, now: Date) {
      readyReads++;
      return syncOutbox.listReady(uid, now);
    },
  };
  const lease = new SyncLeaseManager(userId, "tab-1");
  const scheduler = controlledScheduler();
  const transport = new MockTransport();
  const engine = new SyncEngine({ userId, tabId: "tab-1", outbox, lease, transport, scheduler });
  t.after(() => { engine.stop(); lease.release(); });
  await engine.start();
  await scheduler.runNext();
  assert.strictEqual(recoveries, 2);
  assert.strictEqual(readyReads, 0);
  assert.strictEqual(transport.sentMutations.length, 0);
  assert.strictEqual(engine.getStatus(), "error");
  assert.strictEqual(lease.hasLease(), false);
  assert.deepStrictEqual(await syncOutbox.get(userId, mutation.mutationId), before);
  engine.triggerOnline();
  assert.deepStrictEqual(scheduler.delays(), []);
});

test("Engine - does not read or send after stop during acquisition recovery", async (t) => {
  localStorage.clear();
  const userId = "user_123";
  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);
  const mutation = navigationMutation();
  await syncOutbox.enqueue(userId, "tab-1", mutation);
  const before = await syncOutbox.get(userId, mutation.mutationId);
  let releaseRecovery!: () => void;
  const pendingRecovery = new Promise<void>((resolve) => { releaseRecovery = resolve; });
  let recoveries = 0;
  let readyReads = 0;
  const outbox = {
    ...syncOutbox,
    async recoverInterrupted(uid: string, tabId: string) {
      if (++recoveries === 2) return pendingRecovery;
      return syncOutbox.recoverInterrupted(uid, tabId);
    },
    async listReady(uid: string, now: Date) {
      readyReads++;
      return syncOutbox.listReady(uid, now);
    },
  };
  const lease = new SyncLeaseManager(userId, "tab-1");
  const scheduler = controlledScheduler();
  const transport = new MockTransport();
  const engine = new SyncEngine({ userId, tabId: "tab-1", outbox, lease, transport, scheduler });
  t.after(() => { releaseRecovery(); engine.stop(); lease.release(); });
  await engine.start();
  await scheduler.runNext();
  assert.strictEqual(recoveries, 2);
  engine.stop();
  releaseRecovery();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.strictEqual(readyReads, 0);
  assert.strictEqual(transport.sentMutations.length, 0);
  assert.strictEqual(engine.getStatus(), "idle");
  assert.strictEqual(lease.hasLease(), false);
  assert.deepStrictEqual(await syncOutbox.get(userId, mutation.mutationId), before);
  assert.deepStrictEqual(scheduler.delays(), []);
});

for (const kind of ["transport", "native"] as const) {
  test(`Engine - retries active ${kind} abort without an external wake-up`, async (t) => {
    localStorage.clear();
    const userId = "user_123";
    setStorageScope({ kind: "user", userId });
    await syncOutbox.initialize(userId);
    const mutation = navigationMutation();
    await syncOutbox.enqueue(userId, "tab-1", mutation);
    const lease = new SyncLeaseManager(userId, "tab-1");
    const scheduler = controlledScheduler();
    let now = Date.now();
    let attempts = 0;
    const transport: SyncTransport = {
      supports: () => true,
      async send(sent) {
        assert.strictEqual(sent.mutationId, mutation.mutationId);
        if (++attempts === 1) {
          if (kind === "transport") throw new SyncTransportError("aborted", "request aborted");
          const error = new Error("request aborted");
          error.name = "AbortError";
          throw error;
        }
        return { status: "applied", serverRevision: 1, current: sent.payload };
      },
    };
    const engine = new SyncEngine({
      userId, tabId: "tab-1", outbox: syncOutbox, lease, transport, scheduler,
      random: () => 0.5, clock: { now: () => new Date(now) },
    });
    t.after(() => { engine.stop(); lease.release(); });
    await engine.start();
    await scheduler.runNext();
    const queued = await syncOutbox.get(userId, mutation.mutationId);
    assert.strictEqual(queued?.status, "pending");
    assert.strictEqual(queued?.processingAttemptId, undefined);
    assert.strictEqual(queued?.retryCount, 1);
    assert.ok(queued?.nextRetryAt);
    assert.strictEqual(engine.getStatus(), "retry-wait");
    assert.deepStrictEqual(scheduler.delays(), [1000]);
    assert.strictEqual(attempts, 1);
    now = Date.parse(queued.nextRetryAt);
    await scheduler.runNext();
    assert.strictEqual(attempts, 2);
    assert.strictEqual(await syncOutbox.get(userId, mutation.mutationId), undefined);
  });
}

test("Engine - shutdown abort preserves the intent without scheduling a retry", async (t) => {
  localStorage.clear();
  const userId = "user_123";
  setStorageScope({ kind: "user", userId });
  await syncOutbox.initialize(userId);
  const mutation = navigationMutation();
  await syncOutbox.enqueue(userId, "tab-1", mutation);
  const lease = new SyncLeaseManager(userId, "tab-1");
  const scheduler = controlledScheduler();
  let attempts = 0;
  const transport: SyncTransport = {
    supports: () => true,
    send(_mutation, signal) {
      attempts++;
      return new Promise<SyncTransportResult>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new SyncTransportError("aborted", "shutdown")), { once: true });
      });
    },
  };
  const engine = new SyncEngine({ userId, tabId: "tab-1", outbox: syncOutbox, lease, transport, scheduler });
  t.after(() => { engine.stop(); lease.release(); });
  await engine.start();
  await scheduler.runNext();
  assert.strictEqual((await syncOutbox.get(userId, mutation.mutationId))?.status, "syncing");
  engine.stop();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const queued = await syncOutbox.get(userId, mutation.mutationId);
  assert.strictEqual(queued?.status, "pending");
  assert.strictEqual(queued?.retryCount, 0);
  assert.deepStrictEqual(queued?.payload, mutation.payload);
  assert.strictEqual(attempts, 1);
  assert.deepStrictEqual(scheduler.delays(), []);
});
