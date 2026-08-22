import type {
  AudioProgress,
  ReaderSettings,
  ReadingProgressV2,
  PlayerSettings,
  Bookmark,
  HistoryEntry,
  ChapterStatusMap
} from "../types/models";

const KEYS = {
  readingV1: "novel-reader:reading-progress:v1",
  reading: "novel-reader:reading-progress:v2",
  audio: "novel-reader:audio-progress:v1",
  settings: "novel-reader:reader-settings:v1",
  playerSettings: "novel-reader:player-settings:v1",
  bookmarks: "novel-reader:bookmarks:v1",
  history: "novel-reader:reading-history:v1",
  chapterStates: "novel-reader:chapter-states:v1",
  theme: "novel-reader:theme:v1"
} as const;

const isObject = (val: unknown): val is Record<string, unknown> => {
  return typeof val === "object" && val !== null && !Array.isArray(val);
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

const write = <T>(key: string, value: T) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {
    console.error("Failed to write to localStorage:", e);
  }
};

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

function validateReaderSettings(data: unknown): ReaderSettings {
  const fallback: ReaderSettings = { theme: "light", fontSize: 19, width: 730 };
  if (!isObject(data)) return fallback;

  const theme = data.theme;
  const fontSize = Number(data.fontSize);
  const width = Number(data.width);

  if (theme !== "light" && theme !== "warm" && theme !== "dark" && theme !== "midnight") return fallback;
  if (isNaN(fontSize) || fontSize < 12 || fontSize > 32) return fallback;
  if (isNaN(width) || width < 400 || width > 1200) return fallback;

  return { theme: theme as "light" | "warm" | "dark" | "midnight", fontSize, width };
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

// Perform idempotent migration from V1 to V2 per book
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
    write(KEYS.reading, v2Map);
  }
}

// Perform theme migration from reader settings if new theme key does not exist
export function migrateTheme() {
  const currentTheme = localStorage.getItem(KEYS.theme);
  if (!currentTheme) {
    const oldSettings = read(KEYS.settings);
    const settings = validateReaderSettings(oldSettings);
    write(KEYS.theme, { themeId: settings.theme });
  }
}

export const progressStorage = {
  keys: KEYS,

  getReading(bookId: string): ReadingProgressV2 | undefined {
    migrateProgressV1ToV2();
    return validateReadingProgressMapV2(read(KEYS.reading))[bookId];
  },

  saveReading(value: ReadingProgressV2) {
    migrateProgressV1ToV2();
    const all = validateReadingProgressMapV2(read(KEYS.reading));
    all[value.bookId] = value;
    write(KEYS.reading, all);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("novel-progress"));
    }
  },

  getAllReading(): Record<string, ReadingProgressV2> {
    migrateProgressV1ToV2();
    return validateReadingProgressMapV2(read(KEYS.reading));
  },

  getAudio(bookId: string): AudioProgress | undefined {
    return validateAudioProgressMap(read(KEYS.audio))[bookId];
  },

  saveAudio(value: AudioProgress) {
    const all = validateAudioProgressMap(read(KEYS.audio));
    all[value.bookId] = value;
    write(KEYS.audio, all);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("novel-progress"));
    }
  },

  getSettings(): ReaderSettings {
    const settings = validateReaderSettings(read(KEYS.settings));
    settings.theme = this.getThemeId() as "light" | "warm" | "dark" | "midnight";
    return settings;
  },

  saveSettings(value: ReaderSettings) {
    write(KEYS.settings, value);
    this.saveThemeId(value.theme);
  },

  getPlayerSettings(): PlayerSettings {
    return validatePlayerSettings(read(KEYS.playerSettings));
  },

  savePlayerSettings(value: PlayerSettings) {
    write(KEYS.playerSettings, value);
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

  addBookmark(value: Bookmark) {
    const list = validateBookmarksList(read(KEYS.bookmarks));
    const duplicate = list.some(
      b =>
        b.bookId === value.bookId &&
        b.chapterNumber === value.chapterNumber &&
        b.paragraphIndex === value.paragraphIndex
    );
    if (!duplicate) {
      list.push(value);
      write(KEYS.bookmarks, list);
    }
  },

  deleteBookmark(id: string) {
    const list = validateBookmarksList(read(KEYS.bookmarks));
    const filtered = list.filter(b => b.id !== id);
    write(KEYS.bookmarks, filtered);
  },

  // HISTORY (Recent Books)
  getHistory(): HistoryEntry[] {
    return validateHistoryList(read(KEYS.history)).sort(
      (a, b) => Date.parse(b.visitedAt) - Date.parse(a.visitedAt)
    );
  },

  addHistory(value: Omit<HistoryEntry, "visitedAt">) {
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

    write(KEYS.history, filtered);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("novel-history"));
    }
  },

  // CHAPTER STATUS MAP
  getChapterStatus(bookId: string, chapterNumber: number): "unread" | "reading" | "completed" {
    const all = validateChapterStatusMap(read(KEYS.chapterStates));
    const bookMap = all[bookId];
    if (!bookMap) return "unread";
    const statusObj = bookMap[chapterNumber];
    return statusObj ? statusObj.status : "unread";
  },

  saveChapterStatus(bookId: string, chapterNumber: number, status: "reading" | "completed") {
    const all = validateChapterStatusMap(read(KEYS.chapterStates));
    if (!all[bookId]) {
      all[bookId] = {};
    }

    const currentStatus = all[bookId][chapterNumber]?.status;

    // Do not downgrade completed back to reading
    if (currentStatus === "completed" && status === "reading") {
      return;
    }

    all[bookId][chapterNumber] = {
      status,
      updatedAt: new Date().toISOString()
    };

    write(KEYS.chapterStates, all);
  },

  // THEME PREFERENCE
  getThemeId(): string {
    migrateTheme();
    const raw = localStorage.getItem(KEYS.theme);
    if (raw) {
      try {
        const themeId = JSON.parse(raw).themeId;
        const allowed = ["light", "warm", "dark", "midnight"];
        if (allowed.includes(themeId)) {
          return themeId;
        }
      } catch {
        // Ignored, fallback below
      }
    }
    return "light";
  },

  saveThemeId(themeId: string) {
    const allowed = ["light", "warm", "dark", "midnight"];
    if (allowed.includes(themeId)) {
      write(KEYS.theme, { themeId });
      // Keep reader settings in sync
      const oldSettings = validateReaderSettings(read(KEYS.settings));
      oldSettings.theme = themeId as "light" | "warm" | "dark" | "midnight";
      write(KEYS.settings, oldSettings);

      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("novel-theme"));
      }
    }
  }
};
