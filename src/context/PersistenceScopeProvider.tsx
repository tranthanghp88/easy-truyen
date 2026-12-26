import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAuth } from "../auth/useAuth";
import { migrateLegacyStorageToAnonymous } from "../services/accountStorageMigration";
import { initPersistence, getPersistenceMode, progressStorage, setPersistenceMode } from "../services/storage";
import { getActiveLocalDatasetId, setStorageScope, type StorageScope } from "../services/storageScope";
import { applyTheme } from "../themes/registry";
import { recoverDurableWrites } from "../services/anonymousDataReceipts";
import { acquireWriteLock } from "../services/syncWriteLock";
import { currentTabId } from "../services/syncTab";
import { isReaderDocumentContinuation, isReaderDocumentPath } from "../services/readerDocumentNavigation";
import { clearLocalRecoveryLocks, getSyncRecoveryInfo } from "../services/syncRecovery";

type ScopeState =
  | { status: "loading" }
  | { status: "ready"; identity: string; warning?: string }
  | { status: "error"; message: string; detail?: string };

import { recoverInterruptedRestoreJournals } from "../services/anonymousDataBackup";
import { getMigrationEligibility, recoverMigrationHandoffs } from "../services/anonymousDataMigration";

export function PersistenceScopeProvider({ children }: { children: ReactNode }) {
  const { status, user } = useAuth();
  const [scopeState, setScopeState] = useState<ScopeState>({ status: "loading" });
  const [scopeVersion, setScopeVersion] = useState(0);
  const [retryNonce, setRetryNonce] = useState(0);

  const lastAttemptedIdentityRef = useRef<string | null>(null);
  const lastErrorIdentityRef = useRef<string | null>(null);
  const scopeStatusRef = useRef(scopeState.status);
  useEffect(() => {
    scopeStatusRef.current = scopeState.status;
  }, [scopeState.status]);

  useEffect(() => {
    const handleScopeEvent = () => setScopeVersion((v) => v + 1);
    window.addEventListener("storage-scope-changed", handleScopeEvent);
    return () => {
      window.removeEventListener("storage-scope-changed", handleScopeEvent);
    };
  }, []);

  const target = useMemo<StorageScope | null>(() => {
    void scopeVersion;
    if (status === "initializing") return null;
    if (status === "authenticated" && user) {
      const activeLocalId = getActiveLocalDatasetId(user.id);
      if (activeLocalId) {
        return { kind: "local", userId: user.id, datasetId: activeLocalId };
      }
      const el = getMigrationEligibility(user.id);
      if (el.deferredDatasetId) {
        return { kind: "local", userId: user.id, datasetId: el.deferredDatasetId };
      }
      return { kind: "user", userId: user.id };
    }
    return { kind: "anonymous" };
  }, [status, user, scopeVersion]);

  const targetIdentity =
    target?.kind === "user"
      ? `user:${target.userId}`
      : target?.kind === "local"
      ? `local:${target.userId}:${target.datasetId}`
      : target?.kind || "loading";

  const isScopeLoading =
    scopeState.status === "loading" ||
    (scopeState.status === "ready" && scopeState.identity !== targetIdentity);

  useEffect(() => {
    if (!isScopeLoading) return;
    const startupTimeoutId = window.setTimeout(() => {
      lastErrorIdentityRef.current = targetIdentity;
      setScopeState({
        status: "error",
        message: "Safari không thể hoàn tất việc mở phiên đăng nhập. Dữ liệu trên thiết bị vẫn được giữ nguyên.",
        detail: `Timeout khởi động (8s) · Auth: ${status} · Scope: ${targetIdentity}`,
      });
    }, 8000);
    return () => window.clearTimeout(startupTimeoutId);
  }, [isScopeLoading, status, targetIdentity]);

  useEffect(() => {
    if (!target) return;
    if (lastAttemptedIdentityRef.current === targetIdentity && scopeStatusRef.current === "ready") {
      return;
    }
    if (lastErrorIdentityRef.current === targetIdentity) {
      return;
    }

    let active = true;
    const initializationTimeoutId = window.setTimeout(() => {
      if (!active) return;
      lastErrorIdentityRef.current = targetIdentity;
      setScopeState({
        status: "error",
        message: "Safari mất quá nhiều thời gian để mở dữ liệu tài khoản. Vui lòng thử lại; dữ liệu hiện có vẫn được giữ nguyên.",
        detail: `Timeout khởi tạo (12s) · Scope: ${targetIdentity}`,
      });
    }, 12000);
    const initialize = async () => {
    try {
      const currentPath = `${window.location.pathname}${window.location.search}`;
      if (isReaderDocumentContinuation(currentPath, targetIdentity)) {
        setStorageScope(target);
        setPersistenceMode("read-write");
        applyTheme(progressStorage.getThemeId());
        window.clearTimeout(initializationTimeoutId);
        queueMicrotask(() => {
          if (!active) return;
          lastAttemptedIdentityRef.current = targetIdentity;
          lastErrorIdentityRef.current = null;
          setScopeState({ status: "ready", identity: targetIdentity });
        });
        return;
      }
      await recoverMigrationHandoffs();
      if (!active) return;
      if (target.kind === "user" || target.kind === "local") {
        await acquireWriteLock(target.userId, currentTabId, () => {
          recoverDurableWrites(target.userId);
          recoverInterruptedRestoreJournals(target.userId);
        });
        if (!active) return;
        const recoveredLocalId = getActiveLocalDatasetId(target.userId);
        const expectedLocalId = target.kind === "local" ? target.datasetId : null;
        if (recoveredLocalId !== expectedLocalId) {
          setScopeVersion((version) => version + 1);
          return;
        }
      }
      const migration = migrateLegacyStorageToAnonymous();
      setStorageScope(target);
      if (getPersistenceMode() !== "recovery") {
        setPersistenceMode("read-write");
      }
      initPersistence();
      if (getPersistenceMode() === "recovery") throw new Error("Dữ liệu đang được khóa để phục hồi an toàn.");
      applyTheme(progressStorage.getThemeId());
      window.dispatchEvent(new Event("novel-progress"));
      window.dispatchEvent(new Event("novel-history"));
      window.dispatchEvent(new Event("novel-bookmarks-update"));
      window.dispatchEvent(new Event("novel-theme"));
      window.clearTimeout(initializationTimeoutId);
      queueMicrotask(() => {
        if (!active) return;
        lastAttemptedIdentityRef.current = targetIdentity;
        lastErrorIdentityRef.current = null;
        setScopeState({
          status: "ready",
          identity: targetIdentity,
          warning:
            migration.status === "target-conflict"
              ? "Phát hiện đồng thời dữ liệu cũ và dữ liệu khách. Cả hai bản đang được giữ nguyên để bạn lựa chọn ở bước nhập dữ liệu sau."
              : undefined,
        });
      });
    } catch (error) {
      console.error("Persistence scope initialization failed:", error);
      window.clearTimeout(initializationTimeoutId);
      const recoveryInfo = getSyncRecoveryInfo();
      const rawErrorMessage = error instanceof Error ? error.message : String(error);
      const detailParts = [
        `Lỗi: ${rawErrorMessage}`,
        recoveryInfo ? `Khóa phục hồi: ${recoveryInfo.reason}${recoveryInfo.detectedAt ? ` (${recoveryInfo.detectedAt})` : ""}` : null,
        `Scope: ${targetIdentity}`,
      ].filter(Boolean);
      const diagnosticDetail = detailParts.join(" · ");
      queueMicrotask(() => {
        if (active) {
          if (isReaderDocumentPath(window.location.pathname)) {
            setStorageScope(target);
            setPersistenceMode("recovery");
            applyTheme("light");
            lastAttemptedIdentityRef.current = targetIdentity;
            lastErrorIdentityRef.current = null;
            setScopeState({ status: "ready", identity: targetIdentity });
            return;
          }
          lastErrorIdentityRef.current = targetIdentity;
          setScopeState({
            status: "error",
            message: "Không thể chuẩn bị dữ liệu trên thiết bị. Dữ liệu cũ vẫn được giữ nguyên.",
            detail: diagnosticDetail,
          });
        }
      });
    }
    };
    void initialize();
    return () => {
      active = false;
      window.clearTimeout(initializationTimeoutId);
    };
  }, [target, targetIdentity, retryNonce]);

  if (isScopeLoading) {
    return <main className="loading-page"><p>Đang tải dữ liệu tài khoản…</p></main>;
  }

  if (scopeState.status === "error") {
    const enterSafeReadOnlyMode = () => {
      if (target) setStorageScope(target);
      setPersistenceMode("recovery");
      applyTheme("light");
      lastAttemptedIdentityRef.current = targetIdentity;
      lastErrorIdentityRef.current = null;
      setScopeState({
        status: "ready",
        identity: targetIdentity,
        warning: "Đang mở ở chế độ đọc tạm (không lưu tiến độ mới trên thiết bị) để bảo toàn dữ liệu cũ.",
      });
    };

    const resetRecoveryAndReload = () => {
      try {
        clearLocalRecoveryLocks();
      } catch (err) {
        console.error("Failed to clear local recovery locks:", err);
      }
      window.location.reload();
    };

    return (
      <main className="loading-page" style={{ padding: "32px 20px", textAlign: "center" }}>
        <div style={{ maxWidth: "460px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "14px", alignItems: "center" }}>
          <h1>Không thể mở dữ liệu an toàn</h1>
          <p>{scopeState.message}</p>
          {scopeState.detail && (
            <p style={{ fontSize: "12px", fontFamily: "monospace", color: "var(--text-secondary)", wordBreak: "break-word", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: "6px", padding: "10px 12px", width: "100%", textAlign: "left" }}>
              {scopeState.detail}
            </p>
          )}
          <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", justifyContent: "center", marginTop: "6px" }}>
            <button
              className="primary-button"
              type="button"
              onClick={() => {
                lastErrorIdentityRef.current = null;
                setRetryNonce((n) => n + 1);
              }}
            >
              Thử lại
            </button>
            <button
              className="ghost-button"
              type="button"
              onClick={resetRecoveryAndReload}
            >
              Gỡ khóa đồng bộ & tải lại
            </button>
            <button
              className="ghost-button"
              type="button"
              onClick={enterSafeReadOnlyMode}
            >
              Vào đọc tạm
            </button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <>
      {scopeState.warning && (
        <div role="status" style={{ padding: "10px 16px", textAlign: "center", background: "#fff4d6", color: "#6b4b00", fontSize: 13 }}>
          {scopeState.warning}
        </div>
      )}
      {children}
    </>
  );
}
