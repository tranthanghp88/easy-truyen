import { buildMutationKey, buildOutboxMetadataKey, isValidUserId } from "./storageScope";
import type { SyncBlockedReason, SyncMutation, SyncQueueSummary } from "./syncTypes";
import { validateMutation } from "./syncValidators";
import { acquireWriteLock } from "./syncWriteLock";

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
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) throw new Error("invalid");

    const version = (value as { formatVersion?: unknown }).formatVersion;
    if (typeof version === "number" && version > 1) {
      throw new Error("future-format-version");
    }

    if (
      version !== 1 ||
      typeof (value as { createdAt?: unknown }).createdAt !== "string" ||
      !Number.isFinite(Date.parse((value as { createdAt: string }).createdAt))
    ) {
      throw new Error("invalid");
    }
  } catch (err: unknown) {
    if (err instanceof Error && err.message === "future-format-version") {
      throw new Error("Outbox queue is locked: future schema version detected");
    }
    throw new Error("Outbox metadata is corrupted");
  }
}

function writeVerified(userId: string, mutation: SyncMutation): void {
  const validation = validateMutation(mutation, userId);
  if (!validation.isValid) throw new Error(`Invalid mutation payload: ${validation.reason}`);
  const key = buildMutationKey(userId, mutation.mutationId);
  const raw = JSON.stringify(mutation);
  localStorage.setItem(key, raw);
  if (localStorage.getItem(key) !== raw) throw new Error("Outbox write verification failed");
}

function readValid(userId: string, mutationId: string): SyncMutation | undefined {
  const raw = localStorage.getItem(buildMutationKey(userId, mutationId));
  if (raw === null) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    const validation = validateMutation(value, userId);
    if (!validation.isValid || typeof value !== "object" || value === null ||
        (value as SyncMutation).mutationId !== mutationId) throw new Error("invalid");
    return value as SyncMutation;
  } catch {
    throw new Error("Outbox mutation is corrupted");
  }
}

function notify(userId: string, mutationId?: string): void {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent !== "undefined") {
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

  async markSyncing(userId: string, tabId: string, mutationId: string): Promise<void> {
    return updateMutation(userId, tabId, mutationId, (mutation) => ({ ...mutation, status: "syncing", updatedAt: new Date().toISOString() }));
  },

  async returnToPending(userId: string, tabId: string, mutationId: string): Promise<void> {
    return updateMutation(userId, tabId, mutationId, (mutation) => ({ ...mutation, status: "pending", updatedAt: new Date().toISOString() }));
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

  async scheduleRetry(userId: string, tabId: string, mutationId: string, errorCode: string, nextRetryAt: string): Promise<void> {
    return updateMutation(userId, tabId, mutationId, (mutation) => ({ ...mutation, status: "pending", retryCount: mutation.retryCount + 1,
      nextRetryAt, lastErrorCode: errorCode, updatedAt: new Date().toISOString() }));
  },

  async block(userId: string, tabId: string, mutationId: string, reason: SyncBlockedReason, errorCode?: string): Promise<void> {
    return updateMutation(userId, tabId, mutationId, (mutation) => ({ ...mutation, status: "blocked", blockedReason: reason,
      ...(errorCode ? { lastErrorCode: errorCode } : {}), updatedAt: new Date().toISOString() }));
  },

  async recoverInterrupted(userId: string, tabId: string): Promise<void> {
    await acquireWriteLock(userId, tabId, async () => {
      const result = scan(userId);
      if (result.invalidCount > 0) throw new Error("outbox-corrupted-records");
      for (const mutation of result.mutations) {
        if (mutation.status === "syncing") writeVerified(userId, { ...mutation, status: "pending", updatedAt: new Date().toISOString() });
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
