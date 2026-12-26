import { calculateBackoffDelay, isPermanentError, parseRetryAfter } from "./syncBackoff";
import { getPersistenceMode } from "./storage";
import type { SyncLeaseManager } from "./syncLease";
import type { syncOutbox } from "./syncOutbox";
import type { SyncMutation, SyncTransport, SyncStatus, SyncDomain } from "./syncTypes";
import { getAuthGeneration } from "./syncTab";
import { generateUuid } from "./syncDevice";
import { rehydrateBlockedEntities } from "./syncConflictStore";
import { SyncTransportError } from "./supabaseSyncTransport";
import { SyncPullCoordinator } from "./syncPullCoordinator";
import { getMigrationEligibility } from "./anonymousDataMigration";

const IDLE_PULL_INTERVAL_MS = 60000;

function isDocumentHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

interface SyncEngineDependencies {
  userId: string;
  tabId: string;
  outbox: typeof syncOutbox;
  lease: SyncLeaseManager;
  transport?: SyncTransport;
  clock?: { now: () => Date };
  random?: () => number;
  scheduler?: {
    setTimeout: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
    clearTimeout: (timer: ReturnType<typeof setTimeout>) => void;
  };
  statusListener?: (status: SyncStatus) => void;
}

export class SyncEngine {
  private userId: string;
  private tabId: string;
  private outbox: typeof syncOutbox;
  private lease: SyncLeaseManager;
  private transport?: SyncTransport;
  private clock: { now: () => Date };
  private random: () => number;
  private scheduler: {
    setTimeout: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
    clearTimeout: (timer: ReturnType<typeof setTimeout>) => void;
  };
  private statusListener?: (status: SyncStatus) => void;

  private active = false;
  private generationId = 0;
  private loopTimer: ReturnType<typeof setTimeout> | null = null;
  private currentStatus: SyncStatus = "disabled";
  private activeController: AbortController | null = null;
  private blockedEntities: Set<string> = new Set();
  private loopInFlight = false;
  private rerunRequested = false;

  constructor(deps: SyncEngineDependencies) {
    this.userId = deps.userId;
    this.tabId = deps.tabId;
    this.outbox = deps.outbox;
    this.lease = deps.lease;
    this.transport = deps.transport;
    this.clock = deps.clock || { now: () => new Date() };
    this.random = deps.random || Math.random;
    this.scheduler = deps.scheduler || {
      setTimeout: (cb: () => void, ms: number) => setTimeout(cb, ms),
      clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
    };
    this.statusListener = deps.statusListener;

    this.updateStatus(this.transport ? "idle" : "disabled");
  }

  public getStatus(): SyncStatus {
    return this.currentStatus;
  }

  public async start(): Promise<void> {
    if (this.active) return; // Prevent duplicate loops
    if (getPersistenceMode() === "recovery") {
      this.updateStatus("disabled");
      return;
    }
    if (!this.transport) {
      this.updateStatus("disabled");
      return;
    }

    const eligibility = getMigrationEligibility(this.userId);
    if (
      eligibility.eligible &&
      (!eligibility.pendingManifest ||
        (eligibility.pendingManifest.status !== "completed" &&
          eligibility.pendingManifest.status !== "deferred" &&
          eligibility.pendingManifest.status !== "pending-sync"))
    ) {
      this.updateStatus("disabled");
      return;
    }

    this.active = true;
    this.generationId += 1;
    this.updateStatus("idle");

    // Rehydrate blocked entities from conflict store
    try {
      this.blockedEntities = rehydrateBlockedEntities(this.userId);
    } catch {
      this.active = false;
      this.updateStatus("disabled");
      return;
    }

    // Recover any syncing mutations left over from crash
    try {
      await this.outbox.recoverInterrupted(this.userId, this.tabId);
    } catch {
      this.active = false;
      this.updateStatus("error");
      return;
    }

    this.scheduleNextLoop(0);
  }

  public unblockEntity(domain: SyncDomain, entityKey: string): void {
    const key = `${domain}:${entityKey}`;
    this.blockedEntities.delete(key);
    if (this.active) {
      this.scheduleNextLoop(0);
    }
  }

  public refreshBlockedEntities(): void {
    try {
      this.blockedEntities = rehydrateBlockedEntities(this.userId);
    } catch {
      this.stop();
      this.updateStatus("disabled");
      return;
    }
    if (this.active) {
      this.scheduleNextLoop(0);
    }
  }

  public stop(): void {
    if (!this.active) return;
    this.active = false;
    this.generationId += 1; // Invalidate current loop callbacks
    this.rerunRequested = false;

    if (this.loopTimer) {
      this.scheduler.clearTimeout(this.loopTimer);
      this.loopTimer = null;
    }

    if (this.activeController) {
      this.activeController.abort();
      this.activeController = null;
    }

    this.updateStatus(this.transport ? "idle" : "disabled");
  }

  private updateStatus(status: SyncStatus): void {
    if (this.currentStatus !== status) {
      this.currentStatus = status;
      if (this.statusListener) {
        this.statusListener(status);
      }
    }
  }

  private scheduleNextLoop(delayMs: number): void {
    if (this.loopTimer) {
      this.scheduler.clearTimeout(this.loopTimer);
    }
    if (!this.active) return;

    this.loopTimer = this.scheduler.setTimeout(() => {
      void this.runLoopSingleFlight(this.generationId);
    }, delayMs);
  }

  private async runLoopSingleFlight(genId: number): Promise<void> {
    if (!this.active || genId !== this.generationId) return;
    if (this.loopInFlight) {
      this.rerunRequested = true;
      return;
    }

    this.loopInFlight = true;
    try {
      await this.runLoop(genId);
    } catch (error) {
      console.error("Critical error in engine loop:", error);
      if (this.active && genId === this.generationId) {
        this.updateStatus("error");
        this.scheduleNextLoop(5000);
      }
    } finally {
      this.loopInFlight = false;
      if (
        this.rerunRequested &&
        this.active &&
        genId === this.generationId
      ) {
        this.rerunRequested = false;
        this.scheduleNextLoop(0);
      }
    }
  }

  private async runLoop(genId: number): Promise<void> {
    if (!this.active || genId !== this.generationId) return;

    // 1. Verify lease
    if (!this.lease.hasLease()) {
      const acquired = await this.lease.acquire();
      if (!this.active || genId !== this.generationId) {
        if (!this.active) this.lease.release();
        return;
      }
      if (!acquired) {
        this.updateStatus("idle");
        this.scheduleNextLoop(5000); // Try again in 5s
        return;
      }
      try {
        await this.outbox.recoverInterrupted(this.userId, this.tabId);
      } catch {
        if (!this.active || genId !== this.generationId) return;
        // Do not process other writes while an interrupted attempt could not
        // be recovered. A later explicit start must retry recovery first.
        this.stop();
        this.lease.release();
        this.updateStatus(getPersistenceMode() === "recovery" ? "disabled" : "error");
        return;
      }
    }

    // Acquisition/recovery can wait for another tab's write lock. Cleanup may
    // have stopped this engine while those operations were pending.
    if (!this.active || genId !== this.generationId) {
      if (!this.active) this.lease.release();
      return;
    }
    if (!this.lease.hasLease()) {
      this.scheduleNextLoop(5000);
      return;
    }

    if (getPersistenceMode() === "recovery") {
      this.stop();
      return;
    }

    // 2. Fetch ready mutations
    let ready: SyncMutation[] = [];
    try {
      ready = await this.outbox.listReady(this.userId, this.clock.now());
    } catch {
      this.updateStatus("error");
      this.scheduleNextLoop(10000);
      return;
    }

    // Filter out mutations belonging to blocked entities
    const filtered = ready.filter((m) => {
      const entityKey = `${m.domain}:${m.entityKey}`;
      return !this.blockedEntities.has(entityKey);
    });

    if (filtered.length === 0) {
      const hidden = isDocumentHidden();
      if (!hidden && this.transport && typeof this.transport.getSnapshotCutoff === "function") {
        const leaseToken = this.lease.getCurrentToken();
        const authGen = getAuthGeneration();
        if (leaseToken) {
          const pullController = new AbortController();
          this.activeController = pullController;
          try {
            const coordinator = new SyncPullCoordinator({
              userId: this.userId,
              tabId: this.tabId,
              transport: this.transport,
              leaseToken,
              authGeneration: authGen,
              leaseManager: this.lease,
            });
            await coordinator.runPullCycle(pullController.signal);
          } catch (caught: unknown) {
            const error = caught instanceof Error ? caught : new Error("sync-pull-error");
            const guardCancellation =
              error.message === "aborted" ||
              error.message === "auth-generation-mismatch" ||
              error.message === "user-id-mismatch" ||
              error.message === "lease-token-mismatch";
            if (!guardCancellation) {
              const isTransportError =
                caught instanceof SyncTransportError ||
                (caught &&
                  typeof caught === "object" &&
                  (caught as { name?: string }).name === "SyncTransportError");
              const transportError = isTransportError ? (caught as SyncTransportError) : null;
              if (transportError?.kind === "auth") {
                this.stop();
                this.updateStatus("auth-required");
                return;
              }
              if (
                transportError?.kind === "contract" ||
                transportError?.kind === "permanent" ||
                getPersistenceMode() === "recovery" ||
                error.message === "persistence-in-recovery" ||
                error.message.includes("corrupt")
              ) {
                this.stop();
                this.updateStatus(getPersistenceMode() === "recovery" ? "disabled" : "error");
                return;
              }
              this.updateStatus("retry-wait");
              this.scheduleNextLoop(10000);
              return;
            }
          } finally {
            if (this.activeController === pullController) {
              this.activeController = null;
            }
          }
        }
      }

      const summary = await this.outbox.getSummary(this.userId);
      if (summary.blockedCount > 0) {
        this.updateStatus("blocked");
      } else {
        this.updateStatus("idle");
      }
      if (!hidden) {
        this.scheduleNextLoop(IDLE_PULL_INTERVAL_MS);
      }
      return;
    }

    // Process first available mutation
    const mutation = filtered[0];
    try {
      await this.processMutation(mutation, genId);
    } catch (err) {
      console.error("Critical error in engine loop:", err);
      this.updateStatus("error");
      this.scheduleNextLoop(5000);
    }
  }

  private async processMutation(mutation: SyncMutation, genId: number): Promise<void> {
    const entityKey = `${mutation.domain}:${mutation.entityKey}`;

    if (!this.transport || !this.transport.supports(mutation.domain)) {
      // Mark as blocked because of unsupported domain
      try {
        await this.outbox.block(this.userId, this.tabId, mutation.mutationId, null, "unsupported-domain", "unsupported");
      } catch { /* ignored */ }
      this.scheduleNextLoop(0);
      return;
    }

    this.updateStatus("syncing");

    const processingAttemptId = generateUuid();

    try {
      await this.outbox.markSyncing(this.userId, this.tabId, mutation.mutationId, processingAttemptId);
    } catch {
      this.updateStatus("error");
      this.scheduleNextLoop(5000);
      return;
    }

    if (this.activeController) this.activeController.abort();
    this.activeController = new AbortController();
    const signal = this.activeController.signal;

    const authGeneration = getAuthGeneration();
    const leaseToken = this.lease.getCurrentToken();

    if (!leaseToken) {
      try {
        await this.outbox.returnToPending(this.userId, this.tabId, mutation.mutationId, processingAttemptId);
      } catch {
        // Keep the mutation durable; the next recovery pass will surface any
        // persistence corruption instead of leaving it stuck in syncing.
      }
      this.activeController = null;
      this.updateStatus("error");
      this.scheduleNextLoop(5000);
      return;
    }

    try {
      const result = await this.transport.send(mutation, signal);

      // Verify generation and active state after async call
      if (!this.active || genId !== this.generationId || getAuthGeneration() !== authGeneration || !this.lease.hasLease() || this.lease.getCurrentToken() !== leaseToken) {
        try {
          await this.outbox.returnToPending(this.userId, this.tabId, mutation.mutationId, processingAttemptId);
        } catch { /* ignored */ }
        return;
      }

      const current = await this.outbox.get(this.userId, mutation.mutationId);
      if (!current || current.status !== "syncing" || current.processingAttemptId !== processingAttemptId) return;

      if (
        result.status === "applied" ||
        result.status === "duplicate" ||
        result.status === "unchanged" ||
        result.status === "applied_and_pruned"
      ) {
        await this.outbox.acknowledgeAttempt(
          this.userId,
          this.tabId,
          mutation.mutationId,
          processingAttemptId,
          leaseToken,
          authGeneration,
          result.status,
          result.serverRevision,
          result.current,
          signal
        );
        this.activeController = null;
        this.scheduleNextLoop(0); // Immediately process next mutation
      } else if (result.status === "conflict") {
        await this.outbox.recordConflictAttempt(this.userId, this.tabId, mutation.mutationId,
          processingAttemptId, leaseToken, authGeneration, result.current, result.serverRevision!, signal);
        this.blockedEntities.add(entityKey);
        this.updateStatus("blocked");
        this.activeController = null;
        this.scheduleNextLoop(0);
      }
    } catch (caught: unknown) {
      if (!this.active || genId !== this.generationId || getAuthGeneration() !== authGeneration || !this.lease.hasLease() || this.lease.getCurrentToken() !== leaseToken) {
        try {
          await this.outbox.returnToPending(this.userId, this.tabId, mutation.mutationId, processingAttemptId);
        } catch { /* ignored */ }
        return;
      }

      const current = await this.outbox.get(this.userId, mutation.mutationId);
      if (!current || current.status !== "syncing" || current.processingAttemptId !== processingAttemptId) return;

      this.activeController = null;

      const isTransportError = caught instanceof SyncTransportError || (caught && typeof caught === "object" && (caught as { name?: string }).name === "SyncTransportError");
      if (isTransportError) {
        const transErr = caught as SyncTransportError;
        if (transErr.kind === "auth") {
          await this.outbox.returnToPending(this.userId, this.tabId, mutation.mutationId, processingAttemptId);
          this.updateStatus("auth-required");
          this.stop();
          return;
        }

        if (transErr.kind === "permanent" || transErr.kind === "contract") {
          this.blockedEntities.add(entityKey);
          await this.outbox.block(
            this.userId,
            this.tabId,
            mutation.mutationId,
            processingAttemptId,
            transErr.kind === "contract" ? "invalid-payload" : "permanent-error",
            transErr.status ? String(transErr.status) : "permanent"
          );
          this.updateStatus("blocked");
          this.scheduleNextLoop(0);
          return;
        }
      }

      // Check for Permanent Errors using fallback details
      const err = caught instanceof Error ? caught : new Error("sync-transport-error");
      const details = caught as { status?: unknown; headers?: Headers | Record<string, string> };

      // Shutdown, account changes and lease loss already return above. An
      // abort in a still-active engine needs a durable retry deadline too.
      const aborted = err.name === "AbortError" ||
        (isTransportError && (caught as SyncTransportError).kind === "aborted");

      // Handle Authentication / Authorization Errors fallback
      const isAuthError = details.status === 401 || details.status === 403;
      if (isAuthError) {
        await this.outbox.returnToPending(this.userId, this.tabId, mutation.mutationId, processingAttemptId);
        this.updateStatus("auth-required");
        this.stop();
        return;
      }

      let errorCode = aborted ? "aborted" : "transport-error";
      if (typeof details.status === "number") {
        errorCode = String(details.status);
      } else if (err.name === "TypeError" || err.message === "Failed to fetch") {
        errorCode = "network";
      }

      if (isPermanentError(typeof details.status === "number" ? details.status : errorCode)) {
        this.blockedEntities.add(entityKey);
        await this.outbox.block(this.userId, this.tabId, mutation.mutationId, processingAttemptId, "permanent-error", errorCode);
        this.updateStatus("blocked");
        this.scheduleNextLoop(0);
        return;
      }

      // Handle Temporary / Network Errors -> schedule retry with backoff
      const nextDelayMs = calculateBackoffDelay(mutation.retryCount, this.random());
      
      // Check Retry-After headers if available
      const retryAfter = caught instanceof SyncTransportError && caught.headers?.["retry-after"]
        ? caught.headers["retry-after"]
        : (details.headers instanceof Headers
            ? details.headers.get("Retry-After")
            : details.headers?.["retry-after"]);
      const parsedRetryAfterMs = parseRetryAfter(retryAfter, this.clock.now().getTime());
      const delayMs = parsedRetryAfterMs !== null ? parsedRetryAfterMs : nextDelayMs;

      const nextRetryDate = new Date(this.clock.now().getTime() + delayMs).toISOString();
      await this.outbox.scheduleRetry(this.userId, this.tabId, mutation.mutationId, processingAttemptId, errorCode, nextRetryDate);

      this.updateStatus("retry-wait");
      this.scheduleNextLoop(delayMs);
    }
  }

  // Exposed for testing to force immediate checks on online events
  public triggerOnline(): void {
    if (!this.active) return;
    this.scheduleNextLoop(0);
  }
}
