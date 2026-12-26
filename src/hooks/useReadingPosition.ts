import { useCallback, useEffect, useMemo, useRef } from "react";
import { progressStorage } from "../services/storage";
import type { Book, Chapter } from "../types/models";

export function getParagraphFingerprint(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase().slice(0, 120);
}

export function getAbsoluteOffsetTop(el: HTMLElement): number {
  let top = 0;
  let curr: HTMLElement | null = el;
  while (curr) {
    top += curr.offsetTop;
    curr = curr.offsetParent as HTMLElement | null;
  }
  return top;
}

function findLastIndexAtOrBefore(elements: HTMLElement[], readingLine: number): number {
  let low = 0;
  let high = elements.length - 1;
  let best = 0;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (getAbsoluteOffsetTop(elements[mid]) <= readingLine) {
      best = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

interface UseReadingPositionProps {
  book?: Book;
  chapter?: Chapter;
  chapters?: Chapter[];
  restoringRef: React.MutableRefObject<boolean>;
  suppressLeaveSaveRef?: React.MutableRefObject<boolean>;
  setProgressPercent: (percent: number) => void;
}

export function useReadingPosition({ book, chapter, chapters, restoringRef, suppressLeaveSaveRef, setProgressPercent }: UseReadingPositionProps) {
  const lastSavedTime = useRef(0);
  const lastSavedSnapshotRef = useRef<{ chapterNumber: number; paragraphIndex: number; roundedPercent: number } | null>(null);
  const activeRef = useRef(true);
  const displayedChapters = useMemo(() => chapters?.length ? chapters : chapter ? [chapter] : [], [chapter, chapters]);
  const rangeKey = displayedChapters.map(item => item.number).join(",");

  const saveProgress = useCallback((force = false) => {
    if (!book || displayedChapters.length === 0 || restoringRef.current) return;
    const now = Date.now();
    if (!force && now - lastSavedTime.current < 2000) return;

    const blocks = Array.from(document.querySelectorAll<HTMLElement>(".reader-chapter-block[data-reader-chapter]"));
    if (blocks.length === 0) return;
    const scrollY = window.scrollY;
    const readingLine = scrollY + 80;
    const activeBlock = blocks[findLastIndexAtOrBefore(blocks, readingLine)];

    const activeNumber = Number(activeBlock.dataset.readerChapter);
    const activeChapter = displayedChapters.find(item => item.number === activeNumber) ?? displayedChapters[0];
    const paragraphs = Array.from(activeBlock.querySelectorAll<HTMLElement>(".story-text [data-paragraph-index]"));
    if (paragraphs.length === 0) return;

    const activeIndex = findLastIndexAtOrBefore(paragraphs, readingLine);
    const activeParagraph = paragraphs[activeIndex];
    const activeTop = getAbsoluteOffsetTop(activeParagraph);
    const activeHeight = activeParagraph.offsetHeight || 1;
    const activeOffset = activeTop <= readingLine
      ? Math.min(1, Math.max(0, (readingLine - activeTop) / activeHeight))
      : 0;

    const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
    const percent = maxScroll > 0 ? Math.min(100, Math.max(0, scrollY / maxScroll * 100)) : 0;
    const roundedPercent = Math.round(percent);
    setProgressPercent(percent);

    const prevSnapshot = lastSavedSnapshotRef.current;
    if (
      !force &&
      prevSnapshot &&
      prevSnapshot.chapterNumber === activeChapter.number &&
      prevSnapshot.paragraphIndex === activeIndex &&
      prevSnapshot.roundedPercent === roundedPercent
    ) {
      lastSavedTime.current = now;
      return;
    }

    const text = activeParagraph.innerText || activeParagraph.textContent || "";
    progressStorage.saveReading({
      bookId: book.id,
      chapterNumber: activeChapter.number,
      paragraphIndex: activeIndex,
      paragraphOffset: activeOffset,
      paragraphFingerprint: getParagraphFingerprint(text),
      progressPercent: percent,
      updatedAt: new Date().toISOString()
    }, "automatic");
    progressStorage.addHistory({
      bookId: book.id,
      bookTitle: book.title,
      bookCover: book.cover,
      bookAuthor: book.author,
      chapterNumber: activeChapter.number,
      progressPercent: percent
    });
    progressStorage.saveChapterStatus(book.id, activeChapter.number, percent >= 90 && activeChapter === displayedChapters.at(-1) ? "completed" : "reading");
    lastSavedSnapshotRef.current = { chapterNumber: activeChapter.number, paragraphIndex: activeIndex, roundedPercent };
    lastSavedTime.current = now;
  }, [book, displayedChapters, restoringRef, setProgressPercent]);

  useEffect(() => {
    if (!book || displayedChapters.length === 0) return;
    activeRef.current = true;
    restoringRef.current = true;
    lastSavedSnapshotRef.current = null;
    const firstChapter = displayedChapters[0];
    progressStorage.saveChapterStatus(book.id, firstChapter.number, "reading");
    const saved = progressStorage.getReading(book.id);
    const restoreChapter = saved && displayedChapters.some(item => item.number === saved.chapterNumber)
      ? saved.chapterNumber
      : firstChapter.number;
    progressStorage.addHistory({
      bookId: book.id,
      bookTitle: book.title,
      bookCover: book.cover,
      bookAuthor: book.author,
      chapterNumber: restoreChapter,
      progressPercent: saved?.chapterNumber === restoreChapter ? saved.progressPercent : 0
    });

    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!activeRef.current) return;
      const current = progressStorage.getReading(book.id);
      const block = document.querySelector<HTMLElement>(`.reader-chapter-block[data-reader-chapter="${restoreChapter}"]`);
      const paragraphs = Array.from(block?.querySelectorAll<HTMLElement>(".story-text [data-paragraph-index]") ?? []);
      let targetIndex = -1;
      if (current?.chapterNumber === restoreChapter && paragraphs.length > 0) {
        const savedIndex = current.paragraphIndex ?? 0;
        if (current.paragraphFingerprint) {
          const ordered = [savedIndex, ...paragraphs.map((_, index) => index).filter(index => index !== savedIndex)];
          targetIndex = ordered.find(index => index >= 0 && index < paragraphs.length && getParagraphFingerprint(paragraphs[index].innerText || paragraphs[index].textContent || "") === current.paragraphFingerprint) ?? -1;
        } else if (savedIndex < paragraphs.length) targetIndex = savedIndex;
      }
      if (targetIndex >= 0 && current) {
        const target = paragraphs[targetIndex];
        window.scrollTo(0, Math.max(0, getAbsoluteOffsetTop(target) + (target.offsetHeight || 1) * (current.paragraphOffset || 0) - 80));
        setProgressPercent(current.progressPercent);
      } else if (current?.chapterNumber === restoreChapter && current.progressPercent > 0) {
        const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        window.scrollTo(0, maxScroll * Math.min(100, current.progressPercent) / 100);
        setProgressPercent(current.progressPercent);
      } else if (block && restoreChapter !== firstChapter.number) {
        window.scrollTo(0, Math.max(0, getAbsoluteOffsetTop(block) - 80));
      } else {
        window.scrollTo(0, 0);
        setProgressPercent(0);
      }
      setTimeout(() => {
        if (activeRef.current) {
          restoringRef.current = false;
          saveProgress(true);
        }
      }, 100);
    }));
    return () => { activeRef.current = false; };
  }, [book, displayedChapters, rangeKey, restoringRef, saveProgress, setProgressPercent]);

  useEffect(() => {
    if (!book || displayedChapters.length === 0) return;
    let rafId: number | null = null;
    let trailingTimerId: ReturnType<typeof setTimeout> | null = null;
    const scheduleSave = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        saveProgress(false);
      });
    };
    const onScroll = () => {
      if (restoringRef.current) return;
      const elapsed = Date.now() - lastSavedTime.current;
      if (elapsed >= 2000) {
        if (trailingTimerId !== null) {
          clearTimeout(trailingTimerId);
          trailingTimerId = null;
        }
        scheduleSave();
      } else if (trailingTimerId === null) {
        trailingTimerId = setTimeout(() => {
          trailingTimerId = null;
          scheduleSave();
        }, 2000 - elapsed);
      }
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (trailingTimerId !== null) clearTimeout(trailingTimerId);
    };
  }, [book, displayedChapters.length, rangeKey, restoringRef, saveProgress]);

  useEffect(() => {
    let savedWhileLeaving = false;
    const handleLeave = () => {
      if (savedWhileLeaving || suppressLeaveSaveRef?.current || restoringRef.current) return;
      saveProgress(true);
      savedWhileLeaving = true;
    };
    const resetLeaveSave = () => { savedWhileLeaving = false; };
    const handleVisibility = () => {
      if (document.visibilityState === "hidden") handleLeave();
      else resetLeaveSave();
    };
    window.addEventListener("pagehide", handleLeave, { passive: true });
    window.addEventListener("pageshow", resetLeaveSave, { passive: true });
    document.addEventListener("visibilitychange", handleVisibility, { passive: true });
    return () => {
      window.removeEventListener("pagehide", handleLeave);
      window.removeEventListener("pageshow", resetLeaveSave);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [restoringRef, saveProgress, suppressLeaveSaveRef]);

  return { forceSave: () => saveProgress(true) };
}
