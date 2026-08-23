import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export function sanitizeError(error: Error | null, isDev: boolean): { name: string; message: string; stack?: string } {
  if (!error) {
    return { name: "Error", message: "Unknown error" };
  }
  if (isDev) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack
    };
  }
  return {
    name: error.name,
    message: "An error occurred in production"
  };
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("Uncaught crash in ErrorBoundary:", error, errorInfo);
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleCopyDiagnostics = () => {
    const errorInfo = sanitizeError(this.state.error, import.meta.env.DEV);
    const diagnostics = {
      appVersion: import.meta.env.VITE_APP_VERSION || "0.5.0",
      buildTime: import.meta.env.VITE_BUILD_TIME || "unknown",
      commitHash: import.meta.env.VITE_COMMIT_HASH || "unknown",
      route: window.location.pathname,
      errorName: errorInfo.name,
      errorMessage: errorInfo.message
    };

    navigator.clipboard.writeText(JSON.stringify(diagnostics, null, 2))
      .then(() => alert("Đã sao chép thông tin chẩn đoán (Diagnostics) vào Clipboard!"))
      .catch(() => alert("Không thể tự động sao chép. Bạn có thể chụp màn hình thông tin dưới đây."));
  };

  public render() {
    if (this.state.hasError) {
      const isDev = import.meta.env.DEV;
      const appVersion = import.meta.env.VITE_APP_VERSION || "0.5.0";
      const buildTime = import.meta.env.VITE_BUILD_TIME || "unknown";
      const commitHash = import.meta.env.VITE_COMMIT_HASH || "unknown";
      const errorInfo = sanitizeError(this.state.error, isDev);

      return (
        <main className="loading-page" style={{ padding: "40px 20px", textAlign: "center", minHeight: "100vh", display: "flex", flexDirection: "column", justifyContent: "center", alignItems: "center" }}>
          <h1 style={{ fontFamily: "var(--serif)", fontSize: "28px", margin: "20px 0 10px", color: "var(--text-primary)" }}>
            Đã xảy ra lỗi khi tải trang
          </h1>
          <p style={{ color: "var(--text-secondary)", fontSize: "14px", marginBottom: "30px", maxWidth: "480px" }}>
            Vui lòng thử tải lại trang hoặc quay lại Thư viện truyện.
          </p>

          <div style={{ display: "flex", gap: "12px", justifyContent: "center", marginBottom: "40px" }}>
            <button
              onClick={this.handleReload}
              className="primary-button"
              style={{ cursor: "pointer", border: 0 }}
            >
              Tải lại trang
            </button>
            <a
              href="/"
              className="ghost-button"
              style={{ display: "inline-flex", alignItems: "center", textDecoration: "none", height: "46px", padding: "0 20px" }}
            >
              Về thư viện
            </a>
            <button
              onClick={this.handleCopyDiagnostics}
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

          <details style={{ marginTop: "20px", textAlign: "left", width: "100%", maxWidth: "600px" }}>
            <summary style={{ cursor: "pointer", fontSize: "12px", color: "var(--text-secondary)" }}>
              Chi tiết chẩn đoán (Diagnostics)
            </summary>
            <pre style={{
              marginTop: "10px",
              padding: "15px",
              background: "var(--surface-elevated, #242826)",
              border: "1px solid var(--border)",
              borderRadius: "4px",
              overflowX: "auto",
              fontSize: "11px",
              fontFamily: "monospace",
              color: "var(--text-primary)",
              textAlign: "left",
              whiteSpace: "pre-wrap"
            }}>
              Mã lỗi: {errorInfo.name}{"\n"}
              Thông điệp: {errorInfo.message}{"\n"}
              App Version: {appVersion}{"\n"}
              Build Time: {buildTime}{"\n"}
              Commit Hash: {commitHash}{"\n"}
              Đường dẫn: {window.location.pathname}
              {isDev && errorInfo.stack && (
                <>
                  {"\n\n"}
                  Stack Trace (Chỉ hiển thị ở chế độ DEV):{"\n"}
                  {errorInfo.stack}
                </>
              )}
            </pre>
          </details>
        </main>
      );
    }

    return this.props.children;
  }
}
