import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { AudioPlayer } from "../components/AudioPlayer";
import { ChapterDrawer } from "../components/ChapterDrawer";
import { useBook, useChapter, useAdjacentChapters } from "../hooks/useNovelData";
import { progressStorage } from "../services/storage";
import type { ReaderSettings } from "../types/models";

export function ReaderPage() {
  const { bookSlug, chapterSlug } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const { book, isLoading: bookLoading, error: bookError } = useBook(bookSlug);
  const number = Number(chapterSlug?.replace("chuong-", ""));
  const { chapter, isLoading: chapterLoading, error: chapterError } = useChapter(book?.id, number);
  const { prev, next, error: adjacentError } = useAdjacentChapters(book?.id, number);

  const [drawer, setDrawer] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useState<ReaderSettings>(() => progressStorage.getSettings());

  const restoringRef = useRef(true);
  const [progressPercent, setProgressPercent] = useState(0);

  const audioActive = searchParams.get("audio") === "1";
  const setAudioActive = (active: boolean) => {
    if (active) {
      setSearchParams({ audio: "1" });
    } else {
      setSearchParams({});
    }
  };

  const reading = book ? progressStorage.getReading(book.id) : undefined;
  const audio = book ? progressStorage.getAudio(book.id) : undefined;

  const go = useCallback((nextNumber: number) => {
    if (!book || isNaN(nextNumber) || nextNumber <= 0 || nextNumber > book.totalChapters) return;
    const hasAudio = searchParams.get("audio") === "1";
    const path = `/truyen/${book.slug}/chuong-${nextNumber}${hasAudio ? "?audio=1" : ""}`;
    navigate(path);
    setDrawer(false);
  }, [book, navigate, searchParams]);

  // Restore scroll progress
  useEffect(() => {
    if (!book || !chapter) return;

    const saved = progressStorage.getReading(book.id);
    restoringRef.current = true;

    let active = true;

    // Wait 2 requestAnimationFrame cycles for the browser rendering and styles to stabilize
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (!active) return;

        if (saved && saved.chapterNumber === chapter.number) {
          const max = document.documentElement.scrollHeight - window.innerHeight;
          if (max > 0) {
            window.scrollTo(0, max * (saved.progressPercent / 100));
          }
          setProgressPercent(saved.progressPercent);
        } else {
          window.scrollTo(0, 0);
          setProgressPercent(0);
          progressStorage.saveReading({
            bookId: book.id,
            chapterNumber: chapter.number,
            progressPercent: 0,
            updatedAt: new Date().toISOString()
          });
        }

        // Give 100ms buffer for mobile viewport layout & web font rendering engine
        setTimeout(() => {
          if (active) {
            restoringRef.current = false;
          }
        }, 100);
      });
    });

    return () => {
      active = false;
    };
  }, [book, chapter]);

  // Scroll listener to save progress
  useEffect(() => {
    if (!book || !chapter) return;
    let queued = false;

    const save = () => {
      queued = false;
      if (restoringRef.current) return;

      const max = document.documentElement.scrollHeight - window.innerHeight;
      const percent = max > 0 ? Math.min(100, window.scrollY / max * 100) : 0;

      setProgressPercent(percent);

      progressStorage.saveReading({
        bookId: book.id,
        chapterNumber: chapter.number,
        progressPercent: percent,
        updatedAt: new Date().toISOString()
      });
    };

    const onScroll = () => {
      if (!queued) {
        queued = true;
        requestAnimationFrame(save);
      }
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [book, chapter]);

  const updateSettings = (nextSetting: Partial<ReaderSettings>) => {
    const value = { ...settings, ...nextSetting };
    setSettings(value);
    progressStorage.saveSettings(value);
  };

  // Render proper loading and error states to prevent chớp 404
  if (bookLoading || (chapterLoading && !chapter)) {
    return <main className="loading-page">Đang tải nội dung chương…</main>;
  }

  if (bookError || !book) {
    return (
      <main className="loading-page">
        <h1>Không tìm thấy truyện</h1>
        <p>{bookError ? bookError.message : "Truyện không tồn tại hoặc đã bị xóa."}</p>
        <Link to="/" style={{ color: "var(--accent)", textDecoration: "underline" }}>Về thư viện</Link>
      </main>
    );
  }

  if (chapterError || !chapter) {
    return (
      <main className="loading-page">
        <h1>Không tìm thấy chương</h1>
        <p>{chapterError ? chapterError.message : `Chương ${number} không có sẵn hoặc chưa được phát hành.`}</p>
        <div style={{ display: "flex", gap: "15px", marginTop: "15px" }}>
          <Link to={`/truyen/${book.slug}`} style={{ color: "var(--accent)", textDecoration: "underline" }}>Về chi tiết truyện</Link>
          <span>·</span>
          <Link to="/" style={{ color: "var(--accent)", textDecoration: "underline" }}>Về thư viện</Link>
        </div>
      </main>
    );
  }

  if (adjacentError) {
    return (
      <main className="loading-page">
        <h1>Lỗi nạp mục lục</h1>
        <p>{adjacentError.message}</p>
        <div style={{ display: "flex", gap: "15px", marginTop: "15px" }}>
          <Link to={`/truyen/${book.slug}`} style={{ color: "var(--accent)", textDecoration: "underline" }}>Về chi tiết truyện</Link>
          <span>·</span>
          <Link to="/" style={{ color: "var(--accent)", textDecoration: "underline" }}>Về thư viện</Link>
        </div>
      </main>
    );
  }

  const playerPrefs = progressStorage.getPlayerSettings();
  const initialAudio = audio?.chapterNumber === number ? audio : {
    bookId: book.id,
    chapterNumber: number,
    currentTime: 0,
    duration: chapter.audio?.duration ?? 1122,
    playbackRate: playerPrefs.playbackRate,
    autoNext: playerPrefs.autoNext,
    updatedAt: new Date().toISOString()
  };

  return (
    <main
      className={`reader production-reader theme-${settings.theme} ${audioActive ? "has-audio" : ""}`}
      style={{
        "--reader-width": `${settings.width}px`,
        "--reader-font": `${settings.fontSize}px`
      } as React.CSSProperties}
    >
      <div className="reader-progress">
        <i style={{ width: `${progressPercent}%` }} />
      </div>

      <header className="reader-header">
        <Link className="reader-brand" to="/">V</Link>
        <div className="reader-book">
          <span>{book.title.toUpperCase()}</span>
          <strong>Chương {number} · {chapter.title}</strong>
        </div>
        <div className="reader-tools">
          <button onClick={() => setDrawer(true)} aria-label="Mở mục lục">
            ☷ <span>Mục lục</span>
          </button>
          <button onClick={() => setSettingsOpen(!settingsOpen)} aria-label="Cài đặt Reader">
            Aa
          </button>
        </div>
        {settingsOpen && <ReaderSettingsPanel settings={settings} update={updateSettings} />}
      </header>

      {drawer && (
        <ChapterDrawer
          book={book}
          current={number}
          reading={reading}
          audio={audio}
          onClose={() => setDrawer(false)}
          onNavigate={go}
        />
      )}

      <article className="reading-column">
        <div className="chapter-heading">
          <span>CHƯƠNG {number}</span>
          <h1>{chapter.title}</h1>
          <p>Thời gian đọc ước tính · {Math.max(4, Math.round(chapter.content.join(" ").length / 900))} phút</p>
          {chapter.audio && !audioActive && (
            <button className="listen-chapter" onClick={() => setAudioActive(true)}>
              ▷ Nghe chương này
            </button>
          )}
        </div>

        <div className="story-text">
          {chapter.content.map((p, i) =>
            i === 4 ? (
              <blockquote key={i}>{p}</blockquote>
            ) : (
              <p className={i === 0 ? "dropcap" : ""} key={i}>
                {p}
              </p>
            )
          )}
        </div>

        <section className="chapter-end">
          <span>HẾT CHƯƠNG {number}</span>
          <h2>{chapter.title}</h2>
          <p>Tiến độ đọc đã được lưu tự động.</p>
          <div className="end-actions">
            <button disabled={!prev} onClick={() => prev && go(prev.number)}>
              ← <span>Chương trước</span>
            </button>
            <button onClick={() => setDrawer(true)}>☷ <span>Mục lục</span></button>
            <button disabled={!next} onClick={() => next && go(next.number)}>
              <span>Chương sau</span> →
            </button>
          </div>
        </section>
      </article>

      {audioActive && chapter.audio && (
        <AudioPlayer
          key={chapter.id}
          book={book}
          chapter={chapter}
          initial={initialAudio}
          onClose={() => setAudioActive(false)}
          onEnded={() => {
            if (next) go(next.number);
          }}
          onPrev={prev ? () => go(prev.number) : undefined}
          onNext={next ? () => go(next.number) : undefined}
        />
      )}

      {audioActive && !chapter.audio && (
        <div className="audio-player-warning-banner" style={{
          position: "fixed",
          bottom: 0,
          left: 0,
          right: 0,
          background: "#7f1d1d",
          color: "#fecaca",
          padding: "15px 20px",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          zIndex: 1000,
          boxShadow: "0 -4px 10px rgba(0,0,0,0.3)",
          fontFamily: "var(--font-sans, system-ui)"
        }}>
          <span>Chương này không hỗ trợ tệp âm thanh nghe đọc.</span>
          <button
            onClick={() => setAudioActive(false)}
            style={{
              background: "rgba(255,255,255,0.15)",
              border: "none",
              color: "white",
              padding: "5px 12px",
              borderRadius: "4px",
              cursor: "pointer",
              fontSize: "13px"
            }}
          >
            Đóng
          </button>
        </div>
      )}

      <div className="mobile-chapter-nav">
        <button disabled={!prev} onClick={() => prev && go(prev.number)}>
          ←
        </button>
        <button onClick={() => setDrawer(true)}>Chương {number}⌄</button>
        <button disabled={!next} onClick={() => next && go(next.number)}>
          →
        </button>
      </div>
    </main>
  );
}

interface ReaderSettingsPanelProps {
  settings: ReaderSettings;
  update: (nextSetting: Partial<ReaderSettings>) => void;
}

function ReaderSettingsPanel({ settings, update }: ReaderSettingsPanelProps) {
  return (
    <div className="reader-settings-panel">
      <span>GIAO DIỆN ĐỌC</span>
      <div className="theme-options">
        {(["light", "warm", "dark"] as const).map(theme => (
          <button
            className={settings.theme === theme ? "active" : ""}
            onClick={() => update({ theme })}
            key={theme}
          >
            <i className={`${theme}-swatch`} />
            {theme === "warm" ? "Warm" : theme[0].toUpperCase() + theme.slice(1)}
          </button>
        ))}
      </div>
      <div className="settings-panel-row">
        <span>Cỡ chữ</span>
        <span>
          <button onClick={() => update({ fontSize: Math.max(15, settings.fontSize - 1) })}>−</button>
          <b>{settings.fontSize}</b>
          <button onClick={() => update({ fontSize: Math.min(26, settings.fontSize + 1) })}>+</button>
        </span>
      </div>
      <div className="settings-panel-row">
        <span>Chiều rộng</span>
        <span>
          <button onClick={() => update({ width: Math.max(560, settings.width - 40) })}>−</button>
          <b>{settings.width}</b>
          <button onClick={() => update({ width: Math.min(920, settings.width + 40) })}>+</button>
        </span>
      </div>
    </div>
  );
}
