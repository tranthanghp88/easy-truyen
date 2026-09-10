import { buildMutationKey, buildOutboxMetadataKey, buildProcessingLeaseKey, getStorageScope, isValidUserId } from "./storageScope";
import type { SyncBlockedReason, SyncDomain, SyncMutation, SyncQueueSummary } from "./syncTypes";
import { validateMutation } from "./syncValidators";
import { acquireWriteLock } from "./syncWriteLock";
import { getAuthGeneration } from "./syncTab";
import { markSyncRecovery } from "./syncRecovery";
import { listConflicts, notifyConflictChanged } from "./syncConflictStore";
import {
  applyValidatedServerCurrent,
  writeDomainMetadataVerified,
  notifyDomainChange,
} from "./syncLocalApply";
import {
  beginDurableWrites,
  recoverDurableWrites,
  assertReceiptIntent,
  type DurableWriter,
  recordTerminalReceipt,
} from "./anonymousDataReceipts";

const MAX_MUTATION_COUNT = 1000;
const MAX_QUEUE_BYTES = 1024 * 1024;
const encoder = new TextEncoder();

type ScanResult = { mutations: SyncMutation[]; invalidCount: number; totalBytes: number };

export interface OutboxMutationSnapshot {
  userId: string;
  mutationId: string;
  raw: string | null;
}

function prefix(userId: string): string {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  return `novel-reader:user:${userId}:sync-outbox:v1:mutation:`;
}

function keys(userId: string): string[] {
  const expectedPrefix = prefix(userId);
  return Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
    .filter((key): key is string => Boolean(key?.startsWith(expectedPrefix)));
}

function readValid(userId: string, mutationId: string): SyncMutation | undefined {
  const key = buildMutationKey(userId, mutationId);
  const raw = localStorage.getItem(key);
  if (raw === null) return undefined;
  try {
    const parsed = JSON.parse(raw);
    const result = validateMutation(parsed, userId);
    if (!result.isValid) {
      throw new Error("outbox-corrupted-records");
    }
    return parsed as SyncMutation;
  } catch (err: unknown) {
    if (err instanceof Error && err.message === "outbox-corrupted-records") {
      throw err;
    }
    throw new Error("outbox-corrupted-records");
  }
}

function writeVerified(userId: string, mutation: SyncMutation): void {
  const key = buildMutationKey(userId, mutation.mutationId);
  const raw = JSON.stringify(mutation);
  localStorage.setItem(key, raw);
  if (localStorage.getItem(key) !== raw) throw new Error("Mutation write verification failed");
}

function restoreRawVerified(key: string, value: string | null): void {
  if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, value);
  if (localStorage.getItem(key) !== value) {
    throw new Error("sync-ack-rollback-failed");
  }
}

export function captureOutboxMutationSnapshot(
  userId: string,
  mutationId: string
): OutboxMutationSnapshot {
  return {
    userId,
    mutationId,
    raw: localStorage.getItem(buildMutationKey(userId, mutationId)),
  };
}

export function restoreOutboxMutationSnapshotVerified(snapshot: OutboxMutationSnapshot): void {
  try {
    restoreRawVerified(buildMutationKey(snapshot.userId, snapshot.mutationId), snapshot.raw);
  } catch {
    try { markSyncRecovery("sync-outbox-rollback-failed"); } catch { /* best effort */ }
    throw new Error("sync-outbox-rollback-failed");
  }
}

export function deleteOutboxMutationExactInternal(
  userId: string,
  mutationId: string,
  expectedRaw: string
): void {
  const key = buildMutationKey(userId, mutationId);
  if (localStorage.getItem(key) !== expectedRaw) throw new Error("outbox-identity-mismatch");
  const mutation = readValid(userId, mutationId);
  if (!mutation || mutation.mutationId !== mutationId) throw new Error("outbox-identity-mismatch");
  localStorage.removeItem(key);
  if (localStorage.getItem(key) !== null) throw new Error("Outbox delete verification failed");
}



function scan(userId: string): ScanResult {
  const mutations: SyncMutation[] = [];
  let invalidCount = 0;
  let totalBytes = 0;
  const seen = new Set<string>();
  for (const key of keys(userId)) {
    const raw = localStorage.getItem(key);
    if (raw === null) continue;
    totalBytes += encoder.encode(raw).byteLength;
    try {
      const candidate: unknown = JSON.parse(raw);
      const result = validateMutation(candidate, userId);
      const mutationId = key.slice(prefix(userId).length);
      if (!result.isValid || typeof candidate !== "object" || candidate === null) throw new Error("invalid");
      const mutation = candidate as SyncMutation;
      if (mutation.mutationId !== mutationId || seen.has(mutation.mutationId)) throw new Error("invalid");
      seen.add(mutation.mutationId);
      mutations.push(mutation);
    } catch {
      invalidCount += 1;
    }
  }
  return { mutations, invalidCount, totalBytes };
}

function assertMetadata(userId: string): void {
  const raw = localStorage.getItem(buildOutboxMetadataKey(userId));
  if (!raw) throw new Error("Outbox not initialized for user");
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("outbox-corrupted-metadata");
    }
    const metadata = parsed as { formatVersion?: unknown; createdAt?: unknown };
    if (typeof metadata.formatVersion === "number" && metadata.formatVersion > 1) {
      throw new Error("outbox-future-schema");
    }
    if (
      metadata.formatVersion !== 1 ||
      typeof metadata.createdAt !== "string" ||
      Number.isNaN(Date.parse(metadata.createdAt))
    ) {
      throw new Error("outbox-corrupted-metadata");
    }
  } catch (err: unknown) {
    try {
      markSyncRecovery(err instanceof Error && err.message === "outbox-future-schema"
        ? "outbox-future-schema"
        : "corrupt-outbox-metadata");
    } catch { /* preserve original corruption signal */ }
    if (err instanceof Error && err.message === "outbox-future-schema") throw err;
    throw new Error("outbox-corrupted-metadata");
  }
}

export function notifyOutboxChanged(userId: string, mutationId?: string): void {
  if (
    typeof window !== "undefined" &&
    typeof window.dispatchEvent === "function" &&
    typeof CustomEvent !== "undefined"
  ) {
    window.dispatchEvent(new CustomEvent("sync-outbox-changed", { detail: { userId, mutationId } }));
  }

  if (typeof window !== "undefined") {
    const msg = {
      type: "outbox-changed",
      userId,
      mutationId,
      timestamp: new Date().toISOString(),
    };

    if (typeof BroadcastChannel !== "undefined") {
      try {
        const bc = new BroadcastChannel(`novel-reader:sync-channel:${userId}`);
        bc.postMessage(msg);
        bc.close();
      } catch { /* ignored */ }
    }

    try {
      localStorage.setItem(`novel-reader:sync-event-trigger:${userId}`, JSON.stringify(msg));
      localStorage.removeItem(`novel-reader:sync-event-trigger:${userId}`);
    } catch { /* ignored */ }
  }
}

export function getAllMutationsForUser(userId: string): SyncMutation[] {
  return scan(userId).mutations;
}

export async function enqueueInternal(
  userId: string,
  input: Omit<SyncMutation, "status" | "retryCount" | "nextRetryAt">,
  options?: { deferNotification?: boolean; writer?: DurableWriter }
): Promise<SyncMutation> {
  assertMetadata(userId);
  if (localStorage.getItem(buildMutationKey(userId, input.mutationId)) !== null) {
    throw new Error("duplicate-mutation-id");
  }
  const mutation: SyncMutation = { ...input, status: "pending", retryCount: 0, nextRetryAt: null };
  const raw = JSON.stringify(mutation);
  const current = scan(userId);
  if (current.invalidCount > 0) throw new Error("outbox-corrupted-records");
  if (current.mutations.length >= MAX_MUTATION_COUNT ||
      current.totalBytes + encoder.encode(raw).byteLength > MAX_QUEUE_BYTES) {
    throw new Error("outbox-capacity-exceeded");
  }
  if (options?.writer) options.writer(buildMutationKey(userId, mutation.mutationId), raw);
  else writeVerified(userId, mutation);
  if (!options?.deferNotification) notifyOutboxChanged(userId, mutation.mutationId);
  return mutation;
}

async function updateMutation(
  userId: string,
  tabId: string,
  mutationId: string,
  update: (mutation: SyncMutation) => SyncMutation
): Promise<void> {
  await acquireWriteLock(userId, tabId, async () => {
    recoverDurableWrites(userId);
    const mutation = readValid(userId, mutationId);
    if (!mutation) throw new Error("Mutation not found");
    writeVerified(userId, update(mutation));
  });
  notifyOutboxChanged(userId, mutationId);
}

export const syncOutbox = {
  async initialize(userId: string): Promise<void> {
    if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
    const key = buildOutboxMetadataKey(userId);
    if (localStorage.getItem(key) === null) {
      const raw = JSON.stringify({ formatVersion: 1, createdAt: new Date().toISOString() });
      localStorage.setItem(key, raw);
      if (localStorage.getItem(key) !== raw) throw new Error("Outbox metadata write failed");
    }
    assertMetadata(userId);
  },

  async enqueue(userId: string, tabId: string, input: Omit<SyncMutation, "status" | "retryCount" | "nextRetryAt">): Promise<SyncMutation> {
    return acquireWriteLock(userId, tabId, () => { recoverDurableWrites(userId); return enqueueInternal(userId, input); });
  },

  async get(userId: string, mutationId: string): Promise<SyncMutation | undefined> {
    return readValid(userId, mutationId);
  },

  async listReady(userId: string, now: Date): Promise<SyncMutation[]> {
    return scan(userId).mutations.filter((mutation) => mutation.status === "pending" &&
      (mutation.nextRetryAt === null || now.getTime() >= Date.parse(mutation.nextRetryAt)))
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  },

  async listBlocked(userId: string): Promise<SyncMutation[]> {
    return scan(userId).mutations.filter((mutation) => mutation.status === "blocked");
  },

  async markSyncing(userId: string, tabId: string, mutationId: string, processingAttemptId?: string): Promise<void> {
    return updateMutation(userId, tabId, mutationId, (mutation) => ({
      ...mutation,
      status: "syncing",
      ...(processingAttemptId !== undefined ? { processingAttemptId } : {}),
      updatedAt: new Date().toISOString(),
    }));
  },

  async returnToPending(userId: string, tabId: string, mutationId: string, processingAttemptId?: string): Promise<void> {
    return updateMutation(userId, tabId, mutationId, (mutation) => {
      if (processingAttemptId !== undefined && (mutation.processingAttemptId !== processingAttemptId || mutation.status !== "syncing")) {
        throw new Error("attempt-mismatch");
      }
      return {
        ...mutation,
        status: "pending",
        processingAttemptId: undefined,
        updatedAt: new Date().toISOString(),
      };
    });
  },

  async acknowledge(userId: string, tabId: string, mutationId: string): Promise<void> {
    await acquireWriteLock(userId, tabId, async () => {
    recoverDurableWrites(userId);
      if (!readValid(userId, mutationId)) throw new Error("Mutation not found");
      const key = buildMutationKey(userId, mutationId);
      localStorage.removeItem(key);
      if (localStorage.getItem(key) !== null) throw new Error("Outbox delete verification failed");
    });
    notifyOutboxChanged(userId, mutationId);
  },

  async scheduleRetry(
    userId: string,
    tabId: string,
    mutationId: string,
    arg4: string,
    arg5: string,
    arg6?: string
  ): Promise<void> {
    let attemptId: string | undefined;
    let errorCode: string;
    let nextRetryAt: string;

    if (arg6 !== undefined) {
      attemptId = arg4;
      errorCode = arg5;
      nextRetryAt = arg6;
    } else {
      errorCode = arg4;
      nextRetryAt = arg5;
    }

    return updateMutation(userId, tabId, mutationId, (mutation) => {
      if (attemptId !== undefined && (mutation.processingAttemptId !== attemptId || mutation.status !== "syncing")) {
        throw new Error("attempt-mismatch");
      }
      return {
        ...mutation,
        status: "pending",
        retryCount: mutation.retryCount + 1,
        nextRetryAt,
        lastErrorCode: errorCode,
        processingAttemptId: undefined,
        updatedAt: new Date().toISOString(),
      };
    });
  },

  async block(
    userId: string,
    tabId: string,
    mutationId: string,
    arg4: string | null,
    arg5?: string,
    arg6?: string
  ): Promise<void> {
    let attemptId: string | null = null;
    let reason: SyncBlockedReason;
    let errorCode: string | undefined;

    const blockedReasons = ["permanent-error", "conflict", "unsupported-domain", "invalid-payload"];
    if (arg4 !== null && blockedReasons.includes(arg4)) {
      reason = arg4 as SyncBlockedReason;
      errorCode = arg5;
    } else {
      attemptId = arg4;
      reason = arg5 as SyncBlockedReason;
      errorCode = arg6;
    }

    return updateMutation(userId, tabId, mutationId, (mutation) => {
      if (attemptId !== null && (mutation.processingAttemptId !== attemptId || mutation.status !== "syncing")) {
        throw new Error("attempt-mismatch");
      }
      return {
        ...mutation,
        status: "blocked",
        blockedReason: reason,
        ...(errorCode ? { lastErrorCode: errorCode } : {}),
        processingAttemptId: undefined,
        updatedAt: new Date().toISOString(),
      };
    });
  },

  async recordConflictAttempt(userId: string, tabId: string, mutationId: string, attemptId: string,
    leaseToken: string, authGeneration: number, currentValue: unknown, serverRevision: number, signal: AbortSignal): Promise<void> {
    await acquireWriteLock(userId, tabId, () => {
      recoverDurableWrites(userId);
      const scope = getStorageScope();
      const lease = JSON.parse(localStorage.getItem(buildProcessingLeaseKey(userId)) ?? "null");
      if (signal.aborted || getAuthGeneration() !== authGeneration || scope.kind !== "user" || scope.userId !== userId ||
          !lease || lease.ownerTabId !== tabId || lease.leaseToken !== leaseToken || Date.now() > Date.parse(lease.expiresAt)) throw new Error("conflict-guard-mismatch");
      const mutation = readValid(userId, mutationId);
      if (!mutation || mutation.status !== "syncing" || mutation.processingAttemptId !== attemptId) throw new Error("attempt-mismatch");
      if (!Number.isInteger(serverRevision) || serverRevision < 1) throw new Error("invalid-conflict-revision");
      assertReceiptIntent(userId, mutation);
      const registry = Object.fromEntries(listConflicts(userId).map((c) => [`${c.domain}:${c.entityKey}`, c]));
      registry[`${mutation.domain}:${mutation.entityKey}`] = { domain: mutation.domain, entityKey: mutation.entityKey,
        mutationId, localValue: mutation.payload, cloudValue: currentValue, serverRevision, blockedAt: new Date().toISOString() };
      const transaction = beginDurableWrites(userId);
      try {
        transaction.write(`novel-reader:user:${userId}:sync-conflicts:v1`, JSON.stringify(registry));
        transaction.write(buildMutationKey(userId, mutationId), JSON.stringify({ ...mutation, status: "blocked",
          blockedReason: "conflict", lastErrorCode: "conflict", processingAttemptId: undefined, updatedAt: new Date().toISOString() }));
        recordTerminalReceipt(userId, mutationId, "conflict", serverRevision, undefined, transaction.write);
        transaction.commit();
      } catch (error) { transaction.rollback(); throw error; }
    });
    notifyOutboxChanged(userId, mutationId);
    notifyConflictChanged(userId);
  },

  async acknowledgeAttempt(
    userId: string,
    tabId: string,
    mutationId: string,
    processingAttemptId: string,
    leaseToken: string,
    authGeneration: number,
    _status: "applied" | "duplicate" | "unchanged" | "applied_and_pruned" | "conflict",
    serverRevision: number | null,
    currentValue: unknown,
    signal: AbortSignal
  ): Promise<void> {
    const committedDomainNotification: {
      shouldNotify: boolean;
      domain: SyncDomain;
      entityKey: string;
    } = {
      shouldNotify: false,
      domain: "bookmark",
      entityKey: "",
    };
    await acquireWriteLock(userId, tabId, async () => {
    recoverDurableWrites(userId);
      if (signal.aborted) throw new Error("aborted");
      if (getAuthGeneration() !== authGeneration) throw new Error("auth-generation-mismatch");
      const scope = getStorageScope();
      if (scope.kind !== "user" || scope.userId !== userId) throw new Error("user-id-mismatch");

      // Verify active lease token
      const leaseKey = buildProcessingLeaseKey(userId);
      const leaseRaw = localStorage.getItem(leaseKey);
      if (!leaseRaw) throw new Error("lease-lost");
      const lease = JSON.parse(leaseRaw);
      if (lease.ownerTabId !== tabId || lease.leaseToken !== leaseToken || Date.now() > Date.parse(lease.expiresAt)) {
        throw new Error("lease-token-mismatch");
      }

      // Check mutation is valid and matching syncing state & attempt
      const key = buildMutationKey(userId, mutationId);
      const mutationRaw = localStorage.getItem(key);
      if (!mutationRaw) throw new Error("mutation-not-found");
      const mutation = readValid(userId, mutationId);
      if (!mutation) throw new Error("mutation-not-found");
      if (mutation.status !== "syncing" || mutation.processingAttemptId !== processingAttemptId) {
        throw new Error("attempt-mismatch");
      }

      // Newer intent check & collect rebase mutations
      const allKeys = keys(userId);
      let hasNewerMutation = false;
      const rebaseItems: Array<{ key: string; backupRaw: string; rebased: SyncMutation }> = [];

      for (const k of allKeys) {
        if (k === key) continue;
        const raw = localStorage.getItem(k);
        if (!raw) continue;
        try {
          const m = JSON.parse(raw) as SyncMutation;
          if (m.domain === mutation.domain && m.entityKey === mutation.entityKey) {
            if (Date.parse(m.createdAt) > Date.parse(mutation.createdAt)) {
              hasNewerMutation = true;
              if (serverRevision !== null && serverRevision !== undefined) {
                const rebased = { ...m, baseServerRevision: serverRevision, updatedAt: new Date().toISOString() };
                rebaseItems.push({ key: k, backupRaw: raw, rebased });
              }
            }
          }
        } catch { /* ignored */ }
      }

      assertReceiptIntent(userId, mutation);
      const domain = mutation.domain;
      const entityKey = mutation.entityKey;
      const shouldApplyCurrent = !hasNewerMutation;
      const transaction = beginDurableWrites(userId);

      try {
        // Rebase newer pending mutations
        for (const item of rebaseItems) {
          transaction.write(item.key, JSON.stringify(item.rebased));
        }

        if (shouldApplyCurrent) {
          applyValidatedServerCurrent(
            userId,
            domain,
            entityKey,
            _status,
            serverRevision,
            currentValue,
            mutationId,
            { deferNotification: true, writer: transaction.write }
          );
        } else if (domain !== "reading-history" && serverRevision !== null) {
          writeDomainMetadataVerified(userId, domain, entityKey, {
            serverRevision,
            lastMutationId: mutationId,
          }, transaction.write);
        }

        // Read-back verification of outbox key to ensure no concurrent modification
        const verifyRaw = localStorage.getItem(key);
        if (verifyRaw !== mutationRaw) {
          throw new Error("outbox-corrupted-during-ack");
        }

        // Keep proof before deleting the only replayable intent. Rollback restores both.
        recordTerminalReceipt(userId, mutationId, "acknowledged", serverRevision,
          { serverOutcome: _status === "conflict" ? undefined : _status }, transaction.write);

        // Delete mutation from outbox (Compare-and-delete)
        try {
          transaction.write(key, null);
        } catch (error) {
          if (localStorage.getItem(key) !== null) throw new Error("Outbox delete verification failed", { cause: error });
          throw error;
        }
        if (localStorage.getItem(key) !== null) {
          throw new Error("Outbox delete verification failed");
        }

        transaction.commit();
        if (shouldApplyCurrent) {
          committedDomainNotification.shouldNotify = true;
          committedDomainNotification.domain = domain;
          committedDomainNotification.entityKey = entityKey;
        }
      } catch (err: unknown) {
        transaction.rollback();
        throw err;
      }
    });

    notifyOutboxChanged(userId, mutationId);
    if (committedDomainNotification.shouldNotify) {
      notifyDomainChange(
        userId,
        committedDomainNotification.domain,
        committedDomainNotification.entityKey
      );
    }
  },

  async recoverInterrupted(userId: string, tabId: string): Promise<void> {
    await acquireWriteLock(userId, tabId, async () => {
    recoverDurableWrites(userId);
      const leaseRaw = localStorage.getItem(buildProcessingLeaseKey(userId));
      if (leaseRaw) {
        try {
          const lease = JSON.parse(leaseRaw) as {
            formatVersion?: unknown;
            ownerTabId?: unknown;
            expiresAt?: unknown;
          };
          const expiresAt =
            typeof lease.expiresAt === "string"
              ? Date.parse(lease.expiresAt)
              : Number.NaN;
          const foreignLeaseIsLive =
            lease.formatVersion === 1 &&
            typeof lease.ownerTabId === "string" &&
            lease.ownerTabId !== tabId &&
            Number.isFinite(expiresAt) &&
            Date.now() <= expiresAt;
          if (foreignLeaseIsLive) return;
        } catch {
          // A malformed lease is not authoritative. The lease manager will
          // replace it before processing resumes.
        }
      }
      const result = scan(userId);
      if (result.invalidCount > 0) throw new Error("outbox-corrupted-records");
      for (const mutation of result.mutations) {
        if (mutation.status === "syncing") writeVerified(userId, { ...mutation, status: "pending", processingAttemptId: undefined, updatedAt: new Date().toISOString() });
      }
    });
    notifyOutboxChanged(userId);
  },

  getCapacityUsage(userId: string): { totalBytes: number; itemCount: number; isOverCapacity: boolean; remainingItems: number; remainingBytes: number } {
    const result = scan(userId);
    return {
      totalBytes: result.totalBytes,
      itemCount: result.mutations.length,
      isOverCapacity: result.totalBytes >= MAX_QUEUE_BYTES || result.mutations.length >= MAX_MUTATION_COUNT,
      remainingItems: Math.max(0, MAX_MUTATION_COUNT - result.mutations.length),
      remainingBytes: Math.max(0, MAX_QUEUE_BYTES - result.totalBytes),
    };
  },

  async getSummary(userId: string): Promise<SyncQueueSummary> {
    const result = scan(userId);
    return {
      totalCount: result.mutations.length + result.invalidCount,
      pendingCount: result.mutations.filter((m) => m.status === "pending").length,
      syncingCount: result.mutations.filter((m) => m.status === "syncing").length,
      blockedCount: result.mutations.filter((m) => m.status === "blocked").length,
      invalidCount: result.invalidCount,
      totalBytes: result.totalBytes,
    };
  },
};
