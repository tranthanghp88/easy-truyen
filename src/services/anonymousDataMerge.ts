import {
  buildScopedKey,
  STORAGE_DOMAINS,
  type StorageDomain,
  type StorageScope,
} from "./storageScope";
import { getDomainMetadata } from "./syncMetadata";
import { validateDomainPayload } from "./syncDomainValidators";
import { isValidUuid } from "./syncValidators";
import type { SyncDomain, SyncMutation } from "./syncTypes";
import type { CloudDatasetSnapshot } from "./anonymousDataSnapshot";
import type { ConflictSnapshot } from "./syncConflictStore";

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

export interface AnonymousMergePlanOptions {
  sourceSnapshots?: Record<string, string>;
  targetSnapshot?: Record<string, string>;
  cloudSnapshot?: CloudDatasetSnapshot;
  pendingMutations?: SyncMutation[];
  conflicts?: ConflictSnapshot[];
  resolvedChapters?: Map<string, string> | Record<string, string>;
}

export function buildAnonymousMergePlan(
  userId: string,
  datasetId: string,
  sourceScope: StorageScope,
  snapshotsOrOptions?:
    | { sourceSnapshots?: Record<string, string>; targetSnapshot?: Record<string, string> }
    | AnonymousMergePlanOptions
): AnonymousMergePlan {
  const options = snapshotsOrOptions as AnonymousMergePlanOptions | undefined;
  const actionsToEnqueue: MergeAction[] = [];
  const localOnlyRecords: ArchiveRecord[] = [];
  const unresolvedRecords: UnresolvedRecord[] = [];

  const userScope: StorageScope = { kind: "user", userId };

  const pendingKeys = new Set<string>(
    (options?.pendingMutations || []).map((m) => `${m.domain}:${m.entityKey}`)
  );
  const conflictKeys = new Set<string>(
    (options?.conflicts || []).map((c) => `${c.domain}:${c.entityKey}`)
  );

  const isPendingOrConflict = (domain: SyncDomain, entityKey: string): boolean => {
    return pendingKeys.has(`${domain}:${entityKey}`) || conflictKeys.has(`${domain}:${entityKey}`);
  };

  const getResolvedChapterId = (bookId: string, chapterNumber: number): string | null => {
    if (!options?.resolvedChapters) return null;
    const key = `${bookId}:${chapterNumber}`;
    if (options.resolvedChapters instanceof Map) {
      return options.resolvedChapters.get(key) ?? null;
    }
    return (options.resolvedChapters as Record<string, string>)[key] ?? null;
  };

  const getRawForDomain = (domain: StorageDomain): { raw: string | null; key: string }[] => {
    const primaryKey = buildScopedKey(sourceScope, domain);
    const rawFromSnapshot = options?.sourceSnapshots ? options.sourceSnapshots[domain] ?? null : null;
    const primaryRaw = rawFromSnapshot !== null ? rawFromSnapshot : (options?.sourceSnapshots ? null : localStorage.getItem(primaryKey));
    const results = [{ raw: primaryRaw, key: primaryKey }];
    if (sourceScope.kind === "anonymous" && !options?.sourceSnapshots) {
      const legacyKey = buildScopedKey({ kind: "legacy" }, domain);
      const rawLegacyFromSnapshot = options?.sourceSnapshots ? options.sourceSnapshots[domain] ?? null : null;
      const rawLegacy = rawLegacyFromSnapshot !== null ? rawLegacyFromSnapshot : (options?.sourceSnapshots ? null : localStorage.getItem(legacyKey));
      if (rawLegacy && legacyKey !== primaryKey) {
        results.push({ raw: rawLegacy, key: legacyKey });
      }
    }
    return results;
  };

  // 1. Reading progress
  const userReadingKey = buildScopedKey(userScope, STORAGE_DOMAINS.reading);
  const rawUserReadingFromSnapshot = options?.targetSnapshot ? options.targetSnapshot[STORAGE_DOMAINS.reading] ?? null : null;
  const rawUserReading = rawUserReadingFromSnapshot !== null ? rawUserReadingFromSnapshot : (options?.targetSnapshot ? null : localStorage.getItem(userReadingKey));
  const userMap = rawUserReading ? (JSON.parse(rawUserReading) as Record<string, Record<string, unknown>>) : {};

  for (const { raw: rawSourceReading, key: sourceReadingKey } of getRawForDomain(STORAGE_DOMAINS.reading)) {
    if (!rawSourceReading) continue;
    try {
      const sourceMap = JSON.parse(rawSourceReading) as Record<string, Record<string, unknown>>;
      for (const [bookId, sourceVal] of Object.entries(sourceMap)) {
        if (isPendingOrConflict("reading-progress", bookId)) {
          localOnlyRecords.push({
            domain: "reading-progress",
            entityKey: bookId,
            rawKey: sourceReadingKey,
            payload: sourceVal,
            reason: "Entity has pending mutation or active conflict; deferred until resolved",
          });
          continue;
        }

        const sourceValObj = sourceVal as Record<string, unknown>;
        const rawPct = sourceValObj.progressPercent;
        const normalizedPct = typeof rawPct === "number" ? rawPct / 100 : 0;
        const chNum = typeof sourceValObj.chapterNumber === "number" ? sourceValObj.chapterNumber : 0;

        let chapterId = typeof sourceValObj.chapterId === "string" && sourceValObj.chapterId.trim()
          ? sourceValObj.chapterId.trim()
          : null;
        if (!chapterId) {
          chapterId = getResolvedChapterId(bookId, chNum);
        }

        if (!chapterId) {
          unresolvedRecords.push({
            domain: "reading-progress",
            bookId,
            chapterNumber: chNum,
            payload: sourceVal,
          });
          continue;
        }

        if (!sourceValObj.paragraphFingerprint || typeof sourceValObj.paragraphFingerprint !== "string" || !sourceValObj.paragraphFingerprint.trim()) {
          localOnlyRecords.push({
            domain: "reading-progress",
            entityKey: bookId,
            rawKey: sourceReadingKey,
            payload: sourceVal,
            reason: "Missing paragraph fingerprint required for cloud sync",
          });
          continue;
        }

        const clientMutatedAt = typeof sourceValObj.clientMutatedAt === "string"
          ? sourceValObj.clientMutatedAt
          : typeof sourceValObj.updatedAt === "string"
          ? sourceValObj.updatedAt
          : new Date().toISOString();

        const normalizedVal = {
          ...sourceValObj,
          chapterId,
          progressPercent: normalizedPct,
          clientMutatedAt,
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

        // Compare against cloud snapshot first if present, otherwise against local userMap
        const cloudItem = options?.cloudSnapshot?.itemsByDomain["reading-progress"]?.find(
          (item) => item.entityKey === bookId
        );

        if (cloudItem) {
          const cloudVal = cloudItem.current as Record<string, unknown>;
          const cloudCh = typeof cloudVal.chapterNumber === "number" ? cloudVal.chapterNumber : 0;
          const cloudPct = typeof cloudVal.progressPercent === "number" ? cloudVal.progressPercent : 0;

          if (cloudCh > chNum || (cloudCh === chNum && cloudPct >= normalizedPct)) {
            localOnlyRecords.push({
              domain: "reading-progress",
              entityKey: bookId,
              rawKey: sourceReadingKey,
              payload: sourceVal,
              reason: "Cloud progress is further or equal",
            });
          } else {
            actionsToEnqueue.push({
              domain: "reading-progress",
              entityKey: bookId,
              operation: "upsert",
              payload: normalizedVal,
              baseServerRevision: cloudItem.serverRevision,
            });
          }
        } else if (userMap[bookId]) {
          const userValObj = userMap[bookId] as Record<string, unknown>;
          const userCh = typeof userValObj.chapterNumber === "number" ? userValObj.chapterNumber : 0;
          const userPctRaw = typeof userValObj.progressPercent === "number" ? userValObj.progressPercent : 0;
          const userPct = userPctRaw > 1 ? userPctRaw / 100 : userPctRaw;
          const metadata = getDomainMetadata(userId, "reading-progress", bookId);

          if (chNum > userCh || (chNum === userCh && normalizedPct > userPct)) {
            actionsToEnqueue.push({
              domain: "reading-progress",
              entityKey: bookId,
              operation: "upsert",
              payload: normalizedVal,
              baseServerRevision: metadata?.serverRevision ?? null,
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
        } else {
          const metadata = getDomainMetadata(userId, "reading-progress", bookId);
          actionsToEnqueue.push({
            domain: "reading-progress",
            entityKey: bookId,
            operation: "upsert",
            payload: normalizedVal,
            baseServerRevision: metadata?.serverRevision ?? null,
          });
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
        if (isPendingOrConflict("speech-progress", bookId)) {
          localOnlyRecords.push({
            domain: "speech-progress",
            entityKey: bookId,
            rawKey: sourceSpeechKey,
            payload: val,
            reason: "Entity has pending mutation or active conflict; deferred until resolved",
          });
          continue;
        }

        const valObj = val as Record<string, unknown>;
        const stripped = { ...valObj };
        delete stripped.voiceURI;
        const clientMutatedAt = typeof valObj.clientMutatedAt === "string"
          ? valObj.clientMutatedAt
          : typeof valObj.updatedAt === "string"
          ? valObj.updatedAt
          : new Date().toISOString();

        const normalizedSpeech = {
          ...stripped,
          clientMutatedAt,
        };

        if (!validateDomainPayload("speech-progress", normalizedSpeech)) {
          localOnlyRecords.push({
            domain: "speech-progress",
            entityKey: bookId,
            rawKey: sourceSpeechKey,
            payload: val,
            reason: "Invalid or incomplete speech progress payload",
          });
          continue;
        }

        const cloudItem = options?.cloudSnapshot?.itemsByDomain["speech-progress"]?.find(
          (item) => item.entityKey === bookId
        );
        const metadata = getDomainMetadata(userId, "speech-progress", bookId);
        const baseServerRevision = cloudItem ? cloudItem.serverRevision : (metadata?.serverRevision ?? null);

        if (cloudItem) {
          const cloudSpeech = cloudItem.current as Record<string, unknown>;
          const cloudCh = typeof cloudSpeech.chapterNumber === "number" ? cloudSpeech.chapterNumber : 0;
          const cloudIdx = typeof cloudSpeech.paragraphIndex === "number" ? cloudSpeech.paragraphIndex : 0;
          const localCh = typeof valObj.chapterNumber === "number" ? valObj.chapterNumber : 0;
          const localIdx = typeof valObj.paragraphIndex === "number" ? valObj.paragraphIndex : 0;

          if (cloudCh > localCh || (cloudCh === localCh && cloudIdx >= localIdx)) {
            localOnlyRecords.push({
              domain: "speech-progress",
              entityKey: bookId,
              rawKey: sourceSpeechKey,
              payload: val,
              reason: "Cloud speech progress is further or equal",
            });
            continue;
          }
        }

        actionsToEnqueue.push({
          domain: "speech-progress",
          entityKey: bookId,
          operation: "upsert",
          payload: normalizedSpeech,
          baseServerRevision,
        });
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
          if (typeof bmId !== "string" || !isValidUuid(bmId)) {
            localOnlyRecords.push({
              domain: "bookmark",
              entityKey: String(bmId || "unknown"),
              rawKey: sourceBmKey,
              payload: bm,
              reason: "Bookmark ID is not valid UUID v4",
            });
            continue;
          }

          if (isPendingOrConflict("bookmark", bmId)) {
            localOnlyRecords.push({
              domain: "bookmark",
              entityKey: bmId,
              rawKey: sourceBmKey,
              payload: bm,
              reason: "Entity has pending mutation or active conflict; deferred until resolved",
            });
            continue;
          }

          const cloudItem = options?.cloudSnapshot?.itemsByDomain["bookmark"]?.find(
            (item) => item.entityKey === bmId
          );
          const metadata = getDomainMetadata(userId, "bookmark", bmId);
          const baseServerRevision = cloudItem ? cloudItem.serverRevision : (metadata?.serverRevision ?? null);

          if (cloudItem) {
            const cloudBm = cloudItem.current as Record<string, unknown> | null;
            if ((cloudItem.current === false || cloudBm?.isDeleted) && !bm.isDeleted) {
              localOnlyRecords.push({
                domain: "bookmark",
                entityKey: bmId,
                rawKey: sourceBmKey,
                payload: bm,
                reason: "Cloud bookmark tombstone exists",
              });
              continue;
            }
          }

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
            baseServerRevision,
          });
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
              let chapterIdStr = typeof val?.chapterId === "string" && val.chapterId.trim().length > 0
                ? val.chapterId.trim()
                : null;
              if (!chapterIdStr) {
                chapterIdStr = getResolvedChapterId(bookId, chNum);
              }

              if (chapterIdStr) {
                const entityKey = `${bookId}:${chapterIdStr}`;
                if (isPendingOrConflict("chapter-state", entityKey)) {
                  localOnlyRecords.push({
                    domain: "chapter-state",
                    entityKey,
                    rawKey: sourceChKey,
                    payload: val,
                    reason: "Entity has pending mutation or active conflict; deferred until resolved",
                  });
                  continue;
                }

                const cloudItem = options?.cloudSnapshot?.itemsByDomain["chapter-state"]?.find(
                  (item) => item.entityKey === entityKey
                );
                const metadata = getDomainMetadata(userId, "chapter-state", entityKey);
                const baseServerRevision = cloudItem ? cloudItem.serverRevision : (metadata?.serverRevision ?? null);

                if (cloudItem) {
                  const cloudCh = cloudItem.current as Record<string, unknown>;
                  if (cloudCh?.status === "completed" && val.status !== "completed") {
                    localOnlyRecords.push({
                      domain: "chapter-state",
                      entityKey,
                      rawKey: sourceChKey,
                      payload: val,
                      reason: "Cloud chapter state is already completed",
                    });
                    continue;
                  }
                  if (cloudCh?.status === val.status) {
                    localOnlyRecords.push({
                      domain: "chapter-state",
                      entityKey,
                      rawKey: sourceChKey,
                      payload: val,
                      reason: "Cloud chapter state matches or is newer",
                    });
                    continue;
                  }
                }

                actionsToEnqueue.push({
                  domain: "chapter-state",
                  entityKey,
                  operation: "upsert",
                  payload: {
                    chapterId: chapterIdStr,
                    chapterNumber: chNum,
                    status: val.status || "reading",
                  },
                  baseServerRevision,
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
            if (isPendingOrConflict("reading-history", h.bookId)) {
              localOnlyRecords.push({
                domain: "reading-history",
                entityKey: h.bookId,
                rawKey: sourceHistKey,
                payload: h,
                reason: "Entity has pending mutation or active conflict; deferred until resolved",
              });
              continue;
            }

            const rawPct = typeof h.progressPercent === "number" ? h.progressPercent : 0;
            const normalizedPct = rawPct > 1 ? rawPct / 100 : rawPct;
            const chapterNum = typeof h.chapterNumber === "number" && Number.isInteger(h.chapterNumber) && h.chapterNumber >= 1
              ? h.chapterNumber
              : 1;
            const visitedAt = typeof h.visitedAt === "string" && !Number.isNaN(Date.parse(h.visitedAt))
              ? h.visitedAt
              : new Date().toISOString();
            const resolvedChapterId = typeof h.chapterId === "string" && h.chapterId.trim()
              ? h.chapterId.trim()
              : (getResolvedChapterId(h.bookId, chapterNum) || undefined);

            const normalizedHist = {
              bookTitle: typeof h.bookTitle === "string" ? h.bookTitle : "",
              bookCover: typeof h.bookCover === "string" ? h.bookCover : "",
              bookAuthor: typeof h.bookAuthor === "string" ? h.bookAuthor : "",
              chapterId: resolvedChapterId,
              chapterNumber: chapterNum,
              progressPercent: normalizedPct,
              visitedAt,
            };

            if (!validateDomainPayload("reading-history", normalizedHist)) {
              localOnlyRecords.push({
                domain: "reading-history",
                entityKey: h.bookId,
                rawKey: sourceHistKey,
                payload: h,
                reason: "Invalid reading history payload",
              });
              continue;
            }

            const cloudHist = options?.cloudSnapshot?.history?.find((item) => item.bookId === h.bookId);
            if (
              cloudHist &&
              Date.parse(cloudHist.visitedAt) >= Date.parse(visitedAt) &&
              cloudHist.chapterNumber >= chapterNum
            ) {
              localOnlyRecords.push({
                domain: "reading-history",
                entityKey: h.bookId,
                rawKey: sourceHistKey,
                payload: h,
                reason: "Cloud reading history is newer or equal",
              });
              continue;
            }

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
          if (isPendingOrConflict("user-setting", sKey)) {
            localOnlyRecords.push({
              domain: "user-setting",
              entityKey: sKey,
              rawKey: sourceSetKey,
              payload: sVal,
              reason: "Entity has pending mutation or active conflict; deferred until resolved",
            });
            continue;
          }

          const cloudItem = options?.cloudSnapshot?.itemsByDomain["user-setting"]?.find(
            (item) => item.entityKey === sKey
          );
          const metadata = getDomainMetadata(userId, "user-setting", sKey);
          const baseServerRevision = cloudItem ? cloudItem.serverRevision : (metadata?.serverRevision ?? null);

          const clientMutatedAt = typeof (sVal as Record<string, unknown>)?.clientMutatedAt === "string"
            ? (sVal as Record<string, unknown>).clientMutatedAt
            : new Date().toISOString();

          if (cloudItem && Date.parse(cloudItem.updatedAt) > Date.parse(String(clientMutatedAt))) {
            localOnlyRecords.push({
              domain: "user-setting",
              entityKey: sKey,
              rawKey: sourceSetKey,
              payload: sVal,
              reason: "Cloud user setting is newer",
            });
            continue;
          }

          actionsToEnqueue.push({
            domain: "user-setting",
            entityKey: sKey,
            operation: "upsert",
            payload: {
              settingKey: sKey,
              settingValue: sVal,
              clientMutatedAt,
            },
            baseServerRevision,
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
        if (isPendingOrConflict("user-setting", "theme")) {
          localOnlyRecords.push({
            domain: "user-setting",
            entityKey: "theme",
            rawKey: sourceThemeKey,
            payload: rawSourceTheme,
            reason: "Entity has pending mutation or active conflict; deferred until resolved",
          });
          continue;
        }

        const cloudItem = options?.cloudSnapshot?.itemsByDomain["user-setting"]?.find(
          (item) => item.entityKey === "theme"
        );
        const metadata = getDomainMetadata(userId, "user-setting", "theme");
        const baseServerRevision = cloudItem ? cloudItem.serverRevision : (metadata?.serverRevision ?? null);

        actionsToEnqueue.push({
          domain: "user-setting",
          entityKey: "theme",
          operation: "upsert",
          payload: {
            settingKey: "theme",
            settingValue: themeObj.themeId,
            clientMutatedAt: new Date().toISOString(),
          },
          baseServerRevision,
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
        domain: action.domain,
        entityKey: action.entityKey,
        rawKey: "",
        payload: action.payload,
        reason: "Payload does not satisfy cloud contract; original source retained",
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
