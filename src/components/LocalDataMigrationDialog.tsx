import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { useAnonymousDataMigration } from "../context/AnonymousDataMigrationProvider";
import "./LocalDataMigration.css";

const AUTH_PATHS = [
  "/auth/callback",
  "/dat-lai-mat-khau",
  "/dang-nhap",
  "/dang-ky",
  "/quen-mat-khau",
];

export function LocalDataMigrationDialog() {
  const location = useLocation();
  const {
    dialogOpen,
    inspection,
    isMigrating,
    error,
    executeChoice,
    closeDialog,
  } = useAnonymousDataMigration();

  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && dialogOpen && !isMigrating) {
        closeDialog();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [dialogOpen, isMigrating, closeDialog]);

  if (!dialogOpen || !inspection) return null;
  if (AUTH_PATHS.includes(location.pathname)) return null;

  const { recordCounts, dispositions } = inspection;
  const hasSource = inspection.hasData && inspection.datasetId !== "ds-empty";

  const compatibleCount = dispositions.filter((d) => d.status === "compatible").length;
  const localOnlyCount = dispositions.filter((d) => d.status === "local-only").length;
  const corruptCount = dispositions.filter((d) => d.status === "corrupt").length;

  return (
    /* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions */
    <div
      className="migration-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="migration-dialog-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isMigrating) closeDialog();
      }}
    >
      <div className="migration-dialog" ref={dialogRef}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h2 id="migration-dialog-title">Nhập dữ liệu trên thiết bị vào tài khoản</h2>
          <button
            type="button"
            className="btn-migration-close"
            onClick={closeDialog}
            title="Đóng dialog"
            style={{ background: "none", border: "none", fontSize: "1.2rem", cursor: "pointer" }}
          >
            ✕
          </button>
        </div>
        <p className="migration-intro">
          {hasSource
            ? "Phát hiện dữ liệu đọc sách trên thiết bị này chưa gắn với tài khoản của bạn. Bạn có thể chọn phương án xử lý bên dưới."
            : "Không có dữ liệu khách để nhập vào tài khoản. Cài đặt mặc định trên thiết bị không cần chuyển đổi."}
        </p>

        {error && <div className="migration-error" role="alert">{error}</div>}

        <div className="migration-summary">
          <h3>Tổng quan dữ liệu ({inspection.datasetId})</h3>
          <ul>
            <li><strong>Tiến trình đọc:</strong> {recordCounts.readingProgress} truyện</li>
            <li><strong>Dấu trang:</strong> {recordCounts.bookmarks} mục</li>
            <li><strong>Lịch sử đọc:</strong> {recordCounts.history} mục</li>
            <li><strong>Cài đặt đọc:</strong> {recordCounts.settings} mục</li>
            <li><strong>Tương thích đồng bộ:</strong> {compatibleCount} mục</li>
            {localOnlyCount > 0 && (
              <li className="badge-local-only">
                <strong>Chỉ giữ trên thiết bị:</strong> {localOnlyCount} mục (Cài đặt giọng đọc TTS / Bookmark cũ)
              </li>
            )}
            {corruptCount > 0 && (
              <li className="badge-corrupt">
                <strong>Dữ liệu không hợp lệ:</strong> {corruptCount} mục (được lưu an toàn trong bản sao lưu)
              </li>
            )}
          </ul>
        </div>

        <div className="migration-actions">
          <button
            type="button"
            className="btn-migration btn-merge"
            disabled={isMigrating || !hasSource}
            onClick={() => executeChoice("merge")}
          >
            {isMigrating ? "Đang xử lý…" : "Đồng bộ vào tài khoản (Merge)"}
          </button>
          <button
            type="button"
            className="btn-migration btn-cloud"
            disabled={isMigrating || !hasSource}
            onClick={() => executeChoice("use-cloud")}
          >
            Dùng dữ liệu Đám mây (Use Cloud)
          </button>
          <button
            type="button"
            className="btn-migration btn-keep-local"
            disabled={isMigrating || !hasSource}
            onClick={() => executeChoice("keep-local")}
          >
            Tạm dùng trên thiết bị (Keep Local)
          </button>
          <button
            type="button"
            className="btn-migration btn-later"
            disabled={isMigrating}
            onClick={closeDialog}
          >
            Bỏ qua
          </button>
        </div>

        <div className="migration-footer-note">
          <small>
            Tất cả dữ liệu nguồn đều được tự động sao lưu an toàn trước khi thực hiện.
          </small>
        </div>
      </div>
    </div>
  );
}
