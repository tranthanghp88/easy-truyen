import { buildMutationKey, buildOutboxMetadataKey, buildProcessingLeaseKey, getStorageScope, isValidUserId } from "./storageScope";
import type { SyncBlockedReason, SyncMutation, SyncQueueSummary } from "./syncTypes";
import { validateMutation } from "./syncValidators";
import { acquireWriteLock } from "./syncWriteLock";
import { saveDomainMetadata } from "./syncMetadata";
import { getAuthGeneration } from "./syncTab";
import { markSyncRecovery } from "./syncRecovery";

const MAX_MUTATION_COUNT = 1000;
const MAX_QUEUE_BYTES = 1024 * 1024;
const encoder = new TextEncoder();

type ScanResult = { mutations: SyncMutation[]; invalidCount: number; totalBytes: number };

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

function toLocalCurrentValue(domain: string, currentValue: unknown): unknown {
  if (!currentValue || typeof currentValue !== "object" || Array.isArray(currentValue)) {
    return currentValue;
  }
  if (domain !== "reading-progress" && domain !== "reading-history") {
    return currentValue;
  }
  const value = currentValue as Record<string, unknown>;
  if (typeof value.progressPercent !== "number") return currentValue;
  return { ...value, progressPercent: value.progressPercent * 100 };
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

function notify(userId: string, mutationId?: string): void {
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
  input: Omit<SyncMutation, "status" | "retryCount" | "nextRetryAt">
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
  writeVerified(userId, mutation);
  notify(userId, mutation.mutationId);
  return mutation;
}

async function updateMutation(
  userId: string,
  tabId: string,
  mutationId: string,
  update: (mutation: SyncMutation) => SyncMutation
): Promise<void> {
  await acquireWriteLock(userId, tabId, async () => {
    const mutation = readValid(userId, mutationId);
    if (!mutation) throw new Error("Mutation not found");
    writeVerified(userId, update(mutation));
  });
  notify(userId, mutationId);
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
    return acquireWriteLock(userId, tabId, () => enqueueInternal(userId, input));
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
      if (!readValid(userId, mutationId)) throw new Error("Mutation not found");
      const key = buildMutationKey(userId, mutationId);
      localStorage.removeItem(key);
      if (localStorage.getItem(key) !== null) throw new Error("Outbox delete verification failed");
    });
    notify(userId, mutationId);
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
    await acquireWriteLock(userId, tabId, async () => {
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

      // Newer intent check
      const allKeys = keys(userId);
      let hasNewerMutation = false;
      for (const k of allKeys) {
        if (k === key) continue;
        const raw = localStorage.getItem(k);
        if (!raw) continue;
        try {
          const m = JSON.parse(raw) as SyncMutation;
          if (m.domain === mutation.domain && m.entityKey === mutation.entityKey) {
            if (Date.parse(m.createdAt) > Date.parse(mutation.createdAt)) {
              hasNewerMutation = true;
              break;
            }
          }
        } catch { /* ignored */ }
      }

      const domain = mutation.domain;
      const entityKey = mutation.entityKey;
      const localCurrentValue = toLocalCurrentValue(domain, currentValue);
      let shouldApplyCurrent = !hasNewerMutation;

      let localKey = "";
      if (domain === "reading-progress") {
        localKey = `novel-reader:user:${userId}:reading-progress:v2`;
      } else if (domain === "speech-progress") {
        localKey = `novel-reader:user:${userId}:device-speech-progress:v1`;
      } else if (domain === "chapter-state") {
        localKey = `novel-reader:user:${userId}:chapter-states:v1`;
      } else if (domain === "bookmark") {
        localKey = `novel-reader:user:${userId}:bookmarks:v1`;
      } else if (domain === "reading-history") {
        localKey = `novel-reader:user:${userId}:reading-history:v1`;
      } else if (domain === "user-setting") {
        localKey = entityKey === "theme"
          ? `novel-reader:user:${userId}:theme:v1`
          : `novel-reader:user:${userId}:reader-settings:v1`;
      }

      const backupLocal = localStorage.getItem(localKey);
      const metadataKey = `novel-reader:user:${userId}:sync-metadata:v1`;
      const backupMetadata = localStorage.getItem(metadataKey);
      const backupMutation = localStorage.getItem(key);

      const localRaw = localStorage.getItem(localKey);

      try {
        if (shouldApplyCurrent && localCurrentValue) {
          try {
            if (domain === "reading-progress" || domain === "speech-progress") {
              const map = localRaw ? JSON.parse(localRaw) as Record<string, { updatedAt?: string }> : {};
              const existing = map[entityKey];
              if (existing && existing.updatedAt) {
                const payloadMutatedAt = (mutation.payload as { clientMutatedAt?: string }).clientMutatedAt;
                if (payloadMutatedAt && Date.parse(existing.updatedAt) > Date.parse(payloadMutatedAt)) {
                  shouldApplyCurrent = false;
                }
              }
            }
          } catch { /* ignored */ }
        }

        // Apply current server value if safe
        if (shouldApplyCurrent) {
          if (domain === "reading-history" && _status === "applied_and_pruned") {
            const list = localRaw ? JSON.parse(localRaw) as unknown[] : [];
            const index = list.findIndex((h: unknown) => {
              const hist = h as { bookId: string };
              return hist && hist.bookId === entityKey;
            });
            if (index !== -1) {
              list.splice(index, 1);
              localStorage.setItem(localKey, JSON.stringify(list));
            }
          } else if (localCurrentValue) {
            if (domain === "reading-progress") {
              const map = localRaw ? JSON.parse(localRaw) as Record<string, unknown> : {};
              map[entityKey] = localCurrentValue;
              localStorage.setItem(localKey, JSON.stringify(map));
            } else if (domain === "speech-progress") {
              const map = localRaw ? JSON.parse(localRaw) as Record<string, Record<string, unknown>> : {};
              const existing = map[entityKey] || {};
              map[entityKey] = {
                ...existing,
                ...(localCurrentValue as Record<string, unknown>),
              };
              localStorage.setItem(localKey, JSON.stringify(map));
            } else if (domain === "chapter-state") {
              const [bookId] = entityKey.split(":");
              const map = localRaw ? JSON.parse(localRaw) as Record<string, Record<number, unknown>> : {};
              if (!map[bookId]) map[bookId] = {};
              const p = mutation.payload as { chapterNumber: number };
              map[bookId][p.chapterNumber] = localCurrentValue;
              localStorage.setItem(localKey, JSON.stringify(map));
            } else if (domain === "bookmark") {
              const list = localRaw ? JSON.parse(localRaw) as unknown[] : [];
              const newVal = localCurrentValue as { id: string; isDeleted?: boolean };
              const index = list.findIndex((b: unknown) => {
                const bm = b as { id: string };
                return bm && bm.id === newVal.id;
              });
              if (newVal.isDeleted) {
                if (index !== -1) list.splice(index, 1);
              } else {
                if (index !== -1) {
                  list[index] = newVal;
                } else {
                  list.push(newVal);
                }
              }
              localStorage.setItem(localKey, JSON.stringify(list));
            } else if (domain === "reading-history") {
              const list = localRaw ? JSON.parse(localRaw) as unknown[] : [];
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
              localStorage.setItem(localKey, JSON.stringify(list));
            } else if (domain === "user-setting") {
              if (entityKey === "theme") {
                const val = localCurrentValue as { settingValue: string };
                localStorage.setItem(localKey, JSON.stringify({ themeId: val.settingValue }));
              } else {
                const val = localCurrentValue as { settingKey: string; settingValue: unknown };
                const map = localRaw ? JSON.parse(localRaw) as Record<string, unknown> : {};
                map[val.settingKey] = val.settingValue;
                localStorage.setItem(localKey, JSON.stringify(map));
              }
            }
          }
        }

        // Always save server metadata on applied/duplicate/unchanged/conflict
        if (domain !== "reading-history") {
          saveDomainMetadata(userId, domain, entityKey, {
            serverRevision,
            lastMutationId: mutationId,
          });
        }

        // Read-back verification of outbox key to ensure no concurrent modification
        const verifyRaw = localStorage.getItem(key);
        if (verifyRaw !== mutationRaw) {
          throw new Error("outbox-corrupted-during-ack");
        }

        // Delete mutation from outbox (Compare-and-delete)
        localStorage.removeItem(key);
        if (localStorage.getItem(key) !== null) {
          throw new Error("Outbox delete verification failed");
        }
      } catch (err: unknown) {
        // Rollback all changes and verify every restore. A failed restore means
        // local state can no longer be trusted and must enter recovery mode.
        try {
          restoreRawVerified(localKey, backupLocal);
          restoreRawVerified(metadataKey, backupMetadata);
          restoreRawVerified(key, backupMutation);
        } catch {
          try { markSyncRecovery("sync-ack-rollback-failed"); } catch { /* best effort */ }
          throw new Error("sync-ack-rollback-failed");
        }
        throw err;
      }
    });

    notify(userId, mutationId);
  },

  async recoverInterrupted(userId: string, tabId: string): Promise<void> {
    await acquireWriteLock(userId, tabId, async () => {
      const result = scan(userId);
      if (result.invalidCount > 0) throw new Error("outbox-corrupted-records");
      for (const mutation of result.mutations) {
        if (mutation.status === "syncing") writeVerified(userId, { ...mutation, status: "pending", processingAttemptId: undefined, updatedAt: new Date().toISOString() });
      }
    });
    notify(userId);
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
