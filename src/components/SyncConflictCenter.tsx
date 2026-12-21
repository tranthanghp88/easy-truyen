import React from "react";
import { useMatch } from "react-router-dom";
import { useSyncStatus } from "../hooks/useSyncStatus";
import "./SyncConflictCenter.css";

const DOMAIN_LABELS: Record<string, string> = {
  "reading-progress": "Tiến trình đọc sách",
  "speech-progress": "Tiến trình đọc nói TTS",
  "chapter-state": "Trạng thái chương",
  bookmark: "Dấu trang",
  "user-setting": "Cài đặt ứng dụng",
  "reading-history": "Lịch sử đọc",
};

export const SyncConflictCenter: React.FC = () => {
  const isReaderPage = Boolean(useMatch("/truyen/:bookSlug/:chapterSlug"));
  const {
    conflictCount,
    activeConflict,
    isConflictCenterOpen,
    resolvingAction,
    resolutionError,
    openConflictCenter,
    closeConflictCenter,
    keepCloud,
    resolveUseDevice,
  } = useSyncStatus();

  React.useEffect(() => {
    if (isReaderPage || !isConflictCenterOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && resolvingAction === null) {
        closeConflictCenter();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isReaderPage, isConflictCenterOpen, resolvingAction, closeConflictCenter]);

  if (isReaderPage || conflictCount === 0) return null;

  const domainName = activeConflict ? (DOMAIN_LABELS[activeConflict.domain] || activeConflict.domain) : "";

  return (
    <>
      {!isConflictCenterOpen && (
        <button
          type="button"
          className="sync-conflict-badge-btn"
          onClick={openConflictCenter}
          aria-label={`Xung đột đồng bộ: ${conflictCount}`}
        >
          <span>⚠️ {conflictCount} Xung đột đồng bộ</span>
        </button>
      )}

      {isConflictCenterOpen && activeConflict && (
        <div className="sync-conflict-modal-overlay" role="dialog" aria-modal="true">
          <div className="sync-conflict-modal">
            <div className="sync-conflict-header">
              <h3 className="sync-conflict-title">Xung đột dữ liệu đồng bộ</h3>
              <span className="sync-conflict-subtitle">
                (1 trên {conflictCount})
              </span>
            </div>

            <div className="sync-conflict-details">
              <div><strong>Phạm vi:</strong> {domainName}</div>
              <div><strong>Mục dữ liệu:</strong> {activeConflict.entityKey}</div>

              <div className="sync-conflict-details-grid">
                <div className="sync-conflict-val-box">
                  <div className="sync-conflict-val-title">Bản lưu Đám mây (Cloud)</div>
                  <pre className="sync-conflict-val-content">
                    {JSON.stringify(activeConflict.cloudValue, null, 2)}
                  </pre>
                </div>
                <div className="sync-conflict-val-box">
                  <div className="sync-conflict-val-title">Bản lưu Thiết bị (Device)</div>
                  <pre className="sync-conflict-val-content">
                    {JSON.stringify(activeConflict.localValue, null, 2)}
                  </pre>
                </div>
              </div>
            </div>

            {resolutionError && (
              <div className="sync-conflict-error">
                {resolutionError}
              </div>
            )}

            <div className="sync-conflict-actions">
              <button
                type="button"
                className="sync-btn sync-btn-ghost"
                onClick={closeConflictCenter}
                disabled={resolvingAction !== null}
              >
                Để sau
              </button>
              <button
                type="button"
                className="sync-btn sync-btn-secondary"
                onClick={() => void resolveUseDevice(activeConflict)}
                disabled={resolvingAction !== null}
              >
                {resolvingAction === "use-device" ? "Đang lưu..." : "Dùng bản thiết bị"}
              </button>
              <button
                type="button"
                className="sync-btn sync-btn-primary"
                onClick={() => void keepCloud(activeConflict)}
                disabled={resolvingAction !== null}
              >
                {resolvingAction === "keep-cloud" ? "Đang lưu..." : "Giữ bản đám mây"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
