import { getStorageScope } from "./storageScope";
import { getDomainMetadataMap } from "./syncMetadata";
import { markSyncRecovery } from "./syncRecovery";
import { writeRawVerified, type DurableWriter } from "./anonymousDataReceipts";

export interface ApplyResult {
  applied: boolean;
  localKey: string;
  metadataKey: string;
}

export interface DomainApplySnapshot {
  localKey: string;
  metadataKey: string;
  localRaw: string | null;
  metadataRaw: string | null;
}

function restoreRawVerified(key: string, value: string | null): void {
  if (!key) return;
  if (value === null) {
    localStorage.removeItem(key);
  } else {
    localStorage.setItem(key, value);
  }
  if (localStorage.getItem(key) !== value) {
    throw new Error("sync-ack-rollback-failed");
  }
}

function toLocalCurrentValue(domain: string, currentValue: unknown): unknown {
  if (!currentValue || typeof currentValue !== "object" || Array.isArray(currentValue)) {
    return currentValue;
  }
  const value = currentValue as Record<string, unknown>;
  const updatedAt = typeof value.updatedAt === "string"
    ? value.updatedAt
    : typeof value.clientMutatedAt === "string"
      ? value.clientMutatedAt
      : undefined;

  if (domain === "reading-progress") {
    if (typeof value.progressPercent !== "number") return currentValue;
    return {
      ...value,
      progressPercent: value.progressPercent * 100,
      ...(updatedAt ? { updatedAt } : {}),
    };
  }
  if (domain === "speech-progress") {
    return { ...value, ...(updatedAt ? { updatedAt } : {}) };
  }
  if (domain === "reading-history") {
    if (typeof value.progressPercent !== "number") return currentValue;
    return { ...value, progressPercent: value.progressPercent * 100 };
  }
  return currentValue;
}

function getLocalKeyForDomain(userId: string, domain: string, entityKey: string): string {
  if (domain === "reading-progress") {
    return `novel-reader:user:${userId}:reading-progress:v2`;
  } else if (domain === "speech-progress") {
    return `novel-reader:user:${userId}:speech-progress:v1`;
  } else if (domain === "chapter-state") {
    return `novel-reader:user:${userId}:chapter-states:v1`;
  } else if (domain === "bookmark") {
    return `novel-reader:user:${userId}:bookmarks:v1`;
  } else if (domain === "reading-history") {
    return `novel-reader:user:${userId}:reading-history:v1`;
  } else if (domain === "user-setting") {
    return entityKey === "theme"
      ? `novel-reader:user:${userId}:theme:v1`
      : `novel-reader:user:${userId}:reader-settings:v1`;
  }
  return "";
}

export function notifyDomainChange(userId: string, domain: string, entityKey: string): void {
  if (
    typeof window !== "undefined" &&
    typeof window.dispatchEvent === "function" &&
    typeof CustomEvent !== "undefined"
  ) {
    const timestamp = new Date().toISOString();
    window.dispatchEvent(
      new CustomEvent("sync-local-applied", {
        detail: { userId, domain, entityKey, timestamp },
      })
    );

    if (domain === "reading-progress" || domain === "speech-progress" || domain === "chapter-state") {
      window.dispatchEvent(new CustomEvent("novel-progress", { detail: { userId, domain, entityKey, timestamp } }));
    } else if (domain === "bookmark") {
      window.dispatchEvent(new CustomEvent("novel-bookmarks-update", { detail: { userId, domain, entityKey, timestamp } }));
    } else if (domain === "reading-history") {
      window.dispatchEvent(new CustomEvent("novel-history", { detail: { userId, domain, entityKey, timestamp } }));
    } else if (domain === "user-setting") {
      window.dispatchEvent(new CustomEvent("novel-theme", { detail: { userId, domain, entityKey, timestamp } }));
    }
  }
}

export function captureDomainApplySnapshot(
  userId: string,
  domain: string,
  entityKey: string
): DomainApplySnapshot {
  const scope = getStorageScope();
  if (scope.kind !== "user" || scope.userId !== userId) {
    throw new Error("user-id-mismatch");
  }
  const localKey = getLocalKeyForDomain(userId, domain, entityKey);
  const metadataKey = `novel-reader:user:${userId}:sync-metadata:v1`;
  return {
    localKey,
    metadataKey,
    localRaw: localKey ? localStorage.getItem(localKey) : null,
    metadataRaw: localStorage.getItem(metadataKey),
  };
}

export function restoreDomainApplySnapshotVerified(snapshot: DomainApplySnapshot): void {
  try {
    restoreRawVerified(snapshot.localKey, snapshot.localRaw);
    restoreRawVerified(snapshot.metadataKey, snapshot.metadataRaw);
  } catch {
    try {
      markSyncRecovery("sync-domain-rollback-failed");
    } catch {
      /* best effort */
    }
    throw new Error("sync-domain-rollback-failed");
  }
}

export function applyValidatedServerCurrent(
  userId: string,
  domain: string,
  entityKey: string,
  status: "applied" | "duplicate" | "unchanged" | "applied_and_pruned" | "conflict",
  serverRevision: number | null,
  currentValue: unknown,
  mutationId?: string,
  options?: { skipMetaDataSave?: boolean; forceApply?: boolean; deferNotification?: boolean; writer?: DurableWriter }
): ApplyResult {
  const write = options?.writer ?? writeRawVerified;
  const scope = getStorageScope();
  if (scope.kind !== "user" || scope.userId !== userId) {
    throw new Error("user-id-mismatch");
  }

  const localKey = getLocalKeyForDomain(userId, domain, entityKey);
  const metadataKey = `novel-reader:user:${userId}:sync-metadata:v1`;

  const backupLocal = localKey ? localStorage.getItem(localKey) : null;
  const backupMetadata = localStorage.getItem(metadataKey);

  const localCurrentValue = toLocalCurrentValue(domain, currentValue);
  const localRaw = localKey ? localStorage.getItem(localKey) : null;

  try {
    if (localKey) {
      if (domain === "reading-history" && status === "applied_and_pruned") {
        const list = localRaw ? (JSON.parse(localRaw) as unknown[]) : [];
        const index = list.findIndex((h: unknown) => {
          const hist = h as { bookId: string };
          return hist && hist.bookId === entityKey;
        });
        if (index !== -1) {
          list.splice(index, 1);
          write(localKey, JSON.stringify(list));
        }
      } else if (localCurrentValue) {
        if (domain === "reading-progress") {
          const map = localRaw ? (JSON.parse(localRaw) as Record<string, unknown>) : {};
          map[entityKey] = localCurrentValue;
          write(localKey, JSON.stringify(map));
        } else if (domain === "speech-progress") {
          const map = localRaw ? (JSON.parse(localRaw) as Record<string, Record<string, unknown>>) : {};
          const existing = map[entityKey] || {};
          map[entityKey] = {
            ...existing,
            ...(localCurrentValue as Record<string, unknown>),
          };
          write(localKey, JSON.stringify(map));
        } else if (domain === "chapter-state") {
          const [bookId] = entityKey.split(":");
          const map = localRaw ? (JSON.parse(localRaw) as Record<string, Record<number, unknown>>) : {};
          if (!map[bookId]) map[bookId] = {};
          const val = localCurrentValue as { chapterNumber: number };
          map[bookId][val.chapterNumber] = localCurrentValue;
          write(localKey, JSON.stringify(map));
        } else if (domain === "bookmark") {
          const list = localRaw ? (JSON.parse(localRaw) as unknown[]) : [];
          const newVal = localCurrentValue as { id?: string; bookmarkId?: string; isDeleted?: boolean };
          const targetId = newVal.bookmarkId || newVal.id;
          const index = list.findIndex((b: unknown) => {
            const bm = b as { id?: string; bookmarkId?: string };
            return bm && (bm.bookmarkId === targetId || bm.id === targetId);
          });
          if (newVal.isDeleted) {
            if (index !== -1) list.splice(index, 1);
          } else {
            const canonical = {
              id: targetId,
              bookmarkId: targetId,
              ...(localCurrentValue as Record<string, unknown>),
            };
            if (index !== -1) {
              list[index] = canonical;
            } else {
              list.push(canonical);
            }
          }
          write(localKey, JSON.stringify(list));
        } else if (domain === "reading-history") {
          const list = localRaw ? (JSON.parse(localRaw) as unknown[]) : [];
          const newVal = localCurrentValue as { bookId: string; visitedAt: string };
          const index = list.findIndex((h: unknown) => {
            const hist = h as { bookId: string };
            return hist && hist.bookId === newVal.bookId;
          });
          if (index !== -1) {
            list[index] = newVal;
          } else {
            list.push(newVal);
          }
          list.sort((a: unknown, b: unknown) => {
            const ha = a as { visitedAt: string };
            const hb = b as { visitedAt: string };
            return Date.parse(hb.visitedAt) - Date.parse(ha.visitedAt);
          });
          if (list.length > 200) list.splice(200);
          write(localKey, JSON.stringify(list));
        } else if (domain === "user-setting") {
          if (entityKey === "theme") {
            const val = localCurrentValue as { settingValue: string };
            write(localKey, JSON.stringify({ themeId: val.settingValue }));
          } else {
            const val = localCurrentValue as { settingKey: string; settingValue: unknown };
            const map = localRaw ? (JSON.parse(localRaw) as Record<string, unknown>) : {};
            map[val.settingKey] = val.settingValue;
            write(localKey, JSON.stringify(map));
          }
        }
      }
    }

    if (!options?.skipMetaDataSave && domain !== "reading-history" && serverRevision !== null) {
      writeDomainMetadataVerified(userId, domain, entityKey, {
        serverRevision,
        ...(mutationId ? { lastMutationId: mutationId } : {}),
      }, write);
    }

    if (!options?.deferNotification) {
      notifyDomainChange(userId, domain, entityKey);
    }

    return { applied: true, localKey, metadataKey };
  } catch (err: unknown) {
    try {
      restoreRawVerified(localKey, backupLocal);
      restoreRawVerified(metadataKey, backupMetadata);
    } catch {
      try {
        markSyncRecovery("sync-ack-rollback-failed");
      } catch {
        /* best effort */
      }
      throw err;
    }
    throw err;
  }
}

export function writeDomainMetadataVerified(userId: string, domain: string, entityKey: string,
  value: { serverRevision: number; lastMutationId?: string }, writer: DurableWriter = writeRawVerified): void {
  const map = getDomainMetadataMap(userId);
  const key = `${domain}:${entityKey}`;
  const previous = map[key];
  map[key] = {
    ...previous,
    ...value,
    lastMutationId: value.lastMutationId ?? previous?.lastMutationId ?? null,
    updatedAt: new Date().toISOString(),
  };
  writer(`novel-reader:user:${userId}:sync-metadata:v1`, JSON.stringify(map));
}
