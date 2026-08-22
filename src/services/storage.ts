import type { AudioProgress, ReaderSettings, ReadingProgress, PlayerSettings } from "../types/models";

const KEYS = {
  reading: "novel-reader:reading-progress:v1",
  audio: "novel-reader:audio-progress:v1",
  settings: "novel-reader:reader-settings:v1",
  playerSettings: "novel-reader:player-settings:v1"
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

function validateReadingProgressMap(data: unknown): Record<string, ReadingProgress> {
  const result: Record<string, ReadingProgress> = {};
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

  if (theme !== "light" && theme !== "warm" && theme !== "dark") return fallback;
  if (isNaN(fontSize) || fontSize < 12 || fontSize > 32) return fallback;
  if (isNaN(width) || width < 400 || width > 1200) return fallback;

  return { theme, fontSize, width };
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

export const progressStorage = {
  keys: KEYS,

  getReading(bookId: string): ReadingProgress | undefined {
    return validateReadingProgressMap(read(KEYS.reading))[bookId];
  },

  saveReading(value: ReadingProgress) {
    const all = validateReadingProgressMap(read(KEYS.reading));
    all[value.bookId] = value;
    write(KEYS.reading, all);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("novel-progress"));
    }
  },

  getAllReading(): Record<string, ReadingProgress> {
    return validateReadingProgressMap(read(KEYS.reading));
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
    return validateReaderSettings(read(KEYS.settings));
  },

  saveSettings(value: ReaderSettings) {
    write(KEYS.settings, value);
  },

  getPlayerSettings(): PlayerSettings {
    return validatePlayerSettings(read(KEYS.playerSettings));
  },

  savePlayerSettings(value: PlayerSettings) {
    write(KEYS.playerSettings, value);
  }
};
