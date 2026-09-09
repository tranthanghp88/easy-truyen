import {
  buildScopedKey,
  STORAGE_DOMAINS,
  type StorageDomain,
  type StorageScope,
} from "./storageScope";
import { getDomainMetadata } from "./syncMetadata";
import { validateDomainPayload } from "./syncDomainValidators";
import { isValidUuid } from "./syncValidators";
import type { SyncDomain } from "./syncTypes";

export interface MergeAction {
  domain: SyncDomain;
  entityKey: string;
  operation: "upsert" | "delete";
  payload: unknown;
  baseServerRevision: number | null;
}

export interface ArchiveRecord {
  domain: string;
  entityKey: string;
  rawKey: string;
  payload: unknown;
  reason: string;
}

export interface UnresolvedRecord {
  domain: string;
  bookId: string;
  chapterNumber: number;
  payload: unknown;
}

export interface AnonymousMergePlan {
  datasetId: string;
  userId: string;
  actionsToEnqueue: MergeAction[];
  localOnlyRecords: ArchiveRecord[];
  unresolvedRecords: UnresolvedRecord[];
}

export function buildAnonymousMergePlan(
  userId: string,
  datasetId: string,
  sourceScope: StorageScope,
  snapshots?: { sourceSnapshots?: Record<string, string>; targetSnapshot?: Record<string, string> }
): AnonymousMergePlan {
  const actionsToEnqueue: MergeAction[] = [];
  const localOnlyRecords: ArchiveRecord[] = [];
  const unresolvedRecords: UnresolvedRecord[] = [];

  const userScope: StorageScope = { kind: "user", userId };

  const getRawForDomain = (domain: StorageDomain): { raw: string | null; key: string }[] => {
    const primaryKey = buildScopedKey(sourceScope, domain);
    const rawFromSnapshot = snapshots?.sourceSnapshots ? snapshots.sourceSnapshots[domain] ?? null : null;
    const primaryRaw = rawFromSnapshot !== null ? rawFromSnapshot : (snapshots?.sourceSnapshots ? null : localStorage.getItem(primaryKey));
    const results = [{ raw: primaryRaw, key: primaryKey }];
    if (sourceScope.kind === "anonymous" && !snapshots?.sourceSnapshots) {
      const legacyKey = buildScopedKey({ kind: "legacy" }, domain);
      const rawLegacyFromSnapshot = snapshots?.sourceSnapshots ? snapshots.sourceSnapshots[domain] ?? null : null;
      const rawLegacy = rawLegacyFromSnapshot !== null ? rawLegacyFromSnapshot : (snapshots?.sourceSnapshots ? null : localStorage.getItem(legacyKey));
      if (rawLegacy && legacyKey !== primaryKey) {
        results.push({ raw: rawLegacy, key: legacyKey });
      }
    }
    return results;
  };

  // 1. Reading progress
  const userReadingKey = buildScopedKey(userScope, STORAGE_DOMAINS.reading);
  const rawUserReadingFromSnapshot = snapshots?.targetSnapshot ? snapshots.targetSnapshot[STORAGE_DOMAINS.reading] ?? null : null;
  const rawUserReading = rawUserReadingFromSnapshot !== null ? rawUserReadingFromSnapshot : (snapshots?.targetSnapshot ? null : localStorage.getItem(userReadingKey));
  const userMap = rawUserReading ? (JSON.parse(rawUserReading) as Record<string, Record<string, unknown>>) : {};

  for (const { raw: rawSourceReading, key: sourceReadingKey } of getRawForDomain(STORAGE_DOMAINS.reading)) {
    if (!rawSourceReading) continue;
    try {
      const sourceMap = JSON.parse(rawSourceReading) as Record<string, Record<string, unknown>>;
      for (const [bookId, sourceVal] of Object.entries(sourceMap)) {
        const userVal = userMap[bookId];
        const metadata = getDomainMetadata(userId, "reading-progress", bookId);
        const baseServerRevision = metadata?.serverRevision ?? null;

        const sourceValObj = sourceVal as Record<string, unknown>;
        const rawPct = sourceValObj.progressPercent;
        const normalizedPct = typeof rawPct === "number" ? rawPct / 100 : 0;
        const normalizedVal = {
          ...sourceValObj,
          progressPercent: normalizedPct,
          clientMutatedAt: typeof sourceValObj.clientMutatedAt === "string" ? sourceValObj.clientMutatedAt : new Date().toISOString(),
        };

        if (!validateDomainPayload("reading-progress", normalizedVal)) {
          localOnlyRecords.push({
            domain: "reading-progress",
            entityKey: bookId,
            rawKey: sourceReadingKey,
            payload: sourceVal,
            reason: "Invalid reading progress payload",
          });
          continue;
        }

        if (!userVal) {
          actionsToEnqueue.push({
            domain: "reading-progress",
            entityKey: bookId,
            operation: "upsert",
            payload: normalizedVal,
            baseServerRevision,
          });
        } else {
          const userValObj = userVal as Record<string, unknown>;
          const sourceCh = typeof sourceValObj.chapterNumber === "number" ? sourceValObj.chapterNumber : 0;
          const userCh = typeof userValObj.chapterNumber === "number" ? userValObj.chapterNumber : 0;
          const sourcePct = normalizedPct;
          const userPctRaw = typeof userValObj.progressPercent === "number" ? userValObj.progressPercent : 0;
          const userPct = userPctRaw > 1 ? userPctRaw / 100 : userPctRaw;

          if (sourceCh > userCh || (sourceCh === userCh && sourcePct > userPct)) {
            actionsToEnqueue.push({
              domain: "reading-progress",
              entityKey: bookId,
              operation: "upsert",
              payload: normalizedVal,
              baseServerRevision,
            });
          } else {
            localOnlyRecords.push({
              domain: "reading-progress",
              entityKey: bookId,
              rawKey: sourceReadingKey,
              payload: sourceVal,
              reason: "User account progress is further or equal",
            });
          }
        }
      }
    } catch {
      localOnlyRecords.push({
        domain: "reading-progress",
        entityKey: "raw",
        rawKey: sourceReadingKey,
        payload: rawSourceReading,
        reason: "Corrupt source reading progress JSON",
      });
    }
  }

  // 2. Speech progress (strip device-only voiceURI and sync if valid; otherwise keep local)
  for (const { raw: rawSourceSpeech, key: sourceSpeechKey } of getRawForDomain(STORAGE_DOMAINS.speech)) {
    if (!rawSourceSpeech) continue;
    try {
      const sourceMap = JSON.parse(rawSourceSpeech) as Record<string, unknown>;
      for (const [bookId, val] of Object.entries(sourceMap)) {
        if (!val || typeof val !== "object") continue;
        const valObj = val as Record<string, unknown>;
        const stripped = { ...valObj };
        delete stripped.voiceURI;
        const normalizedSpeech = {
          ...stripped,
          clientMutatedAt: typeof valObj.clientMutatedAt === "string" ? valObj.clientMutatedAt : new Date().toISOString(),
        };

        if (validateDomainPayload("speech-progress", normalizedSpeech)) {
          const metadata = getDomainMetadata(userId, "speech-progress", bookId);
          actionsToEnqueue.push({
            domain: "speech-progress",
            entityKey: bookId,
            operation: "upsert",
            payload: normalizedSpeech,
            baseServerRevision: metadata?.serverRevision ?? null,
          });
        } else {
          localOnlyRecords.push({
            domain: "speech-progress",
            entityKey: bookId,
            rawKey: sourceSpeechKey,
            payload: val,
            reason: "Invalid or incomplete speech progress payload",
          });
        }
      }
    } catch {
      localOnlyRecords.push({
        domain: "speech-progress",
        entityKey: "raw",
        rawKey: sourceSpeechKey,
        payload: rawSourceSpeech,
        reason: "Corrupt speech progress JSON",
      });
    }
  }

  // 3. Bookmarks
  for (const { raw: rawSourceBm, key: sourceBmKey } of getRawForDomain(STORAGE_DOMAINS.bookmarks)) {
    if (!rawSourceBm) continue;
    try {
      const sourceList = JSON.parse(rawSourceBm) as Record<string, unknown>[];
      if (Array.isArray(sourceList)) {
        for (const bm of sourceList) {
          const bmId = bm?.id || bm?.bookmarkId;
          if (typeof bmId === "string" && isValidUuid(bmId)) {
            const metadata = getDomainMetadata(userId, "bookmark", bmId);
            actionsToEnqueue.push({
              domain: "bookmark",
              entityKey: bmId,
              operation: bm.isDeleted ? "delete" : "upsert",
              payload: {
                bookmarkId: bmId,
                bookId: bm.bookId,
                chapterId: bm.chapterId,
                chapterNumber: bm.chapterNumber,
                paragraphIndex: bm.paragraphIndex ?? 0,
                note: bm.note ?? "",
                createdAt: bm.createdAt || new Date().toISOString(),
                isDeleted: Boolean(bm.isDeleted),
              },
              baseServerRevision: metadata?.serverRevision ?? null,
            });
          } else {
            localOnlyRecords.push({
              domain: "bookmark",
              entityKey: String(bmId || "unknown"),
              rawKey: sourceBmKey,
              payload: bm,
              reason: "Bookmark ID is not valid UUID v4",
            });
          }
        }
      }
    } catch {
      localOnlyRecords.push({
        domain: "bookmark",
        entityKey: "raw",
        rawKey: sourceBmKey,
        payload: rawSourceBm,
        reason: "Corrupt bookmarks JSON",
      });
    }
  }

  // 4. Chapter states
  for (const { raw: rawSourceCh, key: sourceChKey } of getRawForDomain(STORAGE_DOMAINS.chapterStates)) {
    if (!rawSourceCh) continue;
    try {
      const sourceMap = JSON.parse(rawSourceCh) as Record<string, Record<string, Record<string, unknown>>>;
      if (typeof sourceMap === "object" && sourceMap !== null) {
        for (const [bookId, chMap] of Object.entries(sourceMap)) {
          if (typeof chMap === "object" && chMap !== null) {
            for (const [chNumStr, val] of Object.entries(chMap)) {
              const chNum = parseInt(chNumStr, 10);
              const chapterIdStr = typeof val?.chapterId === "string" && val.chapterId.trim().length > 0 ? val.chapterId.trim() : null;
              if (chapterIdStr) {
                const entityKey = `${bookId}:${chapterIdStr}`;
                const metadata = getDomainMetadata(userId, "chapter-state", entityKey);
                actionsToEnqueue.push({
                  domain: "chapter-state",
                  entityKey,
                  operation: "upsert",
                  payload: {
                    chapterId: chapterIdStr,
                    chapterNumber: chNum,
                    status: val.status || "reading",
                  },
                  baseServerRevision: metadata?.serverRevision ?? null,
                });
              } else {
                unresolvedRecords.push({
                  domain: "chapter-state",
                  bookId,
                  chapterNumber: chNum,
                  payload: val,
                });
              }
            }
          }
        }
      }
    } catch {
      localOnlyRecords.push({
        domain: "chapter-state",
        entityKey: "raw",
        rawKey: sourceChKey,
        payload: rawSourceCh,
        reason: "Corrupt chapter states JSON",
      });
    }
  }

  // 5. Reading History
  for (const { raw: rawSourceHist, key: sourceHistKey } of getRawForDomain(STORAGE_DOMAINS.history)) {
    if (!rawSourceHist) continue;
    try {
      const sourceList = JSON.parse(rawSourceHist) as Record<string, unknown>[];
      if (Array.isArray(sourceList)) {
        for (const h of sourceList) {
          if (h?.bookId && typeof h.bookId === "string") {
            const rawPct = typeof h.progressPercent === "number" ? h.progressPercent : 0;
            const normalizedPct = rawPct / 100;
            const normalizedHist = {
              bookTitle: typeof h.bookTitle === "string" ? h.bookTitle : "",
              bookCover: typeof h.bookCover === "string" ? h.bookCover : "",
              bookAuthor: typeof h.bookAuthor === "string" ? h.bookAuthor : "",
              chapterId: typeof h.chapterId === "string" && h.chapterId.trim() ? h.chapterId.trim() : undefined,
              chapterNumber: h.chapterNumber,
              progressPercent: normalizedPct,
              visitedAt: h.visitedAt,
            };

            if (validateDomainPayload("reading-history", normalizedHist)) {
              const metadata = getDomainMetadata(userId, "reading-history", h.bookId);
              actionsToEnqueue.push({
                domain: "reading-history",
                entityKey: h.bookId,
                operation: "upsert",
                payload: normalizedHist,
                baseServerRevision: metadata?.serverRevision ?? null,
              });
            } else {
              localOnlyRecords.push({
                domain: "reading-history",
                entityKey: h.bookId,
                rawKey: sourceHistKey,
                payload: h,
                reason: "Invalid reading history payload",
              });
            }
          } else {
            localOnlyRecords.push({
              domain: "reading-history",
              entityKey: String(h?.bookId || "unknown"),
              rawKey: sourceHistKey,
              payload: h,
              reason: "Invalid reading history record",
            });
          }
        }
      }
    } catch {
      localOnlyRecords.push({
        domain: "reading-history",
        entityKey: "raw",
        rawKey: sourceHistKey,
        payload: rawSourceHist,
        reason: "Corrupt reading history JSON",
      });
    }
  }

  // 6. Settings
  for (const { raw: rawSourceSet, key: sourceSetKey } of getRawForDomain(STORAGE_DOMAINS.settings)) {
    if (!rawSourceSet) continue;
    try {
      const setMap = JSON.parse(rawSourceSet) as Record<string, unknown>;
      for (const [sKey, sVal] of Object.entries(setMap)) {
        if (["fontSize", "width", "preferredVoiceLocale"].includes(sKey)) {
          const metadata = getDomainMetadata(userId, "user-setting", sKey);
          actionsToEnqueue.push({
            domain: "user-setting",
            entityKey: sKey,
            operation: "upsert",
            payload: {
              settingKey: sKey,
              settingValue: sVal,
              clientMutatedAt: typeof (sVal as Record<string, unknown>)?.clientMutatedAt === "string"
                ? (sVal as Record<string, unknown>).clientMutatedAt
                : new Date().toISOString(),
            },
            baseServerRevision: metadata?.serverRevision ?? null,
          });
        }
      }
    } catch {
      localOnlyRecords.push({
        domain: "user-setting",
        entityKey: "settings",
        rawKey: sourceSetKey,
        payload: rawSourceSet,
        reason: "Corrupt settings JSON",
      });
    }
  }

  for (const { raw: rawSourceTheme, key: sourceThemeKey } of getRawForDomain(STORAGE_DOMAINS.theme)) {
    if (!rawSourceTheme) continue;
    try {
      const themeObj = JSON.parse(rawSourceTheme) as { themeId?: string };
      if (themeObj?.themeId) {
        const metadata = getDomainMetadata(userId, "user-setting", "theme");
        actionsToEnqueue.push({
          domain: "user-setting",
          entityKey: "theme",
          operation: "upsert",
          payload: {
            settingKey: "theme",
            settingValue: themeObj.themeId,
            clientMutatedAt: new Date().toISOString(),
          },
          baseServerRevision: metadata?.serverRevision ?? null,
        });
      }
    } catch {
      localOnlyRecords.push({
        domain: "user-setting",
        entityKey: "theme",
        rawKey: sourceThemeKey,
        payload: rawSourceTheme,
        reason: "Corrupt theme JSON",
      });
    }
  }

  // Reject malformed payloads consistently across every domain before they reach the outbox.
  for (let i = actionsToEnqueue.length - 1; i >= 0; i -= 1) {
    const action = actionsToEnqueue[i];
    if (!validateDomainPayload(action.domain, action.payload)) {
      actionsToEnqueue.splice(i, 1);
      localOnlyRecords.push({
        domain: action.domain, entityKey: action.entityKey, rawKey: "",
        payload: action.payload, reason: "Payload does not satisfy cloud contract; original source retained",
      });
    }
  }

  return {
    datasetId,
    userId,
    actionsToEnqueue,
    localOnlyRecords,
    unresolvedRecords,
  };
}
