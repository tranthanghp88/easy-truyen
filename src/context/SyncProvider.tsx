import { createContext, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useAuth } from "../auth/useAuth";
import { SyncChannel } from "../services/syncChannel";
import { SyncEngine } from "../services/syncEngine";
import { SyncLeaseManager } from "../services/syncLease";
import { syncOutbox } from "../services/syncOutbox";
import { getStorageScope } from "../services/storageScope";
import { recoverInterruptedTransactions } from "../services/syncTransaction";
import type { SyncQueueSummary, SyncStatus, SyncTransport } from "../services/syncTypes";
import { resolvePendingUnresolved } from "../services/syncUnresolved";

import { currentTabId } from "../services/syncTab";
import { SupabaseSyncTransport } from "../services/supabaseSyncTransport";
import { isSupabaseConfigured } from "../lib/supabase";

const EMPTY_SUMMARY: SyncQueueSummary = {
  totalCount: 0, pendingCount: 0, syncingCount: 0, blockedCount: 0, invalidCount: 0, totalBytes: 0,
};

interface SyncContextValue { status: SyncStatus; summary: SyncQueueSummary; triggerOnline: () => void }
export const SyncContext = createContext<SyncContextValue | undefined>(undefined);

interface SyncProviderProps { children: ReactNode; testTransport?: SyncTransport }

export function SyncProvider({ children, testTransport }: SyncProviderProps) {
  const { status: authStatus, user } = useAuth();
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("disabled");
  const [summary, setSummary] = useState<SyncQueueSummary>(EMPTY_SUMMARY);
  const engineRef = useRef<SyncEngine | null>(null);

  useEffect(() => {
    const scope = getStorageScope();
    const userId = authStatus === "authenticated" && user?.id && scope.kind === "user" && scope.userId === user.id
      ? user.id : null;
    let active = true;
    let cleanup: (() => void) | undefined;

    queueMicrotask(() => {
      if (active && !userId) { setSyncStatus("disabled"); setSummary(EMPTY_SUMMARY); }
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
      const refresh = async () => {
        try {
          await resolvePendingUnresolved(userId, tabId);
          const next = await syncOutbox.getSummary(userId);
          if (active) setSummary(next);
        }
        catch { if (active) setSyncStatus("error"); }
      };
      const transport = testTransport ?? (import.meta.env.DEV && window.__E2E_MODE__ === true
        ? window.__E2E_SYNC_TRANSPORT__ : (isSupabaseConfigured ? new SupabaseSyncTransport() : undefined));
      const engine = new SyncEngine({ userId, tabId, outbox: syncOutbox, lease, transport,
        statusListener: (next) => { if (active) setSyncStatus(next); channel.publish("sync-status-changed"); } });
      engineRef.current = engine;

      const unsubscribe = channel.subscribe((message) => {
        if (message.type === "outbox-changed") engine.triggerOnline();
        void refresh();
      });
      const onOnline = () => engine.triggerOnline();
      const onLocalChange = (event: Event) => {
        const detail = (event as CustomEvent<{ userId?: string; mutationId?: string }>).detail;
        if (detail?.userId !== userId) return;
        channel.publish("outbox-changed", detail.mutationId);
        engine.triggerOnline();
        void refresh();
      };
      window.addEventListener("online", onOnline);
      window.addEventListener("sync-outbox-changed", onLocalChange);
      await refresh();
      await engine.start();

      cleanup = () => {
        window.removeEventListener("online", onOnline);
        window.removeEventListener("sync-outbox-changed", onLocalChange);
        unsubscribe(); channel.close(); engine.stop(); lease.release();
        if (engineRef.current === engine) engineRef.current = null;
      };
      if (!active) cleanup();
    };
    void setup().catch(() => { if (active) setSyncStatus("error"); });

    return () => { active = false; cleanup?.(); };
  }, [authStatus, user?.id, testTransport]);

  const triggerOnline = useCallback(() => engineRef.current?.triggerOnline(), []);
  return <SyncContext.Provider value={{ status: syncStatus, summary, triggerOnline }}>{children}</SyncContext.Provider>;
}
