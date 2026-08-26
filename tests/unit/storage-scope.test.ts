import assert from "node:assert/strict";
import test from "node:test";
import {
  activeStorageKey,
  buildScopedKey,
  getStorageScope,
  isValidUserId,
  setStorageScope,
  STORAGE_DOMAINS,
} from "../../src/services/storageScope";
import { progressStorage, setPersistenceMode } from "../../src/services/storage";

class MemoryStorage implements Storage {
  values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, String(value)); }
}

test("anonymous and user namespaces are isolated", () => {
  const anonymous = buildScopedKey({ kind: "anonymous" }, STORAGE_DOMAINS.reading);
  const userA = buildScopedKey({ kind: "user", userId: "user-a" }, STORAGE_DOMAINS.reading);
  const userB = buildScopedKey({ kind: "user", userId: "user-b" }, STORAGE_DOMAINS.reading);
  assert.equal(anonymous, "novel-reader:anonymous:reading-progress:v2");
  assert.equal(userA, "novel-reader:user:user-a:reading-progress:v2");
  assert.notEqual(userA, userB);
  assert.notEqual(anonymous, userA);
});

test("scope keys never use email and reject unsafe user ids", () => {
  assert.equal(isValidUserId("a-user_123"), true);
  assert.equal(isValidUserId("person@example.com"), false);
  assert.throws(() => buildScopedKey({ kind: "user", userId: "person@example.com" }, STORAGE_DOMAINS.history));
  assert.throws(() => buildScopedKey({ kind: "user", userId: "../other" }, STORAGE_DOMAINS.history));
});

test("active scope changes all repository keys together", () => {
  setStorageScope({ kind: "user", userId: "account-a" });
  assert.deepEqual(getStorageScope(), { kind: "user", userId: "account-a" });
  assert.equal(activeStorageKey(STORAGE_DOMAINS.bookmarks), "novel-reader:user:account-a:bookmarks:v1");
  setStorageScope({ kind: "anonymous" });
  assert.equal(activeStorageKey(STORAGE_DOMAINS.bookmarks), "novel-reader:anonymous:bookmarks:v1");
  setStorageScope({ kind: "legacy" });
});

test("repository writes from user A cannot be read by user B or anonymous", () => {
  Object.defineProperty(globalThis, "localStorage", { value: new MemoryStorage(), configurable: true });
  setPersistenceMode("read-write");
  setStorageScope({ kind: "user", userId: "account-a" });
  assert.equal(progressStorage.saveReading({
    bookId: "stars", chapterNumber: 9, progressPercent: 40, updatedAt: "2026-08-24T10:00:00.000Z",
  }), true);
  assert.equal(progressStorage.getReading("stars")?.chapterNumber, 9);
  setStorageScope({ kind: "user", userId: "account-b" });
  assert.equal(progressStorage.getReading("stars"), undefined);
  setStorageScope({ kind: "anonymous" });
  assert.equal(progressStorage.getReading("stars"), undefined);
  setStorageScope({ kind: "legacy" });
});
