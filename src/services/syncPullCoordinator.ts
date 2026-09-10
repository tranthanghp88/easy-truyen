import { getStorageScope } from "./storageScope";
import { getPullState, advancePullCutoff } from "./syncPullState";
import { reconcilePulledEntity, reconcileReadingHistorySnapshot } from "./syncReconciler";
import { getAuthGeneration } from "./syncTab";
import { acquireWriteLock } from "./syncWriteLock";
import { getPersistenceMode } from "./storage";
import {
  captureDomainApplySnapshot,
  notifyDomainChange,
  restoreDomainApplySnapshotVerified,
} from "./syncLocalApply";
import type { SyncLeaseManager } from "./syncLease";
import type { SyncDomain, SyncPullCursor, SyncPullWindow, SyncTransport } from "./syncTypes";

export const REVISIONED_DOMAINS: SyncDomain[] = [
  "reading-progress",
  "speech-progress",
  "chapter-state",
  "bookmark",
  "user-setting",
];

export const PAGE_LIMIT = 100;

export function compareCursor(left: SyncPullCursor, right: SyncPullCursor): number {
  const timeDifference = Date.parse(left.updatedAt) - Date.parse(right.updatedAt);
  if (timeDifference !== 0) return timeDifference;
  return left.id.localeCompare(right.id);
}

function notifyPullCompleted(userId: string, cutoff: string): void {
  if (
    typeof window !== "undefined" &&
    typeof window.dispatchEvent === "function" &&
    typeof CustomEvent !== "undefined"
  ) {
    window.dispatchEvent(
      new CustomEvent("sync-pull-completed", {
        detail: { userId, cutoff, timestamp: new Date().toISOString() },
      })
    );
  }

  if (typeof window !== "undefined") {
    const msg = {
      type: "pull-completed",
      userId,
      cutoff,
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

export interface PullCoordinatorOptions {
  userId: string;
  tabId: string;
  transport: SyncTransport;
  leaseToken: string;
  authGeneration: number;
  leaseManager: SyncLeaseManager;
}

export class SyncPullCoordinator {
  public userId: string;
  public tabId: string;
  public transport: SyncTransport;
  public leaseToken: string;
  public authGeneration: number;
  public leaseManager: SyncLeaseManager;

  constructor(options: PullCoordinatorOptions) {
    this.userId = options.userId;
    this.tabId = options.tabId;
    this.transport = options.transport;
    this.leaseToken = options.leaseToken;
    this.authGeneration = options.authGeneration;
    this.leaseManager = options.leaseManager;
  }

  private assertGuards(signal: AbortSignal): void {
    if (signal.aborted) throw new Error("aborted");
    if (getAuthGeneration() !== this.authGeneration) throw new Error("auth-generation-mismatch");
    const scope = getStorageScope();
    if (scope.kind !== "user" || scope.userId !== this.userId) throw new Error("user-id-mismatch");
    if (!this.leaseManager.isCurrentToken(this.leaseToken)) {
      throw new Error("lease-token-mismatch");
    }
    if (getPersistenceMode() === "recovery") {
      throw new Error("persistence-in-recovery");
    }
  }

  public async runPullCycle(signal: AbortSignal): Promise<{ cutoff: string; appliedCount: number }> {
    this.assertGuards(signal);

    if (!this.transport.getSnapshotCutoff || !this.transport.listDomainPage || !this.transport.getReadingHistorySnapshot) {
      throw new Error("Transport does not support pull operations");
    }

    const currentCutoff = await this.transport.getSnapshotCutoff(signal);
    this.assertGuards(signal);

    const pullState = getPullState(this.userId);

    const window: SyncPullWindow = {
      lastCompletedCutoff: pullState.lastCompletedCutoff,
      currentCutoff,
    };

    let appliedCount = 0;

    // Pull revisioned domains with keyset pagination
    for (const domain of REVISIONED_DOMAINS) {
      let cursor: SyncPullCursor | null = null;
      let hasMore = true;

      while (hasMore) {
        this.assertGuards(signal);

        const page = await this.transport.listDomainPage(
          domain,
          window,
          cursor,
          PAGE_LIMIT,
          signal
        );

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

        // Reconcile page under write lock
        const appliedItems: Array<{ domain: SyncDomain; entityKey: string }> = [];
        await acquireWriteLock(this.userId, this.tabId, async () => {
          this.assertGuards(signal);
          const firstItem = page.items[0];
          const pageSnapshot = firstItem
            ? captureDomainApplySnapshot(this.userId, firstItem.domain, firstItem.entityKey)
            : null;
          try {
            for (const item of page.items) {
              this.assertGuards(signal);
              const res = await reconcilePulledEntity(
                this.userId,
                item.domain,
                item.entityKey,
                item.serverRevision,
                item.current,
                { deferNotification: true }
              );
              if (res.applied) appliedItems.push({ domain: item.domain, entityKey: item.entityKey });
            }
          } catch (error) {
            if (pageSnapshot) restoreDomainApplySnapshotVerified(pageSnapshot);
            throw error;
          }
        });

        appliedCount += appliedItems.length;
        for (const item of appliedItems) {
          notifyDomainChange(this.userId, item.domain, item.entityKey);
        }

        cursor = page.nextCursor;
        hasMore = page.hasMore;
      }
    }

    // Pull reading history snapshot
    this.assertGuards(signal);
    const historySnapshot = await this.transport.getReadingHistorySnapshot(signal);

    await acquireWriteLock(this.userId, this.tabId, async () => {
      this.assertGuards(signal);
      const historySnapshotBefore = captureDomainApplySnapshot(
        this.userId,
        "reading-history",
        "history-snapshot"
      );
      try {
        await reconcileReadingHistorySnapshot(
          this.userId,
          historySnapshot as Array<{
            bookId: string;
            bookTitle: string;
            bookCover: string;
            bookAuthor: string;
            chapterNumber: number;
            progressPercent: number;
            visitedAt: string;
          }>
        );
      } catch (error) {
        restoreDomainApplySnapshotVerified(historySnapshotBefore);
        throw error;
      }
    });
    notifyDomainChange(this.userId, "reading-history", "history-snapshot");

    // Commit pull watermark ONLY after full cycle succeeds
    await acquireWriteLock(this.userId, this.tabId, async () => {
      this.assertGuards(signal);
      advancePullCutoff(this.userId, currentCutoff);
    });

    notifyPullCompleted(this.userId, currentCutoff);

    return { cutoff: currentCutoff, appliedCount };
  }
}
