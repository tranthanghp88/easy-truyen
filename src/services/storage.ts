import type {
  AudioProgress,
  SpeechProgress,
  ReaderSettings,
  ReadingProgressV2,
  PlayerSettings,
  Bookmark,
  HistoryEntry,
  ChapterStatusMap
} from "../types/models";
import { THEMES, DEFAULT_THEME } from "../themes/registry";
import { activeStorageKey, STORAGE_DOMAINS, getStorageScope } from "./storageScope";
import {
  adaptReadingProgress,
  adaptSpeechProgress,
  adaptChapterState,
  adaptBookmark,
  adaptReadingHistory,
  adaptUserSetting
} from "./syncDomainAdapters";
import { currentTabId } from "./syncTab";
import { isSyncRecoveryActive } from "./syncRecovery";

// Schema Version Registry
export const CURRENT_SCHEMA_VERSIONS = {
  progress: 2,
  bookmarks: 1,
  history: 1,
  settings: 1,
  playerSettings: 1,
  theme: 1,
  chapterStates: 1,
  audioProgress: 1,
  speechProgress: 1
} as const;

// Key classifications
export const getMigrationSourceKeys = () => [KEYS.readingV1];

export const getManagedCurrentKeys = () => [KEYS.reading, KEYS.audio, KEYS.speech, KEYS.settings,
  KEYS.playerSettings, KEYS.bookmarks, KEYS.history, KEYS.chapterStates, KEYS.theme];

export const getMetadataKeys = () => [KEYS.versions, KEYS.journal];

export const KEYS = {
  get readingV1() { return activeStorageKey(STORAGE_DOMAINS.readingV1); },
  get reading() { return activeStorageKey(STORAGE_DOMAINS.reading); },
  get audio() { return activeStorageKey(STORAGE_DOMAINS.audio); },
  get speech() { return activeStorageKey(STORAGE_DOMAINS.speech); },
  get settings() { return activeStorageKey(STORAGE_DOMAINS.settings); },
  get playerSettings() { return activeStorageKey(STORAGE_DOMAINS.playerSettings); },
  get bookmarks() { return activeStorageKey(STORAGE_DOMAINS.bookmarks); },
  get history() { return activeStorageKey(STORAGE_DOMAINS.history); },
  get chapterStates() { return activeStorageKey(STORAGE_DOMAINS.chapterStates); },
  get theme() { return activeStorageKey(STORAGE_DOMAINS.theme); },
  get versions() { return activeStorageKey(STORAGE_DOMAINS.versions); },
  get journal() { return activeStorageKey(STORAGE_DOMAINS.journal); },
} as const;

export type PersistenceMode = "read-write" | "read-only-future-schema" | "recovery";
let currentPersistenceMode: PersistenceMode = "read-write";

export function getPersistenceMode(): PersistenceMode {
  return isSyncRecoveryActive() ? "recovery" : currentPersistenceMode;
}

export function setPersistenceMode(mode: PersistenceMode) {
  currentPersistenceMode = mode;
}

const isObject = (val: unknown): val is Record<string, unknown> => {
  return typeof val === "object" && val !== null && !Array.isArray(val);
};

// Raw internal string writer bypassing compatibility guards
export function writeInternalRaw(key: string, valueString: string) {
  try {
    localStorage.setItem(key, valueString);
  } catch (e) {
    console.error("Internal write failed:", e);
    throw e; // Propagate all write errors so migration runner can catch and rollback
  }
}

// User-facing structured object writer with write guards
export const writeUserData = <T>(key: string, value: T): boolean => {
  const persistenceMode = getPersistenceMode();
  if (persistenceMode !== "read-write") {
    console.warn(`Blocked save to ${key}: Storage is in ${persistenceMode} mode.`);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("novel-write-blocked", { detail: { key } }));
    }
    return false;
  }
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (e) {
    if (e instanceof DOMException && (e.name === "QuotaExceededError" || e.code === 22)) {
      console.warn("Storage quota exceeded during user write");
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("novel-quota-exceeded", { detail: { key } }));
      }
    } else {
      console.error("Failed to write to localStorage:", e);
    }
    return false;
  }
};

const read = (key: string): unknown => {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return undefined;
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
};

export interface BackupEnvelope {
  formatVersion: number;
  createdAt: string;
  appVersion: string;
  entries: Record<string, string | null>;
}

export interface MigrationJournal {
  formatVersion: number;
  migrationId: string;
  status: "running" | "completed" | "failed";
  backupKey: string;
  backupChecksum: string;
  fromVersions: Record<string, number>;
  targetVersions: Record<string, number>;
  startedAt: string;
}

// Checksum builder
export function calculateChecksum(entries: Record<string, string | null>): string {
  const sortedKeys = Object.keys(entries).sort();
  const parts = sortedKeys.map(k => `${k}:${entries[k]}`);
  const str = parts.join("|");
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 33) ^ str.charCodeAt(i);
  }
  return String(hash >>> 0);
}

export function restoreRawSnapshot(oldThemeRaw: string | null, oldSettingsRaw: string | null): void {
  try {
    if (oldThemeRaw === null) {
      localStorage.removeItem(KEYS.theme);
    } else {
      localStorage.setItem(KEYS.theme, oldThemeRaw);
    }
    if (oldSettingsRaw === null) {
      localStorage.removeItem(KEYS.settings);
    } else {
      localStorage.setItem(KEYS.settings, oldSettingsRaw);
    }
  } catch (err) {
    console.error("Critical: Rollback transaction failed. Degrading persistence mode.", err);
    setPersistenceMode("recovery");
  }
}

// Create backup envelope and return checksum and backup key name
export function createBackupEnvelope(activeJournalBackupKey?: string): { backupKey: string; checksum: string } {
  const backup: Record<string, string | null> = {};

  // Backup managed keys
  for (const key of getManagedCurrentKeys()) {
    backup[key] = localStorage.getItem(key);
  }

  // Backup source keys if present
  for (const key of getMigrationSourceKeys()) {
    backup[key] = localStorage.getItem(key);
  }

  // Backup versions registry
  backup[KEYS.versions] = localStorage.getItem(KEYS.versions);

  const envelope: BackupEnvelope = {
    formatVersion: 1,
    createdAt: new Date().toISOString(),
    appVersion: "0.5.0",
    entries: backup
  };

  const envelopeStr = JSON.stringify(envelope);
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const rand = Math.random().toString(36).substring(2, 8);
  const backupKey = `novel-reader:backup:${timestamp}:${rand}`;

  // Helper to prune backups (ignoring key currently locked by journal, but keeping total count <= 5)
  const pruneOldBackups = (maxAllowed = 4) => {
    const backupKeysList: string[] = [];
    let isLockedExists = false;

    if (activeJournalBackupKey && localStorage.getItem(activeJournalBackupKey) !== null) {
      isLockedExists = true;
    }

    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith("novel-reader:backup:") && k !== activeJournalBackupKey) {
        backupKeysList.push(k);
      }
    }
    backupKeysList.sort(); // Lexicographical ISO timestamp sorting

    const allowedUnlocked = isLockedExists ? Math.max(0, maxAllowed - 1) : maxAllowed;

    while (backupKeysList.length > allowedUnlocked) {
      const oldestKey = backupKeysList.shift();
      if (oldestKey) {
        localStorage.removeItem(oldestKey);
      }
    }
  };

  // Run initial prune to limit existing backups to 4 (so new backup makes it 5)
  pruneOldBackups(4);

  try {
    writeInternalRaw(backupKey, envelopeStr);
  } catch {
    // If quota/write fails, prune old backups down to 2 to free up space and try one more time
    pruneOldBackups(2);
    writeInternalRaw(backupKey, envelopeStr);
  }

  // Verification step (Read back, parse, and verify exact checksum matches)
  const readBack = localStorage.getItem(backupKey);
  if (!readBack) throw new Error("Verification failed: backup key is missing after write");
  const parsed = JSON.parse(readBack) as BackupEnvelope;

  // Verify checksum and keys matches exactly
  for (const key of Object.keys(backup)) {
    if (parsed.entries[key] !== backup[key]) {
      throw new Error(`Verification failed: backup content mismatch for key ${key}`);
    }
  }

  const checksum = calculateChecksum(backup);
  return { backupKey, checksum };
}

// Restore all keys from backup envelope
export function restoreBackup(backupKey: string, expectedChecksum: string) {
  const rawEnvelope = localStorage.getItem(backupKey);
  if (!rawEnvelope) {
    throw new Error(`Rollback failed: backup file ${backupKey} is missing`);
  }
  const envelope = JSON.parse(rawEnvelope) as BackupEnvelope;
  const checksum = calculateChecksum(envelope.entries);
  if (checksum !== expectedChecksum) {
    throw new Error("Rollback failed: backup checksum mismatch!");
  }

  // Restore raw string values or delete key if null
  for (const [key, rawValue] of Object.entries(envelope.entries)) {
    if (rawValue === null) {
      localStorage.removeItem(key);
    } else {
      writeInternalRaw(key, rawValue);
    }
  }
}

// PERSISTENCE MIGRATIONS ENGINE

// Idempotent transform progress V1 to V2
export function migrateProgressV1ToV2() {
  const v1Data = read(KEYS.readingV1);
  const v2Data = read(KEYS.reading);

  const v1Map = validateReadingProgressMapV1(v1Data);
  const v2Map = validateReadingProgressMapV2(v2Data);

  let changed = false;

  for (const [bookId, v1Entry] of Object.entries(v1Map)) {
    if (!v2Map[bookId]) {
      v2Map[bookId] = {
        bookId: v1Entry.bookId,
        chapterNumber: v1Entry.chapterNumber,
        progressPercent: v1Entry.progressPercent,
        updatedAt: v1Entry.updatedAt
      };
      changed = true;
    }
  }

  if (changed) {
    writeUserData(KEYS.reading, v2Map);
  }
}

// Idempotent theme setting migration
export function migrateTheme() {
  const currentTheme = localStorage.getItem(KEYS.theme);
  if (!currentTheme) {
    const oldSettings = read(KEYS.settings);
    const settings = validateReaderSettings(oldSettings);
    writeUserData(KEYS.theme, { themeId: settings.theme });
  }
}

// Run boot persistence initialization
export function initPersistence() {
  // 1. Compatibility Check (Future Version Gating)
  const rawVersions = localStorage.getItem(KEYS.versions);
  if (rawVersions) {
    let storedVersions: Record<string, unknown>;
    try {
      storedVersions = JSON.parse(rawVersions);
      if (!isObject(storedVersions)) {
        currentPersistenceMode = "recovery";
        console.error("Storage versions registry is not a valid object. Locked in recovery mode.");
        return;
      }
    } catch {
      currentPersistenceMode = "recovery";
      console.error("Storage versions registry is malformed JSON. Locked in recovery mode.");
      return;
    }

    let futureSchemaFound = false;
    let hasUnsafeVersion = false;

    for (const [key, storedVer] of Object.entries(storedVersions)) {
      if (typeof storedVer !== "number" || !Number.isInteger(storedVer) || storedVer <= 0) {
        hasUnsafeVersion = true;
        break;
      }
      const supportedVer = CURRENT_SCHEMA_VERSIONS[key as keyof typeof CURRENT_SCHEMA_VERSIONS];
      if (supportedVer === undefined || storedVer > supportedVer) {
        futureSchemaFound = true;
      }
    }

    if (hasUnsafeVersion) {
      currentPersistenceMode = "recovery";
      console.error("Unsafe schema version (non-positive integer) detected. Locked in recovery mode.");
      return;
    }

    if (futureSchemaFound) {
      currentPersistenceMode = "read-only-future-schema";
      console.warn("Storage is locked in read-only-future-schema mode (Future or unknown DB versions present).");
      return;
    }
  }

  // 2. Journal recovery check
  const rawJournal = localStorage.getItem(KEYS.journal);
  if (rawJournal) {
    try {
      const journal = JSON.parse(rawJournal) as MigrationJournal;
      if (journal.status === "running") {
        let rollbackSuccess = false;
        // Rollback once to protect data
        try {
          restoreBackup(journal.backupKey, journal.backupChecksum);
          journal.status = "failed";
          writeInternalRaw(KEYS.journal, JSON.stringify(journal));
          currentPersistenceMode = "recovery";
          rollbackSuccess = true;
        } catch (rollbackErr) {
          currentPersistenceMode = "recovery";
          throw new Error(`Rollback failed during recovery of interrupted migration: ${rollbackErr instanceof Error ? rollbackErr.message : rollbackErr}`);
        }
        if (rollbackSuccess) {
          throw new Error(`Interrupted migration detected. Rolled back from backup: ${journal.backupKey}. Recovery mode active.`);
        }
      } else if (journal.status === "failed") {
        currentPersistenceMode = "recovery";
        return;
      }
    } catch (e) {
      currentPersistenceMode = "recovery";
      throw e;
    }
  }

  // 3. Normal Migration execution
  let needsMigration = false;
  let currentVersions: Record<string, number> = {};
  if (rawVersions) {
    try {
      currentVersions = JSON.parse(rawVersions);
    } catch {
      currentVersions = {};
    }
  }

  for (const key of Object.keys(CURRENT_SCHEMA_VERSIONS)) {
    const v = currentVersions[key];
    if (v === undefined || v < CURRENT_SCHEMA_VERSIONS[key as keyof typeof CURRENT_SCHEMA_VERSIONS]) {
      needsMigration = true;
      break;
    }
  }

  // If already up to date, just register versions if missing and exit
  if (!needsMigration) {
    writeUserData(KEYS.versions, CURRENT_SCHEMA_VERSIONS);
    return;
  }

  // Perform migration steps
  let backupKeyName = "";
  let backupChecksumCode = "";
  try {
    const { backupKey, checksum } = createBackupEnvelope();
    backupKeyName = backupKey;
    backupChecksumCode = checksum;
  } catch (backupErr) {
    currentPersistenceMode = "recovery";
    throw new Error(`Migration aborted: could not write recovery backup. ${backupErr instanceof Error ? backupErr.message : backupErr}`);
  }

  // Open journal
  const migrationId = Math.random().toString(36).substring(2, 10);
  const journalObj: MigrationJournal = {
    formatVersion: 1,
    migrationId,
    status: "running",
    backupKey: backupKeyName,
    backupChecksum: backupChecksumCode,
    fromVersions: currentVersions,
    targetVersions: CURRENT_SCHEMA_VERSIONS,
    startedAt: new Date().toISOString()
  };

  writeInternalRaw(KEYS.journal, JSON.stringify(journalObj));

  try {
    // Run transformations in memory
    // Progress migration V1 to V2
    const v1Data = read(KEYS.readingV1);
    if (v1Data) {
      const v1Map = validateReadingProgressMapV1(v1Data);
      const v2Map = validateReadingProgressMapV2(read(KEYS.reading));
      for (const [bookId, entry] of Object.entries(v1Map)) {
        if (!v2Map[bookId]) {
          v2Map[bookId] = {
            bookId: entry.bookId,
            chapterNumber: entry.chapterNumber,
            progressPercent: entry.progressPercent,
            updatedAt: entry.updatedAt
          };
        }
      }
      writeInternalRaw(KEYS.reading, JSON.stringify(v2Map));
    }

    // Settings theme migration
    const oldSettings = read(KEYS.settings);
    if (oldSettings) {
      const settings = validateReaderSettings(oldSettings);
      const themeVal = { themeId: settings.theme };
      writeInternalRaw(KEYS.theme, JSON.stringify(themeVal));
    }

    // Write versions registry
    writeInternalRaw(KEYS.versions, JSON.stringify(CURRENT_SCHEMA_VERSIONS));

    // Mark journal completed
    journalObj.status = "completed";
    localStorage.removeItem(KEYS.journal); // Successfully completed, clean up journal
  } catch (migrationErr) {
    // Transform failed, trigger Rollback immediately
    try {
      restoreBackup(backupKeyName, backupChecksumCode);
      journalObj.status = "failed";
      writeInternalRaw(KEYS.journal, JSON.stringify(journalObj));
      currentPersistenceMode = "recovery";
    } catch (rollbackErr) {
      currentPersistenceMode = "recovery";
      throw new Error(`Migration failed, and subsequent rollback failed: ${rollbackErr instanceof Error ? rollbackErr.message : rollbackErr}`);
    }
    throw new Error(`Migration failed: ${migrationErr instanceof Error ? migrationErr.message : migrationErr}. Rolled back to safe state.`);
  }
}

// VALIDATIONS SECTION

function validateReadingProgressMapV2(data: unknown): Record<string, ReadingProgressV2> {
  const result: Record<string, ReadingProgressV2> = {};
  if (!isObject(data)) return result;

  for (const [bookId, item] of Object.entries(data)) {
    if (
      isObject(item) &&
      bookId === item.bookId &&
      typeof item.bookId === "string" &&
      item.bookId.trim() !== "" &&
      typeof item.chapterNumber === "number" &&
      Number.isInteger(item.chapterNumber) &&
      item.chapterNumber >= 1 &&
      typeof item.progressPercent === "number" &&
      Number.isFinite(item.progressPercent) &&
      item.progressPercent >= 0 &&
      item.progressPercent <= 100 &&
      typeof item.updatedAt === "string" &&
      !isNaN(Date.parse(item.updatedAt))
    ) {
      const entry: ReadingProgressV2 = {
        bookId: item.bookId,
        chapterNumber: item.chapterNumber,
        progressPercent: item.progressPercent,
        updatedAt: item.updatedAt
      };

      if (typeof item.paragraphIndex === "number" && Number.isInteger(item.paragraphIndex) && item.paragraphIndex >= 0) {
        entry.paragraphIndex = item.paragraphIndex;
      }
      if (typeof item.paragraphOffset === "number" && Number.isFinite(item.paragraphOffset) && item.paragraphOffset >= 0 && item.paragraphOffset <= 1) {
        entry.paragraphOffset = item.paragraphOffset;
      }
      if (typeof item.paragraphFingerprint === "string") {
        entry.paragraphFingerprint = item.paragraphFingerprint;
      }

      result[bookId] = entry;
    }
  }
  return result;
}

function validateReadingProgressMapV1(data: unknown): Record<string, { bookId: string; chapterNumber: number; progressPercent: number; updatedAt: string }> {
  const result: Record<string, { bookId: string; chapterNumber: number; progressPercent: number; updatedAt: string }> = {};
  if (!isObject(data)) return result;

  for (const [bookId, item] of Object.entries(data)) {
    if (
      isObject(item) &&
      bookId === item.bookId &&
      typeof item.bookId === "string" &&
      item.bookId.trim() !== "" &&
      typeof item.chapterNumber === "number" &&
      Number.isInteger(item.chapterNumber) &&
      item.chapterNumber >= 1 &&
      typeof item.progressPercent === "number" &&
      Number.isFinite(item.progressPercent) &&
      item.progressPercent >= 0 &&
      item.progressPercent <= 100 &&
      typeof item.updatedAt === "string" &&
      !isNaN(Date.parse(item.updatedAt))
    ) {
      result[bookId] = {
        bookId: item.bookId,
        chapterNumber: item.chapterNumber,
        progressPercent: item.progressPercent,
        updatedAt: item.updatedAt
      };
    }
  }
  return result;
}

function validateAudioProgressMap(data: unknown): Record<string, AudioProgress> {
  const result: Record<string, AudioProgress> = {};
  if (!isObject(data)) return result;

  for (const [bookId, item] of Object.entries(data)) {
    if (
      isObject(item) &&
      bookId === item.bookId &&
      typeof item.bookId === "string" &&
      item.bookId.trim() !== "" &&
      typeof item.chapterNumber === "number" &&
      Number.isInteger(item.chapterNumber) &&
      item.chapterNumber >= 1 &&
      typeof item.currentTime === "number" &&
      Number.isFinite(item.currentTime) &&
      item.currentTime >= 0 &&
      typeof item.duration === "number" &&
      Number.isFinite(item.duration) &&
      item.duration > 0 &&
      item.currentTime <= item.duration &&
      typeof item.playbackRate === "number" &&
      Number.isFinite(item.playbackRate) &&
      item.playbackRate >= 0.5 &&
      item.playbackRate <= 3.0 &&
      typeof item.autoNext === "boolean" &&
      typeof item.updatedAt === "string" &&
      !isNaN(Date.parse(item.updatedAt))
    ) {
      result[bookId] = {
        bookId: item.bookId,
        chapterNumber: item.chapterNumber,
        currentTime: item.currentTime,
        duration: item.duration,
        playbackRate: item.playbackRate,
        autoNext: item.autoNext,
        updatedAt: item.updatedAt
      };
    }
  }
  return result;
}

function validateSpeechProgressMap(data: unknown): Record<string, SpeechProgress> {
  const result: Record<string, SpeechProgress> = {};
  if (!isObject(data)) return result;

  for (const [bookId, item] of Object.entries(data)) {
    if (
      isObject(item) &&
      item.bookId === bookId &&
      typeof item.bookId === "string" &&
      Number.isInteger(item.chapterNumber) && Number(item.chapterNumber) >= 1 &&
      Number.isInteger(item.paragraphIndex) && Number(item.paragraphIndex) >= 0 &&
      Number.isInteger(item.paragraphCount) && Number(item.paragraphCount) > 0 &&
      Number(item.paragraphIndex) < Number(item.paragraphCount) &&
      typeof item.playbackRate === "number" && item.playbackRate >= 0.5 && item.playbackRate <= 2 &&
      typeof item.autoNext === "boolean" &&
      typeof item.updatedAt === "string" && !isNaN(Date.parse(item.updatedAt))
    ) {
      result[bookId] = {
        bookId,
        chapterNumber: Number(item.chapterNumber),
        paragraphIndex: Number(item.paragraphIndex),
        paragraphCount: Number(item.paragraphCount),
        playbackRate: item.playbackRate,
        autoNext: item.autoNext,
        updatedAt: item.updatedAt,
        ...(typeof item.voiceURI === "string" ? { voiceURI: item.voiceURI } : {}),
        ...(typeof item.voiceLocale === "string" ? { voiceLocale: item.voiceLocale } : {})
      };
    }
  }
  return result;
}

function validateReaderSettings(data: unknown): ReaderSettings {
  const fallback: ReaderSettings = { theme: "light", fontSize: 19, width: 730, chaptersPerPage: 1 };
  if (!isObject(data)) return fallback;

  const theme = data.theme;
  const fontSize = Number(data.fontSize);
  const width = Number(data.width);
  const chaptersPerPage = data.chaptersPerPage === undefined ? 1 : Number(data.chaptersPerPage);

  if (theme !== "light" && theme !== "warm" && theme !== "dark" && theme !== "midnight") return fallback;
  if (isNaN(fontSize) || fontSize < 12 || fontSize > 32) return fallback;
  if (isNaN(width) || width < 400 || width > 1200) return fallback;
  if (!Number.isInteger(chaptersPerPage) || chaptersPerPage < 1 || chaptersPerPage > 50) return fallback;

  return { theme: theme as "light" | "warm" | "dark" | "midnight", fontSize, width, chaptersPerPage };
}

function validatePlayerSettings(data: unknown): PlayerSettings {
  const fallback: PlayerSettings = { playbackRate: 1, autoNext: true };
  if (!isObject(data)) return fallback;

  const playbackRate = Number(data.playbackRate);
  const autoNext = data.autoNext;

  if (isNaN(playbackRate) || playbackRate < 0.5 || playbackRate > 3) return fallback;
  if (typeof autoNext !== "boolean") return fallback;

  return { playbackRate, autoNext };
}

function validateBookmarksList(data: unknown): Bookmark[] {
  if (!Array.isArray(data)) return [];
  const result: Bookmark[] = [];
  data.forEach(item => {
    if (
      isObject(item) &&
      typeof item.id === "string" &&
      item.id.trim() !== "" &&
      typeof item.bookId === "string" &&
      item.bookId.trim() !== "" &&
      typeof item.chapterNumber === "number" &&
      Number.isInteger(item.chapterNumber) &&
      item.chapterNumber >= 1 &&
      typeof item.paragraphIndex === "number" &&
      Number.isInteger(item.paragraphIndex) &&
      item.paragraphIndex >= 0 &&
      typeof item.createdAt === "string" &&
      !isNaN(Date.parse(item.createdAt))
    ) {
      const bookmark: Bookmark = {
        id: item.id,
        bookId: item.bookId,
        chapterNumber: item.chapterNumber,
        paragraphIndex: item.paragraphIndex,
        createdAt: item.createdAt
      };
      if (typeof item.note === "string") {
        bookmark.note = item.note;
      }
      result.push(bookmark);
    }
  });
  return result;
}

function validateHistoryList(data: unknown): HistoryEntry[] {
  if (!Array.isArray(data)) return [];
  const result: HistoryEntry[] = [];
  data.forEach(item => {
    if (
      isObject(item) &&
      typeof item.bookId === "string" &&
      item.bookId.trim() !== "" &&
      typeof item.bookTitle === "string" &&
      item.bookTitle.trim() !== "" &&
      typeof item.bookCover === "string" &&
      typeof item.bookAuthor === "string" &&
      typeof item.chapterNumber === "number" &&
      Number.isInteger(item.chapterNumber) &&
      item.chapterNumber >= 1 &&
      typeof item.progressPercent === "number" &&
      Number.isFinite(item.progressPercent) &&
      item.progressPercent >= 0 &&
      item.progressPercent <= 100 &&
      typeof item.visitedAt === "string" &&
      !isNaN(Date.parse(item.visitedAt))
    ) {
      result.push({
        bookId: item.bookId,
        bookTitle: item.bookTitle,
        bookCover: item.bookCover,
        bookAuthor: item.bookAuthor,
        chapterNumber: item.chapterNumber,
        progressPercent: item.progressPercent,
        visitedAt: item.visitedAt
      });
    }
  });
  return result;
}

function validateChapterStatusMap(data: unknown): ChapterStatusMap {
  const result: ChapterStatusMap = {};
  if (!isObject(data)) return result;

  for (const [bookId, chapterMap] of Object.entries(data)) {
    if (isObject(chapterMap)) {
      const innerMap: Record<number, { status: "reading" | "completed"; updatedAt: string }> = {};
      for (const [chapNumStr, item] of Object.entries(chapterMap)) {
        const chapNum = Number(chapNumStr);
        if (
          !isNaN(chapNum) &&
          isObject(item) &&
          (item.status === "reading" || item.status === "completed") &&
          typeof item.updatedAt === "string" &&
          !isNaN(Date.parse(item.updatedAt))
        ) {
          innerMap[chapNum] = {
            status: item.status,
            updatedAt: item.updatedAt
          };
        }
      }
      if (Object.keys(innerMap).length > 0) {
        result[bookId] = innerMap;
      }
    }
  }
  return result;
}

export const progressStorage = {
  keys: KEYS,

  getReading(bookId: string): ReadingProgressV2 | undefined {
    migrateProgressV1ToV2();
    return validateReadingProgressMapV2(read(KEYS.reading))[bookId];
  },

  saveReading(value: ReadingProgressV2, source: "automatic" | "navigation" = "navigation"): boolean {
    migrateProgressV1ToV2();
    const previousRaw = localStorage.getItem(KEYS.reading);
    const all = validateReadingProgressMapV2(read(KEYS.reading));
    all[value.bookId] = value;
    if (writeUserData(KEYS.reading, all)) {
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("novel-progress"));
      }
      const scope = getStorageScope();
      if (scope.kind === "user" && scope.userId) {
        adaptReadingProgress(
          scope.userId,
          currentTabId,
          value.bookId,
          value.chapterNumber,
          value.progressPercent,
          value.paragraphIndex ?? 0,
          value.paragraphOffset ?? 0,
          value.paragraphFingerprint ?? "",
          value.updatedAt,
          previousRaw,
          source
        ).catch((err) => console.error("Sync error in saveReading:", err));
      }
      return true;
    }
    return false;
  },

  getAllReading(): Record<string, ReadingProgressV2> {
    migrateProgressV1ToV2();
    return validateReadingProgressMapV2(read(KEYS.reading));
  },

  getAudio(bookId: string): AudioProgress | undefined {
    return validateAudioProgressMap(read(KEYS.audio))[bookId];
  },

  saveAudio(value: AudioProgress): boolean {
    const all = validateAudioProgressMap(read(KEYS.audio));
    all[value.bookId] = value;
    if (writeUserData(KEYS.audio, all)) {
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("novel-progress"));
      }
      return true;
    }
    return false;
  },

  getSpeech(bookId: string): SpeechProgress | undefined {
    return validateSpeechProgressMap(read(KEYS.speech))[bookId];
  },

  getAllSpeech(): Record<string, SpeechProgress> {
    return validateSpeechProgressMap(read(KEYS.speech));
  },

  saveSpeech(value: SpeechProgress): boolean {
    const previousRaw = localStorage.getItem(KEYS.speech);
    const all = validateSpeechProgressMap(read(KEYS.speech));
    all[value.bookId] = value;
    if (writeUserData(KEYS.speech, all)) {
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("novel-progress"));
      }
      const scope = getStorageScope();
      if (scope.kind === "user" && scope.userId) {
        adaptSpeechProgress(
          scope.userId,
          currentTabId,
          value.bookId,
          value.chapterNumber,
          value.paragraphIndex,
          value.paragraphCount,
          value.playbackRate,
          value.autoNext,
          value.updatedAt,
          value.voiceLocale ?? "vi-VN",
          previousRaw
        ).catch((err) => console.error("Sync error in saveSpeech:", err));
      }
      return true;
    }
    return false;
  },

  getSettings(): ReaderSettings {
    const settings = validateReaderSettings(read(KEYS.settings));
    settings.theme = this.getThemeId() as "light" | "warm" | "dark" | "midnight";
    return settings;
  },

  saveSettings(value: ReaderSettings): boolean {
    const oldThemeRaw = localStorage.getItem(KEYS.theme);
    const oldSettingsRaw = localStorage.getItem(KEYS.settings);

    if (!writeUserData(KEYS.settings, value)) {
      return false;
    }

    if (!writeUserData(KEYS.theme, { themeId: value.theme })) {
      restoreRawSnapshot(oldThemeRaw, oldSettingsRaw);
      return false;
    }

    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("novel-theme"));
    }

    const scope = getStorageScope();
    if (scope.kind === "user" && scope.userId) {
      const nowStr = new Date().toISOString();
      adaptUserSetting(scope.userId, currentTabId, "fontSize", value.fontSize, nowStr, oldSettingsRaw).catch(() => {});
      adaptUserSetting(scope.userId, currentTabId, "width", value.width, nowStr, oldSettingsRaw).catch(() => {});
      adaptUserSetting(scope.userId, currentTabId, "theme", value.theme, nowStr, oldThemeRaw).catch(() => {});
    }
    return true;
  },

  getPlayerSettings(): PlayerSettings {
    return validatePlayerSettings(read(KEYS.playerSettings));
  },

  savePlayerSettings(value: PlayerSettings): boolean {
    return writeUserData(KEYS.playerSettings, value);
  },

  // BOOKMARKS
  getBookmarks(bookId: string): Bookmark[] {
    const list = validateBookmarksList(read(KEYS.bookmarks));
    return list
      .filter(b => b.bookId === bookId)
      .sort((a, b) => {
        if (a.chapterNumber !== b.chapterNumber) {
          return a.chapterNumber - b.chapterNumber;
        }
        return a.paragraphIndex - b.paragraphIndex;
      });
  },

  addBookmark(value: Bookmark): boolean {
    const previousRaw = localStorage.getItem(KEYS.bookmarks);
    const list = validateBookmarksList(read(KEYS.bookmarks));
    const duplicate = list.some(
      b =>
        b.bookId === value.bookId &&
        b.chapterNumber === value.chapterNumber &&
        b.paragraphIndex === value.paragraphIndex
    );
    if (!duplicate) {
      list.push(value);
      if (writeUserData(KEYS.bookmarks, list)) {
        if (typeof window !== "undefined") {
          window.dispatchEvent(new Event("novel-bookmarks-update"));
        }
        const scope = getStorageScope();
        if (scope.kind === "user" && scope.userId) {
          adaptBookmark(
            scope.userId,
            currentTabId,
            value.id,
            value.bookId,
            value.chapterNumber,
            value.paragraphIndex,
            value.note ?? "",
            value.createdAt,
            false,
            previousRaw
          ).catch((err) => console.error("Sync error in addBookmark:", err));
        }
        return true;
      }
    }
    return false;
  },

  deleteBookmark(id: string): boolean {
    const previousRaw = localStorage.getItem(KEYS.bookmarks);
    const list = validateBookmarksList(read(KEYS.bookmarks));
    const target = list.find(b => b.id === id);
    const filtered = list.filter(b => b.id !== id);
    if (writeUserData(KEYS.bookmarks, filtered)) {
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("novel-bookmarks-update"));
      }
      const scope = getStorageScope();
      if (scope.kind === "user" && scope.userId && target) {
        adaptBookmark(
          scope.userId,
          currentTabId,
          target.id,
          target.bookId,
          target.chapterNumber,
          target.paragraphIndex,
          target.note ?? "",
          target.createdAt,
          true,
          previousRaw
        ).catch((err) => console.error("Sync error in deleteBookmark:", err));
      }
      return true;
    }
    return false;
  },

  // HISTORY (Recent Books)
  getHistory(): HistoryEntry[] {
    return validateHistoryList(read(KEYS.history)).sort(
      (a, b) => Date.parse(b.visitedAt) - Date.parse(a.visitedAt)
    );
  },

  addHistory(value: Omit<HistoryEntry, "visitedAt">): boolean {
    const previousRaw = localStorage.getItem(KEYS.history);
    const list = validateHistoryList(read(KEYS.history));
    const filtered = list.filter(h => h.bookId !== value.bookId);

    const newEntry: HistoryEntry = {
      ...value,
      visitedAt: new Date().toISOString()
    };

    filtered.unshift(newEntry);

    // Limit to 200 items
    if (filtered.length > 200) {
      filtered.pop();
    }

    if (writeUserData(KEYS.history, filtered)) {
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("novel-history"));
      }
      const scope = getStorageScope();
      if (scope.kind === "user" && scope.userId) {
        adaptReadingHistory(
          scope.userId,
          currentTabId,
          newEntry.bookId,
          newEntry.bookTitle,
          newEntry.bookCover,
          newEntry.bookAuthor,
          newEntry.chapterNumber,
          newEntry.progressPercent,
          newEntry.visitedAt,
          previousRaw
        ).catch((err) => console.error("Sync error in addHistory:", err));
      }
      return true;
    }
    return false;
  },

  // CHAPTER STATUS MAP
  getChapterStatus(bookId: string, chapterNumber: number): "unread" | "reading" | "completed" {
    const all = validateChapterStatusMap(read(KEYS.chapterStates));
    const bookMap = all[bookId];
    if (!bookMap) return "unread";
    const statusObj = bookMap[chapterNumber];
    return statusObj ? statusObj.status : "unread";
  },

  saveChapterStatus(bookId: string, chapterNumber: number, status: "reading" | "completed"): boolean {
    const previousRaw = localStorage.getItem(KEYS.chapterStates);
    const all = validateChapterStatusMap(read(KEYS.chapterStates));
    if (!all[bookId]) {
      all[bookId] = {};
    }

    const currentStatus = all[bookId][chapterNumber]?.status;

    // Do not downgrade completed back to reading
    if (currentStatus === "completed" && status === "reading") {
      return false;
    }

    all[bookId][chapterNumber] = {
      status,
      updatedAt: new Date().toISOString()
    };

    if (writeUserData(KEYS.chapterStates, all)) {
      const scope = getStorageScope();
      if (scope.kind === "user" && scope.userId) {
        adaptChapterState(
          scope.userId,
          currentTabId,
          bookId,
          chapterNumber,
          status,
          previousRaw
        ).catch((err) => console.error("Sync error in saveChapterStatus:", err));
      }
      return true;
    }
    return false;
  },

  // THEME PREFERENCE
  getThemeId(): string {
    migrateTheme();
    const raw = localStorage.getItem(KEYS.theme);
    if (raw) {
      try {
        let themeId = JSON.parse(raw).themeId;
        const THEME_ALIASES: Record<string, string> = {
          "old-midnight": "midnight",
          "classic-warm": "warm"
        };
        if (THEME_ALIASES[themeId]) {
          themeId = THEME_ALIASES[themeId];
        }
        if (Object.keys(THEMES).includes(themeId)) {
          return themeId;
        }
      } catch {
        // Ignored
      }
    }
    return DEFAULT_THEME.id;
  },

  saveThemeId(themeId: string): boolean {
    if (!Object.keys(THEMES).includes(themeId)) {
      return false;
    }

    const oldThemeRaw = localStorage.getItem(KEYS.theme);
    const oldSettingsRaw = localStorage.getItem(KEYS.settings);

    if (!writeUserData(KEYS.theme, { themeId })) {
      return false;
    }

    const oldSettings = validateReaderSettings(read(KEYS.settings));
    oldSettings.theme = themeId as "light" | "warm" | "dark" | "midnight";

    if (!writeUserData(KEYS.settings, oldSettings)) {
      restoreRawSnapshot(oldThemeRaw, oldSettingsRaw);
      return false;
    }

    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("novel-theme"));
    }

    const scope = getStorageScope();
    if (scope.kind === "user" && scope.userId) {
      const nowStr = new Date().toISOString();
      adaptUserSetting(scope.userId, currentTabId, "theme", themeId, nowStr, oldThemeRaw).catch(() => {});
    }
    return true;
  }
};
