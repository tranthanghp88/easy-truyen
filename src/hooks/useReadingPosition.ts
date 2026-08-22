import { useEffect, useRef, useCallback } from "react";
import { progressStorage } from "../services/storage";
import type { Book, Chapter } from "../types/models";

// Fingerprint builder (normalized 120 characters)
export function getParagraphFingerprint(text: string): string {
  const normalized = text
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
  return normalized.slice(0, 120);
}

// Absolute offset top helper
export function getAbsoluteOffsetTop(el: HTMLElement): number {
  let top = 0;
  let curr = el;
  while (curr) {
    top += curr.offsetTop;
    curr = curr.offsetParent as HTMLElement;
  }
  return top;
}

interface UseReadingPositionProps {
  book?: Book;
  chapter?: Chapter;
  restoringRef: React.MutableRefObject<boolean>;
  setProgressPercent: (percent: number) => void;
}

export function useReadingPosition({
  book,
  chapter,
  restoringRef,
  setProgressPercent
}: UseReadingPositionProps) {
  const lastSavedTime = useRef<number>(0);
  const activeRef = useRef<boolean>(true);

  // Throttled save function
  const saveProgress = useCallback((force = false) => {
    if (!book || !chapter || restoringRef.current) return;
    const now = Date.now();

    // Throttle: 2 seconds limit, unless forced
    if (!force && now - lastSavedTime.current < 2000) return;

    const paragraphs = document.querySelectorAll(".story-text [data-paragraph-index]");
    if (paragraphs.length === 0) return;

    const scrollY = window.scrollY;
    const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
    const percent = maxScroll > 0 ? Math.min(100, Math.max(0, scrollY / maxScroll * 100)) : 0;

    let activeIndex = 0;
    let activeOffset = 0;
    const headerHeight = 80;

    for (let i = 0; i < paragraphs.length; i++) {
      const p = paragraphs[i] as HTMLElement;
      const top = getAbsoluteOffsetTop(p);
      const height = p.offsetHeight || 1;

      if (top <= scrollY + headerHeight) {
        activeIndex = i;
        // Calculate offset ratio inside the block (0..1)
        activeOffset = Math.min(1, Math.max(0, (scrollY + headerHeight - top) / height));
      } else {
        break;
      }
    }

    const activeEl = paragraphs[activeIndex] as HTMLElement;
    const text = activeEl.innerText || activeEl.textContent || "";
    const fingerprint = getParagraphFingerprint(text);

    setProgressPercent(percent);

    progressStorage.saveReading({
      bookId: book.id,
      chapterNumber: chapter.number,
      paragraphIndex: activeIndex,
      paragraphOffset: activeOffset,
      paragraphFingerprint: fingerprint,
      progressPercent: percent,
      updatedAt: new Date().toISOString()
    });

    progressStorage.addHistory({
      bookId: book.id,
      bookTitle: book.title,
      bookCover: book.cover,
      bookAuthor: book.author,
      chapterNumber: chapter.number,
      progressPercent: percent
    });

    // Mark chapter status
    if (percent >= 90) {
      progressStorage.saveChapterStatus(book.id, chapter.number, "completed");
    } else {
      progressStorage.saveChapterStatus(book.id, chapter.number, "reading");
    }

    lastSavedTime.current = now;
  }, [book, chapter, restoringRef, setProgressPercent]);

  // Restore scroll position
  useEffect(() => {
    if (!book || !chapter) return;
    activeRef.current = true;
    restoringRef.current = true;

    // Set chapter status to reading when opened
    progressStorage.saveChapterStatus(book.id, chapter.number, "reading");

    const initialSaved = progressStorage.getReading(book.id);
    const initialPercent = (initialSaved && initialSaved.chapterNumber === chapter.number) ? initialSaved.progressPercent : 0;

    // Add history entry
    progressStorage.addHistory({
      bookId: book.id,
      bookTitle: book.title,
      bookCover: book.cover,
      bookAuthor: book.author,
      chapterNumber: chapter.number,
      progressPercent: initialPercent
    });

    // Wait 2 requestAnimationFrame cycles for layout stabilization
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (!activeRef.current) return;

        const saved = progressStorage.getReading(book.id);
        const paragraphs = document.querySelectorAll(".story-text [data-paragraph-index]");

        if (saved && saved.chapterNumber === chapter.number && paragraphs.length > 0) {
          let targetIndex = -1;
          const headerHeight = 80;

          // 1. Try restoring by fingerprint match
          if (saved.paragraphFingerprint && saved.paragraphIndex !== undefined) {
            const savedIndex = saved.paragraphIndex;
            // Check original index
            if (savedIndex < paragraphs.length) {
              const p = paragraphs[savedIndex] as HTMLElement;
              const fp = getParagraphFingerprint(p.innerText || p.textContent || "");
              if (fp === saved.paragraphFingerprint) {
                targetIndex = savedIndex;
              }
            }

            // 2. Scan neighborhood: ± 10 blocks
            if (targetIndex === -1) {
              const start = Math.max(0, savedIndex - 10);
              const end = Math.min(paragraphs.length - 1, savedIndex + 10);
              for (let i = start; i <= end; i++) {
                const p = paragraphs[i] as HTMLElement;
                const fp = getParagraphFingerprint(p.innerText || p.textContent || "");
                if (fp === saved.paragraphFingerprint) {
                  targetIndex = i;
                  break;
                }
              }
            }

            // 3. Scan whole chapter
            if (targetIndex === -1) {
              for (let i = 0; i < paragraphs.length; i++) {
                const p = paragraphs[i] as HTMLElement;
                const fp = getParagraphFingerprint(p.innerText || p.textContent || "");
                if (fp === saved.paragraphFingerprint) {
                  targetIndex = i;
                  break;
                }
              }
            }
          } else if (saved.paragraphIndex !== undefined && saved.paragraphIndex < paragraphs.length) {
            // Index match only (no fingerprint)
            targetIndex = saved.paragraphIndex;
          }

          // 4. Restore scroll coordinates
          if (targetIndex !== -1) {
            const targetEl = paragraphs[targetIndex] as HTMLElement;
            const top = getAbsoluteOffsetTop(targetEl);
            const height = targetEl.offsetHeight || 1;
            const offsetRatio = saved.paragraphOffset || 0;

            // Calculate final scroll position based on paragraph top + offset ratio within the block
            const scrollToY = Math.max(0, top + height * offsetRatio - headerHeight);
            window.scrollTo(0, scrollToY);
            setProgressPercent(saved.progressPercent);
          } else {
            // 5. Fallback: Scroll position based on progressPercent V1
            const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
            if (maxScroll > 0) {
              window.scrollTo(0, maxScroll * (saved.progressPercent / 100));
            }
            setProgressPercent(saved.progressPercent);
          }
        } else {
          // New chapter or no saved progress
          window.scrollTo(0, 0);
          setProgressPercent(0);
          progressStorage.saveReading({
            bookId: book.id,
            chapterNumber: chapter.number,
            progressPercent: 0,
            updatedAt: new Date().toISOString()
          });
        }

        // 100ms buffer for font/viewport stabilize
        setTimeout(() => {
          if (activeRef.current) {
            restoringRef.current = false;
            // Immediate save to capture initial V2 fingerprint structure
            saveProgress(true);
          }
        }, 100);
      });
    });

    return () => {
      activeRef.current = false;
    };
  }, [book, chapter, restoringRef, setProgressPercent, saveProgress]);

  // Scroll listener to trigger throttled saves
  useEffect(() => {
    if (!book || !chapter) return;
    let queued = false;

    const onScroll = () => {
      if (!queued) {
        queued = true;
        requestAnimationFrame(() => {
          queued = false;
          saveProgress(false);
        });
      }
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [book, chapter, saveProgress]);

  // Force-save triggers on navigation/visibility change
  useEffect(() => {
    const handleLeave = () => {
      saveProgress(true);
    };

    const handleVisibility = () => {
      if (document.visibilityState === "hidden") {
        saveProgress(true);
      }
    };

    window.addEventListener("pagehide", handleLeave, { passive: true });
    window.addEventListener("beforeunload", handleLeave, { passive: true });
    document.addEventListener("visibilitychange", handleVisibility, { passive: true });

    return () => {
      window.removeEventListener("pagehide", handleLeave);
      window.removeEventListener("beforeunload", handleLeave);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [saveProgress]);

  return { forceSave: () => saveProgress(true) };
}
