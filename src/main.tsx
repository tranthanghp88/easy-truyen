import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import { novelRepository } from "./data/repository";
import "./styles/globals.css";
import "./styles/production.css";

import { sanitizeError } from "./components/ErrorBoundary";

// Chapter data is public. Start fetching it while account storage is opening.
const readerRoute = /^\/truyen\/([a-z0-9-]+)\/chuong-(\d+)\/?$/.exec(window.location.pathname);
if (readerRoute) {
  const chapterNumber = Number(readerRoute[2]);
  if (Number.isSafeInteger(chapterNumber) && chapterNumber > 0) {
    void novelRepository.getChapter(readerRoute[1], chapterNumber).catch(() => {
      // The reader's normal load retries failed requests and displays errors.
    });
  }
}

if (import.meta.env.DEV) {
  void import("./testing/e2eSyncBridge").then(({ installE2eSyncBridge }) => installE2eSyncBridge());
}

function renderRecoveryScreen(error: unknown) {
  const container = document.getElementById("root");
  if (!container) return;

  const isDev = import.meta.env.DEV;
  const errorObj = error instanceof Error ? error : new Error(String(error));
  const sanitized = sanitizeError(errorObj, isDev);
  const errorMsg = sanitized.message;

  const appVersion = import.meta.env.VITE_APP_VERSION || "0.5.0";
  const buildTime = import.meta.env.VITE_BUILD_TIME || "unknown";
  const commitHash = import.meta.env.VITE_COMMIT_HASH || "unknown";

  const journalRaw = localStorage.getItem("novel-reader:migration-journal:v1");
  let backupKeyInfo = "Không tìm thấy";
  try {
    if (journalRaw) {
      const journal = JSON.parse(journalRaw);
      if (journal.backupKey) {
        backupKeyInfo = `${journal.backupKey} (Đang được bảo toàn tại localStorage)`;
      }
    }
  } catch {
    // Ignored
  }

  const handleCopy = () => {
    const diag = {
      status: "critical-bootstrap-failure",
      appVersion,
      buildTime,
      commitHash,
      errorName: sanitized.name,
      errorMessage: sanitized.message,
      backupKey: backupKeyInfo,
      journal: isDev ? journalRaw : "journal masked in production"
    };
    navigator.clipboard.writeText(JSON.stringify(diag, null, 2))
      .then(() => alert("Đã sao chép thông tin chẩn đoán!"));
  };

  createRoot(container).render(
    <StrictMode>
      <main className="loading-page" style={{ padding: "40px 20px", textAlign: "center", minHeight: "100vh", display: "flex", flexDirection: "column", justifyContent: "center", alignItems: "center" }}>
        <h1 style={{ fontFamily: "var(--serif)", fontSize: "28px", margin: "20px 0 10px", color: "#dc2626" }}>
          Hệ thống không thể khởi động an toàn
        </h1>
        <p style={{ color: "var(--text-secondary)", fontSize: "14px", marginBottom: "30px", maxWidth: "480px" }}>
          Một sự cố xảy ra trong quá trình cập nhật cơ sở dữ liệu. Dữ liệu gốc của bạn đã được khôi phục hoặc bảo toàn tại tệp sao lưu.
        </p>

        <div style={{ display: "flex", gap: "12px", justifyContent: "center", marginBottom: "40px" }}>
          <button
            onClick={() => window.location.reload()}
            className="primary-button"
            style={{ cursor: "pointer", border: 0 }}
          >
            Tải lại trang
          </button>
          <button
            onClick={handleCopy}
            style={{
              height: "46px",
              padding: "0 20px",
              background: "transparent",
              border: "1px solid var(--border)",
              color: "var(--text-primary)",
              cursor: "pointer",
              borderRadius: "3px",
              fontSize: "13px"
            }}
          >
            Sao chép chẩn đoán
          </button>
        </div>

        <div style={{ textAlign: "left", width: "100%", maxWidth: "600px", padding: "20px", background: "var(--surface-elevated, #242826)", border: "1px solid var(--border)", borderRadius: "4px" }}>
          <h3 style={{ fontSize: "14px", margin: "0 0 10px", color: "var(--text-primary)" }}>Chi tiết lỗi khởi động</h3>
          <p style={{ fontFamily: "monospace", fontSize: "12px", color: "var(--text-primary)", margin: "0 0 15px", whiteSpace: "pre-wrap" }}>
            {errorMsg}
          </p>
          <hr style={{ border: 0, borderTop: "1px solid var(--border)", margin: "15px 0" }} />
          <p style={{ fontSize: "11px", color: "var(--text-secondary)", margin: 0 }}>
            <strong>File sao lưu dữ liệu (Backup):</strong> {backupKeyInfo}
          </p>
        </div>
      </main>
    </StrictMode>
  );
}

try {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </StrictMode>
  );
} catch (error: unknown) {
  console.error("Bootstrap failure:", error);
  renderRecoveryScreen(error);
}
