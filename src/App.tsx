import { Navigate, Route, Routes } from "react-router-dom";
import { LibraryPage } from "./pages/LibraryPage";
import { BookDetailPage } from "./pages/BookDetailPage";
import { ReaderPage } from "./pages/ReaderPage";
import { ErrorBoundary } from "./components/ErrorBoundary";

function CrashTrigger(): React.JSX.Element {
  throw new Error("Triggered E2E Mock Crash");
}

export default function App() {
  return (
    <ErrorBoundary>
      <Routes>
        <Route path="/" element={<LibraryPage />} />
        <Route path="/library" element={<Navigate to="/" replace />} />
        <Route path="/truyen/:bookSlug" element={<BookDetailPage />} />
        <Route path="/truyen/:bookSlug/:chapterSlug" element={<ReaderPage />} />
        {import.meta.env.DEV && (
          <Route path="/test-crash" element={<CrashTrigger />} />
        )}
        <Route path="*" element={<main className="loading-page"><h1>Không tìm thấy trang</h1><a href="/">Về thư viện</a></main>} />
      </Routes>
    </ErrorBoundary>
  );
}
