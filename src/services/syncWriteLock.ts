import { buildWriteLeaseKey } from "./storageScope";
import { generateUuid } from "./syncDevice";
import type { SyncWriteLease } from "./syncTypes";

const LOCK_TIMEOUT_MS = 5000;
const LEASE_DURATION_MS = 10000;

let lifecycleWindow: Window | null = null;
let pageIsLeaving = false;
let beforeUnloadResetId: ReturnType<typeof setTimeout> | undefined;

function ensurePageLifecycleTracking(): void {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
    lifecycleWindow = null;
    pageIsLeaving = false;
    return;
  }
  if (lifecycleWindow === window) return;
  lifecycleWindow = window;
  pageIsLeaving = false;
  window.addEventListener("beforeunload", () => {
    pageIsLeaving = true;
    clearTimeout(beforeUnloadResetId);
    beforeUnloadResetId = setTimeout(() => {
      if (typeof document === "undefined" || document.visibilityState !== "hidden") pageIsLeaving = false;
    }, 0);
  });
  window.addEventListener("pagehide", () => {
    clearTimeout(beforeUnloadResetId);
    pageIsLeaving = true;
  });
  window.addEventListener("pageshow", () => {
    clearTimeout(beforeUnloadResetId);
    pageIsLeaving = false;
  });
}

ensurePageLifecycleTracking();

export async function acquireWriteLock<T>(
  userId: string,
  tabId: string,
  callback: () => Promise<T> | T
): Promise<T> {
  ensurePageLifecycleTracking();
  if (pageIsLeaving) throw new Error("Write lock canceled while page is leaving");
  const lockName = `novel-reader-sync-write:${userId}`;

  // Try Web Locks API first
  if (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    navigator.locks &&
    typeof navigator.locks.request === "function"
  ) {
    const controller = new AbortController();
    const abortForNavigation = () => controller.abort();
    window.addEventListener("pagehide", abortForNavigation, { once: true });
    window.addEventListener("beforeunload", abortForNavigation, { once: true });
    const timeoutId = setTimeout(() => controller.abort(), LOCK_TIMEOUT_MS);
    try {
      return await navigator.locks.request(lockName, { signal: controller.signal }, async () => {
        if (pageIsLeaving) throw new Error("Write lock canceled while page is leaving");
        return await callback();
      });
    } finally {
      clearTimeout(timeoutId);
      window.removeEventListener("pagehide", abortForNavigation);
      window.removeEventListener("beforeunload", abortForNavigation);
    }
  }

  // Fallback to localStorage Write Lease
  const leaseKey = buildWriteLeaseKey(userId);
  const startTime = Date.now();
  let activeLockToken: string | null = null;
  const releaseIfOwned = () => {
    if (!activeLockToken) return;
    try {
      const releaseCheck = JSON.parse(localStorage.getItem(leaseKey) || "{}") as SyncWriteLease;
      if (releaseCheck.ownerTabId === tabId && releaseCheck.lockToken === activeLockToken) {
        localStorage.removeItem(leaseKey);
      }
    } catch { /* ignored */ }
    activeLockToken = null;
  };
  const cancelForNavigation = () => {
    pageIsLeaving = true;
    releaseIfOwned();
  };
  const canListenForUnload = typeof window !== "undefined" && typeof window.addEventListener === "function";
  if (canListenForUnload) {
    window.addEventListener("pagehide", cancelForNavigation, { once: true });
    window.addEventListener("beforeunload", cancelForNavigation, { once: true });
  }

  try {
  while (Date.now() - startTime < LOCK_TIMEOUT_MS) {
    if (pageIsLeaving) throw new Error("Write lock canceled while page is leaving");
    const raw = localStorage.getItem(leaseKey);
    let canAcquire = false;

    if (!raw) {
      canAcquire = true;
    } else {
      try {
        const lease = JSON.parse(raw) as SyncWriteLease;
        if (
          lease.formatVersion !== 1 ||
          typeof lease.ownerTabId !== "string" ||
          typeof lease.lockToken !== "string" ||
          Date.now() > Date.parse(lease.expiresAt)
        ) {
          canAcquire = true;
        }
      } catch {
        canAcquire = true;
      }
    }

    if (canAcquire) {
      const lockToken = generateUuid();
      const newLease: SyncWriteLease = {
        formatVersion: 1,
        ownerTabId: tabId,
        lockToken,
        acquiredAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + LEASE_DURATION_MS).toISOString(),
      };

      const serialized = JSON.stringify(newLease);
      localStorage.setItem(leaseKey, serialized);

      // Verify read-back
      const readBack = localStorage.getItem(leaseKey);
      if (readBack === serialized) {
        activeLockToken = lockToken;
        try {
          // Double check before execution
          const check = JSON.parse(localStorage.getItem(leaseKey) || "{}") as SyncWriteLease;
          if (check.ownerTabId === tabId && check.lockToken === lockToken) {
            if (pageIsLeaving) throw new Error("Write lock canceled while page is leaving");
            const result = await callback();
            releaseIfOwned();
            return result;
          }
        } catch (error) {
          releaseIfOwned();
          throw error;
        }
      }
    }

    // Wait a brief period and retry (sleep 50ms)
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  throw new Error("Timeout acquiring write lease lock");
  } finally {
    releaseIfOwned();
    if (canListenForUnload) {
      window.removeEventListener("pagehide", cancelForNavigation);
      window.removeEventListener("beforeunload", cancelForNavigation);
    }
  }
}
