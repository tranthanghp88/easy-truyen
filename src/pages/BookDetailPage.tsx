import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { BookCover } from "../components/BookCover";
import { Header } from "../components/Header";
import { useBook, useChapters, useFirstAudioChapter } from "../hooks/useNovelData";
import { progressStorage, getPersistenceMode } from "../services/storage";
import { useAuth } from "../auth/useAuth";

export function BookDetailPage() {
  const { bookSlug } = useParams();
  const { user } = useAuth();
  const { book, isLoading: bookLoading, error: bookError } = useBook(bookSlug);

  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [jump, setJump] = useState("");
  const [, setProgressRevision] = useState(0);

  useEffect(() => {
    const refreshProgress = () => setProgressRevision((revision) => revision + 1);
    window.addEventListener("novel-progress", refreshProgress);
    window.addEventListener("novel-bookmarks-update", refreshProgress);
    return () => {
      window.removeEventListener("novel-progress", refreshProgress);
      window.removeEventListener("novel-bookmarks-update", refreshProgress);
    };
  }, []);

  const limit = 50;
  const offset = (page - 1) * limit;

  const { chapterPage, isLoading: chaptersLoading, error: chaptersError } = useChapters(book?.id, { offset, limit, query });
  const { chapterNumber: firstAudioChapter } = useFirstAudioChapter(book?.id);

  const navigate = useNavigate();

  if (bookLoading) {
    return <main className="loading-page">Đang tải truyện…</main>;
  }

  if (bookError || !book) {
    return (
      <main className="loading-page">
        <h1>Không tìm thấy truyện</h1>
        <p>{bookError ? bookError.message : "Truyện không tồn tại hoặc đường dẫn không đúng."}</p>
        <Link to="/" style={{ color: "var(--accent)", textDecoration: "underline" }}>Về thư viện</Link>
      </main>
    );
  }

  const reading = progressStorage.getReading(book.id);
  const audio = progressStorage.getAudio(book.id);
  const speech = progressStorage.getSpeech(book.id);
  const readChapter = reading?.chapterNumber ?? 1;
  const audioChapter = audio?.chapterNumber ?? firstAudioChapter ?? 1;

  const shown = chapterPage?.items ?? [];
  const total = chapterPage?.total ?? 0;
  const totalPages = Math.ceil(total / limit);

  const isReadOnly = getPersistenceMode() === "read-only-future-schema";

  return (
    <main className="app-shell">
      <Header />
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
      <section className="book-detail-hero v2-detail">
        <BookCover book={book} className="detail-cover" />
        <div className="detail-copy">
          <div className="breadcrumbs">
            <Link to="/">Thư viện</Link>
            <span>/</span>
            <b>{book.tags[0]}</b>
          </div>
          <div className="tag">{book.status === "ongoing" ? "ĐANG RA" : "HOÀN THÀNH"}</div>
          <h1>{book.title}</h1>
          <p className="author">{book.author} · {book.totalChapters.toLocaleString("vi-VN")} chương</p>
          <p className="description">{book.description}</p>
          {user?.app_metadata?.role === "admin" && import.meta.env.VITE_PUBLISHER_ENABLED !== "false" && (
            <div className="detail-actions">
              <Link className="ghost-button" to={`/dang-truyen?mode=update&bookId=${encodeURIComponent(book.id)}`}>
                Sửa truyện
              </Link>
            </div>
          )}
          <div className="resume-grid">
            <div className="resume-card reading">
              <span>TIẾN ĐỘ ĐỌC</span>
              <h3>Chương {readChapter}</h3>
              <p>{Math.round(reading?.progressPercent ?? 0)}% trong chương</p>
              <Link className="primary-button" to={`/truyen/${book.slug}/chuong-${readChapter}`}>
                Đọc tiếp từ chương {readChapter} →
              </Link>
            </div>
            {book.hasAudio && (
              <div className="resume-card listening">
                <span>TIẾN ĐỘ NGHE</span>
                <h3>Chương {audioChapter}</h3>
                <p>
                  {audio
                    ? `${Math.floor(audio.currentTime / 60)}:${String(Math.floor(audio.currentTime % 60)).padStart(2, "0")} / ${Math.floor(audio.duration / 60)}:${String(Math.floor(audio.duration % 60)).padStart(2, "0")}`
                    : "Chưa bắt đầu"}
                </p>
                <Link className="ghost-button" to={`/truyen/${book.slug}/chuong-${audioChapter}?audio=1`}>
                  ▷ Nghe tiếp
                </Link>
              </div>
            )}
            <div className="resume-card listening">
              <span>GIỌNG ĐỌC THIẾT BỊ</span>
              <h3>Chương {speech?.chapterNumber ?? readChapter}</h3>
              <p>{speech ? `Đoạn ${speech.paragraphIndex + 1}/${speech.paragraphCount} · ${speech.playbackRate}×` : "Chưa bắt đầu"}</p>
              <Link className="ghost-button" to={`/truyen/${book.slug}/chuong-${speech?.chapterNumber ?? readChapter}?speech=1`}>
                ◖))) {speech ? "Tiếp tục nghe" : "Bắt đầu nghe"}
              </Link>
            </div>
            {(() => {
              const bookmarks = progressStorage.getBookmarks(book.id);
              if (bookmarks.length === 0) return null;
              return (
                <div className="resume-card" style={{ gridColumn: "1 / -1", border: "1px dashed var(--border)" }}>
                  <span>DẤU TRANG ĐÃ LƯU ({bookmarks.length})</span>
                  <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", marginTop: "12px" }}>
                    {bookmarks.map(b => (
                      <Link
                        key={b.id}
                        to={`/truyen/${book.slug}/chuong-${b.chapterNumber}`}
                        onClick={() => {
                          progressStorage.saveReading({
                            bookId: b.bookId,
                            chapterNumber: b.chapterNumber,
                            paragraphIndex: b.paragraphIndex,
                            paragraphOffset: 0,
                            progressPercent: 0,
                            updatedAt: new Date().toISOString()
                          });
                        }}
                        className="ghost-button"
                        style={{ fontSize: "11px", height: "34px", padding: "0 10px", textTransform: "none", borderRadius: "3px" }}
                      >
                        🔖 Ch. {b.chapterNumber} (Đoạn {b.paragraphIndex + 1})
                      </Link>
                    ))}
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      </section>

      <section className="chapter-section large-catalog">
        <div className="section-heading">
          <div>
            <span className="section-kicker">MỤC LỤC</span>
            <h2>{book.totalChapters.toLocaleString("vi-VN")} chương</h2>
          </div>
          <div className="chapter-tools">
            <label className="small-search">
              ⌕{" "}
              <input
                aria-label="Tìm chương"
                value={query}
                onChange={e => {
                  setQuery(e.target.value);
                  setPage(1);
                }}
                placeholder="Tìm tên chương"
              />
            </label>
            <label className="chapter-jump">
              #{" "}
              <input
                aria-label="Đến chương"
                inputMode="numeric"
                value={jump}
                onChange={e => setJump(e.target.value)}
                placeholder="Đến chương"
              />
              {(() => {
                const jumpNum = Number(jump);
                const isJumpValid = jump.trim() !== "" &&
                                    Number.isInteger(jumpNum) &&
                                    jumpNum >= 1 &&
                                    jumpNum <= book.totalChapters &&
                                    Number.isFinite(jumpNum);
                return (
                  <button
                    disabled={!isJumpValid}
                    onClick={() => isJumpValid && navigate(`/truyen/${book.slug}/chuong-${jumpNum}`)}
                  >
                    Đi
                  </button>
                );
              })()}
            </label>
          </div>
        </div>

        <div className="catalog-hint">
          <span>Hiện tại hiển thị chương {offset + 1} - {Math.min(offset + limit, total)} trên tổng số {total} chương tìm thấy</span>
        </div>

        {chaptersLoading ? (
          <div style={{ textAlign: "center", padding: "40px", color: "var(--muted)" }}>Đang tải danh sách chương…</div>
        ) : chaptersError ? (
          <div style={{ textAlign: "center", padding: "40px", color: "red" }}>Lỗi tải chương: {chaptersError.message}</div>
        ) : shown.length === 0 ? (
          <div style={{ textAlign: "center", padding: "40px", color: "var(--muted)" }}>Không tìm thấy chương nào phù hợp.</div>
        ) : (
          <div className="chapter-list">
            {shown.map(c => {
              const status = progressStorage.getChapterStatus(book.id, c.number);
              return (
                <Link
                  to={`/truyen/${book.slug}/chuong-${c.number}`}
                  className={`chapter-row ${status === "completed" ? "read" : ""} ${c.number === readChapter ? "current" : ""}`}
                  key={c.id}
                >
                  <span className="chapter-number">{c.number}</span>
                  <div>
                    <strong>{c.title}</strong>
                    <p>
                      {c.number === readChapter
                        ? "Vị trí đọc hiện tại"
                        : status === "completed"
                        ? "Đã đọc xong"
                        : status === "reading"
                        ? "Đang đọc dở"
                        : "Chưa đọc"}
                    </p>
                  </div>
                  <div className="chapter-states">
                    {status === "completed" && <span className="read-state">✓ Đã đọc</span>}
                    {status === "reading" && <span className="heard-state">◴ Đang đọc</span>}
                    {c.number === audioChapter && book.hasAudio && <span className="listening-state">▷ Audio</span>}
                    {c.number === speech?.chapterNumber && <span className="listening-state">◖))) Giọng thiết bị</span>}
                  </div>
                  <span className="chapter-duration">{c.audio ? "Có audio" : "Chỉ đọc"}</span>
                  <b>→</b>
                </Link>
              );
            })}
          </div>
        )}

        {totalPages > 1 && (
          <div className="drawer-range" style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: "20px", marginTop: "30px", borderTop: "1px solid var(--line)", paddingTop: "20px" }}>
            <button disabled={page === 1} onClick={() => setPage(page - 1)} style={{ opacity: page === 1 ? 0.35 : 1 }}>
              ← Trước
            </button>
            <span style={{ fontSize: "14px", fontStyle: "italic" }}>
              Trang {page} / {totalPages}
            </span>
            <button disabled={!chapterPage?.hasNext} onClick={() => setPage(page + 1)} style={{ opacity: !chapterPage?.hasNext ? 0.35 : 1 }}>
              Sau →
            </button>
          </div>
        )}
      </section>
    </main>
  );
}
