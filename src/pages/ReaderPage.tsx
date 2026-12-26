import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ChapterDrawer } from "../components/ChapterDrawer";
import { novelRepository } from "../data/repository";
import { useBook, useChapterRange } from "../hooks/useNovelData";
import { useReadingPosition } from "../hooks/useReadingPosition";
import { progressStorage, getPersistenceMode } from "../services/storage";
import { getScopeIdentity, getStorageScope } from "../services/storageScope";
import { prepareReaderDocumentNavigation } from "../services/readerDocumentNavigation";
import { applyTheme } from "../themes/registry";
import type { ReaderSettings } from "../types/models";

export function isIphoneSafari(userAgent: string, maxTouchPoints = 0): boolean {
  const isSafariEngine =
    /Safari/.test(userAgent) &&
    !/(?:CriOS|FxiOS|EdgiOS|OPiOS|Chrome|Chromium|Android)/.test(userAgent);
  if (!isSafariEngine) return false;
  if (/iP(?:hone|ad|od)/.test(userAgent)) return true;
  return /Macintosh/.test(userAgent) && maxTouchPoints > 1;
}

export function ReaderPage() {
  const { bookSlug, chapterSlug } = useParams();
  const navigate = useNavigate();

  const { book, isLoading: bookLoading, error: bookError } = useBook(bookSlug);
  const number = Number(chapterSlug?.replace("chuong-", ""));
  const [drawer, setDrawer] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useState<ReaderSettings>(() => progressStorage.getSettings());
  const { chapters, previousNumber, nextNumber, isLoading: chapterLoading, error: chapterError } = useChapterRange(
    book?.id,
    number,
    settings.chaptersPerPage,
    book?.totalChapters,
    book?.chapterCount
  );
  const chapter = chapters[0];

  const restoringRef = useRef(true);
  const suppressLeaveSaveRef = useRef(false);
  const [progressPercent, setProgressPercent] = useState(0);
  const [isRangeNavigating, setIsRangeNavigating] = useState(false);
  const [rangeNavigationError, setRangeNavigationError] = useState<string | null>(null);

  const reading = book ? progressStorage.getReading(book.id) : undefined;

  const go = useCallback(async (nextNumber: number) => {
    if (!book || isRangeNavigating || isNaN(nextNumber) || nextNumber <= 0 || nextNumber > book.totalChapters) return;
    const path = `/truyen/${book.slug}/chuong-${nextNumber}`;
    if (isIphoneSafari(navigator.userAgent, navigator.maxTouchPoints)) {
      setIsRangeNavigating(true);
      setRangeNavigationError(null);
      try {
        let numbers = Array.from(
          { length: Math.min(settings.chaptersPerPage, book.totalChapters - nextNumber + 1) },
          (_, index) => nextNumber + index
        );
        if (book.chapterCount !== undefined && book.chapterCount < book.totalChapters) {
          const catalog = await novelRepository.listChapters(book.id, { offset: 0, limit: Math.max(1, book.chapterCount) });
          const startIndex = catalog.items.findIndex(item => item.number === nextNumber);
          if (startIndex < 0) throw new Error(`Chương ${nextNumber} không tồn tại.`);
          numbers = catalog.items.slice(startIndex, startIndex + settings.chaptersPerPage).map(item => item.number);
        }
        const targetChapters = await Promise.all(numbers.map(chapterNumber => novelRepository.getChapter(book.id, chapterNumber)));
        if (targetChapters.some(chapter => !chapter)) {
          throw new Error("Thiếu nội dung trong dãy chương tiếp theo.");
        }
        const rangeEnd = numbers[numbers.length - 1] ?? nextNumber;
        progressStorage.saveReading({ bookId: book.id, chapterNumber: nextNumber, paragraphIndex: 0, paragraphOffset: 0, progressPercent: 0, updatedAt: new Date().toISOString() });
        suppressLeaveSaveRef.current = true;
        const targetPath = `${path}?reader-range=${nextNumber}-${rangeEnd}`;
        prepareReaderDocumentNavigation(targetPath, getScopeIdentity(getStorageScope()));
        window.location.assign(targetPath);
      } catch {
        suppressLeaveSaveRef.current = false;
        setRangeNavigationError("Không thể chuẩn bị dãy chương tiếp theo. Hãy kiểm tra kết nối và thử lại.");
        setIsRangeNavigating(false);
      }
      return;
    }
    progressStorage.saveReading({ bookId: book.id, chapterNumber: nextNumber, paragraphIndex: 0, paragraphOffset: 0, progressPercent: 0, updatedAt: new Date().toISOString() });
    navigate(path, { flushSync: true });
    window.scrollTo(0, 0);
    setDrawer(false);
  }, [book, isRangeNavigating, navigate, settings.chaptersPerPage]);

  const { forceSave } = useReadingPosition({
    book,
    chapter,
    chapters,
    restoringRef,
    suppressLeaveSaveRef,
    setProgressPercent
  });

  const goWithComplete = useCallback((nextNumber: number) => {
    if (!book) return;
    // Mark every displayed chapter completed when moving to the next range explicitly
    if (chapter) {
      chapters.forEach(item => progressStorage.saveChapterStatus(book.id, item.number, "completed"));
    }
    forceSave();
    go(nextNumber);
  }, [book, chapter, chapters, forceSave, go]);

  const goWithoutComplete = useCallback((nextNumber: number) => {
    forceSave();
    go(nextNumber);
  }, [forceSave, go]);

  const chapterHref = useCallback((targetNumber: number) => {
    if (!book) return "#";
    return `/truyen/${book.slug}/chuong-${targetNumber}`;
  }, [book]);

  const handleRangeLink = useCallback((event: React.MouseEvent<HTMLAnchorElement>, targetNumber: number | undefined, complete: boolean) => {
    if (!targetNumber || !book) {
      event.preventDefault();
      return;
    }
    if (complete) chapters.forEach(item => progressStorage.saveChapterStatus(book.id, item.number, "completed"));
    forceSave();
    event.preventDefault();
    go(targetNumber);
  }, [book, chapters, forceSave, go]);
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
          chapterNumber: currentSaved?.chapterNumber ?? chapter.number,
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
          if (previousNumber) goWithoutComplete(previousNumber);
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          if (nextNumber) goWithComplete(nextNumber);
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [book, chapter, previousNumber, nextNumber, goWithComplete, goWithoutComplete]);

  useEffect(() => () => { document.title = "Easy Truyện"; }, []);

  useEffect(() => {
    if (!book) return;
    document.title = chapter
      ? `Chương ${number}: ${chapter.title} — ${book.title}`
      : `Chương ${number} — ${book.title}`;
  }, [book, chapter, number]);

  useEffect(() => {
    if (!book || !chapter || !nextNumber) return;
    void novelRepository.getChapter(book.id, nextNumber).catch(() => undefined);
  }, [book, chapter, nextNumber]);
  // Apply and synchronize theme preference
  useEffect(() => {
    applyTheme(settings.theme);
  }, [settings.theme]);

  useEffect(() => {
    const syncSettings = () => {
      const latest = progressStorage.getSettings();
      setSettings(latest);
    };
    window.addEventListener("novel-theme", syncSettings);
    return () => window.removeEventListener("novel-theme", syncSettings);
  }, []);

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
  if (bookLoading || (chapterLoading && chapters.length === 0)) {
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


  const isReadOnly = getPersistenceMode() === "read-only-future-schema";

  return (
    <main
      className={`reader production-reader theme-${settings.theme}`}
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
      {isRangeNavigating && <div className="reader-navigation-status" role="status">Đang chuẩn bị dãy chương mới…</div>}
      {rangeNavigationError && <div className="reader-navigation-error" role="alert">{rangeNavigationError}</div>}

      <header className="reader-header" style={isReadOnly ? { top: "33px" } : undefined}>
        <nav className="reader-home-nav" aria-label="Điều hướng truyện" data-nosnippet>
          <Link className="reader-home-link" to="/" title="Về trang chủ Easy Truyện">
            <span className="reader-brand"><img src="/favicon.ico" alt="" /></span>
            <strong>Easy Truyện</strong>
          </Link>
          <span className="reader-breadcrumb-separator" aria-hidden="true">→</span>
          <Link className="reader-book-link" to={`/truyen/${book.slug}`} title={`Về mục lục ${book.title}`}>
            {book.title}
          </Link>
        </nav>
        <div className="reader-tools">
          <button
            onClick={() => {
              const currentSaved = progressStorage.getReading(book.id);
              const pIndex = currentSaved?.paragraphIndex ?? 0;
              const success = progressStorage.addBookmark({
                id: crypto.randomUUID(),
                bookId: book.id,
                chapterNumber: currentSaved?.chapterNumber ?? chapter.number,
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
          onClose={() => setDrawer(false)}
          onNavigate={goWithoutComplete}
        />
      )}

      <div className="reading-column">
        <article key={`${book.id}:${number}`} lang="vi" aria-label={`Nội dung ${chapters.length} chương`}>
          {chapters.map((displayedChapter, chapterIndex) => (
            <section
              className="reader-chapter-block"
              data-reader-chapter={displayedChapter.number}
              key={displayedChapter.id}
            >
              <div className="chapter-heading">
                {chapterIndex === 0 ? <h1>{displayedChapter.title}</h1> : <h2>{displayedChapter.title}</h2>}
              </div>

              <div className="story-text">
                {displayedChapter.content.map((paragraph, paragraphIndex) => (
                  <p
                    className={paragraphIndex === 0 ? "dropcap" : ""}
                    key={paragraphIndex}
                    data-paragraph-index={paragraphIndex}
                  >
                    {paragraph}
                  </p>
                ))}
              </div>
            </section>
          ))}
        </article>

        <section className="chapter-end">
          <span>ĐÃ HIỂN THỊ ĐẾN CHƯƠNG {chapters[chapters.length - 1].number}</span>
          <h2>{chapters.length > 1 ? `${chapters.length} chương` : chapter.title}</h2>
          <p>Tiến độ đọc đã được lưu tự động.</p>
          <nav className="end-actions reader-range-nav" aria-label="Chuyển nhóm chương phía dưới">
            <a className={!previousNumber ? "disabled" : ""} aria-disabled={!previousNumber} href={previousNumber ? chapterHref(previousNumber) : undefined} onClick={event => handleRangeLink(event, previousNumber, false)}>
              ← <span>{settings.chaptersPerPage > 1 ? `${settings.chaptersPerPage} chương trước` : "Chương trước"}</span>
            </a>
            <button onClick={() => setDrawer(true)}>☷ <span>Mục lục</span></button>
            <a className={!nextNumber ? "disabled" : ""} aria-disabled={!nextNumber} href={nextNumber ? chapterHref(nextNumber) : undefined} onClick={event => handleRangeLink(event, nextNumber, true)}>
              <span>{settings.chaptersPerPage > 1 ? `${settings.chaptersPerPage} chương sau` : "Chương sau"}</span> →
            </a>
          </nav>
        </section>
      </div>
      <nav className="mobile-chapter-nav" aria-label="Chuyển nhóm chương trên thiết bị di động">
        <a className={!previousNumber ? "disabled" : ""} aria-disabled={!previousNumber} href={previousNumber ? chapterHref(previousNumber) : undefined} onClick={event => handleRangeLink(event, previousNumber, false)}>←</a>
        <button onClick={() => setDrawer(true)}>Chương {number}⌄</button>
        <a className={!nextNumber ? "disabled" : ""} aria-disabled={!nextNumber} href={nextNumber ? chapterHref(nextNumber) : undefined} onClick={event => handleRangeLink(event, nextNumber, true)}>→</a>
      </nav>
    </main>
  );
}

interface ReaderSettingsPanelProps {
  settings: ReaderSettings;
  update: (nextSetting: Partial<ReaderSettings>) => void;
}

function ReaderSettingsPanel({ settings, update }: ReaderSettingsPanelProps) {
  const [customCount, setCustomCount] = useState(String(settings.chaptersPerPage));
  const isCustom = settings.chaptersPerPage !== 1 && settings.chaptersPerPage !== 5;
  const applyCustomCount = () => {
    const value = Number(customCount);
    if (Number.isInteger(value) && value >= 1 && value <= 50) update({ chaptersPerPage: value });
    else setCustomCount(String(settings.chaptersPerPage));
  };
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
      <div className="chapter-count-setting">
        <span>Số chương hiển thị</span>
        <div className="chapter-count-options" role="group" aria-label="Số chương hiển thị trên một trang">
          <button className={settings.chaptersPerPage === 1 ? "active" : ""} onClick={() => { setCustomCount("1"); update({ chaptersPerPage: 1 }); }}>1 chương</button>
          <button className={settings.chaptersPerPage === 5 ? "active" : ""} onClick={() => { setCustomCount("5"); update({ chaptersPerPage: 5 }); }}>5 chương</button>
          <button className={isCustom ? "active" : ""} onClick={() => { const value = isCustom ? Math.max(2, Number(customCount) || 10) : 10; setCustomCount(String(value)); update({ chaptersPerPage: value }); }}>Tùy chọn</button>
        </div>
        {isCustom && (
          <label className="chapter-count-custom">
            <span>Nhập từ 1 đến 50</span>
            <input
              type="number"
              min="1"
              max="50"
              inputMode="numeric"
              value={customCount}
              onChange={event => setCustomCount(event.target.value)}
              onBlur={applyCustomCount}
              onKeyDown={event => { if (event.key === "Enter") applyCustomCount(); }}
              aria-label="Số chương tùy chọn"
            />
          </label>
        )}
      </div>
    </div>
  );
}
