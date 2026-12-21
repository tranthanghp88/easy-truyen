import { buildMutationKey, getStorageScope } from "./storageScope";
import { acquireWriteLock } from "./syncWriteLock";
import {
  captureConflictStoreSnapshot,
  getConflict,
  notifyConflictChanged,
} from "./syncConflictStore";
import {
  enqueueInternal,
  getAllMutationsForUser,
  notifyOutboxChanged,
} from "./syncOutbox";
import {
  applyValidatedServerCurrent,
  notifyDomainChange,
} from "./syncLocalApply";
import { generateUuid } from "./syncDevice";
import { getAuthGeneration } from "./syncTab";
import {
  validateCloudReadingProgress,
  validateSpeechProgressPayload,
  validateChapterStatePayload,
  validateBookmarkPayload,
  validateUserSettingPayload,
} from "./syncDomainValidators";
import type { SyncDomain, SyncMutation } from "./syncTypes";
import {
  beginDurableWrites,
  recoverDurableWrites,
  assertReceiptIntent,
  linkReplacementMutation,
  recordTerminalReceipt,
} from "./anonymousDataReceipts";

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

function validateCloudPayload(domain: SyncDomain, entityKey: string, payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return false;
  switch (domain) {
    case "reading-progress": return validateCloudReadingProgress(payload, entityKey);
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

function boundary(userId: string, generation: number): void {
  const scope = getStorageScope();
  if (scope.kind !== "user" || scope.userId !== userId || getAuthGeneration() !== generation) throw new Error("user-id-mismatch");
}

export async function resolveKeepCloud(userId: string, tabId: string, target: ConflictResolutionTarget): Promise<ResolveResult> {
  const generation = getAuthGeneration();
  boundary(userId, generation);
  await acquireWriteLock(userId, tabId, () => {
    recoverDurableWrites(userId);
    boundary(userId, generation);
    const conflict = assertExactConflict(userId, target);
    const mutation = getAllMutationsForUser(userId).find((m) => m.mutationId === target.mutationId && m.status === "blocked");
    if (!mutation || mutation.domain !== target.domain || mutation.entityKey !== target.entityKey) throw new Error("blocked-mutation-not-found");
    if (!validateCloudPayload(target.domain, target.entityKey, conflict.cloudValue)) throw new Error("cloud-value-invalid");
    assertReceiptIntent(userId, mutation);
    const registry = JSON.parse(captureConflictStoreSnapshot(userId).raw ?? "{}");
    delete registry[`${target.domain}:${target.entityKey}`];
    const transaction = beginDurableWrites(userId);
    try {
      applyValidatedServerCurrent(userId, target.domain, target.entityKey, "applied", target.serverRevision,
        conflict.cloudValue, target.mutationId, { deferNotification: true, writer: transaction.write });
      recordTerminalReceipt(userId, target.mutationId, "conflict", target.serverRevision,
        { conflictAction: "keep-cloud" }, transaction.write);
      const mutationKey = buildMutationKey(userId, target.mutationId);
      try {
        transaction.write(mutationKey, null);
      } catch (error) {
        if (localStorage.getItem(mutationKey) !== null) throw new Error("Outbox delete verification failed", { cause: error });
        throw error;
      }
      transaction.write(`novel-reader:user:${userId}:sync-conflicts:v1`, JSON.stringify(registry));
      boundary(userId, generation);
      transaction.commit();
    } catch (error) { transaction.rollback(); throw error; }
  });
  notifyDomainChange(userId, target.domain, target.entityKey);
  notifyOutboxChanged(userId, target.mutationId);
  notifyConflictChanged(userId, target.domain, target.entityKey);
  return { resolved: true, action: "keep-cloud" };
}

export async function resolveUseDevice(userId: string, tabId: string, target: ConflictResolutionTarget): Promise<ResolveResult> {
  const generation = getAuthGeneration();
  boundary(userId, generation);
  let newMutationId = "";
  await acquireWriteLock(userId, tabId, async () => {
    recoverDurableWrites(userId);
    boundary(userId, generation);
    const conflict = assertExactConflict(userId, target);
    const blocked = getAllMutationsForUser(userId).find((m) => m.mutationId === target.mutationId && m.status === "blocked");
    if (!blocked || blocked.domain !== target.domain || blocked.entityKey !== target.entityKey) throw new Error("blocked-mutation-not-found");
    assertReceiptIntent(userId, blocked);
    newMutationId = generateUuid();
    const now = new Date().toISOString();
    const replacement: SyncMutation = { ...blocked, mutationId: newMutationId, baseServerRevision: conflict.serverRevision,
      status: "pending", retryCount: 0, nextRetryAt: null, processingAttemptId: undefined,
      blockedReason: undefined, lastErrorCode: undefined, createdAt: now, updatedAt: now };
    const registry = JSON.parse(captureConflictStoreSnapshot(userId).raw ?? "{}");
    delete registry[`${target.domain}:${target.entityKey}`];
    const transaction = beginDurableWrites(userId);
    try {
      await enqueueInternal(userId, replacement, { deferNotification: true, writer: transaction.write });
      boundary(userId, generation);
      linkReplacementMutation(userId, target.mutationId, newMutationId, replacement, transaction.write);
      const mutationKey = buildMutationKey(userId, target.mutationId);
      try {
        transaction.write(mutationKey, null);
      } catch (error) {
        if (localStorage.getItem(mutationKey) !== null) throw new Error("Outbox delete verification failed", { cause: error });
        throw error;
      }
      transaction.write(`novel-reader:user:${userId}:sync-conflicts:v1`, JSON.stringify(registry));
      transaction.commit();
    } catch (error) { transaction.rollback(); throw error; }
  });
  notifyOutboxChanged(userId, target.mutationId);
  notifyOutboxChanged(userId, newMutationId);
  notifyConflictChanged(userId, target.domain, target.entityKey);
  return { resolved: true, action: "use-device", newMutationId };
}
