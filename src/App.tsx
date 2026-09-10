import { Navigate, Route, Routes } from "react-router-dom";
import { LibraryPage } from "./pages/LibraryPage";
import { BookDetailPage } from "./pages/BookDetailPage";
import { ReaderPage } from "./pages/ReaderPage";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { SpeechReaderProvider } from "./components/SpeechReaderProvider";
import { AuthProvider } from "./auth/AuthProvider";
import { SignInPage } from "./pages/SignInPage";
import { SignUpPage } from "./pages/SignUpPage";
import { ForgotPasswordPage } from "./pages/ForgotPasswordPage";
import { AuthCallbackPage } from "./pages/AuthCallbackPage";
import { ResetPasswordPage } from "./pages/ResetPasswordPage";
import { PersistenceScopeProvider } from "./context/PersistenceScopeProvider";
import { SyncProvider } from "./context/SyncProvider";
import { PublishStoryPage } from "./pages/PublishStoryPage";
import { AccountPage } from "./pages/AccountPage";

import { AnonymousDataMigrationProvider } from "./context/AnonymousDataMigrationProvider";
import { LocalDataMigrationDialog } from "./components/LocalDataMigrationDialog";

function CrashTrigger(): React.JSX.Element {
  throw new Error("Triggered E2E Mock Crash");
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <AnonymousDataMigrationProvider>
          <PersistenceScopeProvider>
            <SyncProvider>
              <SpeechReaderProvider>
                {import.meta.env.DEV && import.meta.env.VITE_DATA_MIGRATION_TOOLS === "true" && <LocalDataMigrationDialog />}
                <Routes>
            <Route path="/" element={<LibraryPage />} />
            <Route path="/library" element={<Navigate to="/" replace />} />
            <Route path="/truyen/:bookSlug" element={<BookDetailPage />} />
            <Route path="/truyen/:bookSlug/:chapterSlug" element={<ReaderPage />} />
            <Route path="/dang-nhap" element={<SignInPage />} />
            <Route path="/dang-ky" element={<SignUpPage />} />
            <Route path="/quen-mat-khau" element={<ForgotPasswordPage />} />
            <Route path="/dat-lai-mat-khau" element={<ResetPasswordPage />} />
            <Route path="/auth/callback" element={<AuthCallbackPage />} />
            <Route path="/tai-khoan" element={<AccountPage />} />
            <Route
              path="/dang-truyen"
              element={
                import.meta.env.VITE_PUBLISHER_ENABLED !== "false" ? (
                  <PublishStoryPage />
                ) : (
                  <main className="loading-page">
                    <h1>Trình xuất bản không khả dụng</h1>
                    <a href="/">Về thư viện</a>
                  </main>
                )
              }
            />
            {import.meta.env.DEV && (
              <Route path="/test-crash" element={<CrashTrigger />} />
            )}
            <Route path="*" element={<main className="loading-page"><h1>Không tìm thấy trang</h1><a href="/">Về thư viện</a></main>} />
          </Routes>
              </SpeechReaderProvider>
            </SyncProvider>
          </PersistenceScopeProvider>
        </AnonymousDataMigrationProvider>
      </AuthProvider>
    </ErrorBoundary>
  );
}
