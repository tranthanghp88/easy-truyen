import { useState } from "react";
import type { AudioProgress, Book, ReadingProgress } from "../types/models";
import { useChapters } from "../hooks/useNovelData";

export function ChapterDrawer({book,current,reading,audio,onClose,onNavigate}:{book:Book;current:number;reading?:ReadingProgress;audio?:AudioProgress;onClose:()=>void;onNavigate:(n:number)=>void}){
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
  const isJumpValid = jump.trim() !== "" &&
                      Number.isInteger(jumpNum) &&
                      jumpNum >= 1 &&
                      jumpNum <= book.totalChapters &&
                      Number.isFinite(jumpNum);

  const handleJump = () => {
    if (isJumpValid) {
      onNavigate(jumpNum);
    }
  };

  return (
    <>
      <button className="drawer-backdrop" aria-label="Đóng mục lục" onClick={onClose} />
      <aside className="chapter-drawer" aria-label="Danh sách chương">
        <div className="drawer-head">
          <div>
            <span className="section-kicker">MỤC LỤC</span>
            <h2>{book.title}</h2>
            <p>{book.totalChapters.toLocaleString("vi-VN")} chương</p>
          </div>
          <button onClick={onClose} aria-label="Đóng">×</button>
        </div>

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
            <strong>{audio ? `Chương ${audio.chapterNumber} · ${formatTime(audio.currentTime)}` : "Chưa nghe"}</strong>
          </div>
        </div>

        <div className="drawer-range">
          <button disabled={page === 1} onClick={() => setPage(page - 1)} style={{ opacity: page === 1 ? 0.35 : 1 }}>
            ←
          </button>
          <span>Trang {page} / {totalPages}</span>
          <button disabled={!chapterPage?.hasNext} onClick={() => setPage(page + 1)} style={{ opacity: !chapterPage?.hasNext ? 0.35 : 1 }}>
            →
          </button>
        </div>

        <div className="drawer-list">
          {isLoading ? (
            <div style={{ textAlign: "center", padding: "20px", color: "var(--muted)" }}>Đang tải mục lục…</div>
          ) : shown.length === 0 ? (
            <div style={{ textAlign: "center", padding: "20px", color: "var(--muted)" }}>Không tìm thấy chương.</div>
          ) : (
            shown.map(c => (
              <button
                className={c.number === current ? "current" : ""}
                key={c.id}
                onClick={() => onNavigate(c.number)}
              >
                <span>{c.number}</span>
                <div>
                  <strong>{c.title}</strong>
                  <small>{c.number === current ? "Vị trí đọc hiện tại" : c.number < (reading?.chapterNumber ?? 0) ? "✓ Đã đọc" : "Chưa đọc"}</small>
                </div>
                {c.number === audio?.chapterNumber && <b>ĐANG NGHE</b>}
              </button>
            ))
          )}
        </div>
      </aside>
    </>
  );
}

function formatTime(value:number){const m=Math.floor(value/60);const s=Math.floor(value%60);return `${m}:${String(s).padStart(2,"0")}`}
