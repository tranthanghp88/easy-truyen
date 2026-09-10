import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useAuth } from "../auth/useAuth";
import {
  getMigrationEligibility,
  executeAnonymousDataMigration,
  resumePendingMigration,
  type AnonymousDatasetInspection,
  type MigrationManifest,
  type MigrationConsent,
} from "../services/anonymousDataMigration";
import { restoreDatasetBackup, listRestorableDatasetBackups, type DatasetBackupEnvelope } from "../services/anonymousDataBackup";
import { getAuthGeneration, currentTabId } from "../services/syncTab";
import { SupabaseSyncTransport } from "../services/supabaseSyncTransport";
import { isSupabaseConfigured } from "../lib/supabase";

function getMigrationTransport() {
  if (import.meta.env.DEV && window.__E2E_MODE__ === true) return window.__E2E_SYNC_TRANSPORT__;
  return isSupabaseConfigured ? new SupabaseSyncTransport() : undefined;
}
import { setActiveLocalDatasetId } from "../services/storageScope";

interface AnonymousDataMigrationContextValue {
  eligible: boolean;
  inspection: AnonymousDatasetInspection | null;
  pendingManifest: MigrationManifest | null;
  deferredDatasetId: string | null;
  isMigrating: boolean;
  dialogOpen: boolean;
  error: string | null;
  restorableBackups: DatasetBackupEnvelope[];
  executeChoice: (consent: MigrationConsent) => Promise<void>;
  restoreBackup: (backupId: string) => Promise<boolean>;
  openDialog: () => void;
  closeDialog: () => void;
}

const AnonymousDataMigrationContext = createContext<AnonymousDataMigrationContextValue | null>(null);

export function AnonymousDataMigrationProvider({ children }: { children: ReactNode }) {
  const { user, status: authStatus } = useAuth();
  const [eligible, setEligible] = useState(false);
  const [inspection, setInspection] = useState<AnonymousDatasetInspection | null>(null);
  const [pendingManifest, setPendingManifest] = useState<MigrationManifest | null>(null);
  const [deferredDatasetId, setDeferredDatasetId] = useState<string | null>(null);
  const [isMigrating, setIsMigrating] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restorableBackups, setRestorableBackups] = useState<DatasetBackupEnvelope[]>([]);

  const userRef = useRef<string | null>(null);
  useEffect(() => {
    userRef.current = user?.id || null;
  }, [user?.id]);

  useEffect(() => {
    let active = true;
    let resumeRunning = false;
    let resumeQueued = false;
    const controller = new AbortController();
    if (authStatus === "authenticated" && user) {
      const el = getMigrationEligibility(user.id);
      const backups = listRestorableDatasetBackups(user.id);
      queueMicrotask(() => {
        if (!active) return;
        setEligible(el.eligible);
        setInspection(el.inspection);
        setPendingManifest(el.pendingManifest);
        setDeferredDatasetId(el.deferredDatasetId);
        setRestorableBackups(backups);

        setDialogOpen(false);
        void triggerAutoResume();
      });
    } else {
      queueMicrotask(() => {
        if (!active) return;
        setEligible(false);
        setInspection(null);
        setPendingManifest(null);
        setDeferredDatasetId(null);
        setDialogOpen(false);
        setRestorableBackups([]);
      });
    }

    const triggerAutoResume = async () => {
      if (!active || !user || authStatus !== "authenticated") return;
      if (resumeRunning) { resumeQueued = true; return; }
      resumeRunning = true;
      const initialUserId = user.id;
      const initialGen = getAuthGeneration();
      try {
        do {
          resumeQueued = false;
          const transport = getMigrationTransport();
          const eligibility = getMigrationEligibility(initialUserId);
          let resumed: MigrationManifest | null = null;
          if (eligibility.eligible && !eligibility.pendingManifest && transport) {
            resumed = await executeAnonymousDataMigration(
              initialUserId, eligibility.inspection.datasetId, "merge",
              { tabId: currentTabId, transport, signal: controller.signal },
            );
          } else {
            resumed = await resumePendingMigration(initialUserId, {
              tabId: currentTabId, transport, signal: controller.signal,
            });
          }
          if (!active || userRef.current !== initialUserId || getAuthGeneration() !== initialGen) return;
          if (resumed) {
            setPendingManifest(resumed);
            if (resumed.status === "completed") {
              setEligible(false);
              setDialogOpen(false);
            }
          }
        } while (active && resumeQueued);
      } catch (e) {
        if (active && userRef.current === initialUserId && getAuthGeneration() === initialGen) {
          setError(e instanceof Error ? e.message : "Không thể tiếp tục nhập dữ liệu.");
        }
      } finally {
        resumeRunning = false;
      }
    };

    const handleOutboxOrConflict = (event: Event) => {
      const eventUserId = (event as CustomEvent<{ userId?: string }>).detail?.userId;
      if (event.type !== "online" && eventUserId !== user?.id) return;
      void triggerAutoResume();
    };

    const handleOpenMigration = () => {
      if (user) {
        const el = getMigrationEligibility(user.id);
        setInspection(el.inspection);
        setEligible(el.eligible);
        setPendingManifest(el.pendingManifest);
        setDeferredDatasetId(el.deferredDatasetId);
        setError(null);
        setDialogOpen(true);
      }
    };
    window.addEventListener("novel-open-migration", handleOpenMigration);
    window.addEventListener("sync-outbox-changed", handleOutboxOrConflict);
    window.addEventListener("sync-conflict-changed", handleOutboxOrConflict);
    window.addEventListener("online", handleOutboxOrConflict);
    return () => {
      active = false;
      controller.abort();
      window.removeEventListener("novel-open-migration", handleOpenMigration);
      window.removeEventListener("sync-outbox-changed", handleOutboxOrConflict);
      window.removeEventListener("sync-conflict-changed", handleOutboxOrConflict);
      window.removeEventListener("online", handleOutboxOrConflict);
    };
  }, [user, authStatus]);

  const executeChoice = async (consent: MigrationConsent) => {
    if (!user || !inspection) return;
    const fresh = getMigrationEligibility(user.id);
    if (!fresh.inspection.hasData || fresh.inspection.datasetId === "ds-empty") {
      setInspection(fresh.inspection);
      setEligible(false);
      setError("Không có dữ liệu khách để chuyển đổi. Cài đặt mặc định không cần nhập vào tài khoản.");
      return;
    }
    if (fresh.inspection.datasetId !== inspection.datasetId) {
      setInspection(fresh.inspection);
      setEligible(fresh.eligible);
      setError("Dữ liệu trên thiết bị đã thay đổi. Vui lòng xem lại thông tin và chọn lại phương án.");
      return;
    }
    const initialUserId = user.id;
    const initialGeneration = getAuthGeneration();
    setIsMigrating(true);
    setError(null);
    try {
      const manifest = await executeAnonymousDataMigration(initialUserId, inspection.datasetId, consent, {
        tabId: currentTabId, transport: getMigrationTransport(),
      });
      if (userRef.current !== initialUserId || getAuthGeneration() !== initialGeneration) return;
      setPendingManifest(manifest);
      if (manifest.status !== "completed") {
        setError(manifest.status === "needs-attention" || manifest.status === "recovery"
          ? "Chưa thể xác minh kết quả nhập dữ liệu. Dữ liệu nguồn và bản sao lưu được giữ nguyên."
          : "Dữ liệu đang chờ đồng bộ; chưa hoàn tất chuyển đổi.");
        setDialogOpen(true);
        return;
      }
      setEligible(false);
      setDialogOpen(false);
      if (typeof sessionStorage !== "undefined") {
        try {
          sessionStorage.setItem(`novel-reader:migration-dialog-closed:${initialUserId}`, "true");
        } catch { /* ignore */ }
      }
      window.dispatchEvent(new Event("novel-storage-scope"));
      window.dispatchEvent(new CustomEvent("storage-scope-changed"));
      window.dispatchEvent(new CustomEvent("sync-outbox-changed", { detail: { userId: initialUserId } }));
    } catch (err: unknown) {
      if (userRef.current !== initialUserId || getAuthGeneration() !== initialGeneration) return;
      console.error("Migration execute error:", err);
      const msg = err instanceof Error ? err.message : "Lỗi khi xử lý chuyển đổi dữ liệu.";
      setError(msg);
    } finally {
      if (userRef.current === initialUserId && getAuthGeneration() === initialGeneration) {
        setIsMigrating(false);
      }
    }
  };

  const handleCloseDialog = () => {
    setDialogOpen(false);
    if (user && typeof sessionStorage !== "undefined") {
      try {
        sessionStorage.setItem(`novel-reader:migration-dialog-closed:${user.id}`, "true");
      } catch { /* ignore */ }
    }
  };

  const restoreBackup = async (backupId: string): Promise<boolean> => {
    if (!user) return false;
    const initialUserId = user.id;
    const initialGeneration = getAuthGeneration();
    setIsMigrating(true);
    setError(null);
    try {
      const { restoredDatasetId } = restoreDatasetBackup(initialUserId, backupId);
      if (userRef.current !== initialUserId || getAuthGeneration() !== initialGeneration) return false;
      setActiveLocalDatasetId(initialUserId, restoredDatasetId);
      setDeferredDatasetId(restoredDatasetId);
      setRestorableBackups(listRestorableDatasetBackups(initialUserId));
      window.dispatchEvent(new Event("novel-storage-scope"));
      return true;
    } catch (err: unknown) {
      if (userRef.current !== initialUserId || getAuthGeneration() !== initialGeneration) return false;
      const msg = err instanceof Error ? err.message : "Lỗi khi phục hồi bản sao lưu.";
      setError(msg);
      return false;
    } finally {
      if (userRef.current === initialUserId && getAuthGeneration() === initialGeneration) {
        setIsMigrating(false);
      }
    }
  };

  return (
    <AnonymousDataMigrationContext.Provider
      value={{
        eligible,
        inspection,
        pendingManifest,
        deferredDatasetId,
        isMigrating,
        dialogOpen,
        error,
        restorableBackups,
        executeChoice,
        restoreBackup,
        openDialog: () => {
          if (user) {
            const el = getMigrationEligibility(user.id);
            setInspection(el.inspection);
            setEligible(el.eligible);
            setPendingManifest(el.pendingManifest);
            setDeferredDatasetId(el.deferredDatasetId);
            setError(null);
          }
          setDialogOpen(true);
        },
        closeDialog: handleCloseDialog,
      }}
    >
      {children}
    </AnonymousDataMigrationContext.Provider>
  );
}

export function useAnonymousDataMigration() {
  const ctx = useContext(AnonymousDataMigrationContext);
  if (!ctx) {
    throw new Error("useAnonymousDataMigration must be used within AnonymousDataMigrationProvider");
  }
  return ctx;
}
