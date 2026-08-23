import { useState, useEffect } from "react";
import type { AudioProgress, Book, ReadingProgressV2, Bookmark, SpeechProgress } from "../types/models";
import { useChapters } from "../hooks/useNovelData";
import { progressStorage } from "../services/storage";

interface ChapterDrawerProps {
  book: Book;
  current: number;
  reading?: ReadingProgressV2;
  audio?: AudioProgress;
  speech?: SpeechProgress;
  onClose: () => void;
  onNavigate: (n: number) => void;
}

export function ChapterDrawer({
  book,
  current,
  reading,
  audio,
  speech,
  onClose,
  onNavigate
}: ChapterDrawerProps) {
  const [tab, setTab] = useState<"catalog" | "bookmarks">("catalog");
  const [query, setQuery] = useState("");
  const limit = 100;
  const [page, setPage] = useState(() => Math.ceil(current / limit) || 1);
  const [jump, setJump] = useState("");

  const offset = (page - 1) * limit;
  const { chapterPage, isLoading } = useChapters(book.id, { offset, limit, query });

  const shown = chapterPage?.items ?? [];
  const total = chapterPage?.total ?? 0;
  const totalPages = Math.ceil(total / limit) || 1;

  const jumpNum = Number(jump);
  const isJumpValid =
    jump.trim() !== "" &&
    Number.isInteger(jumpNum) &&
    jumpNum >= 1 &&
    jumpNum <= book.totalChapters &&
    Number.isFinite(jumpNum);

  const handleJump = () => {
    if (isJumpValid) {
      onNavigate(jumpNum);
    }
  };

  // Sync bookmarks reactive state
  const [bookmarks, setBookmarks] = useState<Bookmark[]>(() =>
    progressStorage.getBookmarks(book.id)
  );

  useEffect(() => {
    const sync = () => setBookmarks(progressStorage.getBookmarks(book.id));
    window.addEventListener("novel-bookmarks-update", sync);
    return () => window.removeEventListener("novel-bookmarks-update", sync);
  }, [book.id]);

  const handleBookmarkClick = (b: Bookmark) => {
    if (b.chapterNumber > book.totalChapters) {
      alert("Chương được đánh dấu không còn tồn tại trong sách này.");
      return;
    }
    // Prepare reading position so hook will restore it
    progressStorage.saveReading({
      bookId: b.bookId,
      chapterNumber: b.chapterNumber,
      paragraphIndex: b.paragraphIndex,
      paragraphOffset: 0,
      progressPercent: 0,
      updatedAt: new Date().toISOString()
    });

    onNavigate(b.chapterNumber);

    if (typeof window !== "undefined" && window.innerWidth <= 700) {
      onClose();
    }
  };

  const handleDeleteBookmark = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    const success = progressStorage.deleteBookmark(id);
    if (success) {
      setBookmarks(progressStorage.getBookmarks(book.id));
    }
  };

  return (
    <>
      <button className="drawer-backdrop" aria-label="Đóng mục lục" onClick={onClose} />
      <aside className="chapter-drawer" aria-label="Danh sách chương">
        <div className="drawer-head">
          <div>
            <span className="section-kicker">ĐIỀU HƯỚNG</span>
            <h2>{book.title}</h2>
            <p>{book.totalChapters.toLocaleString("vi-VN")} chương</p>
          </div>
          <button onClick={onClose} aria-label="Đóng">×</button>
        </div>

        <div className="drawer-tabs" style={{
          display: "flex",
          borderBottom: "1px solid var(--border)",
          background: "var(--surface)"
        }}>
          <button
            onClick={() => setTab("catalog")}
            style={{
              flex: 1,
              height: "44px",
              border: 0,
              borderBottom: tab === "catalog" ? "2px solid var(--accent)" : "none",
              background: "transparent",
              color: tab === "catalog" ? "var(--accent)" : "var(--text-secondary)",
              fontWeight: 700,
              fontSize: "12px",
              cursor: "pointer"
            }}
          >
            MỤC LỤC
          </button>
          <button
            onClick={() => setTab("bookmarks")}
            style={{
              flex: 1,
              height: "44px",
              border: 0,
              borderBottom: tab === "bookmarks" ? "2px solid var(--accent)" : "none",
              background: "transparent",
              color: tab === "bookmarks" ? "var(--accent)" : "var(--text-secondary)",
              fontWeight: 700,
              fontSize: "12px",
              cursor: "pointer"
            }}
          >
            DẤU TRANG ({bookmarks.length})
          </button>
        </div>

        {tab === "catalog" ? (
          <>
            <div className="drawer-search">
              <label>
                ⌕{" "}
                <input
                  aria-label="Tìm chương"
                  value={query}
                  onChange={e => {
                    setQuery(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Tìm tên chương..."
                />
              </label>
              <label className="jump-input">
                #{" "}
                <input
                  aria-label="Nhập số chương"
                  inputMode="numeric"
                  value={jump}
                  onChange={e => setJump(e.target.value)}
                  placeholder="Số chương"
                />
                <button disabled={!isJumpValid} onClick={handleJump}>Đi</button>
              </label>
            </div>

            <div className="drawer-resume">
              <div>
                <span>ĐỌC ĐẾN</span>
                <strong>Chương {reading?.chapterNumber ?? current}</strong>
              </div>
              <div>
                <span>NGHE ĐẾN</span>
                <strong>
                  {speech
                    ? `Chương ${speech.chapterNumber} · đoạn ${speech.paragraphIndex + 1}`
                    : audio
                    ? `Chương ${audio.chapterNumber} · ${formatTime(audio.currentTime)}`
                    : "Chưa nghe"}
                </strong>
              </div>
            </div>

            <div className="drawer-range">
              <button
                disabled={page === 1}
                onClick={() => setPage(page - 1)}
                style={{ opacity: page === 1 ? 0.35 : 1 }}
              >
                ←
              </button>
              <span>Trang {page} / {totalPages}</span>
              <button
                disabled={!chapterPage?.hasNext}
                onClick={() => setPage(page + 1)}
                style={{ opacity: !chapterPage?.hasNext ? 0.35 : 1 }}
              >
                →
              </button>
            </div>

            <div className="drawer-list">
              {isLoading ? (
                <div style={{ textAlign: "center", padding: "20px", color: "var(--muted)" }}>
                  Đang tải mục lục…
                </div>
              ) : shown.length === 0 ? (
                <div style={{ textAlign: "center", padding: "20px", color: "var(--muted)" }}>
                  Không tìm thấy chương.
                </div>
              ) : (
                shown.map(c => {
                  const status = progressStorage.getChapterStatus(book.id, c.number);
                  return (
                    <button
                      className={c.number === current ? "current" : ""}
                      key={c.id}
                      onClick={() => onNavigate(c.number)}
                    >
                      <span>{c.number}</span>
                      <div>
                        <strong>{c.title}</strong>
                        <small>
                          {c.number === current
                            ? "Vị trí đọc hiện tại"
                            : status === "completed"
                            ? "✓ Đã hoàn thành"
                            : status === "reading"
                            ? "◴ Đang đọc dở"
                            : "Chưa đọc"}
                        </small>
                      </div>
                      {c.number === speech?.chapterNumber
                        ? <b>GIỌNG THIẾT BỊ</b>
                        : c.number === audio?.chapterNumber && <b>ĐANG NGHE</b>}
                    </button>
                  );
                })
              )}
            </div>
          </>
        ) : (
          <div className="drawer-list">
            {bookmarks.length === 0 ? (
              <div style={{ textAlign: "center", padding: "40px 20px", color: "var(--muted)" }}>
                Chưa có dấu trang nào được lưu.
              </div>
            ) : (
              bookmarks.map(b => (
                /* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */
                <div
                  key={b.id}
                  onClick={() => handleBookmarkClick(b)}
                  style={{
                    display: "grid",
                    gridTemplateColumns: "1fr auto",
                    alignItems: "center",
                    width: "100%",
                    textAlign: "left",
                    padding: "12px 20px",
                    cursor: "pointer",
                    borderBottom: "1px solid var(--border)"
                  }}
                  className="drawer-bookmark-row"
                >
                  <div>
                    <strong style={{ fontSize: "13px" }}>
                      Chương {b.chapterNumber} · Đoạn {b.paragraphIndex + 1}
                    </strong>
                    <small style={{ color: "var(--muted)", fontSize: "10px", marginTop: "3px", display: "block" }}>
                      Đã lưu lúc {new Date(b.createdAt).toLocaleDateString("vi-VN")}
                    </small>
                  </div>
                  <button
                    onClick={(e) => handleDeleteBookmark(e, b.id)}
                    aria-label="Xóa dấu trang"
                    style={{
                      background: "transparent",
                      border: 0,
                      color: "#dc2626",
                      fontSize: "14px",
                      cursor: "pointer",
                      padding: "8px"
                    }}
                  >
                    ✕
                  </button>
                </div>
              ))
            )}
          </div>
        )}
      </aside>
    </>
  );
}

function formatTime(value: number) {
  const m = Math.floor(value / 60);
  const s = Math.floor(value % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}
