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
