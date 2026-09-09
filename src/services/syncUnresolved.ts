import { UnresolvedRecord } from "./syncDomainTypes";
import { buildScopedKey, getStorageScope, isValidUserId, STORAGE_DOMAINS } from "./storageScope";
import { novelRepository } from "../data/repository";
import { generateUuid, getOrInitializeDeviceId } from "./syncDevice";
import { commitLocalAndEnqueue } from "./syncTransaction";
import { getDomainMetadata } from "./syncMetadata";
import { validateDomainPayload } from "./syncDomainValidators";
import { markSyncRecovery } from "./syncRecovery";
import { acquireWriteLock } from "./syncWriteLock";

function isUnresolvedRecord(value: unknown): value is UnresolvedRecord {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<UnresolvedRecord>;
  return typeof item.id === "string" && item.id.length > 0 &&
    typeof item.bookId === "string" && item.bookId.length > 0 &&
    Number.isInteger(item.chapterNumber) && Number(item.chapterNumber) >= 1 &&
    (item.operation === "upsert" || item.operation === "delete") &&
    typeof item.createdAt === "string" && !Number.isNaN(Date.parse(item.createdAt)) &&
    ["reading-progress", "speech-progress", "chapter-state", "bookmark", "reading-history"].includes(String(item.domain));
}

function buildUnresolvedKey(userId: string): string {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  return `novel-reader:user:${userId}:unresolved-sync:v1`;
}

export function getUnresolvedRecords(userId: string): UnresolvedRecord[] {
  const key = buildUnresolvedKey(userId);
  const raw = localStorage.getItem(key);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.every(isUnresolvedRecord)) throw new Error("Invalid unresolved queue");
    return parsed;
  } catch {
    markSyncRecovery("corrupt-unresolved-sync-queue");
    throw new Error("Corrupt unresolved queue preserved; persistence is in recovery mode");
  }
}

export function saveUnresolvedRecords(userId: string, records: UnresolvedRecord[]): void {
  const key = buildUnresolvedKey(userId);
  const raw = JSON.stringify(records);
  localStorage.setItem(key, raw);
  if (localStorage.getItem(key) !== raw) {
    markSyncRecovery("unresolved-write-verification-failed");
    throw new Error("Unresolved queue write verification failed");
  }
}

export async function addUnresolvedRecord(
  userId: string,
  tabId: string,
  record: Omit<UnresolvedRecord, "id" | "createdAt">
): Promise<void> {
  return acquireWriteLock(userId, tabId, () => {
    const records = getUnresolvedRecords(userId);
    if (record.operationId && records.some((r) =>
      r.operationId === record.operationId && r.domain === record.domain &&
      r.bookId === record.bookId && r.chapterNumber === record.chapterNumber &&
      r.operation === record.operation && JSON.stringify(r.payload) === JSON.stringify(record.payload))) return;
  // Deduplicate: if there is an unresolved record for the same book/chapter in the same domain, replace it
  const filtered = records.filter(
    (r) =>
      !(
        r.operationId === record.operationId &&
        r.domain === record.domain &&
        r.bookId === record.bookId &&
        r.chapterNumber === record.chapterNumber &&
        (record.domain !== "bookmark" ||
          (r.payload &&
            typeof r.payload === "object" &&
            (r.payload as Record<string, unknown>).bookmarkId ===
              (record.payload as Record<string, unknown>)?.bookmarkId))
      )
  );

  const newRecord: UnresolvedRecord = {
    ...record,
    id: generateUuid(),
    createdAt: new Date().toISOString(),
  };

    filtered.push(newRecord);
    saveUnresolvedRecords(userId, filtered);
  });
}

export async function resolveChapterId(bookId: string, chapterNumber: number): Promise<string | null> {
  try {
    const chapter = await novelRepository.getChapter(bookId, chapterNumber);
    return chapter ? chapter.id : null;
  } catch {
    return null;
  }
}

export async function resolvePendingUnresolved(userId: string, tabId: string): Promise<void> {
  const records = getUnresolvedRecords(userId);
  if (records.length === 0) return;

  const resolvedIds = new Set<string>();

  for (const record of records) {
    const chapterId = await resolveChapterId(record.bookId, record.chapterNumber);
    if (chapterId) {
      try {
        // Enqueue successfully resolved record
        await processResolvedRecord(userId, tabId, record, chapterId);
        resolvedIds.add(record.id);
      } catch (err) {
        console.error("Failed to enqueue resolved record:", err);
      }
    }
  }

  if (resolvedIds.size > 0) {
    await acquireWriteLock(userId, tabId, () => {
      saveUnresolvedRecords(userId, getUnresolvedRecords(userId).filter((record) => !resolvedIds.has(record.id)));
    });
  }
}

async function processResolvedRecord(
  userId: string,
  tabId: string,
  record: UnresolvedRecord,
  chapterId: string
): Promise<void> {
  const scope = getStorageScope();
  if (scope.kind !== "user" || scope.userId !== userId) throw new Error("Storage account changed during unresolved retry");
  const deviceId = getOrInitializeDeviceId();
  const mutationId = generateUuid();

  // Get matching local storage key and current raw value
  let localKey = "";
  let entityKey = "";
  const payload = { ...(record.payload as Record<string, unknown>), chapterId };

  switch (record.domain) {
    case "reading-progress":
      localKey = `novel-reader:user:${userId}:reading-progress:v2`;
      entityKey = record.bookId;
      break;
    case "speech-progress":
      localKey = buildScopedKey({ kind: "user", userId }, STORAGE_DOMAINS.speech);
      entityKey = record.bookId;
      break;
    case "chapter-state":
      localKey = `novel-reader:user:${userId}:chapter-states:v1`;
      entityKey = `${record.bookId}:${chapterId}`;
      break;
    case "bookmark":
      localKey = `novel-reader:user:${userId}:bookmarks:v1`;
      entityKey = (record.payload as Record<string, unknown>).bookmarkId as string;
      break;
    case "reading-history":
      localKey = `novel-reader:user:${userId}:reading-history:v1`;
      entityKey = record.bookId;
      break;
    default:
      throw new Error(`Unsupported unresolved domain: ${record.domain}`);
  }

  const currentRaw = localStorage.getItem(localKey);
  const currentScope = getStorageScope();
  if (currentScope.kind !== "user" || currentScope.userId !== userId) {
    throw new Error("Storage account changed during unresolved retry");
  }
  const metadata = getDomainMetadata(userId, record.domain, entityKey);
  const baseServerRevision = metadata ? metadata.serverRevision : null;

  if (!validateDomainPayload(record.domain, payload)) {
    throw new Error(`Invalid resolved payload for domain ${record.domain}`);
  }

  const mutationInput = {
    formatVersion: 1 as const,
    mutationId,
    userId,
    deviceId,
    domain: record.domain,
    entityKey,
    operation: record.operation,
    payload,
    baseServerRevision,
    createdAt: record.createdAt,
    updatedAt: new Date().toISOString(),
  };

  // commitLocalAndEnqueue will register the mutation and verify write Lock
  await commitLocalAndEnqueue(userId, tabId, localKey, currentRaw || "null", mutationInput);
}
