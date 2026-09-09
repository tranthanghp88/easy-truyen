import { useState } from "react";
import { useAnonymousDataMigration } from "../context/AnonymousDataMigrationProvider";
import "./LocalDataMigration.css";

export function AnonymousBackupRestore() {
  const { restorableBackups, restoreBackup, isMigrating, error } = useAnonymousDataMigration();
  const [restoredId, setRestoredId] = useState<string | null>(null);

  if (restorableBackups.length === 0) {
    return (
      <div className="backup-restore-panel">
        <p>Không có bản sao lưu dữ liệu cục bộ nào khả dụng.</p>
      </div>
    );
  }

  const handleRestore = async (backupId: string) => {
    setRestoredId(null);
    const ok = await restoreBackup(backupId);
    if (ok) {
      setRestoredId(backupId);
    }
  };

  return (
    <div className="backup-restore-panel">
      <h3>Bản sao lưu dữ liệu thiết bị ({restorableBackups.length})</h3>
      {error && <div className="migration-error" role="alert">{error}</div>}
      {restoredId && <div className="migration-success" role="status">Đã phục hồi bản sao lưu thành công thành local dataset riêng.</div>}

      <ul className="backup-list">
        {restorableBackups.map((b) => (
          <li key={b.backupId} className="backup-item">
            <div className="backup-info">
              <strong>Mã sao lưu:</strong> {b.backupId} ({b.datasetId})
              <br />
              <small>Ngày tạo: {new Date(b.createdAt).toLocaleString("vi-VN")}</small>
            </div>
            <button
              type="button"
              className="btn-migration btn-restore"
              disabled={isMigrating}
              onClick={() => handleRestore(b.backupId)}
            >
              {isMigrating ? "Đang phục hồi…" : "Phục hồi bản này"}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
