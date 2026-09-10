import { UnresolvedRecord } from "./syncDomainTypes";
import { getStorageScope, isValidUserId } from "./storageScope";
import { novelRepository } from "../data/repository";
import { generateUuid, getOrInitializeDeviceId } from "./syncDevice";
import { enqueueInternal, notifyOutboxChanged, getAllMutationsForUser } from "./syncOutbox";
import { getAuthGeneration } from "./syncTab";
import type { SyncMutation } from "./syncTypes";
import { getDomainMetadata } from "./syncMetadata";
import { validateDomainPayload } from "./syncDomainValidators";
import { markSyncRecovery } from "./syncRecovery";
import { acquireWriteLock } from "./syncWriteLock";
import { beginDurableWrites, recoverDurableWrites, attachResolvedIntent, canonicalJson } from "./anonymousDataReceipts";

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

export function buildUnresolvedKey(userId: string): string {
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
    recoverDurableWrites(userId);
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
      mutationId: record.mutationId || generateUuid(),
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
  const generation = getAuthGeneration();
  for (const record of getUnresolvedRecords(userId)) {
    const chapterId = await resolveChapterId(record.bookId, record.chapterNumber);
    if (getAuthGeneration() !== generation) return;
    if (chapterId) await processResolvedRecord(userId, tabId, record, chapterId, generation);
  }
}

export async function processResolvedRecord(userId: string, tabId: string, record: UnresolvedRecord, chapterId: string,
  generation = getAuthGeneration()): Promise<void> {
  const assertBoundary = () => {
    const scope = getStorageScope();
    if (scope.kind !== "user" || scope.userId !== userId || getAuthGeneration() !== generation) throw new Error("Storage account changed during unresolved retry");
  };
  assertBoundary();
  let committed = false;
  await acquireWriteLock(userId, tabId, async () => {
    recoverDurableWrites(userId);
    assertBoundary();
    const records = getUnresolvedRecords(userId);
    const stored = records.find((r) => r.id === record.id);
    if (!stored) return; // Already committed by another resolver.
    if (canonicalJson(stored) !== canonicalJson(record)) throw new Error("Unresolved record changed during catalog lookup");
    const payload: Record<string, unknown> = { ...(record.payload as Record<string, unknown>), chapterId };
    if (record.payloadFormat === "local") {
      payload.chapterNumber = record.chapterNumber;
      if (record.domain === "reading-progress" || record.domain === "reading-history") {
        payload.progressPercent = typeof payload.progressPercent === "number" ? payload.progressPercent / 100 : payload.progressPercent;
      }
      if (record.domain === "reading-progress" || record.domain === "speech-progress") payload.clientMutatedAt ??= payload.updatedAt;
      delete payload.voiceURI;
    }
    if (!validateDomainPayload(record.domain, payload)) throw new Error(`Invalid resolved payload for domain ${record.domain}; source retained`);
    const entityKey = record.domain === "chapter-state" ? `${record.bookId}:${chapterId}`
      : record.domain === "bookmark" ? String(payload.bookmarkId) : record.bookId;
    // Do not compete with a newer explicit user edit or active conflict.
    if (getAllMutationsForUser(userId).some((m) => m.domain === record.domain && m.entityKey === entityKey)) return;
    if (record.operationId && (!record.datasetId || !record.mutationId)) throw new Error("Legacy unresolved record lacks original ledger binding");
    const mutation: SyncMutation = { formatVersion: 1, mutationId: record.mutationId ?? generateUuid(), userId,
      deviceId: getOrInitializeDeviceId(), domain: record.domain, entityKey, operation: record.operation, payload,
      baseServerRevision: getDomainMetadata(userId, record.domain, entityKey)?.serverRevision ?? null,
      createdAt: record.createdAt, updatedAt: new Date().toISOString(), status: "pending", retryCount: 0, nextRetryAt: null };
    const transaction = beginDurableWrites(userId, "sync", record.datasetId ? [record.datasetId] : []);
    try {
      if (record.operationId && record.datasetId) attachResolvedIntent(userId, record.datasetId, record.operationId, record.id, mutation, transaction.write);
      await enqueueInternal(userId, mutation, { deferNotification: true, writer: transaction.write });
      assertBoundary();
      transaction.write(buildUnresolvedKey(userId), JSON.stringify(records.filter((r) => r.id !== record.id)));
      transaction.commit();
      committed = true;
    } catch (error) { transaction.rollback(); throw error; }
  });
  if (committed) notifyOutboxChanged(userId, record.mutationId);
}
