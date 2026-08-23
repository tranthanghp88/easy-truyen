import test from "node:test";
import assert from "node:assert/strict";
import {
  progressStorage,
  initPersistence,
  getPersistenceMode,
  setPersistenceMode,
  KEYS,
  CURRENT_SCHEMA_VERSIONS,
  createBackupEnvelope,
  restoreBackup,
  calculateChecksum,
  writeUserData,
  writeInternalRaw
} from "../../src/services/storage.ts";
import { sanitizeError } from "../../src/components/ErrorBoundary.tsx";

// Mock global window and Event for event dispatch verification in Node.js unit tests
if (typeof globalThis !== "undefined" && !(globalThis as any).window) {
  class MockEvent {
    type: string;
    constructor(type: string) {
      this.type = type;
    }
  }

  const mockWindow = {
    listeners: {} as Record<string, Function[]>,
    addEventListener(type: string, listener: Function) {
      if (!this.listeners[type]) this.listeners[type] = [];
      this.listeners[type].push(listener);
    },
    removeEventListener(type: string, listener: Function) {
      if (!this.listeners[type]) return;
      this.listeners[type] = this.listeners[type].filter(l => l !== listener);
    },
    dispatchEvent(event: any) {
      const type = event.type;
      if (this.listeners[type]) {
        this.listeners[type].forEach(l => l(event));
      }
      return true;
    }
  };

  (globalThis as any).window = mockWindow;
  (globalThis as any).Event = MockEvent;
}

const storageMap = new Map<string, string>();
const mockLocalStorage = {
  getItem: (key: string) => storageMap.get(key) || null,
  setItem: (key: string, val: string) => {
    // Mimic QuotaExceededError when requested
    if (val.includes("FORCE_QUOTA_ERROR")) {
      const err = new DOMException("Quota exceeded", "QuotaExceededError");
      Object.defineProperty(err, "code", { value: 22 });
      throw err;
    }
    storageMap.set(key, val);
  },
  removeItem: (key: string) => { storageMap.delete(key); },
  clear: () => { storageMap.clear(); },
  get length() { return storageMap.size; },
  key: (index: number) => Array.from(storageMap.keys())[index] || null
};

Object.defineProperty(global, "localStorage", {
  value: mockLocalStorage,
  writable: true
});

test("Phase 4 - Upgrade Simulation from Phase 3 Fixtures", () => {
  mockLocalStorage.clear();
  setPersistenceMode("read-write");

  // 1. Seed raw Phase 3 localStorage states
  const phase3ProgressV1 = {
    rain: {
      bookId: "rain",
      chapterNumber: 3,
      progressPercent: 45,
      updatedAt: "2026-08-20T10:00:00Z"
    }
  };
  const phase3Settings = {
    theme: "dark",
    fontSize: 20,
    width: 800
  };
  const phase3PlayerSettings = {
    playbackRate: 1.5,
    autoNext: true
  };
  const phase3Bookmarks = [
    {
      id: "b1",
      bookId: "rain",
      chapterNumber: 2,
      paragraphIndex: 5,
      createdAt: "2026-08-22T10:00:00Z"
    }
  ];
  const phase3History = [
    {
      bookId: "rain",
      bookTitle: "Mưa qua miền ký ức",
      bookCover: "cover.jpg",
      bookAuthor: "An Nhiên",
      chapterNumber: 3,
      progressPercent: 45,
      visitedAt: "2026-08-22T10:05:00Z"
    }
  ];
  const phase3ChapterStates = {
    rain: {
      2: {
        status: "reading",
        updatedAt: "2026-08-22T10:06:00Z"
      }
    }
  };

  mockLocalStorage.setItem(KEYS.readingV1, JSON.stringify(phase3ProgressV1));
  mockLocalStorage.setItem(KEYS.settings, JSON.stringify(phase3Settings));
  mockLocalStorage.setItem(KEYS.playerSettings, JSON.stringify(phase3PlayerSettings));
  mockLocalStorage.setItem(KEYS.bookmarks, JSON.stringify(phase3Bookmarks));
  mockLocalStorage.setItem(KEYS.history, JSON.stringify(phase3History));
  mockLocalStorage.setItem(KEYS.chapterStates, JSON.stringify(phase3ChapterStates));

  // 2. Perform persistence boot initialization (this triggers migrations)
  initPersistence();

  // 3. Verify V2 progress is populated from V1
  const readingV2 = progressStorage.getAllReading();
  assert.ok(readingV2.rain);
  assert.equal(readingV2.rain.chapterNumber, 3);
  assert.equal(readingV2.rain.progressPercent, 45);

  // 4. Verify theme settings are converted and saved in theme key
  const themeVal = progressStorage.getThemeId();
  assert.equal(themeVal, "dark");

  // 5. Verify bookmarks, history, chapter status, settings are preserved exactly
  const bookmarks = progressStorage.getBookmarks("rain");
  assert.equal(bookmarks.length, 1);
  assert.equal(bookmarks[0].id, "b1");

  const playerSettings = progressStorage.getPlayerSettings();
  assert.equal(playerSettings.playbackRate, 1.5);
  assert.equal(playerSettings.autoNext, true);

  const history = progressStorage.getHistory();
  assert.equal(history.length, 1);
  assert.equal(history[0].bookId, "rain");

  const chapterStatus = progressStorage.getChapterStatus("rain", 2);
  assert.equal(chapterStatus, "reading");

  // 6. Verify version registry is written with current schema versions
  const registryRaw = mockLocalStorage.getItem(KEYS.versions);
  assert.ok(registryRaw);
  const registry = JSON.parse(registryRaw);
  assert.equal(registry.progress, 2);
  assert.equal(registry.theme, 1);

  // 7. Verify Idempotence (running migration a second time preserves exactly same bytes)
  const snapshotBefore = new Map(storageMap);
  initPersistence();
  const snapshotAfter = new Map(storageMap);

  assert.equal(snapshotBefore.size, snapshotAfter.size);
  for (const [k, v] of snapshotBefore.entries()) {
    assert.equal(snapshotAfter.get(k), v);
  }
});

test("Phase 4 - Rollback from Interrupted Migration Journal", () => {
  mockLocalStorage.clear();
  setPersistenceMode("read-write");

  // Seed original valid data
  mockLocalStorage.setItem(KEYS.bookmarks, JSON.stringify([{ id: "b1", bookId: "rain", chapterNumber: 2, paragraphIndex: 5, createdAt: "2026" }]));
  // KEYS.history is absent (null)

  // Create a verified backup envelope
  const { backupKey, checksum } = createBackupEnvelope();

  // Create running journal pointing to the backup
  const journal = {
    formatVersion: 1,
    migrationId: "test-id",
    status: "running",
    backupKey,
    backupChecksum: checksum,
    fromVersions: {},
    targetVersions: CURRENT_SCHEMA_VERSIONS,
    startedAt: new Date().toISOString()
  };
  mockLocalStorage.setItem(KEYS.journal, JSON.stringify(journal));

  // Modify bookmark to simulate corruption
  mockLocalStorage.setItem(KEYS.bookmarks, "corrupt-data");
  // Add a new key to simulate a key newly created by the failing migration
  mockLocalStorage.setItem(KEYS.reading, JSON.stringify({ bookA: { bookId: "bookA" } }));

  // Boot persistence (should catch the journal running status and rollback)
  assert.throws(() => {
    initPersistence();
  }, /Interrupted migration/);

  // Verify rollback results:
  // 1. Mode is now recovery
  assert.equal(getPersistenceMode(), "recovery");

  // 2. Bookmarks key is restored to original valid value
  const bookmarks = progressStorage.getBookmarks("rain");
  assert.equal(bookmarks.length, 1);
  assert.equal(bookmarks[0].id, "b1");

  // 3. Newly created key that was absent (null) in backup is deleted
  assert.equal(mockLocalStorage.getItem(KEYS.reading), null);

  // 4. Journal status is marked as failed
  const finalJournal = JSON.parse(mockLocalStorage.getItem(KEYS.journal)!);
  assert.equal(finalJournal.status, "failed");
});

test("Phase 4 - QuotaExceededError in Backup Aborts Migration", () => {
  mockLocalStorage.clear();
  setPersistenceMode("read-write");

  // Force quota error when trying to write backup key by seeding key with FORCE_QUOTA_ERROR
  // We mock this by setting a trigger inside storage.ts backup key naming
  // Let's force it directly in the mock localStorage
  const originalSetItem = mockLocalStorage.setItem;
  mockLocalStorage.setItem = (key: string, val: string) => {
    if (key.includes("backup")) {
      const err = new DOMException("Quota exceeded", "QuotaExceededError");
      Object.defineProperty(err, "code", { value: 22 });
      throw err;
    }
    originalSetItem(key, val);
  };

  // Seed need for migration
  mockLocalStorage.setItem(KEYS.versions, JSON.stringify({ progress: 1 }));

  // Run initialization -> should fail to write backup and abort before running migration
  assert.throws(() => {
    initPersistence();
  }, /Migration aborted: could not write recovery backup/);

  // Verify app mode is recovery
  assert.equal(getPersistenceMode(), "recovery");

  // Restore original setItem mock
  mockLocalStorage.setItem = originalSetItem;
});

test("Phase 4 - Future Schema Gating & Read-Only Mode", () => {
  mockLocalStorage.clear();
  setPersistenceMode("read-write");

  // Seed future schema version inside versions registry
  const futureVersions = {
    ...CURRENT_SCHEMA_VERSIONS,
    progress: 3 // current app only supports up to 2
  };
  mockLocalStorage.setItem(KEYS.versions, JSON.stringify(futureVersions));

  // Seed a reading progress entry
  const originalProgress = {
    rain: {
      bookId: "rain",
      chapterNumber: 4,
      progressPercent: 50,
      updatedAt: "2026-08-20T10:00:00Z"
    }
  };
  mockLocalStorage.setItem(KEYS.reading, JSON.stringify(originalProgress));

  const initialBytesSize = storageMap.size;

  // Boot persistence
  initPersistence();

  // Verify:
  // 1. Persistence mode becomes read-only-future-schema
  assert.equal(getPersistenceMode(), "read-only-future-schema");

  // 2. No backup keys are created
  for (const k of storageMap.keys()) {
    assert.equal(k.includes("backup"), false);
  }

  // 3. User writes are blocked
  progressStorage.saveReading({
    bookId: "rain",
    chapterNumber: 5,
    progressPercent: 99,
    updatedAt: new Date().toISOString()
  });

  // Verify localStorage content is completely unchanged
  const progressAfter = JSON.parse(mockLocalStorage.getItem(KEYS.reading)!);
  assert.equal(progressAfter.rain.chapterNumber, 4);
  assert.equal(progressAfter.rain.progressPercent, 50);

  // Reload simulation: calling initPersistence() again maintains read-only mode
  initPersistence();
  assert.equal(getPersistenceMode(), "read-only-future-schema");
});


test("Phase 4 - Internal Write Failure (SecurityError) Rollback", () => {
  mockLocalStorage.clear();
  setPersistenceMode("read-write");

  // Seed need for migration
  mockLocalStorage.setItem(KEYS.versions, JSON.stringify({ progress: 1 }));
  // Seed some bookmark data
  mockLocalStorage.setItem(KEYS.bookmarks, JSON.stringify([{ id: "b1", bookId: "rain", chapterNumber: 2 }]));

  // Mock setItem to throw a SecurityError ONLY when writing to current keys during migration
  // Let rollback writes (which write restored keys) succeed!
  let failOnce = true;
  const originalSetItem = mockLocalStorage.setItem;
  mockLocalStorage.setItem = (key: string, val: string) => {
    if (failOnce && (key === KEYS.reading || key === KEYS.versions)) {
      failOnce = false;
      throw new DOMException("Access is denied", "SecurityError");
    }
    originalSetItem(key, val);
  };

  // Run initialization -> migration should fail, run rollback, and throw the migration failed error
  assert.throws(() => {
    initPersistence();
  }, /Migration failed: Access is denied/);

  // Verify:
  // 1. App is in recovery mode
  assert.equal(getPersistenceMode(), "recovery");

  // 2. Registry was not updated (remains progress: 1)
  const registry = JSON.parse(mockLocalStorage.getItem(KEYS.versions)!);
  assert.equal(registry.progress, 1);

  // 3. Journal remains and is marked failed
  const journal = JSON.parse(mockLocalStorage.getItem(KEYS.journal)!);
  assert.equal(journal.status, "failed");

  // 4. Original bookmarks are restored
  const bookmarks = JSON.parse(mockLocalStorage.getItem(KEYS.bookmarks)!);
  assert.equal(bookmarks[0].id, "b1");

  // Restore mock
  mockLocalStorage.setItem = originalSetItem;
});

test("Phase 4 - Backup Retention (4+1 limits & locked backup)", () => {
  mockLocalStorage.clear();
  setPersistenceMode("read-write");

  // 1. Create 4 existing backups
  mockLocalStorage.setItem("novel-reader:backup:2026-08-20-10-00-00:rand1", "bk1");
  mockLocalStorage.setItem("novel-reader:backup:2026-08-20-11-00-00:rand2", "bk2");
  mockLocalStorage.setItem("novel-reader:backup:2026-08-20-12-00-00:rand3", "bk3");
  mockLocalStorage.setItem("novel-reader:backup:2026-08-20-13-00-00:rand4", "bk4");

  // Run createBackupEnvelope() -> should have exactly 5 backups total (4 old + 1 new)
  const { backupKey } = createBackupEnvelope();
  let backupKeys: string[] = [];
  for (let i = 0; i < mockLocalStorage.length; i++) {
    const k = mockLocalStorage.key(i);
    if (k && k.startsWith("novel-reader:backup:")) backupKeys.push(k);
  }
  assert.equal(backupKeys.length, 5);
  assert.ok(backupKeys.includes(backupKey));

  // 2. Add one more to reach 5 backups, then createBackupEnvelope again
  // It should prune the oldest (bk1, i.e. timestamp 10-00-00) and keep exactly 5 total backups.
  mockLocalStorage.setItem("novel-reader:backup:2026-08-20-14-00-00:rand5", "bk5");
  const { backupKey: backupKey2 } = createBackupEnvelope();
  backupKeys = [];
  for (let i = 0; i < mockLocalStorage.length; i++) {
    const k = mockLocalStorage.key(i);
    if (k && k.startsWith("novel-reader:backup:")) backupKeys.push(k);
  }
  assert.equal(backupKeys.length, 5);
  assert.ok(backupKeys.includes(backupKey2));
  assert.equal(mockLocalStorage.getItem("novel-reader:backup:2026-08-20-10-00-00:rand1"), null); // Pruned!

  // 3. Test that backup currently locked by journal is NOT pruned
  // Lock oldestBackupLeft (bk3) by passing it as activeJournalBackupKey parameter
  const oldestBackupLeft = "novel-reader:backup:2026-08-20-12-00-00:rand3";
  createBackupEnvelope(oldestBackupLeft);

  // Verify oldestBackupLeft was NOT pruned even though it is the oldest
  assert.ok(mockLocalStorage.getItem(oldestBackupLeft) !== null);

  // Since oldestBackupLeft was locked, bk4 (the oldest unlocked backup) is pruned to keep total at 5
  assert.equal(mockLocalStorage.getItem("novel-reader:backup:2026-08-20-13-00-00:rand4"), null); // bk4 pruned!

  backupKeys = [];
  for (let i = 0; i < mockLocalStorage.length; i++) {
    const k = mockLocalStorage.key(i);
    if (k && k.startsWith("novel-reader:backup:")) backupKeys.push(k);
  }
  assert.equal(backupKeys.length, 5);
});

test("Phase 4 - Unsafe/Malformed Schema Registry Gating", () => {
  // Case 1: Component lạ (Unknown component in registry)
  mockLocalStorage.clear();
  setPersistenceMode("read-write");
  const unknownRegistry = {
    progress: 2,
    "novel-reader:mystery-box": 1 // Unknown component!
  };
  mockLocalStorage.setItem(KEYS.versions, JSON.stringify(unknownRegistry));
  initPersistence();
  assert.equal(getPersistenceMode(), "read-only-future-schema");
  // verify no backup keys are created
  for (let i = 0; i < mockLocalStorage.length; i++) {
    assert.equal(mockLocalStorage.key(i)?.includes("backup"), false);
  }

  // Case 2: Version không phải số nguyên dương (e.g. -2, 1.5, "two")
  mockLocalStorage.clear();
  setPersistenceMode("read-write");
  const invalidRegistry = {
    progress: -2
  };
  mockLocalStorage.setItem(KEYS.versions, JSON.stringify(invalidRegistry));
  initPersistence();
  assert.equal(getPersistenceMode(), "recovery");

  // Case 3: Malformed JSON registry
  mockLocalStorage.clear();
  setPersistenceMode("read-write");
  mockLocalStorage.setItem(KEYS.versions, "malformed-json-string-not-object");
  initPersistence();
  assert.equal(getPersistenceMode(), "recovery");
  assert.equal(mockLocalStorage.getItem(KEYS.versions), "malformed-json-string-not-object"); // raw versions not modified
});

test("Phase 4 - ErrorBoundary Diagnostics Sanitization (DEV vs PROD)", () => {
  const err = new Error("Security check failed on URL: http://secret-host/api/v1");
  err.stack = "Error: Security check failed\n    at Object.test (http://secret-host/main.js:10:11)";

  // Test DEV mode: should retain raw message and stack trace
  const devSanitized = sanitizeError(err, true);
  assert.equal(devSanitized.name, "Error");
  assert.equal(devSanitized.message, "Security check failed on URL: http://secret-host/api/v1");
  assert.equal(devSanitized.stack, err.stack);

  // Test PROD mode: should mask message and remove stack trace
  const prodSanitized = sanitizeError(err, false);
  assert.equal(prodSanitized.name, "Error");
  assert.equal(prodSanitized.message, "An error occurred in production");
  assert.equal(prodSanitized.stack, undefined);
});

test("Phase 4 - Blocked Write Returns and Event Dispatching", () => {
  mockLocalStorage.clear();
  setPersistenceMode("read-only-future-schema"); // write blocked

  let eventDispatched = false;
  const listener = () => { eventDispatched = true; };
  if (typeof window !== "undefined") {
    window.addEventListener("novel-progress", listener);
  }

  // Attempt saveReading while blocked
  const successBlocked = progressStorage.saveReading({
    bookId: "rain",
    chapterNumber: 5,
    progressPercent: 90,
    updatedAt: new Date().toISOString()
  });

  assert.equal(successBlocked, false);
  assert.equal(eventDispatched, false); // event not dispatched!

  // Now enable writes
  setPersistenceMode("read-write");
  const successWrite = progressStorage.saveReading({
    bookId: "rain",
    chapterNumber: 5,
    progressPercent: 90,
    updatedAt: new Date().toISOString()
  });

  assert.equal(successWrite, true);
  assert.equal(eventDispatched, true); // event is successfully dispatched!

  if (typeof window !== "undefined") {
    window.removeEventListener("novel-progress", listener);
  }
});

test("Phase 4 - Backup Write Quota Failure and Retry Success", () => {
  mockLocalStorage.clear();
  setPersistenceMode("read-write");

  // 1. Seed 4 backups
  mockLocalStorage.setItem("novel-reader:backup:2026-08-20-10-00-00:rand1", "bk1");
  mockLocalStorage.setItem("novel-reader:backup:2026-08-20-11-00-00:rand2", "bk2");
  mockLocalStorage.setItem("novel-reader:backup:2026-08-20-12-00-00:rand3", "bk3");
  mockLocalStorage.setItem("novel-reader:backup:2026-08-20-13-00-00:rand4", "bk4");

  // 2. Mock setItem to throw QuotaExceededError ONLY ON THE FIRST backup write, then succeed
  let writeAttempts = 0;
  const originalSetItem = mockLocalStorage.setItem;
  mockLocalStorage.setItem = (key: string, val: string) => {
    if (key.startsWith("novel-reader:backup:") && writeAttempts === 0) {
      writeAttempts++;
      const err = new DOMException("Quota exceeded", "QuotaExceededError");
      Object.defineProperty(err, "code", { value: 22 });
      throw err;
    }
    originalSetItem(key, val);
  };

  // Run createBackupEnvelope()
  const { backupKey } = createBackupEnvelope();

  // Verify:
  // - Failed once, then retried and succeeded (writeAttempts is 1)
  assert.equal(writeAttempts, 1);

  // - Storage has pruned to 2 old backups + 1 new backup = 3 total backups!
  // (bk1 and bk2 are pruned, bk3 and bk4 remain, and the new backup is added)
  let backupKeys: string[] = [];
  for (let i = 0; i < mockLocalStorage.length; i++) {
    const k = mockLocalStorage.key(i);
    if (k && k.startsWith("novel-reader:backup:")) backupKeys.push(k);
  }
  assert.equal(backupKeys.length, 3);
  assert.ok(backupKeys.includes(backupKey));
  assert.equal(mockLocalStorage.getItem("novel-reader:backup:2026-08-20-10-00-00:rand1"), null);
  assert.equal(mockLocalStorage.getItem("novel-reader:backup:2026-08-20-11-00-00:rand2"), null);
  assert.ok(mockLocalStorage.getItem("novel-reader:backup:2026-08-20-12-00-00:rand3") !== null);
  assert.ok(mockLocalStorage.getItem("novel-reader:backup:2026-08-20-13-00-00:rand4") !== null);

  // Restore mock
  mockLocalStorage.setItem = originalSetItem;
});

test("Phase 4 - Theme/Settings Transactional Rollback", () => {
  mockLocalStorage.clear();
  setPersistenceMode("read-write");

  // Seed initial settings & theme
  const initialSettings = {
    fontSize: 16,
    lineHeight: 1.5,
    theme: "light" as const
  };
  mockLocalStorage.setItem(KEYS.settings, JSON.stringify(initialSettings));
  mockLocalStorage.setItem(KEYS.theme, JSON.stringify({ themeId: "light" }));

  let eventDispatched = false;
  const listener = () => { eventDispatched = true; };
  if (typeof window !== "undefined") {
    window.addEventListener("novel-theme", listener);
  }

  const originalSetItem = mockLocalStorage.setItem;

  // Case 1: saveThemeId - theme write succeeds, settings write fails
  mockLocalStorage.setItem = (key: string, val: string) => {
    if (key === KEYS.settings && val.includes("midnight")) {
      const err = new DOMException("Quota exceeded", "QuotaExceededError");
      Object.defineProperty(err, "code", { value: 22 });
      throw err;
    }
    originalSetItem(key, val);
  };

  eventDispatched = false;
  const themeSaveSuccess = progressStorage.saveThemeId("midnight");
  assert.equal(themeSaveSuccess, false);
  assert.equal(eventDispatched, false);
  // Verify rolled back to light
  assert.equal(JSON.parse(mockLocalStorage.getItem(KEYS.theme)!).themeId, "light");
  assert.equal(JSON.parse(mockLocalStorage.getItem(KEYS.settings)!).theme, "light");

  // Case 2: saveSettings - settings write succeeds, theme write fails
  mockLocalStorage.setItem = (key: string, val: string) => {
    if (key === KEYS.theme && val.includes("warm")) {
      const err = new DOMException("Quota exceeded", "QuotaExceededError");
      Object.defineProperty(err, "code", { value: 22 });
      throw err;
    }
    originalSetItem(key, val);
  };

  eventDispatched = false;
  const settingsSaveSuccess = progressStorage.saveSettings({
    fontSize: 18,
    lineHeight: 1.7,
    theme: "warm"
  });
  assert.equal(settingsSaveSuccess, false);
  assert.equal(eventDispatched, false);
  // Verify rolled back to light
  assert.equal(JSON.parse(mockLocalStorage.getItem(KEYS.theme)!).themeId, "light");
  assert.equal(JSON.parse(mockLocalStorage.getItem(KEYS.settings)!).theme, "light");
  assert.equal(JSON.parse(mockLocalStorage.getItem(KEYS.settings)!).fontSize, 16);

  // Restore mock
  mockLocalStorage.setItem = originalSetItem;
  if (typeof window !== "undefined") {
    window.removeEventListener("novel-theme", listener);
  }
});

test("Phase 4 - Theme/Settings Transactional Rollback Failure Transitions to Recovery", () => {
  mockLocalStorage.clear();
  setPersistenceMode("read-write");

  // Seed initial settings & theme
  const initialSettings = {
    fontSize: 16,
    lineHeight: 1.5,
    theme: "light" as const
  };
  mockLocalStorage.setItem(KEYS.settings, JSON.stringify(initialSettings));
  mockLocalStorage.setItem(KEYS.theme, JSON.stringify({ themeId: "light" }));

  let eventDispatched = false;
  const listener = () => { eventDispatched = true; };
  if (typeof window !== "undefined") {
    window.addEventListener("novel-theme", listener);
  }

  const originalSetItem = mockLocalStorage.setItem;

  // Mock setItem to fail on BOTH settings write AND theme rollback
  mockLocalStorage.setItem = (key: string, val: string) => {
    if (key === KEYS.settings && val.includes("midnight")) {
      const err = new DOMException("Quota exceeded", "QuotaExceededError");
      Object.defineProperty(err, "code", { value: 22 });
      throw err;
    }
    if (key === KEYS.theme && val.includes("light")) {
      const err = new DOMException("Access is denied", "SecurityError");
      throw err;
    }
    originalSetItem(key, val);
  };

  eventDispatched = false;
  const themeSaveSuccess = progressStorage.saveThemeId("midnight");

  // Verify it returns false safely instead of throwing
  assert.equal(themeSaveSuccess, false);
  assert.equal(eventDispatched, false);

  // Verify persistence mode transitioned to recovery since rollback failed
  assert.equal(getPersistenceMode(), "recovery");

  // Restore mock
  mockLocalStorage.setItem = originalSetItem;
  if (typeof window !== "undefined") {
    window.removeEventListener("novel-theme", listener);
  }
});
