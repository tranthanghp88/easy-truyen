import { buildProcessingLeaseKey } from "./storageScope";
import type { SyncLease } from "./syncTypes";
import { generateUuid } from "./syncDevice";

const HEARTBEAT_INTERVAL_MS = 8000;
const LEASE_DURATION_MS = 20000;

function isDocumentHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

export class SyncLeaseManager {
  private tabId: string;
  private leaseKey: string;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private onLeaseLost: (() => void) | null = null;
  private active = false;
  private leaseToken: string | null = null;

  constructor(userId: string, tabId: string, onLeaseLost?: () => void) {
    this.tabId = tabId;
    this.leaseKey = buildProcessingLeaseKey(userId);
    if (onLeaseLost) this.onLeaseLost = onLeaseLost;

    this.handleVisibilityChange = this.handleVisibilityChange.bind(this);
  }

  public async acquire(): Promise<boolean> {
    const raw = localStorage.getItem(this.leaseKey);
    let canAcquire = false;

    if (!raw) {
      canAcquire = true;
    } else {
      try {
        const lease = JSON.parse(raw) as SyncLease;
        if (
          lease.formatVersion !== 1 ||
          typeof lease.ownerTabId !== "string" ||
          Date.now() > Date.parse(lease.expiresAt)
        ) {
          canAcquire = true;
        }
      } catch {
        canAcquire = true;
      }
    }

    if (!canAcquire) return false;

    const now = Date.now();
    const leaseToken = generateUuid();
    const lease: SyncLease = {
      formatVersion: 1,
      ownerTabId: this.tabId,
      leaseToken,
      acquiredAt: new Date(now).toISOString(),
      heartbeatAt: new Date(now).toISOString(),
      expiresAt: new Date(now + LEASE_DURATION_MS).toISOString(),
    };

    localStorage.setItem(this.leaseKey, JSON.stringify(lease));

    // Read-back verification
    try {
      const readBack = JSON.parse(localStorage.getItem(this.leaseKey) || "{}") as SyncLease;
      if (readBack.ownerTabId === this.tabId && readBack.leaseToken === leaseToken) {
        this.active = true;
        this.leaseToken = leaseToken;
        if (!isDocumentHidden()) {
          this.startHeartbeat();
        }
        this.registerEvents();
        return true;
      }
    } catch { /* ignore */ }

    return false;
  }

  public hasLease(): boolean {
    if (!this.active || !this.leaseToken) return false;
    const raw = localStorage.getItem(this.leaseKey);
    if (!raw) return false;
    try {
      const lease = JSON.parse(raw) as SyncLease;
      const valid =
        lease.formatVersion === 1 &&
        lease.ownerTabId === this.tabId &&
        lease.leaseToken === this.leaseToken &&
        Date.now() <= Date.parse(lease.expiresAt);
      if (!valid) {
        this.handleLeaseLost();
      }
      return valid;
    } catch {
      this.handleLeaseLost();
      return false;
    }
  }

  public getCurrentToken(): string | null {
    return this.active ? this.leaseToken : null;
  }

  public isCurrentToken(token: string): boolean {
    if (!token || !this.hasLease()) return false;
    return this.leaseToken === token;
  }

  public release(): void {
    const tokenToRelease = this.leaseToken;
    this.active = false;
    this.leaseToken = null;
    this.stopHeartbeat();
    this.unregisterEvents();
    
    if (tokenToRelease) {
      const raw = localStorage.getItem(this.leaseKey);
      if (raw) {
        try {
          const lease = JSON.parse(raw) as SyncLease;
          if (lease.ownerTabId === this.tabId && lease.leaseToken === tokenToRelease) {
            localStorage.removeItem(this.leaseKey);
          }
        } catch { /* ignored */ }
      }
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (!this.active) return;
      this.sendHeartbeat();
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private sendHeartbeat(): void {
    if (!this.active || !this.leaseToken) {
      this.handleLeaseLost();
      return;
    }
    const raw = localStorage.getItem(this.leaseKey);
    if (!raw) {
      this.handleLeaseLost();
      return;
    }

    try {
      const lease = JSON.parse(raw) as SyncLease;
      if (lease.ownerTabId !== this.tabId || lease.leaseToken !== this.leaseToken) {
        this.handleLeaseLost();
        return;
      }

      const now = Date.now();
      lease.heartbeatAt = new Date(now).toISOString();
      lease.expiresAt = new Date(now + LEASE_DURATION_MS).toISOString();
      localStorage.setItem(this.leaseKey, JSON.stringify(lease));
    } catch {
      this.handleLeaseLost();
    }
  }

  private handleLeaseLost(): void {
    if (this.active) {
      this.active = false;
      this.leaseToken = null;
      this.stopHeartbeat();
      this.unregisterEvents();
      if (this.onLeaseLost) {
        this.onLeaseLost();
      }
    }
  }

  private handlePageHide = (): void => {
    this.release();
  };

  private registerEvents(): void {
    if (typeof window !== "undefined") {
      if (typeof document !== "undefined") document.addEventListener("visibilitychange", this.handleVisibilityChange);
      window.addEventListener("focus", this.handleVisibilityChange);
      window.addEventListener("pagehide", this.handlePageHide);
      window.addEventListener("beforeunload", this.handlePageHide);
    }
  }

  private unregisterEvents(): void {
    if (typeof window !== "undefined") {
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", this.handleVisibilityChange);
      window.removeEventListener("focus", this.handleVisibilityChange);
      window.removeEventListener("pagehide", this.handlePageHide);
      window.removeEventListener("beforeunload", this.handlePageHide);
    }
  }

  private handleVisibilityChange(): void {
    if (!this.active) return;
    if (isDocumentHidden()) {
      // Stop periodic localStorage writes while screen is locked or tab is hidden to save mobile battery.
      this.stopHeartbeat();
      return;
    }
    // Tab returned to foreground - verify/renew lease immediately and resume heartbeat.
    this.sendHeartbeat();
    if (this.active) {
      this.startHeartbeat();
    }
  }
}
