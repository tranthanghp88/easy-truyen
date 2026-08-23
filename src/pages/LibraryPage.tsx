import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Header } from "../components/Header";
import { BookCover } from "../components/BookCover";
import { useBooks } from "../hooks/useNovelData";
import { progressStorage, getPersistenceMode } from "../services/storage";
import type { Book, ReadingProgressV2, HistoryEntry } from "../types/models";

type Filter = "all" | "reading" | "completed" | "audio";
type Sort = "recent-read" | "updated" | "az";

export function LibraryPage() {
  const { data: books, isLoading, error } = useBooks();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("recent-read");
  const [progress, setProgress] = useState<Record<string, ReadingProgressV2>>({});
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const location = useLocation();
  const navigate = useNavigate();
  const [successToast, setSuccessToast] = useState<string | null>(() =>
    (location.state as { authSuccessMessage?: string } | null)?.authSuccessMessage ?? null
  );

  useEffect(() => {
    if (successToast) {
      navigate(location.pathname + location.search, { replace: true, state: null });
      const timer = setTimeout(() => {
        setSuccessToast(null);
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [location.pathname, location.search, navigate, successToast]);

  useEffect(() => {
    // Sync progress & history
    const sync = () => {
      setProgress(progressStorage.getAllReading());
      setHistory(progressStorage.getHistory());
    };
    sync();
    window.addEventListener("novel-progress", sync);
    window.addEventListener("novel-history", sync);
    return () => {
      window.removeEventListener("novel-progress", sync);
      window.removeEventListener("novel-history", sync);
    };
  }, []);

  const allProgress = useMemo(() => {
    // Initial mock progress to populate home page beautifully
    const demoProgress: Record<string, ReadingProgressV2> = {
      rain: {
        bookId: "rain",
        chapterNumber: 5,
        progressPercent: 56,
        updatedAt: "2026-08-17T16:18:00Z"
      },
      stars: {
        bookId: "stars",
        chapterNumber: 3,
        progressPercent: 5,
        updatedAt: "2026-08-16T11:00:00Z"
      }
    };
    return { ...demoProgress, ...progress };
  }, [progress]);

  // Find the most recently read book from history
  const primary = useMemo(() => {
    if (books.length === 0) return undefined;
    if (history.length > 0) {
      const lastRead = history[0];
      const match = books.find(b => b.id === lastRead.bookId);
      if (match) return match;
    }
    return books[0];
  }, [books, history]);

  const visible = useMemo(() => {
    return books
      .filter(book =>
        `${book.title} ${book.author}`.toLowerCase().includes(query.toLowerCase())
      )
      .filter(book => {
        if (filter === "all") return true;
        if (filter === "completed") return book.status === "completed";
        if (filter === "audio") return book.hasAudio;
        if (filter === "reading") return Boolean(allProgress[book.id]);
        return true;
      })
      .sort((a, b) => {
        if (sort === "az") {
          return a.title.localeCompare(b.title, "vi");
        }
        if (sort === "updated") {
          return b.updatedAt.localeCompare(a.updatedAt);
        }
        // Sort by history visitedAt descending
        const aHist = history.find(h => h.bookId === a.id);
        const bHist = history.find(h => h.bookId === b.id);
        if (aHist && bHist) {
          return Date.parse(bHist.visitedAt) - Date.parse(aHist.visitedAt);
        }
        if (aHist) return -1;
        if (bHist) return 1;

        // Fallback to progress updatedAt
        const aTime = allProgress[a.id]?.updatedAt || "";
        const bTime = allProgress[b.id]?.updatedAt || "";
        return bTime.localeCompare(aTime);
      });
  }, [books, query, filter, sort, allProgress, history]);

  if (isLoading) return <main className="loading-page">Đang tải thư viện…</main>;
  if (error) {
    return (
      <main className="loading-page">
        <h1>Có lỗi xảy ra</h1>
        <p>{error.message}</p>
        <a href="/">Thử lại</a>
      </main>
    );
  }

  const isReadOnly = getPersistenceMode() === "read-only-future-schema";

  return (
    <main className="app-shell v2-home">
      <Header />
      {successToast && (
        <div
          className="auth-success-toast"
          style={{
            background: "var(--success, #059669)",
            color: "#ffffff",
            padding: "12px 24px",
            borderRadius: "6px",
            marginBottom: "20px",
            fontSize: "14px",
            textAlign: "center",
            fontWeight: "bold",
          }}
        >
          {successToast}
        </div>
      )}
      {isReadOnly && (
        <div style={{
          background: "#b91c1c",
          color: "#ffffff",
          padding: "12px 24px",
          borderRadius: "4px",
          marginBottom: "20px",
          fontSize: "13px",
          textAlign: "center",
          fontWeight: "bold",
          fontFamily: "var(--sans)"
        }} className="future-schema-banner">
          ⚠️ Chế độ đọc tiếp tục an toàn (Read-Only): Phát hiện dữ liệu từ phiên bản mới hơn. Mọi tiến trình đọc và cài đặt mới sẽ không được lưu để bảo toàn dữ liệu.
        </div>
      )}
      <section className="home-hero v2-hero">
        <div>
          <p className="eyebrow">THƯ VIỆN CỦA BẠN</p>
          <h1>
            Những câu chuyện
            <br />
            đang chờ bạn trở lại.
          </h1>
        </div>
        <label className="search">
          <span>⌕</span>
          <input
            aria-label="Tìm kiếm"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={`Tìm trong ${books.length} truyện...`}
          />
          <kbd>⌘ K</kbd>
        </label>
      </section>

      {primary && (
        <ContinueSection book={primary} progress={allProgress[primary.id]} />
      )}

      <section className="library-section v2-library">
        <div className="section-heading">
          <div>
            <span className="section-kicker">THƯ VIỆN</span>
            <h2>{filter === "all" ? "Tất cả truyện" : "Kết quả lọc"}</h2>
          </div>
          <div className="library-tools">
            <span>{visible.length} truyện</span>
            <label className="sort-select">
              Sắp xếp{" "}
              <select
                aria-label="Sắp xếp thư viện"
                value={sort}
                onChange={e => setSort(e.target.value as Sort)}
              >
                <option value="recent-read">Đọc gần đây</option>
                <option value="updated">Cập nhật gần đây</option>
                <option value="az">Tên A–Z</option>
              </select>
            </label>
          </div>
        </div>

        <div className="library-filter">
          {([
            ["all", "Tất cả"],
            ["reading", "Đang đọc"],
            ["completed", "Hoàn thành"],
            ["audio", "Có audio"]
          ] as const).map(([value, label]) => (
            <button
              className={filter === value ? "active" : ""}
              onClick={() => setFilter(value)}
              key={value}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="dense-book-grid">
          {visible.map(book => (
            <Link to={`/truyen/${book.slug}`} className="dense-book-card" key={book.id}>
              <BookCover book={book} />
              <h3>{book.title}</h3>
              <p>{book.author}</p>
              <small>
                {book.status === "completed"
                  ? "Hoàn thành"
                  : `${book.totalChapters.toLocaleString("vi-VN")} chương`}
              </small>
            </Link>
          ))}
        </div>
      </section>

      <section id="updated" className="updates-strip">
        <div>
          <span className="section-kicker">MỚI CẬP NHẬT</span>
          <h2>Có chương mới hôm nay</h2>
        </div>
        <div className="update-items">
          {books.slice(0, 3).map(book => (
            <span key={book.id}>
              <b>{book.title}</b> · vừa cập nhật
            </span>
          ))}
        </div>
      </section>
    </main>
  );
}

function ContinueSection({ book, progress }: { book: Book; progress?: ReadingProgressV2 }) {
  const reading = progress ?? {
    bookId: book.id,
    chapterNumber: 1,
    progressPercent: 0,
    updatedAt: ""
  };
  const audio = progressStorage.getAudio(book.id) ?? {
    chapterNumber: 1,
    currentTime: 0,
    duration: 1122
  };
  const speech = progressStorage.getSpeech(book.id);
  return (
    <section className="continue-section">
      <div className="section-heading">
        <div>
          <span className="section-kicker">ĐANG ĐỌC</span>
          <h2>Tiếp tục hành trình</h2>
        </div>
      </div>
      <article className="continue-item featured">
        <BookCover book={book} className="continue-mini-cover" />
        <div className="continue-main">
          <h2>{book.title}</h2>
          <p className="book-author">
            {book.author} · {book.totalChapters.toLocaleString("vi-VN")} chương
            </p>
          <div className="dual-state">
            <div>
              <span>ĐỌC ĐẾN</span>
              <strong>Chương {reading.chapterNumber}</strong>
              <small>{Math.round(reading.progressPercent)}% chương</small>
            </div>
            <div>
              <span>NGHE ĐẾN</span>
              <strong>Chương {speech?.chapterNumber ?? audio.chapterNumber}</strong>
              <small>{speech ? `Giọng thiết bị · đoạn ${speech.paragraphIndex + 1}/${speech.paragraphCount}` : `${Math.floor(audio.currentTime / 60)}:${String(Math.floor(audio.currentTime % 60)).padStart(2, "0")} / ${Math.floor(audio.duration / 60)}:${String(Math.floor(audio.duration % 60)).padStart(2, "0")}`}</small>
            </div>
          </div>
          <div className="button-row">
            <Link
              className="primary-button"
              to={`/truyen/${book.slug}/chuong-${reading.chapterNumber}`}
            >
              Đọc tiếp <span>→</span>
            </Link>
            {speech ? (
              <Link
                className="ghost-button"
                to={`/truyen/${book.slug}/chuong-${speech.chapterNumber}?speech=1`}
              >
                ◖))) Tiếp tục nghe
              </Link>
            ) : book.hasAudio && (
              <Link
                className="ghost-button"
                to={`/truyen/${book.slug}/chuong-${audio.chapterNumber}?audio=1`}
              >
                ▷ Nghe tiếp
              </Link>
            )}
          </div>
        </div>
      </article>
    </section>
  );
}
