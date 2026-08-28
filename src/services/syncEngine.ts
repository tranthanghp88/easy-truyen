import { calculateBackoffDelay, isPermanentError, parseRetryAfter } from "./syncBackoff";
import { getPersistenceMode } from "./storage";
import type { SyncLeaseManager } from "./syncLease";
import type { syncOutbox } from "./syncOutbox";
import type { SyncMutation, SyncTransport, SyncStatus } from "./syncTypes";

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

    this.active = true;
    this.generationId += 1;
    this.updateStatus("idle");

    // Recover any syncing mutations left over from crash
    try {
      await this.outbox.recoverInterrupted(this.userId, this.tabId);
    } catch { /* ignored */ }

    this.scheduleNextLoop(0);
  }

  public stop(): void {
    if (!this.active) return;
    this.active = false;
    this.generationId += 1; // Invalidate current loop callbacks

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
      this.runLoop(this.generationId);
    }, delayMs);
  }

  private async runLoop(genId: number): Promise<void> {
    if (!this.active || genId !== this.generationId) return;

    // 1. Verify lease
    if (!this.lease.hasLease()) {
      const acquired = await this.lease.acquire();
      if (!acquired) {
        this.updateStatus("idle");
        this.scheduleNextLoop(5000); // Try again in 5s
        return;
      }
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
      const summary = await this.outbox.getSummary(this.userId);
      if (summary.blockedCount > 0) {
        this.updateStatus("blocked");
      } else {
        this.updateStatus("idle");
      }
      this.scheduleNextLoop(5000);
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
        await this.outbox.block(this.userId, this.tabId, mutation.mutationId, "unsupported-domain", "unsupported");
      } catch { /* ignored */ }
      this.scheduleNextLoop(0);
      return;
    }

    this.updateStatus("syncing");

    try {
      await this.outbox.markSyncing(this.userId, this.tabId, mutation.mutationId);
    } catch {
      this.updateStatus("error");
      this.scheduleNextLoop(5000);
      return;
    }

    if (this.activeController) this.activeController.abort();
    this.activeController = new AbortController();
    const signal = this.activeController.signal;

    try {
      const result = await this.transport.send(mutation, signal);

      // Verify generation and active state after async call
      if (!this.active || genId !== this.generationId) return;
      if (!this.lease.hasLease()) return;
      const current = await this.outbox.get(this.userId, mutation.mutationId);
      if (!current || current.status !== "syncing") return;

      if (result.status === "applied" || result.status === "duplicate" || result.status === "unchanged") {
        await this.outbox.acknowledge(this.userId, this.tabId, mutation.mutationId);
        this.activeController = null;
        this.scheduleNextLoop(0); // Immediately process next mutation
      } else if (result.status === "conflict") {
        this.blockedEntities.add(entityKey);
        await this.outbox.block(this.userId, this.tabId, mutation.mutationId, "conflict", "conflict");
        this.updateStatus("blocked");
        this.activeController = null;
        this.scheduleNextLoop(0);
      }
    } catch (caught: unknown) {
      if (!this.active || genId !== this.generationId) return;
      if (!this.lease.hasLease()) return;
      const current = await this.outbox.get(this.userId, mutation.mutationId);
      if (!current || current.status !== "syncing") return;

      const err = caught instanceof Error ? caught : new Error("sync-transport-error");
      const details = caught as { status?: unknown; headers?: Headers | Record<string, string> };

      if (err.name === "AbortError") {
        return; // Aborted due to shutdown
      }

      this.activeController = null;

      // Handle Authentication / Authorization Errors
      const isAuthError = details.status === 401 || details.status === 403;
      if (isAuthError) {
        await this.outbox.returnToPending(this.userId, this.tabId, mutation.mutationId);
        this.updateStatus("auth-required");
        this.stop();
        this.updateStatus("auth-required");
        return;
      }

      // Check for Permanent Errors
      let errorCode = "transport-error";
      if (typeof details.status === "number") {
        errorCode = String(details.status);
      } else if (err.name === "TypeError" || err.message === "Failed to fetch") {
        errorCode = "network";
      }

      if (isPermanentError(typeof details.status === "number" ? details.status : errorCode)) {
        this.blockedEntities.add(entityKey);
        await this.outbox.block(this.userId, this.tabId, mutation.mutationId, "permanent-error", errorCode);
        this.updateStatus("blocked");
        this.scheduleNextLoop(0);
        return;
      }

      // Handle Temporary / Network Network Errors -> schedule retry with backoff
      const nextDelayMs = calculateBackoffDelay(mutation.retryCount, this.random());
      
      // Check Retry-After headers if available
      const retryAfter = details.headers instanceof Headers
        ? details.headers.get("Retry-After")
        : details.headers?.["retry-after"];
      const parsedRetryAfterMs = parseRetryAfter(retryAfter, this.clock.now().getTime());
      const delayMs = parsedRetryAfterMs !== null ? parsedRetryAfterMs : nextDelayMs;

      const nextRetryDate = new Date(this.clock.now().getTime() + delayMs).toISOString();
      await this.outbox.scheduleRetry(this.userId, this.tabId, mutation.mutationId, errorCode, nextRetryDate);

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
