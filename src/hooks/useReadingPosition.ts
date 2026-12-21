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
    let activeBlock = blocks[0];
    for (const block of blocks) {
      if (getAbsoluteOffsetTop(block) <= readingLine) activeBlock = block;
      else break;
    }

    const activeNumber = Number(activeBlock.dataset.readerChapter);
    const activeChapter = displayedChapters.find(item => item.number === activeNumber) ?? displayedChapters[0];
    const paragraphs = Array.from(activeBlock.querySelectorAll<HTMLElement>(".story-text [data-paragraph-index]"));
    if (paragraphs.length === 0) return;

    let activeIndex = 0;
    let activeOffset = 0;
    for (let index = 0; index < paragraphs.length; index++) {
      const paragraph = paragraphs[index];
      const top = getAbsoluteOffsetTop(paragraph);
      const height = paragraph.offsetHeight || 1;
      if (top <= readingLine) {
        activeIndex = index;
        activeOffset = Math.min(1, Math.max(0, (readingLine - top) / height));
      } else break;
    }

    const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
    const percent = maxScroll > 0 ? Math.min(100, Math.max(0, scrollY / maxScroll * 100)) : 0;
    const text = paragraphs[activeIndex].innerText || paragraphs[activeIndex].textContent || "";
    setProgressPercent(percent);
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
    lastSavedTime.current = now;
  }, [book, displayedChapters, restoringRef, setProgressPercent]);

  useEffect(() => {
    if (!book || displayedChapters.length === 0) return;
    activeRef.current = true;
    restoringRef.current = true;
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
    let queued = false;
    const onScroll = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; saveProgress(false); });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [book, displayedChapters.length, rangeKey, saveProgress]);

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
