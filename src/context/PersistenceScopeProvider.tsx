import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useAuth } from "../auth/useAuth";
import { migrateLegacyStorageToAnonymous } from "../services/accountStorageMigration";
import { initPersistence, getPersistenceMode, progressStorage, setPersistenceMode } from "../services/storage";
import { setStorageScope, type StorageScope } from "../services/storageScope";
import { applyTheme } from "../themes/registry";

type ScopeState =
  | { status: "loading" }
  | { status: "ready"; identity: string; warning?: string }
  | { status: "error"; message: string };

export function PersistenceScopeProvider({ children }: { children: ReactNode }) {
  const { status, user } = useAuth();
  const [scopeState, setScopeState] = useState<ScopeState>({ status: "loading" });

  const target = useMemo<StorageScope | null>(() => {
    if (status === "initializing") return null;
    if (status === "authenticated" && user) return { kind: "user", userId: user.id };
    return { kind: "anonymous" };
  }, [status, user]);

  const targetIdentity = target?.kind === "user" ? `user:${target.userId}` : target?.kind || "loading";

  useEffect(() => {
    if (!target) return;

    let active = true;
    try {
      const migration = migrateLegacyStorageToAnonymous();
      setStorageScope(target);
      setPersistenceMode("read-write");
      initPersistence();
      if (getPersistenceMode() === "recovery") throw new Error("Dữ liệu đang được khóa để phục hồi an toàn.");
      applyTheme(progressStorage.getThemeId());
      window.dispatchEvent(new Event("novel-storage-scope"));
      window.dispatchEvent(new Event("novel-progress"));
      window.dispatchEvent(new Event("novel-history"));
      window.dispatchEvent(new Event("novel-bookmarks-update"));
      window.dispatchEvent(new Event("novel-theme"));
      queueMicrotask(() => {
        if (active) setScopeState({
          status: "ready",
          identity: targetIdentity,
          warning: migration.status === "target-conflict"
            ? "Phát hiện đồng thời dữ liệu cũ và dữ liệu khách. Cả hai bản đang được giữ nguyên để bạn lựa chọn ở bước nhập dữ liệu sau."
            : undefined,
        });
      });
    } catch {
      queueMicrotask(() => {
        if (active) setScopeState({ status: "error", message: "Không thể chuẩn bị dữ liệu trên thiết bị. Dữ liệu cũ vẫn được giữ nguyên." });
      });
    }
    return () => { active = false; };
  }, [target, targetIdentity]);

  if (scopeState.status === "loading" || scopeState.status === "ready" && scopeState.identity !== targetIdentity) {
    return <main className="loading-page"><p>Đang tải dữ liệu tài khoản…</p></main>;
  }

  if (scopeState.status === "error") {
    return (
      <main className="loading-page">
        <h1>Không thể mở dữ liệu an toàn</h1>
        <p>{scopeState.message}</p>
        <button className="primary-button" onClick={() => window.location.reload()}>Tải lại trang</button>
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
