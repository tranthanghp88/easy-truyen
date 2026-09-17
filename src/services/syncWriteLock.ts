import { buildWriteLeaseKey } from "./storageScope";
import { generateUuid } from "./syncDevice";
import type { SyncWriteLease } from "./syncTypes";

const LOCK_TIMEOUT_MS = 5000;
const LEASE_DURATION_MS = 10000;

export async function acquireWriteLock<T>(
  userId: string,
  tabId: string,
  callback: () => Promise<T> | T
): Promise<T> {
  const lockName = `novel-reader-sync-write:${userId}`;

  // Try Web Locks API first
  if (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    navigator.locks &&
    typeof navigator.locks.request === "function"
  ) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), LOCK_TIMEOUT_MS);
    try {
      return await navigator.locks.request(lockName, { signal: controller.signal }, async () => {
        return await callback();
      });
    } finally {
      clearTimeout(timeoutId);
    }
  }

  // Fallback to localStorage Write Lease
  const leaseKey = buildWriteLeaseKey(userId);
  const startTime = Date.now();

  while (Date.now() - startTime < LOCK_TIMEOUT_MS) {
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
        try {
          // Double check before execution
          const check = JSON.parse(localStorage.getItem(leaseKey) || "{}") as SyncWriteLease;
          if (check.ownerTabId === tabId && check.lockToken === lockToken) {
            const result = await callback();
            
            // Safe release
            const releaseCheck = JSON.parse(localStorage.getItem(leaseKey) || "{}") as SyncWriteLease;
            if (releaseCheck.ownerTabId === tabId && releaseCheck.lockToken === lockToken) {
              localStorage.removeItem(leaseKey);
            }
            return result;
          }
        } catch (error) {
          // Safe release on failure
          try {
            const releaseCheck = JSON.parse(localStorage.getItem(leaseKey) || "{}") as SyncWriteLease;
            if (releaseCheck.ownerTabId === tabId && releaseCheck.lockToken === lockToken) {
              localStorage.removeItem(leaseKey);
            }
          } catch { /* ignored */ }
          throw error;
        }
      }
    }

    // Wait a brief period and retry (sleep 50ms)
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  throw new Error("Timeout acquiring write lease lock");
}
