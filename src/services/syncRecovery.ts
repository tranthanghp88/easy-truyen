const SYNC_RECOVERY_KEY = "novel-reader:sync-recovery:v1";

export function markSyncRecovery(reason: string): void {
  try {
    if (localStorage.getItem(SYNC_RECOVERY_KEY) === null) {
      localStorage.setItem(SYNC_RECOVERY_KEY, JSON.stringify({
        formatVersion: 1,
        reason,
        detectedAt: new Date().toISOString(),
      }));
    }
 } finally {
    if (
      typeof window !== "undefined" &&
      typeof window.dispatchEvent === "function" &&
      typeof CustomEvent !== "undefined"
    ) {
      window.dispatchEvent(new CustomEvent("novel-sync-recovery", { detail: { reason } }));
    }
  }
}

export function isSyncRecoveryActive(): boolean {
  return typeof localStorage !== "undefined" && localStorage.getItem(SYNC_RECOVERY_KEY) !== null;
}

export interface SyncRecoveryInfo {
  reason: string;
  detectedAt?: string;
}

export function getSyncRecoveryInfo(): SyncRecoveryInfo | null {
  if (typeof localStorage === "undefined") return null;
  const raw = localStorage.getItem(SYNC_RECOVERY_KEY);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SyncRecoveryInfo>;
    return {
      reason: typeof parsed.reason === "string" && parsed.reason ? parsed.reason : "unknown",
      detectedAt: typeof parsed.detectedAt === "string" ? parsed.detectedAt : undefined,
    };
  } catch {
    return { reason: "corrupt-recovery-flag" };
  }
}

/**
 * Clears stuck local sync/migration lock metadata so the device can resume safely
 * without deleting user reading progress, bookmarks, settings, or auth tokens.
 */
export function clearLocalRecoveryLocks(): string[] {
  if (typeof localStorage === "undefined") return [];
  const removed: string[] = [];
  const keysToInspect: string[] = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key) keysToInspect.push(key);
  }
  for (const key of keysToInspect) {
    const isStuckSyncMeta =
      key === SYNC_RECOVERY_KEY ||
      key.startsWith("novel-reader:durable-writes:") ||
      key.startsWith("novel-reader:sync-write-lease:") ||
      key.startsWith("novel-reader:restore-journal:") ||
      /^novel-reader:[^:]+:[^:]+:sync-(?:lease|outbox|metadata|pull-state|conflicts|unresolved):v\d+$/.test(key);

    if (isStuckSyncMeta) {
      localStorage.removeItem(key);
      removed.push(key);
      continue;
    }

    if (
      key === "novel-reader:scope-migration:v1" ||
      /^novel-reader:(?:anonymous|user:[^:]+|local:[^:]+:[^:]+):migration-journal:v\d+$/.test(key)
    ) {
      try {
        const parsed = JSON.parse(localStorage.getItem(key) || "null") as { status?: string } | null;
        if (!parsed || parsed.status !== "completed") {
          localStorage.removeItem(key);
          removed.push(key);
        }
      } catch {
        localStorage.removeItem(key);
        removed.push(key);
      }
    }
  }
  return removed;
}
