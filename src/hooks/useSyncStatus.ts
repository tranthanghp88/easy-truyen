import { useContext } from "react";
import { SyncContext, type SyncContextValue } from "../context/SyncProvider";

export type UseSyncStatusResult = SyncContextValue;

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
      conflicts: [],
      conflictCount: 0,
      activeConflict: null,
      isConflictCenterOpen: false,
      resolvingAction: null,
      resolutionError: null,
      openConflictCenter: () => {},
      closeConflictCenter: () => {},
      keepCloud: async () => {},
      resolveUseDevice: async () => {},
    };
  }
  return context;
}
