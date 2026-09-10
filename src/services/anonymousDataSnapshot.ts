import { validateDomainPayload } from "./syncDomainValidators";
import { getAuthGeneration } from "./syncTab";
import { isValidUserId } from "./storageScope";
import type { SyncDomain, SyncPullCursor, SyncPullWindow, SyncTransport } from "./syncTypes";
import { REVISIONED_DOMAINS, PAGE_LIMIT, compareCursor } from "./syncPullCoordinator";
import { resolveChapterId } from "./syncUnresolved";

export interface CloudDomainItem {
  domain: SyncDomain;
  entityKey: string;
  serverRevision: number;
  current: unknown;
  updatedAt: string;
}

export interface CloudReadingHistoryItem {
  bookId: string;
  bookTitle: string;
  bookCover: string;
  bookAuthor: string;
  chapterNumber: number;
  progressPercent: number;
  visitedAt: string;
}

export interface CloudDatasetSnapshot {
  cutoff: string;
  itemsByDomain: Record<SyncDomain, CloudDomainItem[]>;
  history: CloudReadingHistoryItem[];
  completeness: "complete" | "incomplete";
}

/**
 * Fetch a complete, read-only cloud dataset snapshot across all 5 revisioned domains
 * and reading history without mutating local storage or advancing pull watermarks.
 * Fails closed if any page fails or is aborted.
 */
export async function fetchCloudDatasetSnapshot(
  userId: string,
  transport: SyncTransport,
  signal?: AbortSignal
): Promise<CloudDatasetSnapshot> {
  if (!isValidUserId(userId)) throw new Error("Invalid snapshot user id");
  const generation = getAuthGeneration();
  const activeSignal = signal ?? new AbortController().signal;
  const assertBoundary = () => {
    if (activeSignal.aborted) throw new Error("aborted");
    if (getAuthGeneration() !== generation) throw new Error("Snapshot account changed");
  };
  assertBoundary();

  if (
    !transport.getSnapshotCutoff ||
    !transport.listDomainPage ||
    !transport.getReadingHistorySnapshot
  ) {
    throw new Error("Transport does not support pull operations");
  }

  const cutoff = await transport.getSnapshotCutoff(activeSignal);
  assertBoundary();
  if (typeof cutoff !== "string" || !Number.isFinite(Date.parse(cutoff))) throw new Error("Invalid snapshot cutoff");

  const window: SyncPullWindow = {
    lastCompletedCutoff: null,
    currentCutoff: cutoff,
  };

  const itemsByDomain: Record<SyncDomain, CloudDomainItem[]> = {
    "reading-progress": [],
    "speech-progress": [],
    "chapter-state": [],
    "bookmark": [],
    "reading-history": [],
    "user-setting": [],
  };

  for (const domain of REVISIONED_DOMAINS) {
    let cursor: SyncPullCursor | null = null;
    let hasMore = true;
    const seenEntityKeys = new Set<string>();

    while (hasMore) {
      assertBoundary();

      const page = await transport.listDomainPage(
        domain,
        window,
        cursor,
        PAGE_LIMIT,
        activeSignal
      );

      assertBoundary();
      if (!page || !Array.isArray(page.items) || typeof page.hasMore !== "boolean") throw new Error("Invalid cloud page");
      if (page.nextCursor && (typeof page.nextCursor.id !== "string" || !page.nextCursor.id ||
          !Number.isFinite(Date.parse(page.nextCursor.updatedAt)))) throw new Error("Invalid snapshot cursor");
      if (page.items.some((item) => item.domain !== domain)) {
        throw new Error("pull-page-domain-mismatch");
      }
      if (page.hasMore && (!page.nextCursor || page.items.length === 0)) {
        throw new Error("cursor-missing-error");
      }

      if (
        cursor &&
        page.nextCursor &&
        compareCursor(page.nextCursor, cursor) <= 0
      ) {
        throw new Error("cursor-stalled-error");
      }

      for (const item of page.items) {
        if (typeof item.entityKey !== "string" || !item.entityKey || typeof item.updatedAt !== "string" ||
            !Number.isFinite(Date.parse(item.updatedAt)) || Date.parse(item.updatedAt) > Date.parse(cutoff) ||
            !validateDomainPayload(domain, item.current)) throw new Error("Invalid cloud snapshot entity");
        if (seenEntityKeys.has(item.entityKey)) {
          throw new Error(`duplicate-entity-key-in-cloud-page: ${domain}:${item.entityKey}`);
        }
        seenEntityKeys.add(item.entityKey);

        if (!Number.isInteger(item.serverRevision) || item.serverRevision < 1) {
          throw new Error(`invalid-server-revision: ${domain}:${item.entityKey}`);
        }

        itemsByDomain[domain].push({
          domain: item.domain,
          entityKey: item.entityKey,
          serverRevision: item.serverRevision,
          current: item.current,
          updatedAt: item.updatedAt,
        });
      }

      cursor = page.nextCursor;
      hasMore = page.hasMore;
    }
  }

  if (activeSignal.aborted) throw new Error("aborted");
  const rawHistory = await transport.getReadingHistorySnapshot(activeSignal);
  assertBoundary();
  if (!Array.isArray(rawHistory) || rawHistory.some((item) => !item || typeof item !== "object" ||
      typeof (item as Record<string, unknown>).bookId !== "string" || !validateDomainPayload("reading-history", item))) {
    throw new Error("Invalid cloud history snapshot");
  }
  const history = rawHistory as CloudReadingHistoryItem[];

  return {
    cutoff,
    itemsByDomain,
    history,
    completeness: "complete",
  };
}

/**
 * Resolves catalog chapter IDs for entries that only have chapterNumber.
 * In-memory resolution using novelRepository; handles network/catalog errors gracefully.
 */
export async function resolveCatalogChapters(
  items: Array<{ bookId: string; chapterNumber: number }>
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  for (const item of items) {
    const key = `${item.bookId}:${item.chapterNumber}`;
    if (!result.has(key)) {
      try {
        const chId = await resolveChapterId(item.bookId, item.chapterNumber);
        if (chId) {
          result.set(key, chId);
        }
      } catch {
        // Catalog lookup error: item remains unmapped to be retained as unresolved
      }
    }
  }
  return result;
}
