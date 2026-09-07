import { applyValidatedServerCurrent } from "./syncLocalApply";
import { getDomainMetadata } from "./syncMetadata";
import { getAllMutationsForUser } from "./syncOutbox";
import { getConflict } from "./syncConflictStore";
import type { SyncDomain } from "./syncTypes";

export interface ReconcileResult {
  applied: boolean;
  skipped: boolean;
  reason?: string;
}

export async function reconcilePulledEntity(
  userId: string,
  domain: SyncDomain,
  entityKey: string,
  serverRevision: number,
  currentValue: unknown,
  options?: { deferNotification?: boolean }
): Promise<ReconcileResult> {
  // Check for existing conflict or blocked mutation
  const conflict = getConflict(userId, domain, entityKey);
  if (conflict) {
    return { applied: false, skipped: true, reason: "has-persisted-conflict" };
  }

  // Check outbox for pending or syncing mutations on this entity
  const allMutations = getAllMutationsForUser(userId);
  const hasOutboxMutation = allMutations.some(
    (m) => m.domain === domain && m.entityKey === entityKey
  );

  if (hasOutboxMutation) {
    return { applied: false, skipped: true, reason: "has-pending-local-intent" };
  }

  // Compare revisions
  const metadata = getDomainMetadata(userId, domain, entityKey);
  const localRevision = metadata?.serverRevision ?? null;

  if (localRevision !== null) {
    if (serverRevision < localRevision) {
      throw new Error(`stale-server-revision: server ${serverRevision} < local ${localRevision}`);
    }
    if (serverRevision === localRevision) {
      return { applied: false, skipped: true, reason: "idempotent-equal-revision" };
    }
  }

  // Apply cloud current to local storage and save metadata
  applyValidatedServerCurrent(
    userId,
    domain,
    entityKey,
    "applied",
    serverRevision,
    currentValue,
    undefined,
    { deferNotification: options?.deferNotification }
  );

  return { applied: true, skipped: false };
}

export async function reconcileReadingHistorySnapshot(
  userId: string,
  serverSnapshot: Array<{
    bookId: string;
    bookTitle: string;
    bookCover: string;
    bookAuthor: string;
    chapterNumber: number;
    progressPercent: number;
    visitedAt: string;
  }>
): Promise<void> {
  const localKey = `novel-reader:user:${userId}:reading-history:v1`;
  const localRaw = localStorage.getItem(localKey);
  const localList = localRaw ? (JSON.parse(localRaw) as Array<{ bookId: string; visitedAt: string }>) : [];

  // Get pending outbox history mutations
  const allMutations = getAllMutationsForUser(userId);
  const pendingHistoryBookIds = new Set(
    allMutations.filter((m) => m.domain === "reading-history").map((m) => m.entityKey)
  );

  // Separate pending local history entries from non-pending
  const pendingLocalEntries = localList.filter((h) => pendingHistoryBookIds.has(h.bookId));

  // Merge server snapshot with pending local entries
  const mergedMap = new Map<string, Record<string, unknown>>();

  // Add server entries with progressPercent converted to local format (0..100)
  for (const item of serverSnapshot) {
    const localProgress = typeof item.progressPercent === "number" && item.progressPercent <= 1
      ? Math.round(item.progressPercent * 100)
      : item.progressPercent;
    mergedMap.set(item.bookId, { ...item, progressPercent: localProgress });
  }

  // Preserve pending local entries (override server if present)
  for (const item of pendingLocalEntries) {
    const existing = localList.find((h) => h.bookId === item.bookId);
    if (existing) {
      mergedMap.set(item.bookId, existing);
    }
  }

  const mergedList = Array.from(mergedMap.values());
  mergedList.sort((a, b) => Date.parse(String(b.visitedAt || "")) - Date.parse(String(a.visitedAt || "")));
  if (mergedList.length > 200) {
    mergedList.splice(200);
  }

  const serialized = JSON.stringify(mergedList);
  localStorage.setItem(localKey, serialized);
  if (localStorage.getItem(localKey) !== serialized) {
    throw new Error("reading-history-write-verification-failed");
  }
}
