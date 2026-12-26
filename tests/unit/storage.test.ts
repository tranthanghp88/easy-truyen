import test from "node:test";
import assert from "node:assert/strict";
import { progressStorage, migrateProgressV1ToV2, migrateTheme } from "../../src/services/storage.ts";
import { clearLocalRecoveryLocks, getSyncRecoveryInfo, isSyncRecoveryActive, markSyncRecovery } from "../../src/services/syncRecovery.ts";

const storageMap = new Map<string, string>();
const mockLocalStorage = {
  get length() { return storageMap.size; },
  key: (index: number) => Array.from(storageMap.keys())[index] ?? null,
  getItem: (key: string) => storageMap.get(key) || null,
  setItem: (key: string, val: string) => { storageMap.set(key, val); },
  removeItem: (key: string) => { storageMap.delete(key); },
  clear: () => { storageMap.clear(); }
};

Object.defineProperty(global, "localStorage", {
  value: mockLocalStorage,
  writable: true
});

test("Storage V1 to V2 progress migration - idempotent and safe", () => {
  mockLocalStorage.clear();

  // 1. Populate V1 progress data
  const v1Data = {
    bookA: {
      bookId: "bookA",
      chapterNumber: 3,
      progressPercent: 45,
      updatedAt: "2026-08-20T10:00:00Z"
    },
    bookB: {
      bookId: "bookB",
      chapterNumber: 12,
      progressPercent: 88,
      updatedAt: "2026-08-21T10:00:00Z"
    }
  };
  mockLocalStorage.setItem("novel-reader:reading-progress:v1", JSON.stringify(v1Data));

  // 2. Perform first migration
  migrateProgressV1ToV2();

  // Check V2 data
  const v2Map = progressStorage.getAllReading();
  assert.ok(v2Map.bookA);
  assert.equal(v2Map.bookA.bookId, "bookA");
  assert.equal(v2Map.bookA.chapterNumber, 3);
  assert.equal(v2Map.bookA.progressPercent, 45);
  assert.equal(v2Map.bookA.paragraphIndex, undefined); // should be undefined for fallback

  assert.ok(v2Map.bookB);
  assert.equal(v2Map.bookB.bookId, "bookB");
  assert.equal(v2Map.bookB.chapterNumber, 12);
  assert.equal(v2Map.bookB.progressPercent, 88);

  // 3. V2 receives newer progress on bookA
  progressStorage.saveReading({
    bookId: "bookA",
    chapterNumber: 4,
    paragraphIndex: 15,
    paragraphOffset: 0.5,
    paragraphFingerprint: "fingerprint123",
    progressPercent: 12,
    updatedAt: "2026-08-22T10:00:00Z"
  });

  // 4. Run migration again (should not overwrite bookA V2 progress)
  migrateProgressV1ToV2();

  const v2MapSecond = progressStorage.getAllReading();
  assert.equal(v2MapSecond.bookA.chapterNumber, 4);
  assert.equal(v2MapSecond.bookA.paragraphIndex, 15);
  assert.equal(v2MapSecond.bookA.progressPercent, 12);

  // Ensure V1 was not deleted
  const rawV1 = mockLocalStorage.getItem("novel-reader:reading-progress:v1");
  assert.ok(rawV1);
});

test("Bookmarks storage - add, deduplicate and delete", () => {
  mockLocalStorage.clear();

  // Add bookmarks
  progressStorage.addBookmark({
    id: "b1",
    bookId: "bookA",
    chapterNumber: 2,
    paragraphIndex: 5,
    createdAt: "2026-08-22T10:00:00Z"
  });

  progressStorage.addBookmark({
    id: "b2",
    bookId: "bookA",
    chapterNumber: 2,
    paragraphIndex: 8,
    createdAt: "2026-08-22T10:01:00Z"
  });

  // Try adding duplicate at same position
  progressStorage.addBookmark({
    id: "b3",
    bookId: "bookA",
    chapterNumber: 2,
    paragraphIndex: 5,
    createdAt: "2026-08-22T10:02:00Z"
  });

  const bookAMarks = progressStorage.getBookmarks("bookA");
  assert.equal(bookAMarks.length, 2);
  assert.equal(bookAMarks[0].id, "b1");
  assert.equal(bookAMarks[1].id, "b2");

  // Delete bookmark
  progressStorage.deleteBookmark("b1");
  const bookAMarksAfterDelete = progressStorage.getBookmarks("bookA");
  assert.equal(bookAMarksAfterDelete.length, 1);
  assert.equal(bookAMarksAfterDelete[0].id, "b2");
});

test("History storage - recent books sorting and 200 items limit", () => {
  mockLocalStorage.clear();

  // Add history entries
  progressStorage.addHistory({
    bookId: "book1",
    bookTitle: "Book One",
    bookCover: "cover1.jpg",
    bookAuthor: "Author One",
    chapterNumber: 2,
    progressPercent: 20
  });

  progressStorage.addHistory({
    bookId: "book2",
    bookTitle: "Book Two",
    bookCover: "cover2.jpg",
    bookAuthor: "Author Two",
    chapterNumber: 5,
    progressPercent: 50
  });

  // book2 should be at the top
  let hist = progressStorage.getHistory();
  assert.equal(hist[0].bookId, "book2");
  assert.equal(hist[1].bookId, "book1");

  // Re-open book1 -> should move to the top
  progressStorage.addHistory({
    bookId: "book1",
    bookTitle: "Book One",
    bookCover: "cover1.jpg",
    bookAuthor: "Author One",
    chapterNumber: 3,
    progressPercent: 30
  });

  hist = progressStorage.getHistory();
  assert.equal(hist.length, 2);
  assert.equal(hist[0].bookId, "book1");
  assert.equal(hist[0].chapterNumber, 3);

  // Test 200 items limit
  mockLocalStorage.clear();
  for (let i = 1; i <= 205; i++) {
    progressStorage.addHistory({
      bookId: `book_${i}`,
      bookTitle: `Book ${i}`,
      bookCover: `cover_${i}.jpg`,
      bookAuthor: `Author ${i}`,
      chapterNumber: 1,
      progressPercent: 0
    });
  }

  const finalHist = progressStorage.getHistory();
  assert.equal(finalHist.length, 200);
  // The first item should be book_205 (most recent)
  assert.equal(finalHist[0].bookId, "book_205");
  // The last item should be book_6 (first 5 popped out)
  assert.equal(finalHist[199].bookId, "book_6");
});

test("Chapter states storage - completed status cannot be downgraded", () => {
  mockLocalStorage.clear();

  assert.equal(progressStorage.getChapterStatus("bookA", 2), "unread");

  // Mark reading
  progressStorage.saveChapterStatus("bookA", 2, "reading");
  assert.equal(progressStorage.getChapterStatus("bookA", 2), "reading");

  // Mark completed
  progressStorage.saveChapterStatus("bookA", 2, "completed");
  assert.equal(progressStorage.getChapterStatus("bookA", 2), "completed");

  // Try to downgrade back to reading (should be ignored)
  progressStorage.saveChapterStatus("bookA", 2, "reading");
  assert.equal(progressStorage.getChapterStatus("bookA", 2), "completed");
});

test("Theme preference migration and whitelist", () => {
  mockLocalStorage.clear();

  // Test migration from reader settings
  const settings = {
    theme: "dark",
    fontSize: 20,
    width: 800
  };
  mockLocalStorage.setItem("novel-reader:reader-settings:v1", JSON.stringify(settings));

  migrateTheme();
  assert.equal(progressStorage.getThemeId(), "dark");

  // Test whitelist validation
  progressStorage.saveThemeId("midnight");
  assert.equal(progressStorage.getThemeId(), "midnight");

  // Try saving invalid theme (should fallback to light)
  mockLocalStorage.setItem("novel-reader:theme:v1", JSON.stringify({ themeId: "neon-purple" }));
  assert.equal(progressStorage.getThemeId(), "light");
});

test("Reader chapter count defaults legacy settings and validates custom ranges", () => {
  mockLocalStorage.clear();
  mockLocalStorage.setItem("novel-reader:reader-settings:v1", JSON.stringify({
    theme: "warm",
    fontSize: 19,
    width: 730
  }));
  assert.equal(progressStorage.getSettings().chaptersPerPage, 1);

  assert.equal(progressStorage.saveSettings({ theme: "warm", fontSize: 19, width: 730, chaptersPerPage: 12 }), true);
  assert.equal(progressStorage.getSettings().chaptersPerPage, 12);

  mockLocalStorage.setItem("novel-reader:reader-settings:v1", JSON.stringify({
    theme: "warm",
    fontSize: 19,
    width: 730,
    chaptersPerPage: 51
  }));
  assert.equal(progressStorage.getSettings().chaptersPerPage, 1);
});

test("clearLocalRecoveryLocks removes stuck recovery/sync lock metadata while preserving user data", () => {
  mockLocalStorage.clear();
  markSyncRecovery("durable-journal-recovery-failed");
  assert.equal(isSyncRecoveryActive(), true);
  assert.equal(getSyncRecoveryInfo()?.reason, "durable-journal-recovery-failed");

  mockLocalStorage.setItem("novel-reader:scope-migration:v1", JSON.stringify({ status: "failed" }));
  mockLocalStorage.setItem("novel-reader:durable-writes:u1:j1", JSON.stringify({ stage: "writing" }));
  mockLocalStorage.setItem("novel-reader:user:u1:sync-outbox:v1", JSON.stringify({ items: [] }));
  mockLocalStorage.setItem("novel-reader:user:u1:reading-progress:v2", JSON.stringify({ stars: { chapterNumber: 5 } }));
  mockLocalStorage.setItem("sb-cveyohngledwkwxnqwvp-auth-token", "{\"access_token\":\"keep\"}");

  clearLocalRecoveryLocks();

  assert.equal(isSyncRecoveryActive(), false);
  assert.equal(mockLocalStorage.getItem("novel-reader:scope-migration:v1"), null);
  assert.equal(mockLocalStorage.getItem("novel-reader:durable-writes:u1:j1"), null);
  assert.equal(mockLocalStorage.getItem("novel-reader:user:u1:sync-outbox:v1"), null);
  assert.equal(mockLocalStorage.getItem("novel-reader:user:u1:reading-progress:v2"), JSON.stringify({ stars: { chapterNumber: 5 } }));
  assert.equal(mockLocalStorage.getItem("sb-cveyohngledwkwxnqwvp-auth-token"), "{\"access_token\":\"keep\"}");
});
test("Device speech progress is stored independently by paragraph", () => {
  mockLocalStorage.clear();
  const saved = progressStorage.saveSpeech({
    bookId: "bookA",
    chapterNumber: 12,
    paragraphIndex: 7,
    paragraphCount: 40,
    playbackRate: 1.25,
    autoNext: true,
    voiceURI: "vi-test",
    updatedAt: "2026-08-23T14:00:00Z"
  });

  assert.equal(saved, true);
  assert.deepEqual(progressStorage.getSpeech("bookA"), {
    bookId: "bookA",
    chapterNumber: 12,
    paragraphIndex: 7,
    paragraphCount: 40,
    playbackRate: 1.25,
    autoNext: true,
    voiceURI: "vi-test",
    updatedAt: "2026-08-23T14:00:00Z"
  });
  assert.equal(progressStorage.getAudio("bookA"), undefined);
  assert.equal(progressStorage.getReading("bookA"), undefined);
});
