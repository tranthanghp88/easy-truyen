import { getStorageScope, isValidUserId } from "./storageScope";
import { isValidUuid } from "./syncValidators";
import type { SyncDomain } from "./syncTypes";
import { acquireWriteLock } from "./syncWriteLock";
import { markSyncRecovery } from "./syncRecovery";

export interface ConflictSnapshot {
  domain: SyncDomain;
  entityKey: string;
  mutationId: string;
  localValue: unknown;
  cloudValue: unknown;
  serverRevision: number;
  blockedAt: string;
}

type ConflictRegistry = Record<string, ConflictSnapshot>;

export interface ConflictStoreSnapshot {
  userId: string;
  raw: string | null;
}

const CONFLICT_STORE_PREFIX = "novel-reader:user:";
const CONFLICT_STORE_SUFFIX = ":sync-conflicts:v1";
const VALID_DOMAINS = new Set<SyncDomain>([
  "reading-progress",
  "speech-progress",
  "chapter-state",
  "bookmark",
  "reading-history",
  "user-setting",
]);

function buildKey(userId: string): string {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  return CONFLICT_STORE_PREFIX + userId + CONFLICT_STORE_SUFFIX;
}

function isIsoDate(value: unknown): value is string {
  return typeof value === "string" && value.length <= 40 && !Number.isNaN(Date.parse(value));
}

function isStableEntityKey(value: unknown): value is string {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= 300 &&
    value.trim() === value &&
    !Array.from(value).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);
}

function isJsonValue(value: unknown): boolean {
  try {
    const serialized = JSON.stringify(value);
    return serialized !== undefined && new TextEncoder().encode(serialized).byteLength <= 64 * 1024;
  } catch {
    return false;
  }
}

function isConflictSnapshot(value: unknown): value is ConflictSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Partial<ConflictSnapshot>;
  return (
    typeof item.domain === "string" &&
    VALID_DOMAINS.has(item.domain as SyncDomain) &&
    isStableEntityKey(item.entityKey) &&
    typeof item.mutationId === "string" &&
    isValidUuid(item.mutationId) &&
    Number.isInteger(item.serverRevision) &&
    Number(item.serverRevision) >= 1 &&
    isIsoDate(item.blockedAt) &&
    isJsonValue(item.localValue) &&
    isJsonValue(item.cloudValue)
  );
}

function assertUserScope(userId: string, operation: string): void {
  const scope = getStorageScope();
  if (scope.kind !== "user" || scope.userId !== userId) {
    throw new Error("Invalid storage scope for " + operation);
  }
}

function readRegistry(userId: string): ConflictRegistry {
  const raw = localStorage.getItem(buildKey(userId));
  if (!raw) return {};

  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      !Object.entries(parsed as Record<string, unknown>).every(([registryKey, value]) => {
        if (!isConflictSnapshot(value)) return false;
        const conflict = value as ConflictSnapshot;
        return registryKey === conflict.domain + ":" + conflict.entityKey;
      })
    ) {
      throw new Error("invalid-conflict-registry");
    }
    return parsed as ConflictRegistry;
  } catch {
    try { markSyncRecovery("corrupt-sync-conflict-store"); } catch { /* best effort */ }
    throw new Error("Corrupt conflict store preserved; persistence is in recovery mode");
  }
}

function writeRegistryVerified(userId: string, registry: ConflictRegistry): void {
  const key = buildKey(userId);
  const serialized = JSON.stringify(registry);
  localStorage.setItem(key, serialized);
  if (localStorage.getItem(key) !== serialized) {
    throw new Error("Conflict store write verification failed");
  }
}

export function captureConflictStoreSnapshot(userId: string): ConflictStoreSnapshot {
  assertUserScope(userId, "capturing conflict store");
  return { userId, raw: localStorage.getItem(buildKey(userId)) };
}

export function restoreConflictStoreSnapshotVerified(snapshot: ConflictStoreSnapshot): void {
  const key = buildKey(snapshot.userId);
  if (snapshot.raw === null) localStorage.removeItem(key);
  else localStorage.setItem(key, snapshot.raw);
  if (localStorage.getItem(key) !== snapshot.raw) {
    try { markSyncRecovery("sync-conflict-rollback-failed"); } catch { /* best effort */ }
    throw new Error("sync-conflict-rollback-failed");
  }
}

export function notifyConflictChanged(userId: string, domain?: SyncDomain, entityKey?: string): void {
  if (
    typeof window !== "undefined" &&
    typeof window.dispatchEvent === "function" &&
    typeof CustomEvent !== "undefined"
  ) {
    window.dispatchEvent(
      new CustomEvent("sync-conflict-changed", {
        detail: { userId, domain, entityKey, timestamp: new Date().toISOString() },
      })
    );
  }

  if (typeof window !== "undefined") {
    const msg = {
      type: "conflict-changed",
      userId,
      domain,
      entityKey,
      timestamp: new Date().toISOString(),
    };
    if (typeof BroadcastChannel !== "undefined") {
      try {
        const bc = new BroadcastChannel(`novel-reader:sync-channel:${userId}`);
        bc.postMessage(msg);
        bc.close();
      } catch {
        /* ignored */
      }
    }
  }
}

export async function saveConflict(
  userId: string,
  conflict: ConflictSnapshot,
  tabId = "sync-conflict-store"
): Promise<void> {
  assertUserScope(userId, "saving conflict");
  if (!isConflictSnapshot(conflict)) throw new Error("Invalid conflict snapshot");

  await acquireWriteLock(userId, tabId, () => {
    const registry = readRegistry(userId);
    registry[conflict.domain + ":" + conflict.entityKey] = conflict;
    writeRegistryVerified(userId, registry);
  });
  notifyConflictChanged(userId, conflict.domain, conflict.entityKey);
}

export function getConflict(userId: string, domain: SyncDomain, entityKey: string): ConflictSnapshot | null {
  const scope = getStorageScope();
  if (scope.kind !== "user" || scope.userId !== userId) {
    return null;
  }

  const conflict = readRegistry(userId)[domain + ":" + entityKey];
  return conflict || null;
}

export function listConflicts(userId: string): ConflictSnapshot[] {
  const scope = getStorageScope();
  if (scope.kind !== "user" || scope.userId !== userId) {
    return [];
  }
  const registry = readRegistry(userId);
  return Object.values(registry).sort(
    (a, b) => Date.parse(a.blockedAt) - Date.parse(b.blockedAt)
  );
}

export function rehydrateBlockedEntities(userId: string): Set<string> {
  const scope = getStorageScope();
  if (scope.kind !== "user" || scope.userId !== userId) {
    return new Set();
  }
  const registry = readRegistry(userId);
  const blocked = new Set<string>();
  for (const conflict of Object.values(registry)) {
    blocked.add(`${conflict.domain}:${conflict.entityKey}`);
  }
  return blocked;
}

export function clearConflictSync(
  userId: string,
  domain: SyncDomain,
  entityKey: string
): void {
  const scope = getStorageScope();
  if (scope.kind !== "user" || scope.userId !== userId) {
    return;
  }
  const registry = readRegistry(userId);
  const registryKey = domain + ":" + entityKey;
  if (!(registryKey in registry)) return;
  delete registry[registryKey];
  writeRegistryVerified(userId, registry);
  notifyConflictChanged(userId, domain, entityKey);
}

export function clearConflictExactSync(
  userId: string,
  domain: SyncDomain,
  entityKey: string,
  mutationId: string,
  serverRevision: number,
  options?: { deferNotification?: boolean }
): void {
  const scope = getStorageScope();
  if (scope.kind !== "user" || scope.userId !== userId) return;
  const registry = readRegistry(userId);
  const registryKey = domain + ":" + entityKey;
  const existing = registry[registryKey];
  if (!existing) return;
  if (existing.mutationId !== mutationId || existing.serverRevision !== serverRevision) {
    throw new Error("conflict-identity-mismatch");
  }
  delete registry[registryKey];
  writeRegistryVerified(userId, registry);
  if (!options?.deferNotification) notifyConflictChanged(userId, domain, entityKey);
}

export async function clearConflict(
  userId: string,
  domain: SyncDomain,
  entityKey: string,
  tabId = "sync-conflict-store"
): Promise<void> {
  const scope = getStorageScope();
  if (scope.kind !== "user" || scope.userId !== userId) {
    return;
  }

  await acquireWriteLock(userId, tabId, () => {
    clearConflictSync(userId, domain, entityKey);
  });
}
