import type {
  ReadingProgressPayload,
  SpeechProgressPayload,
  ChapterStatePayload,
  BookmarkPayload,
  ReadingHistoryPayload,
  UserSettingPayload,
} from "./syncDomainTypes";

function isIsoDate(val: unknown): boolean {
  return typeof val === "string" && val.length <= 40 && !Number.isNaN(Date.parse(val));
}

function isStableId(val: unknown): val is string {
  return typeof val === "string" && val.length > 0 && val.length <= 200 &&
    val.trim() === val && !Array.from(val).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    });
}

function isValidUuid(val: unknown): val is string {
  return typeof val === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val);
}

function isLocale(val: unknown): val is string {
  return typeof val === "string" && val.length <= 35 &&
    /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(val);
}

function hasReadingPosition(p: Record<string, unknown>): boolean {
  return (
    typeof p.chapterNumber === "number" &&
    Number.isInteger(p.chapterNumber) &&
    p.chapterNumber >= 1 &&
    typeof p.progressPercent === "number" &&
    p.progressPercent >= 0 &&
    p.progressPercent <= 1 &&
    typeof p.paragraphIndex === "number" &&
    Number.isInteger(p.paragraphIndex) &&
    p.paragraphIndex >= 0 &&
    typeof p.paragraphOffset === "number" &&
    p.paragraphOffset >= 0 &&
    typeof p.paragraphFingerprint === "string" &&
    p.paragraphFingerprint.trim() !== ""
  );
}

export function validateReadingProgressPayload(payload: unknown): payload is ReadingProgressPayload {
  if (!payload || typeof payload !== "object") return false;
  const p = payload as Record<string, unknown>;
  return (
    isStableId(p.chapterId) &&
    hasReadingPosition(p) &&
    isIsoDate(p.clientMutatedAt) &&
    (p.isExplicitJump === undefined || typeof p.isExplicitJump === "boolean")
  );
}

export function validateCloudReadingProgress(snapshot: unknown, bookId: string): boolean {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return false;
  const value = snapshot as Record<string, unknown>;
  // Stored push responses use updatedAt and omit chapterId. Pull responses
  // can carry clientMutatedAt instead. Only the position is applied locally.
  return value.bookId === bookId &&
    hasReadingPosition(value) &&
    isIsoDate(value.updatedAt ?? value.clientMutatedAt);
}

export function validateSpeechProgressPayload(payload: unknown): payload is SpeechProgressPayload {
  if (!payload || typeof payload !== "object") return false;
  const p = payload as Record<string, unknown>;
  return (
    isStableId(p.chapterId) &&
    typeof p.chapterNumber === "number" &&
    Number.isInteger(p.chapterNumber) &&
    p.chapterNumber >= 1 &&
    typeof p.paragraphIndex === "number" &&
    Number.isInteger(p.paragraphIndex) &&
    p.paragraphIndex >= 0 &&
    typeof p.paragraphCount === "number" &&
    Number.isInteger(p.paragraphCount) &&
    p.paragraphCount > 0 &&
    p.paragraphIndex < p.paragraphCount &&
    typeof p.playbackRate === "number" &&
    p.playbackRate >= 0.5 &&
    p.playbackRate <= 2.0 &&
    typeof p.autoNext === "boolean" &&
    isIsoDate(p.clientMutatedAt) &&
    isLocale(p.voiceLocale) &&
    (p.isExplicitJump === undefined || typeof p.isExplicitJump === "boolean")
  );
}

export function validateChapterStatePayload(payload: unknown): payload is ChapterStatePayload {
  if (!payload || typeof payload !== "object") return false;
  const p = payload as Record<string, unknown>;
  return (
    isStableId(p.chapterId) &&
    typeof p.chapterNumber === "number" &&
    Number.isInteger(p.chapterNumber) &&
    p.chapterNumber >= 1 &&
    (p.status === "reading" || p.status === "completed")
  );
}

export function validateBookmarkPayload(payload: unknown): payload is BookmarkPayload {
  if (!payload || typeof payload !== "object") return false;
  const p = payload as Record<string, unknown>;
  return (
    isValidUuid(p.bookmarkId) &&
    typeof p.bookId === "string" &&
    p.bookId.trim() !== "" &&
    isStableId(p.chapterId) &&
    typeof p.chapterNumber === "number" &&
    Number.isInteger(p.chapterNumber) &&
    p.chapterNumber >= 1 &&
    typeof p.paragraphIndex === "number" &&
    Number.isInteger(p.paragraphIndex) &&
    p.paragraphIndex >= 0 &&
    typeof p.note === "string" &&
    isIsoDate(p.createdAt) &&
    typeof p.isDeleted === "boolean"
  );
}

export function validateReadingHistoryPayload(payload: unknown): payload is ReadingHistoryPayload {
  if (!payload || typeof payload !== "object") return false;
  const p = payload as Record<string, unknown>;
  return (
    typeof p.bookTitle === "string" &&
    p.bookTitle.trim() !== "" &&
    typeof p.bookCover === "string" &&
    typeof p.bookAuthor === "string" &&
    isStableId(p.chapterId) &&
    typeof p.chapterNumber === "number" &&
    Number.isInteger(p.chapterNumber) &&
    p.chapterNumber >= 1 &&
    typeof p.progressPercent === "number" &&
    p.progressPercent >= 0 &&
    p.progressPercent <= 1 &&
    isIsoDate(p.visitedAt)
  );
}

export function validateUserSettingPayload(payload: unknown): payload is UserSettingPayload {
  if (!payload || typeof payload !== "object") return false;
  const p = payload as Record<string, unknown>;
  if (!isIsoDate(p.clientMutatedAt)) return false;

  const key = p.settingKey;
  const val = p.settingValue;

  switch (key) {
    case "fontSize":
      return typeof val === "number" && Number.isInteger(val) && val >= 12 && val <= 32;
    case "theme":
      return val === "light" || val === "warm" || val === "dark" || val === "midnight";
    case "width":
      return typeof val === "number" && Number.isInteger(val) && val >= 400 && val <= 1200;
    case "preferredVoiceLocale":
      return isLocale(val);
    default:
      return false;
  }
}

export function validateDomainPayload(domain: string, payload: unknown): boolean {
  switch (domain) {
    case "reading-progress":
      return validateReadingProgressPayload(payload);
    case "speech-progress":
      return validateSpeechProgressPayload(payload);
    case "chapter-state":
      return validateChapterStatePayload(payload);
    case "bookmark":
      return validateBookmarkPayload(payload);
    case "reading-history":
      return validateReadingHistoryPayload(payload);
    case "user-setting":
      return validateUserSettingPayload(payload);
    default:
      return false;
  }
}
