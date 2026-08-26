import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { migrateLegacyStorageToAnonymous, scopeMigrationKeys } from "../../src/services/accountStorageMigration";
import { buildScopedKey, STORAGE_DOMAINS } from "../../src/services/storageScope";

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
});

test("legacy data is copied to anonymous, retained at source, and migration is idempotent", () => {
  const legacy = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.reading);
  const anonymous = buildScopedKey({ kind: "anonymous" }, STORAGE_DOMAINS.reading);
  const value = JSON.stringify({ rain: { bookId: "rain", chapterNumber: 12 } });
  storage.setItem(legacy, value);

  const first = migrateLegacyStorageToAnonymous();
  assert.equal(first.status, "completed");
  assert.equal(storage.getItem(legacy), value);
  assert.equal(storage.getItem(anonymous), value);
  const second = migrateLegacyStorageToAnonymous();
  assert.equal(second.status, "already-completed");
  assert.equal(storage.getItem(anonymous), value);
});

test("legacy data is never copied into a user namespace", () => {
  const legacy = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.bookmarks);
  const account = buildScopedKey({ kind: "user", userId: "user-a" }, STORAGE_DOMAINS.bookmarks);
  storage.setItem(legacy, "[]");
  migrateLegacyStorageToAnonymous();
  assert.equal(storage.getItem(account), null);
});

test("existing anonymous data is not overwritten", () => {
  const legacy = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.history);
  const anonymous = buildScopedKey({ kind: "anonymous" }, STORAGE_DOMAINS.history);
  storage.setItem(legacy, "legacy");
  storage.setItem(anonymous, "anonymous");
  const result = migrateLegacyStorageToAnonymous();
  assert.equal(result.status, "target-conflict");
  assert.equal(storage.getItem(anonymous), "anonymous");
  assert.equal(storage.getItem(scopeMigrationKeys.state), null);
});

test("interrupted migration restores the verified backup", () => {
  const legacy = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.theme);
  storage.setItem(legacy, JSON.stringify({ themeId: "warm" }));
  const result = migrateLegacyStorageToAnonymous();
  assert.equal(result.status, "completed");
  const journal = JSON.parse(storage.getItem(scopeMigrationKeys.state)!);
  storage.setItem(scopeMigrationKeys.state, JSON.stringify({ ...journal, status: "running" }));
  const anonymous = buildScopedKey({ kind: "anonymous" }, STORAGE_DOMAINS.theme);
  storage.setItem(anonymous, "corrupt");
  assert.throws(() => migrateLegacyStorageToAnonymous(), /rolled back/);
  assert.equal(storage.getItem(anonymous), null);
  assert.equal(storage.getItem(legacy), JSON.stringify({ themeId: "warm" }));
});

test("backup quota failure leaves legacy and destination untouched", () => {
  const legacy = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.speech);
  const anonymous = buildScopedKey({ kind: "anonymous" }, STORAGE_DOMAINS.speech);
  storage.setItem(legacy, "legacy-speech");
  const originalSet = storage.setItem.bind(storage);
  storage.setItem = (key: string, value: string) => {
    if (key.startsWith(scopeMigrationKeys.backupPrefix)) throw new DOMException("Quota exceeded", "QuotaExceededError");
    originalSet(key, value);
  };
  assert.throws(() => migrateLegacyStorageToAnonymous(), /Quota exceeded/);
  assert.equal(storage.getItem(legacy), "legacy-speech");
  assert.equal(storage.getItem(anonymous), null);
  assert.equal(storage.getItem(scopeMigrationKeys.state), null);
});
