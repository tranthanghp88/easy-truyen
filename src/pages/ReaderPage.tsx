import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { AudioPlayer } from "../components/AudioPlayer";
import { ChapterDrawer } from "../components/ChapterDrawer";
import { useSpeechReader } from "../components/SpeechReaderProvider";
import { useBook, useChapter, useAdjacentChapters } from "../hooks/useNovelData";
import { useReadingPosition } from "../hooks/useReadingPosition";
import { progressStorage, getPersistenceMode } from "../services/storage";
import { applyTheme } from "../themes/registry";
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
  const speech = useSpeechReader();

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

  const { forceSave } = useReadingPosition({
    book,
    chapter,
    restoringRef,
    setProgressPercent
  });

  const goWithComplete = useCallback((nextNumber: number) => {
    if (!book) return;
    // Mark current chapter completed when moving to next chapter explicitly
    if (chapter) {
      progressStorage.saveChapterStatus(book.id, chapter.number, "completed");
    }
    forceSave();
    go(nextNumber);
  }, [book, chapter, forceSave, go]);

  const goWithoutComplete = useCallback((nextNumber: number) => {
    forceSave();
    go(nextNumber);
  }, [forceSave, go]);

  // Keyboard navigation shortcuts
  useEffect(() => {
    if (!book || !chapter) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;

      const target = e.target as HTMLElement;
      if (
        (target &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.tagName === "SELECT" ||
            target.isContentEditable ||
            target.getAttribute("type") === "range")) ||
        document.querySelector(".chapter-drawer") ||
        document.querySelector(".audio-sheet") ||
        document.querySelector(".reader-settings-panel")
      ) {
        return;
      }

      const hasModifiers = e.ctrlKey || e.metaKey || e.shiftKey;

      if (e.key === "b" || e.key === "B") {
        if (hasModifiers || e.altKey) return;
        e.preventDefault();
        const currentSaved = progressStorage.getReading(book.id);
        const pIndex = currentSaved?.paragraphIndex ?? 0;
        const success = progressStorage.addBookmark({
          id: crypto.randomUUID(),
          bookId: book.id,
          chapterNumber: chapter.number,
          paragraphIndex: pIndex,
          createdAt: new Date().toISOString()
        });
        if (success) {
          alert(`Đã lưu dấu trang tại đoạn văn ${pIndex + 1}!`);
        }
      }

      if (e.altKey) {
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          if (prev) goWithoutComplete(prev.number);
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          if (next) goWithComplete(next.number);
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [book, chapter, prev, next, goWithComplete, goWithoutComplete]);

  // Apply and synchronize theme preference
  useEffect(() => {
    applyTheme(settings.theme);
  }, [settings.theme]);

  useEffect(() => {
    const syncTheme = () => {
      const themeId = progressStorage.getThemeId();
      if (themeId !== settings.theme) {
        setSettings(prev => ({ ...prev, theme: themeId as ReaderSettings["theme"] }));
      }
    };
    window.addEventListener("novel-theme", syncTheme);
    return () => window.removeEventListener("novel-theme", syncTheme);
  }, [settings.theme]);

  const updateSettings = (nextSetting: Partial<ReaderSettings>) => {
    const value = { ...settings, ...nextSetting };
    const success = progressStorage.saveSettings(value);
    if (success) {
      setSettings(value);
    } else {
      setSettings(progressStorage.getSettings());
    }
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

  const isReadOnly = getPersistenceMode() === "read-only-future-schema";

  return (
    <main
      className={`reader production-reader theme-${settings.theme} ${audioActive ? "has-audio" : ""}`}
      style={{
        "--reader-width": `${settings.width}px`,
        "--reader-font": `${settings.fontSize}px`
      } as React.CSSProperties}
    >
      {isReadOnly && (
        <div style={{
          background: "#b91c1c",
          color: "#ffffff",
          padding: "8px 24px",
          fontSize: "12px",
          textAlign: "center",
          fontWeight: "bold",
          fontFamily: "var(--sans)",
          position: "sticky",
          top: 0,
          zIndex: 49
        }} className="future-schema-banner">
          ⚠️ Chế độ đọc an toàn (Read-Only) đang bật do phát hiện cấu trúc dữ liệu mới hơn.
        </div>
      )}
      <div className="reader-progress">
        <i style={{ width: `${progressPercent}%` }} />
      </div>

      <header className="reader-header" style={isReadOnly ? { top: "33px" } : undefined}>
        <Link className="reader-brand" to="/">V</Link>
        <div className="reader-book">
          <span>{book.title.toUpperCase()}</span>
          <strong>Chương {number} · {chapter.title}</strong>
        </div>
        <div className="reader-tools">
          <button
            onClick={() => {
              const currentSaved = progressStorage.getReading(book.id);
              const pIndex = currentSaved?.paragraphIndex ?? 0;
              const success = progressStorage.addBookmark({
                id: crypto.randomUUID(),
                bookId: book.id,
                chapterNumber: chapter.number,
                paragraphIndex: pIndex,
                createdAt: new Date().toISOString()
              });
              if (success) {
                alert(`Đã lưu dấu trang tại đoạn văn ${pIndex + 1}!`);
              }
            }}
            aria-label="Đánh dấu trang"
            style={{ fontWeight: "bold" }}
          >
            🔖 <span className="mobile-hide">Đánh dấu</span>
          </button>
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
          speech={progressStorage.getSpeech(book.id)}
          onClose={() => setDrawer(false)}
          onNavigate={go}
        />
      )}

      <article className="reading-column" data-reader-chapter={number}>
        <div className="chapter-heading">
          <span>CHƯƠNG {number}</span>
          <h1>{chapter.title}</h1>
          <p>Thời gian đọc ước tính · {Math.max(4, Math.round(chapter.content.join(" ").length / 900))} phút</p>
          {chapter.audio && !audioActive && (
            <button className="listen-chapter" onClick={() => setAudioActive(true)}>
              ▷ Nghe chương này
            </button>
          )}
          {speech.supported ? (
            <button
              className="listen-chapter speech-listen-button"
              onClick={() => speech.start({
                book,
                chapter,
                paragraphIndex: progressStorage.getSpeech(book.id)?.chapterNumber === chapter.number
                  ? progressStorage.getSpeech(book.id)?.paragraphIndex
                  : 0
              })}
            >
              ◖))) {progressStorage.getSpeech(book.id)?.chapterNumber === chapter.number ? "Tiếp tục bằng giọng thiết bị" : "Đọc bằng giọng thiết bị"}
            </button>
          ) : (
            <p className="speech-unavailable">Trình duyệt này không hỗ trợ giọng đọc của thiết bị.</p>
          )}
        </div>

        <div className="story-text">
          {chapter.content.map((p, i) =>
            i === 4 ? (
              <blockquote className={speech.chapter?.id === chapter.id && speech.paragraphIndex === i ? "speech-current" : ""} key={i} data-paragraph-index={i}>{p}</blockquote>
            ) : (
              <p className={`${i === 0 ? "dropcap" : ""} ${speech.chapter?.id === chapter.id && speech.paragraphIndex === i ? "speech-current" : ""}`} key={i} data-paragraph-index={i}>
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
            <button disabled={!prev} onClick={() => prev && goWithoutComplete(prev.number)}>
              ← <span>Chương trước</span>
            </button>
            <button onClick={() => setDrawer(true)}>☷ <span>Mục lục</span></button>
            <button disabled={!next} onClick={() => next && goWithComplete(next.number)}>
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
          background: "var(--danger-bg)",
          color: "var(--danger-text)",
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
        <button disabled={!prev} onClick={() => prev && goWithoutComplete(prev.number)}>
          ←
        </button>
        <button onClick={() => setDrawer(true)}>Chương {number}⌄</button>
        <button disabled={!next} onClick={() => next && goWithComplete(next.number)}>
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
        {(["light", "warm", "dark", "midnight"] as const).map(theme => (
          <button
            className={settings.theme === theme ? "active" : ""}
            onClick={() => update({ theme })}
            key={theme}
          >
            <i className={`${theme}-swatch`} />
            {theme === "warm" ? "Warm" : theme === "midnight" ? "Midnight" : theme[0].toUpperCase() + theme.slice(1)}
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
