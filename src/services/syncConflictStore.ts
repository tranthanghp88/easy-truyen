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
}

export function getConflict(userId: string, domain: SyncDomain, entityKey: string): ConflictSnapshot | null {
  const scope = getStorageScope();
  if (scope.kind !== "user" || scope.userId !== userId) {
    return null;
  }

  const conflict = readRegistry(userId)[domain + ":" + entityKey];
  return conflict || null;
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
    const registry = readRegistry(userId);
    const registryKey = domain + ":" + entityKey;
    if (!(registryKey in registry)) return;
    delete registry[registryKey];
    writeRegistryVerified(userId, registry);
  });
}
