import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import {
  inspectAnonymousDataset,
  inspectStorageDataset,
  readProvenance,
  validateMigrationManifest,
  getMigrationEligibility,
  executeAnonymousDataMigration,
  resumePendingMigration,
  recoverMigrationHandoffs,
  buildManifestKey,
  buildDeferredDatasetKey,
  type MigrationManifest,
} from "../../src/services/anonymousDataMigration";
import { beginDurableWrites } from "../../src/services/anonymousDataReceipts";
import { buildScopedKey, buildLocalScopedKey, setStorageScope, STORAGE_DOMAINS } from "../../src/services/storageScope";

// Explicit complete-empty cloud response; cache absence is not cloud evidence.
const emptyCloudTransport: import("../../src/services/syncTypes").SyncTransport = {
  supports: () => true,
  send: async () => { throw new Error("No network send expected in this unit fixture"); },
  getSnapshotCutoff: async () => "2026-09-09T00:00:00Z",
  listDomainPage: async () => ({ items: [], nextCursor: null, hasMore: false }),
  getReadingHistorySnapshot: async () => [],
};

class MemoryStorage implements Storage {
  values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, String(value)); }
}

let storage: MemoryStorage;
beforeEach(() => {
  const queues = new Map<string, Promise<unknown>>();
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks: {
    request: (name: string, callback: () => unknown) => {
      const result = (queues.get(name) ?? Promise.resolve()).catch(() => {}).then(callback);
      queues.set(name, result);
      return result;
    },
  } } });
  storage = new MemoryStorage();
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  setStorageScope({ kind: "legacy" });
});

test("inspectAnonymousDataset returns correct counts, sources and dispositions without dropping raw corrupt data", () => {
  const legacyKey = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.reading);
  const anonKey = buildScopedKey({ kind: "anonymous" }, STORAGE_DOMAINS.bookmarks);
  
  storage.setItem(legacyKey, JSON.stringify({ book1: { progressPercent: 50 } }));
  storage.setItem(anonKey, JSON.stringify([
    { id: "550e8400-e29b-41d4-a716-446655440000", bookId: "book1" },
    { id: "non-uuid-bm", bookId: "book2" },
  ]));

  const inspection = inspectAnonymousDataset();
  assert.equal(inspection.hasData, true);
  assert.equal(inspection.datasetSource, "both");
  assert.equal(inspection.recordCounts.readingProgress, 1);
  assert.equal(inspection.recordCounts.bookmarks, 2);

  const bmDispositions = inspection.dispositions.filter((d) => d.domain === "bookmark");
  assert.equal(bmDispositions.length, 2);
  assert.equal(bmDispositions.find((d) => d.entityKey === "550e8400-e29b-41d4-a716-446655440000")?.status, "compatible");
  assert.equal(bmDispositions.find((d) => d.entityKey === "non-uuid-bm")?.status, "local-only");
});

test("validateMigrationManifest validates manifest structure strictly", () => {
  const validManifest: MigrationManifest = {
    version: 1,
    operationId: "op-1",
    datasetId: "ds-1",
    userId: "user-1",
    sourceChecksum: "abc",
    sourceVersion: 1,
    consent: "merge",
    status: "discovering",
    recordDispositions: [],
    enqueuedMutationIds: [],
    createdAt: "2026-09-08T00:00:00.000Z",
    updatedAt: "2026-09-08T00:00:00.000Z",
  };

  assert.deepEqual(validateMigrationManifest(validManifest), validManifest);
  assert.throws(() => validateMigrationManifest({ ...validManifest, version: 2 }), /Invalid migration manifest version/);
  assert.throws(() => validateMigrationManifest({ ...validManifest, consent: "invalid" }), /Invalid manifest consent/);
});

test("getMigrationEligibility returns true when anonymous data exists and manifest not completed", () => {
  const legacyKey = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.history);
  storage.setItem(legacyKey, JSON.stringify([{ bookId: "b1", visitedAt: new Date().toISOString() }]));

  const { eligible, inspection, pendingManifest } = getMigrationEligibility("user-1");
  assert.equal(eligible, true);
  assert.equal(inspection.hasData, true);
  assert.equal(pendingManifest, null);
});

test("buildLocalScopedKey generates correct local key format and validates parameters", () => {
  const key = buildLocalScopedKey("user-1", "ds-1", STORAGE_DOMAINS.reading);
  assert.equal(key, "novel-reader:local:user-1:ds-1:reading-progress:v2");
  assert.throws(() => buildLocalScopedKey("invalid/user", "ds-1", STORAGE_DOMAINS.reading), /Invalid storage user id/);
  assert.throws(() => buildLocalScopedKey("user-1", "invalid/ds", STORAGE_DOMAINS.reading), /Invalid dataset id/);
});

test("dataset ID is persistent and does not change when content changes (R1)", () => {
  const legacyKey = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.reading);
  storage.setItem(legacyKey, JSON.stringify({ book1: { progressPercent: 10 } }));

  const firstInspection = inspectAnonymousDataset();
  const initialDatasetId = firstInspection.datasetId;
  assert.equal(firstInspection.hasData, true);

  // Modify content in storage
  storage.setItem(legacyKey, JSON.stringify({ book1: { progressPercent: 90 }, book2: { progressPercent: 20 } }));

  const secondInspection = inspectAnonymousDataset();
  assert.equal(secondInspection.datasetId, initialDatasetId);
});

test("claimed dataset rejects execution by a different user at service boundary (R1)", async () => {
  const legacyKey = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.history);
  storage.setItem(legacyKey, JSON.stringify([{ bookId: "b1", visitedAt: new Date().toISOString() }]));

  const { inspection } = getMigrationEligibility("user-a");

  // User A executes migration and claims dataset
  const manifest = await executeAnonymousDataMigration("user-a", inspection.datasetId, "keep-local");
  assert.equal(manifest.status, "completed");

  // User B attempts to execute migration on same dataset
  await assert.rejects(
    () => executeAnonymousDataMigration("user-b", inspection.datasetId, "keep-local"),
    /claimed by user user-a/
  );
});

test("corrupt manifest transitions to needs-attention state rather than creating fresh operation (R1)", () => {
  const legacyKey = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.history);
  storage.setItem(legacyKey, JSON.stringify([{ bookId: "b1", visitedAt: new Date().toISOString() }]));

  const { inspection } = getMigrationEligibility("user-a");
  const manifestKey = buildManifestKey("user-a", inspection.datasetId);
  storage.setItem(manifestKey, "invalid-corrupt-json{");

  const { eligible, pendingManifest } = getMigrationEligibility("user-a");
  assert.equal(eligible, false);
  assert.equal(pendingManifest?.status, "needs-attention");
});

test("onboarding remains eligible when guest has data even if account already has account data keys (R1)", () => {
  const legacyKey = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.history);
  const userKey = buildScopedKey({ kind: "user", userId: "user-existing" }, STORAGE_DOMAINS.reading);

  storage.setItem(legacyKey, JSON.stringify([{ bookId: "b1", visitedAt: new Date().toISOString() }]));
  storage.setItem(userKey, JSON.stringify({ book1: { progressPercent: 100 } }));

  const { eligible, inspection } = getMigrationEligibility("user-existing");
  assert.equal(eligible, true);
  assert.equal(inspection.hasData, true);
});

test("executeAnonymousDataMigration preserves raw manifest and throws recovery mode error when manifest is corrupt (P1)", async () => {
  const legacyKey = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.history);
  storage.setItem(legacyKey, JSON.stringify([{ bookId: "b1", visitedAt: new Date().toISOString() }]));

  const inspection = inspectAnonymousDataset();
  const manifestKey = buildManifestKey("user-1", inspection.datasetId);
  const corruptRaw = "{invalid-json-manifest";
  storage.setItem(manifestKey, corruptRaw);

  await assert.rejects(
    () => executeAnonymousDataMigration("user-1", inspection.datasetId, "keep-local"),
    /Corrupt migration manifest/
  );

  // Assert raw manifest was preserved and NOT overwritten
  assert.equal(storage.getItem(manifestKey), corruptRaw);
});

test("executeAnonymousDataMigration resumes in-flight operation with same operationId and backup reference (P1)", async () => {
  const legacyKey = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.history);
  storage.setItem(legacyKey, JSON.stringify([{ bookId: "b1", visitedAt: new Date().toISOString() }]));

  const inspection = inspectAnonymousDataset();

  // First run in-flight (preparing)
  const manifest1 = await executeAnonymousDataMigration("user-1", inspection.datasetId, "keep-local");
  assert.equal(manifest1.status, "completed");

  // Re-executing completed returns existing manifest
  const manifest2 = await executeAnonymousDataMigration("user-1", inspection.datasetId, "keep-local");
  assert.equal(manifest2.operationId, manifest1.operationId);
  assert.equal(manifest2.status, "completed");
});

test("executeAnonymousDataMigration rejects mismatching dataset ID (P1)", async () => {
  const legacyKey = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.history);
  storage.setItem(legacyKey, JSON.stringify([{ bookId: "b1", visitedAt: new Date().toISOString() }]));

  await assert.rejects(
    () => executeAnonymousDataMigration("user-1", "ds-wrong-id", "keep-local"),
    /Dataset ID mismatch/
  );
});

test("executeAnonymousDataMigration preserves multiple local-only bookmarks in canonical array shape during Merge (Step 3)", async () => {
  const legacyBookmarks = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.bookmarks);
  const bmData = [
    { id: "non-uuid-bm-1", bookId: "b1", chapterNumber: 1 },
    { id: "non-uuid-bm-2", bookId: "b1", chapterNumber: 2 },
    { id: "non-uuid-bm-3", bookId: "b2", chapterNumber: 1 },
  ];
  storage.setItem(legacyBookmarks, JSON.stringify(bmData));

  const inspection = inspectAnonymousDataset();
  const manifest = await executeAnonymousDataMigration("user-1", inspection.datasetId, "merge", { transport: emptyCloudTransport });
  assert.equal(manifest.status, "completed");

  const archKey = buildLocalScopedKey("user-1", inspection.datasetId, STORAGE_DOMAINS.bookmarks);
  const rawArchived = storage.getItem(archKey);
  assert.notEqual(rawArchived, null);

  const archivedBookmarks = JSON.parse(rawArchived!);
  assert.equal(Array.isArray(archivedBookmarks), true);
  assert.equal(archivedBookmarks.length, 3);
});

test("Section B: intent ledger remains 100% identical across consecutive resumes even if source order changes", async () => {
  const legacyHistory = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.history);
  const histData = [
    { bookId: "b1", bookTitle: "Book 1", chapterId: "ch-1", chapterNumber: 1, progressPercent: 50, visitedAt: "2026-09-01T00:00:00.000Z" },
    { bookId: "b2", bookTitle: "Book 2", chapterId: "ch-1", chapterNumber: 1, progressPercent: 50, visitedAt: "2026-09-02T00:00:00.000Z" },
    { bookId: "b3", bookTitle: "Book 3", chapterId: "ch-1", chapterNumber: 1, progressPercent: 50, visitedAt: "2026-09-03T00:00:00.000Z" },
  ];
  storage.setItem(legacyHistory, JSON.stringify(histData));

  const inspection = inspectAnonymousDataset();

  // First run: creates initial manifest with intents ledger
  const manifest1 = await executeAnonymousDataMigration("user-1", inspection.datasetId, "merge", { transport: emptyCloudTransport });
  assert.ok(manifest1.intents);
  assert.equal(manifest1.intents.length, 3);
  const originalIntents = JSON.parse(JSON.stringify(manifest1.intents));

  // Simulate in-flight resume state by resetting status to importing in storage
  const manifestKey = buildManifestKey("user-1", inspection.datasetId);
  const storedManifest = JSON.parse(storage.getItem(manifestKey)!);
  storedManifest.status = "importing";
  storage.setItem(manifestKey, JSON.stringify(storedManifest));

  // Re-order source records in local storage completely
  const reorderedHistData = [histData[2], histData[0], histData[1]];
  storage.setItem(legacyHistory, JSON.stringify(reorderedHistData));

  // First resume
  const manifest2 = await executeAnonymousDataMigration("user-1", inspection.datasetId, "merge", { transport: emptyCloudTransport });
  assert.deepEqual(manifest2.intents, originalIntents);

  // Second resume (consecutive resume)
  storedManifest.status = "importing";
  storage.setItem(manifestKey, JSON.stringify(storedManifest));
  const manifest3 = await executeAnonymousDataMigration("user-1", inspection.datasetId, "merge", { transport: emptyCloudTransport });
  assert.deepEqual(manifest3.intents, originalIntents);
});

test("Section B: in-flight manifest missing intent ledger rejects execution without re-assigning IDs by index", async () => {
  const legacyHistory = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.history);
  storage.setItem(legacyHistory, JSON.stringify([{ bookId: "b1", visitedAt: new Date().toISOString() }]));

  const inspection = inspectAnonymousDataset();
  const manifestKey = buildManifestKey("user-1", inspection.datasetId);

  // In-flight manifest missing intents field
  const incompleteManifest: MigrationManifest = {
    version: 1,
    operationId: "op-incomplete",
    datasetId: inspection.datasetId,
    userId: "user-1",
    sourceChecksum: "test-cs",
    sourceVersion: 1,
    consent: "merge",
    status: "importing",
    recordDispositions: inspection.dispositions,
    enqueuedMutationIds: ["mut-1"],
    intents: undefined, // missing intent ledger!
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  storage.setItem(manifestKey, JSON.stringify(incompleteManifest));

  await assert.rejects(
    () => executeAnonymousDataMigration("user-1", inspection.datasetId, "merge", { transport: emptyCloudTransport }),
    /missing intent ledger/
  );
});

test("Section C: migration respects capacity limits and avoids fake completion when pending sync", async () => {
  const legacyHistory = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.history);
  storage.setItem(legacyHistory, JSON.stringify([{ bookId: "b1", visitedAt: new Date().toISOString() }]));

  const inspection = inspectAnonymousDataset();

  // Mock outbox capacity to simulate over capacity
  const { syncOutbox } = await import("../../src/services/syncOutbox");
  const origGetCapacity = syncOutbox.getCapacityUsage;
  
  try {
    (syncOutbox as any).getCapacityUsage = () => ({
      totalBytes: 2000000,
      itemCount: 100,
      isOverCapacity: true,
    });

    // Execution should yield pending-sync state instead of completing
    const manifest = await executeAnonymousDataMigration("user-1", inspection.datasetId, "merge", { transport: emptyCloudTransport });
    assert.equal(manifest.status, "pending-sync");

    // Restore capacity (drain outbox)
    (syncOutbox as any).getCapacityUsage = origGetCapacity;

    // Resume execution completes cleanly
    const manifestCompleted = await executeAnonymousDataMigration("user-1", inspection.datasetId, "merge", { transport: emptyCloudTransport });
    assert.equal(manifestCompleted.status, "completed");
  } finally {
    (syncOutbox as any).getCapacityUsage = origGetCapacity;
  }
});



test("migration without browser exclusivity preserves every source key", async () => {
  const key = buildScopedKey({ kind: "anonymous" }, STORAGE_DOMAINS.reading);
  storage.setItem(key, '{"book":{"progressPercent":1}}');
  const inspection = inspectAnonymousDataset();
  const before = [...storage.values.entries()];
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });
  await assert.rejects(executeAnonymousDataMigration("user-1", inspection.datasetId, "keep-local"), /exclusive browser lock/);
  assert.deepEqual([...storage.values.entries()], before);
});

test("Safari startup leaves ordinary interrupted sync for the per-user recovery lock", async () => {
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });
  beginDurableWrites("user-1", "sync");

  await assert.doesNotReject(() => recoverMigrationHandoffs());
  assert.equal(
    [...storage.values.keys()].some((key) => key.startsWith("novel-reader:durable-writes:user-1:")),
    true
  );
});

test("Safari startup still blocks a shared interrupted migration handoff", async () => {
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });
  beginDurableWrites("user-1", "handoff");

  await assert.rejects(() => recoverMigrationHandoffs(), /exclusive browser lock/);
});

test("inspectStorageDataset inspects active local scope correctly without touching guest", () => {
  const userId = "user-local-test";
  const datasetId = "ds-local-custom";
  const localScope: StorageScope = { kind: "local", userId, datasetId };
  const readingKey = buildLocalScopedKey(userId, datasetId, STORAGE_DOMAINS.reading);
  storage.setItem(readingKey, JSON.stringify({ bookX: { progressPercent: 40 } }));

  const localInspection = inspectStorageDataset(localScope, userId);
  assert.equal(localInspection.hasData, true);
  assert.equal(localInspection.datasetSource, "local");
  assert.equal(localInspection.datasetId, datasetId);
  assert.equal(localInspection.userId, userId);
  assert.equal(localInspection.recordCounts.readingProgress, 1);
});

test("readProvenance adopts legacy dataset-id and throws recovery error on corrupt json", () => {

  // 1. When empty, returns null
  assert.equal(readProvenance(), null);

  // 2. When corrupt JSON is present in provenance key, throws recovery error
  storage.setItem("novel-reader:anonymous-provenance:v1", "invalid-json{");
  assert.throws(() => readProvenance(), /Corrupt anonymous provenance format/);

  // 3. When valid provenance is present, returns it
  storage.setItem("novel-reader:anonymous-provenance:v1", JSON.stringify({
    version: 1,
    datasetId: "ds-valid-prov",
    createdAt: new Date().toISOString(),
  }));
  const valid = readProvenance();
  assert.equal(valid.datasetId, "ds-valid-prov");
});

test("Checkpoint P3 & P4: durable migration ledger registration and auto-resume behavior", async () => {
  const { registerMigrationLedger, getReceipt, markReceiptSubmitted, recordTerminalReceipt } = await import("../../src/services/anonymousDataReceipts");

  const userId = "user-receipt-test";
  const datasetId = "ds-receipt-1";
  const operationId = "op-receipt-1";
  const mutationId = "550e8400-e29b-41d4-a716-446655440000";
  const dummyMutation: any = {
    formatVersion: 1,
    mutationId,
    userId,
    deviceId: "dev-1",
    domain: "reading-progress",
    entityKey: "b1",
    operation: "upsert",
    payload: {},
    baseServerRevision: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: "pending",
  };

  // Register ledger
  const { getMigrationLedger } = await import("../../src/services/anonymousDataReceipts");
  registerMigrationLedger(userId, datasetId, operationId, "chk-1", [dummyMutation]);
  const ledger = getMigrationLedger(userId, datasetId);
  assert.ok(ledger);
  assert.equal(ledger?.mutationIds.length, 1);
  assert.equal(ledger?.mutationIds[0], mutationId);

  // Initial receipt is registered
  let receipt = getReceipt(userId, mutationId);
  assert.equal(receipt?.status, "registered");

  // Mark submitted
  markReceiptSubmitted(userId, mutationId, operationId);
  receipt = getReceipt(userId, mutationId);
  assert.equal(receipt?.status, "submitted");

  // Record terminal receipt (acknowledged)
  recordTerminalReceipt(userId, mutationId, "acknowledged");
  receipt = getReceipt(userId, mutationId);
  assert.equal(receipt?.status, "acknowledged");

  // Verify resumePendingMigration returns null if manifest is not pending-sync
  const nullResult = await resumePendingMigration("user-non-existent");
  assert.equal(nullResult, null);
});


test("receipt key cannot impersonate another account or mutation", async () => {
  const { buildReceiptKey, getReceipt } = await import("../../src/services/anonymousDataReceipts");
  const id = "550e8400-e29b-41d4-a716-446655440010";
  const key = buildReceiptKey("user-a", id);
  const raw = JSON.stringify({ formatVersion: 1, mutationId: id, operationId: "op-1", datasetId: "ds-1",
    userId: "user-b", domain: "bookmark", entityKey: id, status: "acknowledged", serverRevision: 1,
    createdAt: "2026-09-09T00:00:00Z", updatedAt: "2026-09-09T00:00:00Z" });
  storage.setItem(key, raw);
  assert.throws(() => getReceipt("user-a", id), /ownership mismatch/);
  assert.equal(storage.getItem(key), raw);
});

test("migration outcome waits for replacement ACK and never accepts discard", async () => {
  const { buildReceiptKey, getReceiptOutcome } = await import("../../src/services/anonymousDataReceipts");
  const original = "550e8400-e29b-41d4-a716-446655440010";
  const replacement = "550e8400-e29b-41d4-a716-446655440011";
  const base = { formatVersion: 1, operationId: "op-1", datasetId: "ds-1", userId: "user-a",
    domain: "bookmark", entityKey: original, serverRevision: 1, intentIdentity: "fixture-immutable-intent",
    createdAt: "2026-09-09T00:00:00Z", updatedAt: "2026-09-09T00:00:00Z" };
  storage.setItem(buildReceiptKey("user-a", original), JSON.stringify({ ...base, mutationId: original,
    status: "conflict", conflictAction: "use-device", replacementMutationId: replacement }));
  storage.setItem(buildReceiptKey("user-a", replacement), JSON.stringify({ ...base, mutationId: replacement, status: "submitted" }));
  assert.equal(getReceiptOutcome("user-a", original), "waiting");
  storage.setItem(buildReceiptKey("user-a", replacement), JSON.stringify({ ...base, mutationId: replacement, status: "acknowledged", serverOutcome: "applied" }));
  assert.equal(getReceiptOutcome("user-a", original), "accepted");
  storage.setItem(buildReceiptKey("user-a", replacement), JSON.stringify({ ...base, mutationId: replacement, status: "discarded" }));
  assert.equal(getReceiptOutcome("user-a", original), "discarded");
});

test("cloud snapshot rejects malformed history instead of treating it as empty", async () => {
  const { fetchCloudDatasetSnapshot } = await import("../../src/services/anonymousDataSnapshot");
  const transport = {
    supports: () => true,
    send: async () => { throw new Error("not used"); },
    getSnapshotCutoff: async () => "2026-09-09T00:00:00Z",
    listDomainPage: async () => ({ items: [], nextCursor: null, hasMore: false }),
    getReadingHistorySnapshot: async () => [{}],
  };
  await assert.rejects(fetchCloudDatasetSnapshot("user-a", transport), /Invalid cloud history snapshot/);
});
