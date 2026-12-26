import { createContext, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useAuth } from "../auth/useAuth";
import { SyncChannel } from "../services/syncChannel";
import { SyncEngine } from "../services/syncEngine";
import { SyncLeaseManager } from "../services/syncLease";
import { syncOutbox } from "../services/syncOutbox";
import { getStorageScope, getScopeIdentity } from "../services/storageScope";
import { recoverInterruptedTransactions } from "../services/syncTransaction";
import type { SyncDomain, SyncQueueSummary, SyncStatus, SyncTransport } from "../services/syncTypes";
import { resolvePendingUnresolved } from "../services/syncUnresolved";
import { listConflicts, type ConflictSnapshot } from "../services/syncConflictStore";
import { resolveKeepCloud, resolveUseDevice } from "../services/syncConflictResolver";

import { currentTabId, getAuthGeneration } from "../services/syncTab";
import { SupabaseSyncTransport } from "../services/supabaseSyncTransport";
import { isSupabaseConfigured } from "../lib/supabase";
import { SyncConflictCenter } from "../components/SyncConflictCenter";

const EMPTY_SUMMARY: SyncQueueSummary = {
  totalCount: 0,
  pendingCount: 0,
  syncingCount: 0,
  blockedCount: 0,
  invalidCount: 0,
  totalBytes: 0,
};

export interface SyncContextValue {
  status: SyncStatus;
  summary: SyncQueueSummary;
  triggerOnline: () => void;
  conflicts: ConflictSnapshot[];
  conflictCount: number;
  activeConflict: ConflictSnapshot | null;
  isConflictCenterOpen: boolean;
  resolvingAction: "keep-cloud" | "use-device" | null;
  resolutionError: string | null;
  openConflictCenter: () => void;
  closeConflictCenter: () => void;
  keepCloud: (conflict?: ConflictSnapshot) => Promise<void>;
  resolveUseDevice: (conflict?: ConflictSnapshot) => Promise<void>;
}

export const SyncContext = createContext<SyncContextValue | undefined>(undefined);

interface SyncProviderProps {
  children: ReactNode;
  testTransport?: SyncTransport;
}

export function SyncProvider({ children, testTransport }: SyncProviderProps) {
  const { status: authStatus, user } = useAuth();
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("disabled");
  const [summary, setSummary] = useState<SyncQueueSummary>(EMPTY_SUMMARY);
  const [conflicts, setConflicts] = useState<ConflictSnapshot[]>([]);
  const [isConflictCenterOpen, setIsConflictCenterOpen] = useState(false);
  const [resolvingAction, setResolvingAction] = useState<"keep-cloud" | "use-device" | null>(null);
  const [resolutionError, setResolutionError] = useState<string | null>(null);

  const engineRef = useRef<SyncEngine | null>(null);
  const currentUserIdRef = useRef<string | null>(null);

  const [scopeVersion, setScopeVersion] = useState(0);

  useEffect(() => {
    const onScopeChanged = () => setScopeVersion((v) => v + 1);
    window.addEventListener("novel-storage-scope", onScopeChanged);
    return () => {
      window.removeEventListener("novel-storage-scope", onScopeChanged);
    };
  }, []);

  const scope = getStorageScope();
  const scopeIdentity = getScopeIdentity(scope);

  useEffect(() => {
    void scopeVersion;
    const userId =
      authStatus === "authenticated" && user?.id && scope.kind === "user" && scope.userId === user.id
        ? user.id
        : null;

    currentUserIdRef.current = userId;
    let active = true;
    let cleanup: (() => void) | undefined;

    queueMicrotask(() => {
      if (active) {
        setResolvingAction(null);
        setResolutionError(null);
      }
      if (active && !userId) {
        setSyncStatus("disabled");
        setSummary(EMPTY_SUMMARY);
        setConflicts([]);
        setIsConflictCenterOpen(false);
      }
    });

    if (!userId) return () => { active = false; };

    const setup = async () => {
      const tabId = currentTabId;
      await syncOutbox.initialize(userId);
      await recoverInterruptedTransactions(userId, tabId);
      await syncOutbox.recoverInterrupted(userId, tabId);
      try {
        await resolvePendingUnresolved(userId, tabId);
      } catch (err) {
        console.error("Failed to resolve unresolved records during setup:", err);
      }
      if (!active) return;

      const lease = new SyncLeaseManager(userId, tabId, () => active && setSyncStatus("idle"));
      const channel = new SyncChannel(userId);

      const reloadConflicts = () => {
        if (!active) return;
        try {
          setConflicts(listConflicts(userId));
        } catch {
          setSyncStatus("disabled");
          setResolutionError("Dữ liệu xung đột bị hỏng. Đồng bộ đã dừng để bảo vệ dữ liệu.");
        }
      };

      const refresh = async () => {
        try {
          await resolvePendingUnresolved(userId, tabId);
          const next = await syncOutbox.getSummary(userId);
          if (active) setSummary(next);
          reloadConflicts();
        } catch {
          if (active) setSyncStatus("error");
        }
      };

      const transport =
        testTransport ??
        (import.meta.env.DEV && window.__E2E_MODE__ === true
          ? window.__E2E_SYNC_TRANSPORT__
          : isSupabaseConfigured
          ? new SupabaseSyncTransport()
          : undefined);

      const engine = new SyncEngine({
        userId,
        tabId,
        outbox: syncOutbox,
        lease,
        transport,
        statusListener: (next) => {
          if (active) setSyncStatus(next);
          channel.publish("sync-status-changed");
        },
      });
      engineRef.current = engine;

      const unsubscribe = channel.subscribe((message) => {
        if (message.type === "outbox-changed") engine.triggerOnline();
        if (message.type === "conflict-changed") {
          engine.refreshBlockedEntities();
          reloadConflicts();
        }
        void refresh();
      });

      const onOnline = () => engine.triggerOnline();
      const onVisibilityChange = () => {
        if (document.visibilityState === "visible") engine.triggerOnline();
      };
      const onLocalChange = (event: Event) => {
        const detail = (event as CustomEvent<{ userId?: string; mutationId?: string }>).detail;
        if (detail?.userId !== userId) return;
        channel.publish("outbox-changed", detail.mutationId);
        engine.triggerOnline();
        void refresh();
      };
      const onConflictChange = (event: Event) => {
        const detail = (event as CustomEvent<{ userId?: string }>).detail;
        if (detail?.userId !== userId) return;
        engine.refreshBlockedEntities();
        reloadConflicts();
      };

      window.addEventListener("online", onOnline);
      document.addEventListener("visibilitychange", onVisibilityChange);
      window.addEventListener("sync-outbox-changed", onLocalChange);
      window.addEventListener("sync-conflict-changed", onConflictChange);

      await refresh();
      await engine.start();

      cleanup = () => {
        window.removeEventListener("online", onOnline);
        document.removeEventListener("visibilitychange", onVisibilityChange);
        window.removeEventListener("sync-outbox-changed", onLocalChange);
        window.removeEventListener("sync-conflict-changed", onConflictChange);
        unsubscribe();
        channel.close();
        engine.stop();
        lease.release();
        if (engineRef.current === engine) engineRef.current = null;
      };
      if (!active) cleanup();
    };

    void setup().catch(() => {
      if (active) setSyncStatus("error");
    });

    return () => {
      active = false;
      cleanup?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authStatus, user?.id, testTransport, scopeIdentity]);

  const triggerOnline = useCallback(() => engineRef.current?.triggerOnline(), []);
  const openConflictCenter = useCallback(() => setIsConflictCenterOpen(true), []);
  const closeConflictCenter = useCallback(() => setIsConflictCenterOpen(false), []);

  const activeConflict = conflicts.length > 0 ? conflicts[0] : null;

  const keepCloud = useCallback(async (targetConflict?: ConflictSnapshot) => {
    const conflict = targetConflict || activeConflict;
    const userId = currentUserIdRef.current;
    if (!conflict || !userId) return;
    const authGeneration = getAuthGeneration();

    setResolvingAction("keep-cloud");
    setResolutionError(null);

    try {
      await resolveKeepCloud(
        userId,
        currentTabId,
        {
          domain: conflict.domain as SyncDomain,
          entityKey: conflict.entityKey,
          mutationId: conflict.mutationId,
          serverRevision: conflict.serverRevision,
        }
      );
      if (currentUserIdRef.current !== userId || getAuthGeneration() !== authGeneration) return;
      const nextConflicts = listConflicts(userId);
      setConflicts(nextConflicts);
      engineRef.current?.refreshBlockedEntities();
      const hasNewerConflict = nextConflicts.some(
        (item) => item.domain === conflict.domain && item.entityKey === conflict.entityKey
      );
      if (!hasNewerConflict) engineRef.current?.unblockEntity(conflict.domain, conflict.entityKey);
      engineRef.current?.triggerOnline();
    } catch (err: unknown) {
      if (currentUserIdRef.current !== userId || getAuthGeneration() !== authGeneration) return;
      const msg = err instanceof Error && err.message === "conflict-identity-mismatch"
        ? "Xung đột đã thay đổi. Vui lòng kiểm tra phiên bản mới nhất."
        : "Không thể áp dụng bản đám mây. Dữ liệu hiện tại vẫn được giữ nguyên.";
      setResolutionError(msg);
      try { setConflicts(listConflicts(userId)); } catch { setSyncStatus("disabled"); }
    } finally {
      if (currentUserIdRef.current === userId && getAuthGeneration() === authGeneration) {
        setResolvingAction(null);
      }
    }
  }, [activeConflict]);

  const handleUseDevice = useCallback(async (targetConflict?: ConflictSnapshot) => {
    const conflict = targetConflict || activeConflict;
    const userId = currentUserIdRef.current;
    if (!conflict || !userId) return;
    const authGeneration = getAuthGeneration();

    setResolvingAction("use-device");
    setResolutionError(null);

    try {
      await resolveUseDevice(
        userId,
        currentTabId,
        {
          domain: conflict.domain as SyncDomain,
          entityKey: conflict.entityKey,
          mutationId: conflict.mutationId,
          serverRevision: conflict.serverRevision,
        }
      );
      if (currentUserIdRef.current !== userId || getAuthGeneration() !== authGeneration) return;
      const nextConflicts = listConflicts(userId);
      setConflicts(nextConflicts);
      engineRef.current?.refreshBlockedEntities();
      const hasNewerConflict = nextConflicts.some(
        (item) => item.domain === conflict.domain && item.entityKey === conflict.entityKey
      );
      if (!hasNewerConflict) engineRef.current?.unblockEntity(conflict.domain, conflict.entityKey);
      engineRef.current?.triggerOnline();
    } catch (err: unknown) {
      if (currentUserIdRef.current !== userId || getAuthGeneration() !== authGeneration) return;
      const msg = err instanceof Error && err.message === "conflict-identity-mismatch"
        ? "Xung đột đã thay đổi. Vui lòng kiểm tra phiên bản mới nhất."
        : "Không thể dùng bản thiết bị. Dữ liệu hiện tại vẫn được giữ nguyên.";
      setResolutionError(msg);
      try { setConflicts(listConflicts(userId)); } catch { setSyncStatus("disabled"); }
    } finally {
      if (currentUserIdRef.current === userId && getAuthGeneration() === authGeneration) {
        setResolvingAction(null);
      }
    }
  }, [activeConflict]);

  const contextValue: SyncContextValue = {
    status: syncStatus,
    summary,
    triggerOnline,
    conflicts,
    conflictCount: conflicts.length,
    activeConflict,
    isConflictCenterOpen,
    resolvingAction,
    resolutionError,
    openConflictCenter,
    closeConflictCenter,
    keepCloud,
    resolveUseDevice: handleUseDevice,
  };

  return (
    <SyncContext.Provider value={contextValue}>
      {children}
      <SyncConflictCenter />
    </SyncContext.Provider>
  );
}
