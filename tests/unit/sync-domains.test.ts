import { test } from "node:test";
import assert from "node:assert";
import { setStorageScope } from "../../src/services/storageScope";
import { progressStorage } from "../../src/services/storage";
import { validateDomainPayload } from "../../src/services/syncDomainValidators";
import { addUnresolvedRecord, getUnresolvedRecords, resolvePendingUnresolved } from "../../src/services/syncUnresolved";
import { syncOutbox } from "../../src/services/syncOutbox";
import { novelRepository } from "../../src/data/repository";
import { adaptReadingHistory, adaptReadingProgress } from "../../src/services/syncDomainAdapters";
import { getDomainMetadataMap } from "../../src/services/syncMetadata";
import { getPersistenceMode, setPersistenceMode } from "../../src/services/storage";
import { generateUuid } from "../../src/services/syncDevice";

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

let mockChapterId: string | null = null;
novelRepository.getChapter = async (bookId: string, chapterNumber: number) => {
  if (mockChapterId) {
    return {
      id: mockChapterId,
      bookId,
      number: chapterNumber,
      title: "Chapter Title",
      slug: "chapter-slug",
    } as any;
  }
  throw new Error("Network offline");
};

test("Domain Validator - Reading Progress Payload", () => {
  const valid = {
    chapterId: "stars-1",
    chapterNumber: 1,
    progressPercent: 0.5,
    paragraphIndex: 10,
    paragraphOffset: 0.1,
    paragraphFingerprint: "fingerprint",
    clientMutatedAt: new Date().toISOString(),
  };

  assert.strictEqual(validateDomainPayload("reading-progress", valid), true);
  assert.strictEqual(validateDomainPayload("reading-progress", { ...valid, chapterNumber: 0 }), false);
  assert.strictEqual(validateDomainPayload("reading-progress", { ...valid, progressPercent: 1.5 }), false);
  assert.strictEqual(validateDomainPayload("reading-progress", { ...valid, chapterId: "" }), false);
  assert.strictEqual(validateDomainPayload("reading-progress", { ...valid, chapterId: "bad\n-id" }), false);
});

test("Domain Validator - Speech Progress Payload", () => {
  const valid = {
    chapterId: "550e8400-e29b-41d4-a716-446655440000",
    chapterNumber: 2,
    paragraphIndex: 5,
    paragraphCount: 15,
    playbackRate: 1.5,
    autoNext: true,
    clientMutatedAt: new Date().toISOString(),
    voiceLocale: "vi-VN",
  };

  assert.strictEqual(validateDomainPayload("speech-progress", valid), true);
  assert.strictEqual(validateDomainPayload("speech-progress", { ...valid, playbackRate: 4.0 }), false);
  assert.strictEqual(validateDomainPayload("speech-progress", { ...valid, voiceLocale: "" }), false);
  assert.strictEqual(validateDomainPayload("speech-progress", { ...valid, paragraphIndex: 15 }), false);
  assert.strictEqual(validateDomainPayload("speech-progress", { ...valid, paragraphCount: 0 }), false);
  assert.strictEqual(validateDomainPayload("speech-progress", { ...valid, voiceLocale: "vi_VN" }), false);
});

test("Domain Validator - User Settings Payload", () => {
  const valid = {
    settingKey: "fontSize",
    settingValue: 18,
    clientMutatedAt: new Date().toISOString(),
  };

  assert.strictEqual(validateDomainPayload("user-setting", valid), true);
  assert.strictEqual(validateDomainPayload("user-setting", { ...valid, settingValue: 10 }), false); // under min 12
  assert.strictEqual(validateDomainPayload("user-setting", { ...valid, settingKey: "invalidKey" }), false);
  assert.strictEqual(validateDomainPayload("user-setting", {
    settingKey: "preferredVoiceLocale",
    settingValue: "vi-VN",
    clientMutatedAt: valid.clientMutatedAt,
  }), true);
  assert.strictEqual(validateDomainPayload("user-setting", {
    settingKey: "voiceURI",
    settingValue: "device-only-voice",
    clientMutatedAt: valid.clientMutatedAt,
  }), false);
});

test("Domain Validators - Chapter, Bookmark and Reading History contracts", () => {
  const now = new Date().toISOString();
  const chapter = { chapterId: "stable-chapter-id", chapterNumber: 2, status: "completed" };
  assert.strictEqual(validateDomainPayload("chapter-state", chapter), true);
  assert.strictEqual(validateDomainPayload("chapter-state", { ...chapter, status: "unread" }), false);

  const bookmark = {
    bookmarkId: "550e8400-e29b-41d4-a716-446655440001", bookId: "stable-book-id",
    chapterId: "stable-chapter-id", chapterNumber: 2, paragraphIndex: 4,
    note: "Ghi chú", createdAt: now, isDeleted: false,
  };
  assert.strictEqual(validateDomainPayload("bookmark", bookmark), true);
  assert.strictEqual(validateDomainPayload("bookmark", { ...bookmark, bookmarkId: "not-a-uuid" }), false);
  assert.strictEqual(validateDomainPayload("bookmark", { ...bookmark, isDeleted: true }), true);

  const history = {
    bookTitle: "Book", bookCover: "", bookAuthor: "Author", chapterId: "stable-chapter-id",
    chapterNumber: 2, progressPercent: 0.75, visitedAt: now,
  };
  assert.strictEqual(validateDomainPayload("reading-history", history), true);
  assert.strictEqual(validateDomainPayload("reading-history", { ...history, progressPercent: 75 }), false);
});

test("Unresolved Queue - persists writes when offline and retries when online", async () => {
  localStorage.clear();
  setStorageScope({ kind: "user", userId: "user-123" });
  await syncOutbox.initialize("user-123");

  // Simulation: Offline (mockChapterId is null)
  mockChapterId = null;

  // Local write reading progress
  const progressVal = {
    bookId: "book-1",
    chapterNumber: 1,
    chapterTitle: "Chapter 1",
    progressPercent: 40,
    paragraphIndex: 2,
    paragraphOffset: 0.0,
    paragraphFingerprint: "fingerprint",
    updatedAt: new Date().toISOString(),
  };

  progressStorage.saveReading(progressVal);

  // Wait a tick for async adaptReadingProgress promise to run
  await new Promise((resolve) => setTimeout(resolve, 10));

  // Expect no mutations in outbox, but 1 record in unresolved queue
  const unresolved = getUnresolvedRecords("user-123");
  assert.strictEqual(unresolved.length, 1);
  assert.strictEqual(unresolved[0].bookId, "book-1");
  assert.strictEqual(unresolved[0].domain, "reading-progress");

  const summaryBefore = await syncOutbox.getSummary("user-123");
  assert.strictEqual(summaryBefore.totalCount, 0);

  // Simulation: Online (mockChapterId is set)
  mockChapterId = "550e8400-e29b-41d4-a716-446655440099";

  // Resolve unresolved records
  await resolvePendingUnresolved("user-123", "tab-1");

  // Expect unresolved queue to be empty, and outbox to contain the enqueued mutation
  const unresolvedAfter = getUnresolvedRecords("user-123");
  assert.strictEqual(unresolvedAfter.length, 0);

  const summaryAfter = await syncOutbox.getSummary("user-123");
  assert.strictEqual(summaryAfter.totalCount, 1);

  const ready = await syncOutbox.listReady("user-123", new Date());
  assert.strictEqual(ready[0].domain, "reading-progress");
  assert.strictEqual(ready[0].entityKey, "book-1");
  assert.strictEqual((ready[0].payload as any).chapterId, "550e8400-e29b-41d4-a716-446655440099");
  assert.strictEqual((ready[0].payload as any).progressPercent, 0.4);
});

test("Reading progress converts percent and detects rewind from the pre-write snapshot", async () => {
  localStorage.clear();
  setPersistenceMode("read-write");
  setStorageScope({ kind: "user", userId: "user-progress" });
  await syncOutbox.initialize("user-progress");
  mockChapterId = "stars-1";

  progressStorage.saveReading({
    bookId: "stars", chapterNumber: 1, progressPercent: 60,
    paragraphIndex: 6, paragraphOffset: 0, paragraphFingerprint: "p6",
    updatedAt: new Date().toISOString(),
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  progressStorage.saveReading({
    bookId: "stars", chapterNumber: 1, progressPercent: 75,
    paragraphIndex: 7, paragraphOffset: 0, paragraphFingerprint: "p7",
    updatedAt: new Date().toISOString(),
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  // Restoring the reader can measure a smaller viewport offset without a user jump.
  progressStorage.saveReading({
    bookId: "stars", chapterNumber: 1, progressPercent: 70,
    paragraphIndex: 7, paragraphOffset: 0, paragraphFingerprint: "p7",
    updatedAt: new Date().toISOString(),
  }, "automatic");
  await new Promise((resolve) => setTimeout(resolve, 20));
  progressStorage.saveReading({
    bookId: "stars", chapterNumber: 1, progressPercent: 25,
    paragraphIndex: 2, paragraphOffset: 0, paragraphFingerprint: "p2",
    updatedAt: new Date().toISOString(),
  });
  await new Promise((resolve) => setTimeout(resolve, 20));

  const ready = await syncOutbox.listReady("user-progress", new Date());
  assert.strictEqual(ready.length, 4);
  assert.deepStrictEqual(ready.map(({ payload }) => {
    const reading = payload as { progressPercent: number; isExplicitJump: boolean };
    return [reading.progressPercent, reading.isExplicitJump];
  }), [[0.6, false], [0.75, false], [0.7, false], [0.25, true]]);
  assert.strictEqual(ready[3].explicitIntent, "rewind");
});

test("Corrupt metadata is preserved and enters recovery instead of resetting silently", () => {
  localStorage.clear();
  setPersistenceMode("read-write");
  const key = "novel-reader:user:user-corrupt:sync-metadata:v1";
  localStorage.setItem(key, "{broken");
  assert.throws(() => getDomainMetadataMap("user-corrupt"), /Corrupt sync metadata preserved/);
  assert.strictEqual(localStorage.getItem(key), "{broken");
  assert.strictEqual(getPersistenceMode(), "recovery");
});

test("Concurrent unresolved writes retain records from both tabs", async () => {
  localStorage.clear();
  setPersistenceMode("read-write");
  await Promise.all([
    addUnresolvedRecord("user-concurrent", "tab-a", {
      domain: "chapter-state", bookId: "stars", chapterNumber: 1,
      operation: "upsert", payload: { status: "reading" },
    }),
    addUnresolvedRecord("user-concurrent", "tab-b", {
      domain: "chapter-state", bookId: "rain", chapterNumber: 2,
      operation: "upsert", payload: { status: "completed" },
    }),
  ]);
  assert.deepStrictEqual(getUnresolvedRecords("user-concurrent").map((item) => item.bookId).sort(), ["rain", "stars"]);
});

test("Account switch rejects a late chapter resolution before enqueue", async () => {
  localStorage.clear();
  setPersistenceMode("read-write");
  setStorageScope({ kind: "user", userId: "user-a" });
  await syncOutbox.initialize("user-a");
  let release!: (value: any) => void;
  novelRepository.getChapter = () => new Promise((resolve) => { release = resolve; });
  const pending = adaptReadingProgress(
    "user-a", "tab-a", "stars", 1, 50, 4, 0, "p4", new Date().toISOString()
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  setStorageScope({ kind: "user", userId: "user-b" });
  release({ id: "stars-1", bookId: "stars", number: 1 });
  await assert.rejects(pending, /Storage account changed/);
  assert.strictEqual((await syncOutbox.getSummary("user-a")).totalCount, 0);
  mockChapterId = null;
  novelRepository.getChapter = async (bookId: string, chapterNumber: number) => {
    if (mockChapterId) return { id: mockChapterId, bookId, number: chapterNumber } as any;
    throw new Error("Network offline");
  };
});

test("Mutation identities are always secure UUIDs", () => {
  assert.match(generateUuid(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
});

test("Encryption / Security - blocks mutations containing email data", async () => {
  localStorage.clear();
  setStorageScope({ kind: "user", userId: "user-123" });
  await syncOutbox.initialize("user-123");

  mockChapterId = "550e8400-e29b-41d4-a716-446655440099";

  // Attempt to write reading history with email in the title (leaked sensitive data)
  const nowStr = new Date().toISOString();

  // Await the adapter directly and expect it to reject/throw due to email content validation failure
  await assert.rejects(
    adaptReadingHistory(
      "user-123",
      "tab-1",
      "book-1",
      "Book containing test@gmail.com title",
      "cover",
      "Author",
      1,
      0.1,
      nowStr
    ),
    (err: any) => {
      return err.message.includes("Invalid mutation payload") || err.message.includes("contains sensitive keys");
    }
  );

  // Outbox must remain empty
  const summary = await syncOutbox.getSummary("user-123");
  assert.strictEqual(summary.totalCount, 0);
});
