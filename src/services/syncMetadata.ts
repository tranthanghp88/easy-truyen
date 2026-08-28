import { SyncMetadata, LocalSyncMetadataRegistry } from "./syncDomainTypes";
import { isValidUserId } from "./storageScope";
import { markSyncRecovery } from "./syncRecovery";

function isMetadata(value: unknown): value is SyncMetadata {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return (item.serverRevision === null || (Number.isInteger(item.serverRevision) && Number(item.serverRevision) >= 0)) &&
    (item.lastMutationId === null || typeof item.lastMutationId === "string") &&
    typeof item.updatedAt === "string" && !Number.isNaN(Date.parse(item.updatedAt));
}

function buildDomainMetadataKey(userId: string): string {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  return `novel-reader:user:${userId}:sync-metadata:v1`;
}

export function getDomainMetadataMap(userId: string): LocalSyncMetadataRegistry {
  const key = buildDomainMetadataKey(userId);
  const raw = localStorage.getItem(key);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed) ||
        !Object.values(parsed).every(isMetadata)) throw new Error("Invalid sync metadata registry");
    return parsed as LocalSyncMetadataRegistry;
  } catch {
    markSyncRecovery("corrupt-sync-metadata");
    throw new Error("Corrupt sync metadata preserved; persistence is in recovery mode");
  }
}

export function saveDomainMetadataMap(userId: string, map: LocalSyncMetadataRegistry): void {
  const key = buildDomainMetadataKey(userId);
  localStorage.setItem(key, JSON.stringify(map));
}

export function getDomainMetadata(userId: string, domain: string, entityKey: string): SyncMetadata | undefined {
  const map = getDomainMetadataMap(userId);
  const mapKey = `${domain}:${entityKey}`;
  return map[mapKey];
}

export function saveDomainMetadata(
  userId: string,
  domain: string,
  entityKey: string,
  metadata: Partial<SyncMetadata>
): void {
  const map = getDomainMetadataMap(userId);
  const mapKey = `${domain}:${entityKey}`;
  const existing = map[mapKey] || {
    serverRevision: null,
    lastMutationId: null,
    updatedAt: new Date().toISOString(),
  };

  map[mapKey] = {
    ...existing,
    ...metadata,
    updatedAt: new Date().toISOString(),
  };

  saveDomainMetadataMap(userId, map);
}
