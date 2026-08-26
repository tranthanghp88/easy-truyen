import { useContext } from "react";
import { SyncContext } from "../context/SyncProvider";
import type { SyncStatus, SyncQueueSummary } from "../services/syncTypes";

export interface UseSyncStatusResult {
  status: SyncStatus;
  summary: SyncQueueSummary;
  triggerOnline: () => void;
}

export function useSyncStatus(): UseSyncStatusResult {
  const context = useContext(SyncContext);
  if (!context) {
    // Fallback if accessed outside SyncProvider (e.g. disabled status)
    return {
      status: "disabled",
      summary: {
        totalCount: 0,
        pendingCount: 0,
        syncingCount: 0,
      blockedCount: 0,
      invalidCount: 0,
      totalBytes: 0,
      },
      triggerOnline: () => {},
    };
  }
  return context;
}
