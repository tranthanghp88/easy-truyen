import { test } from "node:test";
import assert from "node:assert";
import { setStorageScope } from "../../src/services/storageScope";
import { SyncLeaseManager } from "../../src/services/syncLease";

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

test("Lease - acquires lease successfully", async () => {
  localStorage.clear();
  setStorageScope({ kind: "user", userId: "user_123" });

  const manager = new SyncLeaseManager("user_123", "tab-1");
  const acquired = await manager.acquire();
  assert.strictEqual(acquired, true);
  assert.strictEqual(manager.hasLease(), true);

  manager.release();
});

test("Lease - prevents acquisition by another tab if active lease exists", async () => {
  localStorage.clear();
  setStorageScope({ kind: "user", userId: "user_123" });

  const manager1 = new SyncLeaseManager("user_123", "tab-1");
  const manager2 = new SyncLeaseManager("user_123", "tab-2");

  const acq1 = await manager1.acquire();
  assert.strictEqual(acq1, true);

  // Tab 2 should fail to acquire since Tab 1 holds it
  const acq2 = await manager2.acquire();
  assert.strictEqual(acq2, false);

  manager1.release();
});

test("Lease - prevents a duplicate manager in the same tab from rotating a live token", async () => {
  localStorage.clear();
  setStorageScope({ kind: "user", userId: "user_123" });

  const manager1 = new SyncLeaseManager("user_123", "tab-1");
  const duplicateManager = new SyncLeaseManager("user_123", "tab-1");

  assert.strictEqual(await manager1.acquire(), true);
  const originalToken = manager1.getCurrentToken();
  assert.ok(originalToken);

  assert.strictEqual(await duplicateManager.acquire(), false);
  assert.strictEqual(manager1.hasLease(), true);
  assert.strictEqual(manager1.getCurrentToken(), originalToken);

  manager1.release();
});

test("Lease - another tab can acquire after expiration", async () => {
  localStorage.clear();
  setStorageScope({ kind: "user", userId: "user_123" });

  const manager1 = new SyncLeaseManager("user_123", "tab-1");
  const manager2 = new SyncLeaseManager("user_123", "tab-2");

  await manager1.acquire();

  // Set the lease expiration date back in time manually
  const leaseKey = `novel-reader:user:user_123:sync-lease:v1`;
  const raw = localStorage.getItem(leaseKey);
  assert.ok(raw);
  const lease = JSON.parse(raw);
  lease.expiresAt = new Date(Date.now() - 1000).toISOString(); // expired 1s ago
  localStorage.setItem(leaseKey, JSON.stringify(lease));

  // Tab 2 should now succeed to acquire lease
  const acq2 = await manager2.acquire();
  assert.strictEqual(acq2, true);

  // A stale page must not release the successor's token.
  const successorToken = manager2.getCurrentToken();
  manager1.release();
  assert.strictEqual(manager2.hasLease(), true);
  assert.strictEqual(manager2.getCurrentToken(), successorToken);
  manager2.release();
});

for (const eventName of ["pagehide", "beforeunload"] as const) {
  test(`Lease - releases on ${eventName} and can acquire again`, async (t) => {
    localStorage.clear();
    setStorageScope({ kind: "user", userId: "user_123" });
    const previousWindow = global.window;
    const events = new EventTarget();
    global.window = events as unknown as Window & typeof globalThis;
    const manager = new SyncLeaseManager("user_123", "tab-navigation");
    t.after(() => { manager.release(); global.window = previousWindow; });
    assert.strictEqual(await manager.acquire(), true);
    const previousToken = manager.getCurrentToken();
    events.dispatchEvent(new Event(eventName));
    assert.strictEqual(manager.hasLease(), false);
    assert.strictEqual(localStorage.getItem("novel-reader:user:user_123:sync-lease:v1"), null);
    // Covers a restored page or a canceled navigation obtaining a new token.
    assert.strictEqual(await manager.acquire(), true);
    assert.notStrictEqual(manager.getCurrentToken(), previousToken);
    events.dispatchEvent(new Event(eventName));
    assert.strictEqual(manager.hasLease(), false);
  });
}

test("Lease - pauses heartbeat when document is hidden and renews immediately when visible", async (t) => {
  localStorage.clear();
  setStorageScope({ kind: "user", userId: "user_123" });

  const previousWindow = global.window;
  const previousDocument = global.document;
  const winEvents = new EventTarget();
  const docEvents = new EventTarget() as EventTarget & { visibilityState: string };
  docEvents.visibilityState = "visible";

  global.window = winEvents as unknown as Window & typeof globalThis;
  global.document = docEvents as unknown as Document;

  const manager = new SyncLeaseManager("user_123", "tab-visibility");
  t.after(() => {
    manager.release();
    global.window = previousWindow;
    global.document = previousDocument;
  });

  assert.strictEqual(await manager.acquire(), true);
  assert.notStrictEqual((manager as unknown as { heartbeatTimer: unknown }).heartbeatTimer, null);

  docEvents.visibilityState = "hidden";
  docEvents.dispatchEvent(new Event("visibilitychange"));
  assert.strictEqual((manager as unknown as { heartbeatTimer: unknown }).heartbeatTimer, null);

  const leaseKey = "novel-reader:user:user_123:sync-lease:v1";
  const beforeVisible = JSON.parse(localStorage.getItem(leaseKey) || "{}") as { heartbeatAt: string };
  await new Promise((resolve) => setTimeout(resolve, 15));

  docEvents.visibilityState = "visible";
  docEvents.dispatchEvent(new Event("visibilitychange"));
  assert.notStrictEqual((manager as unknown as { heartbeatTimer: unknown }).heartbeatTimer, null);
  const afterVisible = JSON.parse(localStorage.getItem(leaseKey) || "{}") as { heartbeatAt: string };
  assert.ok(Date.parse(afterVisible.heartbeatAt) >= Date.parse(beforeVisible.heartbeatAt));
});
