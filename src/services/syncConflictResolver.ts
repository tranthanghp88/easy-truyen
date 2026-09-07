import { getStorageScope } from "./storageScope";
import { acquireWriteLock } from "./syncWriteLock";
import {
  captureConflictStoreSnapshot,
  clearConflictExactSync,
  getConflict,
  notifyConflictChanged,
  restoreConflictStoreSnapshotVerified,
} from "./syncConflictStore";
import {
  captureOutboxMutationSnapshot,
  deleteOutboxMutationExactInternal,
  enqueueInternal,
  getAllMutationsForUser,
  notifyOutboxChanged,
  restoreOutboxMutationSnapshotVerified,
} from "./syncOutbox";
import {
  applyValidatedServerCurrent,
  captureDomainApplySnapshot,
  notifyDomainChange,
  restoreDomainApplySnapshotVerified,
} from "./syncLocalApply";
import { generateUuid } from "./syncDevice";
import { markSyncRecovery } from "./syncRecovery";
import {
  validateReadingProgressPayload,
  validateSpeechProgressPayload,
  validateChapterStatePayload,
  validateBookmarkPayload,
  validateUserSettingPayload,
} from "./syncDomainValidators";
import type { SyncDomain, SyncMutation } from "./syncTypes";

export interface ConflictResolutionTarget {
  domain: SyncDomain;
  entityKey: string;
  mutationId: string;
  serverRevision: number;
}

export interface ResolveResult {
  resolved: boolean;
  action: "keep-cloud" | "use-device";
  newMutationId?: string;
}

function validateCloudPayload(domain: SyncDomain, payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return false;
  switch (domain) {
    case "reading-progress": return validateReadingProgressPayload(payload);
    case "speech-progress": return validateSpeechProgressPayload(payload);
    case "chapter-state": return validateChapterStatePayload(payload);
    case "bookmark": return validateBookmarkPayload(payload);
    case "user-setting": return validateUserSettingPayload(payload);
    case "reading-history": return true;
  }
}

function assertExactConflict(
  userId: string,
  target: ConflictResolutionTarget
) {
  const conflict = getConflict(userId, target.domain, target.entityKey);
  if (!conflict) throw new Error("conflict-not-found");
  if (
    conflict.mutationId !== target.mutationId ||
    conflict.serverRevision !== target.serverRevision
  ) {
    throw new Error("conflict-identity-mismatch");
  }
  return conflict;
}

function rollbackResolution(steps: Array<() => void>): void {
  let rollbackFailed = false;
  for (const step of steps) {
    try {
      step();
    } catch {
      rollbackFailed = true;
    }
  }
  if (rollbackFailed) {
    try { markSyncRecovery("sync-resolution-rollback-failed"); } catch { /* best effort */ }
    throw new Error("sync-resolution-rollback-failed");
  }
}

export async function resolveKeepCloud(
  userId: string,
  tabId: string,
  target: ConflictResolutionTarget
): Promise<ResolveResult> {
  const scope = getStorageScope();
  if (scope.kind !== "user" || scope.userId !== userId) throw new Error("user-id-mismatch");

  await acquireWriteLock(userId, tabId, async () => {
    const conflict = assertExactConflict(userId, target);
    const blockedMutation = getAllMutationsForUser(userId).find(
      (mutation) => mutation.domain === target.domain &&
        mutation.entityKey === target.entityKey &&
        mutation.mutationId === target.mutationId &&
        mutation.status === "blocked"
    );
    if (!blockedMutation) throw new Error("blocked-mutation-not-found");
    if (!validateCloudPayload(target.domain, conflict.cloudValue)) {
      throw new Error("cloud-value-invalid");
    }

    const domainSnapshot = captureDomainApplySnapshot(userId, target.domain, target.entityKey);
    const outboxSnapshot = captureOutboxMutationSnapshot(userId, target.mutationId);
    const conflictSnapshot = captureConflictStoreSnapshot(userId);
    if (outboxSnapshot.raw === null) throw new Error("blocked-mutation-not-found");

    try {
      applyValidatedServerCurrent(
        userId,
        target.domain,
        target.entityKey,
        "applied",
        target.serverRevision,
        conflict.cloudValue,
        target.mutationId,
        { deferNotification: true }
      );
      deleteOutboxMutationExactInternal(userId, target.mutationId, outboxSnapshot.raw);
      clearConflictExactSync(
        userId,
        target.domain,
        target.entityKey,
        target.mutationId,
        target.serverRevision,
        { deferNotification: true }
      );
      if (getConflict(userId, target.domain, target.entityKey) !== null) {
        throw new Error("conflict-clear-verification-failed");
      }
    } catch (error) {
      rollbackResolution([
        () => restoreDomainApplySnapshotVerified(domainSnapshot),
        () => restoreOutboxMutationSnapshotVerified(outboxSnapshot),
        () => restoreConflictStoreSnapshotVerified(conflictSnapshot),
      ]);
      throw error;
    }
  });

  notifyDomainChange(userId, target.domain, target.entityKey);
  notifyOutboxChanged(userId, target.mutationId);
  notifyConflictChanged(userId, target.domain, target.entityKey);
  return { resolved: true, action: "keep-cloud" };
}

export async function resolveUseDevice(
  userId: string,
  tabId: string,
  target: ConflictResolutionTarget
): Promise<ResolveResult> {
  const scope = getStorageScope();
  if (scope.kind !== "user" || scope.userId !== userId) throw new Error("user-id-mismatch");

  let newMutationId = "";
  await acquireWriteLock(userId, tabId, async () => {
    const conflict = assertExactConflict(userId, target);
    const blockedMutation = getAllMutationsForUser(userId).find(
      (mutation) => mutation.domain === target.domain &&
        mutation.entityKey === target.entityKey &&
        mutation.mutationId === target.mutationId &&
        mutation.status === "blocked"
    );
    if (!blockedMutation) throw new Error("blocked-mutation-not-found");

    newMutationId = generateUuid();
    const rebasedMutation: Omit<SyncMutation, "status" | "retryCount" | "nextRetryAt"> = {
      formatVersion: 1,
      mutationId: newMutationId,
      userId,
      deviceId: blockedMutation.deviceId,
      domain: blockedMutation.domain,
      entityKey: blockedMutation.entityKey,
      operation: blockedMutation.operation,
      payload: blockedMutation.payload,
      baseServerRevision: conflict.serverRevision,
      explicitIntent: blockedMutation.explicitIntent,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const oldSnapshot = captureOutboxMutationSnapshot(userId, target.mutationId);
    const newSnapshot = captureOutboxMutationSnapshot(userId, newMutationId);
    const conflictSnapshot = captureConflictStoreSnapshot(userId);
    if (oldSnapshot.raw === null || newSnapshot.raw !== null) throw new Error("outbox-identity-mismatch");

    try {
      const written = await enqueueInternal(userId, rebasedMutation, { deferNotification: true });
      if (written.mutationId !== newMutationId || written.status !== "pending") {
        throw new Error("rebased-mutation-verification-failed");
      }
      deleteOutboxMutationExactInternal(userId, target.mutationId, oldSnapshot.raw);
      clearConflictExactSync(
        userId,
        target.domain,
        target.entityKey,
        target.mutationId,
        target.serverRevision,
        { deferNotification: true }
      );
      if (getConflict(userId, target.domain, target.entityKey) !== null) {
        throw new Error("conflict-clear-verification-failed");
      }
    } catch (error) {
      rollbackResolution([
        () => restoreOutboxMutationSnapshotVerified(newSnapshot),
        () => restoreOutboxMutationSnapshotVerified(oldSnapshot),
        () => restoreConflictStoreSnapshotVerified(conflictSnapshot),
      ]);
      throw error;
    }
  });

  notifyOutboxChanged(userId, target.mutationId);
  notifyOutboxChanged(userId, newMutationId);
  notifyConflictChanged(userId, target.domain, target.entityKey);
  return { resolved: true, action: "use-device", newMutationId };
}
