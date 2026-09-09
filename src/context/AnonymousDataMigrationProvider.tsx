import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useAuth } from "../auth/useAuth";
import {
  getMigrationEligibility,
  executeAnonymousDataMigration,
  type AnonymousDatasetInspection,
  type MigrationManifest,
  type MigrationConsent,
} from "../services/anonymousDataMigration";
import { restoreDatasetBackup, listRestorableDatasetBackups, type DatasetBackupEnvelope } from "../services/anonymousDataBackup";
import { getAuthGeneration } from "../services/syncTab";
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

        const isClosedInSession =
          typeof sessionStorage !== "undefined" &&
          sessionStorage.getItem(`novel-reader:migration-dialog-closed:${user.id}`) === "true";

        if (
          el.eligible &&
          !isClosedInSession &&
          (!el.pendingManifest || (el.pendingManifest.status !== "completed" && el.pendingManifest.status !== "deferred"))
        ) {
          setDialogOpen(true);
        }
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
    return () => {
      active = false;
      window.removeEventListener("novel-open-migration", handleOpenMigration);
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
      const manifest = await executeAnonymousDataMigration(initialUserId, inspection.datasetId, consent);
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
        openDialog: () => setDialogOpen(true),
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
