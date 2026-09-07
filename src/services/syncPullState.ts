import { isValidUserId, getStorageScope } from "./storageScope";
import type { SyncPullState } from "./syncTypes";
import { markSyncRecovery } from "./syncRecovery";

function buildPullStateKey(userId: string): string {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  return `novel-reader:user:${userId}:sync-pull-state:v1`;
}

export function getPullState(userId: string): SyncPullState {
  const scope = getStorageScope();
  if (scope.kind !== "user" || scope.userId !== userId) {
    throw new Error("user-id-mismatch");
  }
  const key = buildPullStateKey(userId);
  const raw = localStorage.getItem(key);
  if (!raw) return { version: 1, lastCompletedCutoff: null };

  try {
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      parsed.version !== 1 ||
      (parsed.lastCompletedCutoff !== null &&
        (typeof parsed.lastCompletedCutoff !== "string" ||
          Number.isNaN(Date.parse(parsed.lastCompletedCutoff))))
    ) {
      throw new Error("corrupt-pull-state");
    }
    return parsed as SyncPullState;
  } catch {
    try {
      markSyncRecovery("corrupt-pull-state");
    } catch {
      /* best effort */
    }
    throw new Error("corrupt-pull-state");
  }
}

export function savePullState(userId: string, state: SyncPullState): void {
  const scope = getStorageScope();
  if (scope.kind !== "user" || scope.userId !== userId) {
    throw new Error("user-id-mismatch");
  }
  const key = buildPullStateKey(userId);
  const raw = JSON.stringify(state);
  localStorage.setItem(key, raw);
  if (localStorage.getItem(key) !== raw) {
    throw new Error("Pull state write verification failed");
  }
}

export function advancePullCutoff(userId: string, cutoff: string): void {
  if (!cutoff || Number.isNaN(Date.parse(cutoff))) {
    throw new Error("Invalid cutoff timestamp");
  }
  savePullState(userId, { version: 1, lastCompletedCutoff: cutoff });
}
