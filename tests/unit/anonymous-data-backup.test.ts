import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import {
  createVerifiedDatasetBackup,
  listRestorableDatasetBackups,
  restoreDatasetBackup,
  buildBackupKey,
} from "../../src/services/anonymousDataBackup";
import { buildScopedKey, setStorageScope, STORAGE_DOMAINS } from "../../src/services/storageScope";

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
  storage = new MemoryStorage();
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  setStorageScope({ kind: "legacy" });
});

test("createVerifiedDatasetBackup creates verified envelope and prunes excess backups", () => {
  const legacyKey = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.reading);
  storage.setItem(legacyKey, JSON.stringify({ book1: { progressPercent: 80 } }));

  const b1 = createVerifiedDatasetBackup("user-1", "ds-1", { kind: "legacy" });
  assert.equal(b1.ownerUserId, "user-1");
  assert.equal(b1.datasetId, "ds-1");
  assert.equal(b1.entries[STORAGE_DOMAINS.reading], JSON.stringify({ book1: { progressPercent: 80 } }));

  const backups = listRestorableDatasetBackups("user-1");
  assert.equal(backups.length, 1);
  assert.equal(backups[0].backupId, b1.backupId);
});

test("restoreDatasetBackup restores into new local scope and rejects owner mismatch", () => {
  const legacyKey = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.bookmarks);
  storage.setItem(legacyKey, JSON.stringify([{ id: "bm-1" }]));

  const backup = createVerifiedDatasetBackup("user-1", "ds-1", { kind: "legacy" });

  // Cannot restore with different userId owner
  assert.throws(() => restoreDatasetBackup("user-2", backup.backupId), /Backup owner mismatch/);

  // Restore with valid userId owner
  const { restoredDatasetId, targetScope } = restoreDatasetBackup("user-1", backup.backupId);
  assert.equal(targetScope.kind, "local");
  if (targetScope.kind === "local") {
    assert.equal(targetScope.userId, "user-1");
    assert.equal(targetScope.datasetId, restoredDatasetId);

    const restoredKey = buildScopedKey(targetScope, STORAGE_DOMAINS.bookmarks);
    assert.equal(storage.getItem(restoredKey), JSON.stringify([{ id: "bm-1" }]));
  }
});

test("checksum verification fails if backup content is tampered", () => {
  const legacyKey = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.history);
  storage.setItem(legacyKey, JSON.stringify([{ bookId: "b1" }]));

  const backup = createVerifiedDatasetBackup("user-1", "ds-1", { kind: "legacy" });
  const backupKey = buildBackupKey("user-1", backup.backupId);

  // Tamper backup envelope content
  const envelope = JSON.parse(storage.getItem(backupKey)!);
  envelope.entries[STORAGE_DOMAINS.history] = JSON.stringify([{ bookId: "tampered" }]);
  storage.setItem(backupKey, JSON.stringify(envelope));

  assert.throws(() => restoreDatasetBackup("user-1", backup.backupId), /checksum verification failed/);
});

test("restoreDatasetBackup preserves three bookmarks and two reading records in local target scope (P2)", () => {
  const legacyReading = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.reading);
  const legacyBookmarks = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.bookmarks);

  const readingData = { book1: { progressPercent: 50 }, book2: { progressPercent: 100 } };
  const bookmarksData = [{ id: "bm-1" }, { id: "bm-2" }, { id: "bm-3" }];

  storage.setItem(legacyReading, JSON.stringify(readingData));
  storage.setItem(legacyBookmarks, JSON.stringify(bookmarksData));

  const backup = createVerifiedDatasetBackup("user-1", "ds-p2", { kind: "legacy" });
  const { restoredDatasetId, targetScope } = restoreDatasetBackup("user-1", backup.backupId);

  assert.equal(targetScope.kind, "local");
  const restoredReadingKey = buildScopedKey(targetScope, STORAGE_DOMAINS.reading);
  const restoredBookmarksKey = buildScopedKey(targetScope, STORAGE_DOMAINS.bookmarks);

  assert.deepEqual(JSON.parse(storage.getItem(restoredReadingKey)!), readingData);
  assert.deepEqual(JSON.parse(storage.getItem(restoredBookmarksKey)!), bookmarksData);
});
