import { SyncMutation } from "./syncTypes";
import { generateUuid, getOrInitializeDeviceId } from "./syncDevice";
import { getDomainMetadata } from "./syncMetadata";
import { commitLocalAndEnqueue } from "./syncTransaction";
import { addUnresolvedRecord, resolveChapterId } from "./syncUnresolved";
import { validateDomainPayload } from "./syncDomainValidators";
import type {
  BookmarkPayload,
  ChapterStatePayload,
  ReadingHistoryPayload,
  ReadingProgressPayload,
  SpeechProgressPayload,
  UserSettingPayload,
} from "./syncDomainTypes";
import { buildScopedKey, getStorageScope, STORAGE_DOMAINS } from "./storageScope";

function assertCurrentUserScope(userId: string): void {
  const scope = getStorageScope();
  if (scope.kind !== "user" || scope.userId !== userId) throw new Error("Storage account changed during sync write");
}

// Helper to determine if reading progress is a manual backward rewind
function isReadingRewind(bookId: string, chapterNumber: number, percentage: number, previousRaw?: string | null): boolean {
  try {
    const raw = previousRaw;
    if (!raw) return false;
    const progressMap = JSON.parse(raw);
    const existing = progressMap[bookId];
    if (!existing) return false;

    if (chapterNumber < existing.chapterNumber) {
      return true;
    }
    if (chapterNumber === existing.chapterNumber) {
      return percentage < existing.progressPercent;
    }
  } catch {
    // Ignored
  }
  return false;
}

// Helper to determine if speech progress is a manual backward seek
function isSpeechRewind(bookId: string, payload: Omit<SpeechProgressPayload, "chapterId">, previousRaw?: string | null): boolean {
  try {
    const raw = previousRaw;
    if (!raw) return false;
    const speechMap = JSON.parse(raw);
    const existing = speechMap[bookId];
    if (!existing) return false;

    if (payload.chapterNumber < existing.chapterNumber) {
      return true;
    }
    if (payload.chapterNumber === existing.chapterNumber) {
      return payload.paragraphIndex < existing.paragraphIndex;
    }
  } catch {
    // Ignored
  }
  return false;
}

export async function adaptReadingProgress(
  userId: string,
  tabId: string,
  bookId: string,
  chapterNumber: number,
  percentage: number,
  paragraphIndex: number,
  paragraphOffset: number,
  paragraphFingerprint: string,
  clientMutatedAt: string,
  previousRaw?: string | null,
  source: "automatic" | "navigation" = "navigation"
): Promise<void> {
  assertCurrentUserScope(userId);
  const payloadBase = {
    chapterNumber,
    progressPercent: percentage / 100,
    paragraphIndex,
    paragraphOffset,
    paragraphFingerprint,
    clientMutatedAt,
  };

  const isRewind = source === "navigation" && isReadingRewind(bookId, chapterNumber, percentage, previousRaw);
  const chapterId = await resolveChapterId(bookId, chapterNumber);
  assertCurrentUserScope(userId);

  if (!chapterId) {
    // Enqueue unresolved record
    await addUnresolvedRecord(userId, tabId, {
      domain: "reading-progress",
      bookId,
      chapterNumber,
      operation: "upsert",
      payload: { ...payloadBase, isExplicitJump: isRewind },
    });
    return;
  }

  const payload: ReadingProgressPayload = {
    ...payloadBase,
    chapterId,
    isExplicitJump: isRewind,
  };

  const deviceId = getOrInitializeDeviceId();
  const mutationId = generateUuid();
  const localKey = `novel-reader:user:${userId}:reading-progress:v2`;
  const currentRaw = localStorage.getItem(localKey);
  const metadata = getDomainMetadata(userId, "reading-progress", bookId);
  const baseServerRevision = metadata ? metadata.serverRevision : null;

  if (!validateDomainPayload("reading-progress", payload)) {
    throw new Error("Invalid reading progress payload validation");
  }

  const mutationInput: Omit<SyncMutation, "status" | "retryCount" | "nextRetryAt"> = {
    formatVersion: 1,
    mutationId,
    userId,
    deviceId,
    domain: "reading-progress",
    entityKey: bookId,
    operation: "upsert",
    payload,
    baseServerRevision,
    explicitIntent: isRewind ? "rewind" : undefined,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await commitLocalAndEnqueue(userId, tabId, localKey, currentRaw, mutationInput, previousRaw);
}

export async function adaptSpeechProgress(
  userId: string,
  tabId: string,
  bookId: string,
  chapterNumber: number,
  paragraphIndex: number,
  paragraphCount: number,
  playbackRate: number,
  autoNext: boolean,
  clientMutatedAt: string,
  voiceLocale: string,
  previousRaw?: string | null
): Promise<void> {
  assertCurrentUserScope(userId);
  const payloadBase = {
    chapterNumber,
    paragraphIndex,
    paragraphCount,
    playbackRate,
    autoNext,
    clientMutatedAt,
    voiceLocale,
  };

  const isRewind = isSpeechRewind(bookId, payloadBase, previousRaw);
  const chapterId = await resolveChapterId(bookId, chapterNumber);
  assertCurrentUserScope(userId);

  if (!chapterId) {
    await addUnresolvedRecord(userId, tabId, {
      domain: "speech-progress",
      bookId,
      chapterNumber,
      operation: "upsert",
      payload: { ...payloadBase, isExplicitJump: isRewind },
    });
    return;
  }

  const payload: SpeechProgressPayload = {
    ...payloadBase,
    chapterId,
    isExplicitJump: isRewind,
  };

  const deviceId = getOrInitializeDeviceId();
  const mutationId = generateUuid();
  const localKey = buildScopedKey({ kind: "user", userId }, STORAGE_DOMAINS.speech);
  const currentRaw = localStorage.getItem(localKey);
  const metadata = getDomainMetadata(userId, "speech-progress", bookId);
  const baseServerRevision = metadata ? metadata.serverRevision : null;

  if (!validateDomainPayload("speech-progress", payload)) {
    throw new Error("Invalid speech progress payload validation");
  }

  const mutationInput: Omit<SyncMutation, "status" | "retryCount" | "nextRetryAt"> = {
    formatVersion: 1,
    mutationId,
    userId,
    deviceId,
    domain: "speech-progress",
    entityKey: bookId,
    operation: "upsert",
    payload,
    baseServerRevision,
    explicitIntent: isRewind ? "rewind" : undefined,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await commitLocalAndEnqueue(userId, tabId, localKey, currentRaw, mutationInput, previousRaw);
}

export async function adaptChapterState(
  userId: string,
  tabId: string,
  bookId: string,
  chapterNumber: number,
  status: "reading" | "completed",
  previousRaw?: string | null
): Promise<void> {
  assertCurrentUserScope(userId);
  const chapterId = await resolveChapterId(bookId, chapterNumber);
  assertCurrentUserScope(userId);

  if (!chapterId) {
    await addUnresolvedRecord(userId, tabId, {
      domain: "chapter-state",
      bookId,
      chapterNumber,
      operation: "upsert",
      payload: { status },
    });
    return;
  }

  const payload: ChapterStatePayload = {
    chapterId,
    chapterNumber,
    status,
  };

  const deviceId = getOrInitializeDeviceId();
  const mutationId = generateUuid();
  const entityKey = `${bookId}:${chapterId}`;
  const localKey = `novel-reader:user:${userId}:chapter-states:v1`;
  const currentRaw = localStorage.getItem(localKey);
  const metadata = getDomainMetadata(userId, "chapter-state", entityKey);
  const baseServerRevision = metadata ? metadata.serverRevision : null;

  if (!validateDomainPayload("chapter-state", payload)) {
    throw new Error("Invalid chapter state payload validation");
  }

  const mutationInput: Omit<SyncMutation, "status" | "retryCount" | "nextRetryAt"> = {
    formatVersion: 1,
    mutationId,
    userId,
    deviceId,
    domain: "chapter-state",
    entityKey,
    operation: "upsert",
    payload,
    baseServerRevision,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await commitLocalAndEnqueue(userId, tabId, localKey, currentRaw, mutationInput, previousRaw);
}

export async function adaptBookmark(
  userId: string,
  tabId: string,
  bookmarkId: string,
  bookId: string,
  chapterNumber: number,
  paragraphIndex: number,
  note: string,
  createdAt: string,
  isDeleted: boolean,
  previousRaw?: string | null
): Promise<void> {
  assertCurrentUserScope(userId);
  const chapterId = await resolveChapterId(bookId, chapterNumber);
  assertCurrentUserScope(userId);

  if (!chapterId) {
    await addUnresolvedRecord(userId, tabId, {
      domain: "bookmark",
      bookId,
      chapterNumber,
      operation: isDeleted ? "delete" : "upsert",
      payload: { bookmarkId, paragraphIndex, note, createdAt, isDeleted },
    });
    return;
  }

  const payload: BookmarkPayload = {
    bookmarkId,
    bookId,
    chapterId,
    chapterNumber,
    paragraphIndex,
    note,
    createdAt,
    isDeleted,
  };

  const deviceId = getOrInitializeDeviceId();
  const mutationId = generateUuid();
  const localKey = `novel-reader:user:${userId}:bookmarks:v1`;
  const currentRaw = localStorage.getItem(localKey);
  const metadata = getDomainMetadata(userId, "bookmark", bookmarkId);
  const baseServerRevision = metadata ? metadata.serverRevision : null;

  if (!validateDomainPayload("bookmark", payload)) {
    throw new Error("Invalid bookmark payload validation");
  }

  const mutationInput: Omit<SyncMutation, "status" | "retryCount" | "nextRetryAt"> = {
    formatVersion: 1,
    mutationId,
    userId,
    deviceId,
    domain: "bookmark",
    entityKey: bookmarkId,
    operation: isDeleted ? "delete" : "upsert",
    payload,
    baseServerRevision,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await commitLocalAndEnqueue(userId, tabId, localKey, currentRaw, mutationInput, previousRaw);
}

export async function adaptReadingHistory(
  userId: string,
  tabId: string,
  bookId: string,
  bookTitle: string,
  bookCover: string,
  bookAuthor: string,
  chapterNumber: number,
  progressPercent: number,
  visitedAt: string,
  previousRaw?: string | null
): Promise<void> {
  assertCurrentUserScope(userId);
  const chapterId = await resolveChapterId(bookId, chapterNumber);
  assertCurrentUserScope(userId);

  if (!chapterId) {
    await addUnresolvedRecord(userId, tabId, {
      domain: "reading-history",
      bookId,
      chapterNumber,
      operation: "upsert",
      payload: { bookTitle, bookCover, bookAuthor, progressPercent, visitedAt },
    });
    return;
  }

  const payload: ReadingHistoryPayload = {
    bookTitle,
    bookCover,
    bookAuthor,
    chapterId,
    chapterNumber,
    progressPercent: progressPercent / 100,
    visitedAt,
  };

  const deviceId = getOrInitializeDeviceId();
  const mutationId = generateUuid();
  const localKey = `novel-reader:user:${userId}:reading-history:v1`;
  const currentRaw = localStorage.getItem(localKey);

  // History has NO baseServerRevision per database contract (revision is null)
  const baseServerRevision = null;

  if (!validateDomainPayload("reading-history", payload)) {
    throw new Error("Invalid reading history payload validation");
  }

  const mutationInput: Omit<SyncMutation, "status" | "retryCount" | "nextRetryAt"> = {
    formatVersion: 1,
    mutationId,
    userId,
    deviceId,
    domain: "reading-history",
    entityKey: bookId,
    operation: "upsert",
    payload,
    baseServerRevision,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await commitLocalAndEnqueue(userId, tabId, localKey, currentRaw, mutationInput, previousRaw);
}

export async function adaptUserSetting(
  userId: string,
  tabId: string,
  settingKey: "fontSize" | "theme" | "width" | "preferredVoiceLocale",
  settingValue: unknown,
  clientMutatedAt: string,
  previousRaw?: string | null
): Promise<void> {
  assertCurrentUserScope(userId);
  // settings key has no chapterId resolver
  const payload: UserSettingPayload = {
    settingKey,
    settingValue,
    clientMutatedAt,
  };

  const deviceId = getOrInitializeDeviceId();
  const mutationId = generateUuid();

  // Decide proper localKey depending on key (fontSize/width/preferredVoiceLocale -> settings, theme -> theme)
  const isTheme = settingKey === "theme";
  const localKey = isTheme
    ? `novel-reader:user:${userId}:theme:v1`
    : `novel-reader:user:${userId}:reader-settings:v1`;

  const currentRaw = localStorage.getItem(localKey);
  const metadata = getDomainMetadata(userId, "user-setting", settingKey);
  const baseServerRevision = metadata ? metadata.serverRevision : null;

  if (!validateDomainPayload("user-setting", payload)) {
    throw new Error("Invalid user setting payload validation");
  }

  const mutationInput: Omit<SyncMutation, "status" | "retryCount" | "nextRetryAt"> = {
    formatVersion: 1,
    mutationId,
    userId,
    deviceId,
    domain: "user-setting",
    entityKey: settingKey,
    operation: "upsert",
    payload,
    baseServerRevision,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await commitLocalAndEnqueue(userId, tabId, localKey, currentRaw, mutationInput, previousRaw);
}
