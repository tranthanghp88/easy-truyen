import { useEffect, useState } from "react";
import { novelRepository } from "../data/repository";
import type { Book, Chapter, ChapterPage, ChapterMetadata } from "../types/models";

export function useBooks() {
  const [data, setData] = useState<Book[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    let active = true;
    novelRepository.listBooks()
      .then(res => {
        if (active) {
          setData(res);
          setIsLoading(false);
        }
      })
      .catch(err => {
        if (active) {
          setError(err instanceof Error ? err : new Error(String(err)));
          setIsLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  return { data, isLoading, error };
}

export function useBook(slug?: string) {
  const [book, setBook] = useState<Book | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(Boolean(slug));
  const [error, setError] = useState<Error | null>(null);

  const [prevSlug, setPrevSlug] = useState(slug);
  if (slug !== prevSlug) {
    setPrevSlug(slug);
    setBook(undefined);
    setIsLoading(!!slug);
    setError(null);
  }

  useEffect(() => {
    if (!slug) return;
    let active = true;
    novelRepository.getBook(slug)
      .then(res => {
        if (active) {
          setBook(res);
          setIsLoading(false);
        }
      })
      .catch(err => {
        if (active) {
          setError(err instanceof Error ? err : new Error(String(err)));
          setIsLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [slug]);

  return { book, isLoading, error };
}

export function useChapters(bookId?: string, options?: { offset: number; limit: number; query?: string }) {
  const [chapterPage, setChapterPage] = useState<ChapterPage | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(Boolean(bookId));
  const [error, setError] = useState<Error | null>(null);

  const offset = options?.offset ?? 0;
  const limit = options?.limit ?? 100;
  const query = options?.query;

  const [prevParams, setPrevParams] = useState({ bookId, offset, limit, query });
  if (
    bookId !== prevParams.bookId ||
    offset !== prevParams.offset ||
    limit !== prevParams.limit ||
    query !== prevParams.query
  ) {
    setPrevParams({ bookId, offset, limit, query });
    setChapterPage(undefined);
    setIsLoading(!!bookId);
    setError(null);
  }

  useEffect(() => {
    if (!bookId) return;
    let active = true;
    novelRepository.listChapters(bookId, { offset, limit, query })
      .then(res => {
        if (active) {
          setChapterPage(res);
          setIsLoading(false);
        }
      })
      .catch(err => {
        if (active) {
          setError(err instanceof Error ? err : new Error(String(err)));
          setIsLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [bookId, offset, limit, query]);

  return { chapterPage, isLoading, error };
}

export function useChapter(bookId?: string, chapterNumber?: number) {
  const [chapter, setChapter] = useState<Chapter | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(Boolean(bookId) && chapterNumber !== undefined && Number.isInteger(chapterNumber) && chapterNumber >= 1);
  const [error, setError] = useState<Error | null>(null);

  const isValidNumber = chapterNumber !== undefined && Number.isInteger(chapterNumber) && chapterNumber >= 1;
  const isInvalidNumError = bookId && !isValidNumber && chapterNumber !== undefined && !Number.isNaN(chapterNumber);
  const derivedError = isInvalidNumError ? new Error(`Invalid chapter number: ${chapterNumber}`) : null;

  const [prevParams, setPrevParams] = useState({ bookId, chapterNumber });
  const isIdChanged = bookId !== prevParams.bookId;
  const isNumberChanged = (Number.isNaN(chapterNumber) && Number.isNaN(prevParams.chapterNumber))
    ? false
    : chapterNumber !== prevParams.chapterNumber;

  if (isIdChanged || isNumberChanged) {
    setPrevParams({ bookId, chapterNumber });
    setChapter(undefined);
    setIsLoading(!!bookId && isValidNumber);
    setError(null);
  }

  useEffect(() => {
    if (!bookId || !isValidNumber) return;
    let active = true;
    novelRepository.getChapter(bookId, chapterNumber)
      .then(res => {
        if (active) {
          setChapter(res);
          setIsLoading(false);
        }
      })
      .catch(err => {
        if (active) {
          setError(err instanceof Error ? err : new Error(String(err)));
          setIsLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [bookId, chapterNumber, isValidNumber]);

  return { chapter, isLoading, error: error || derivedError };
}

export function useChapterRange(bookId?: string, startNumber?: number, count = 1, totalChapters?: number, chapterCount?: number) {
  const validStart = startNumber !== undefined && Number.isInteger(startNumber) && startNumber >= 1;
  const pageSize = Math.max(1, count);
  const isSparse = totalChapters !== undefined && chapterCount !== undefined && chapterCount < totalChapters;
  const endNumber = validStart
    ? Math.min(totalChapters ?? startNumber!, startNumber! + pageSize - 1)
    : 0;
  const requestKey = `${bookId ?? ""}:${startNumber ?? ""}:${endNumber}:${pageSize}:${chapterCount ?? ""}`;
  const [result, setResult] = useState<{
    key: string;
    chapters: Chapter[];
    previousNumber?: number;
    nextNumber?: number;
    error: Error | null;
  }>({
    key: "",
    chapters: [],
    error: null
  });

  useEffect(() => {
    if (!bookId || !validStart || startNumber === undefined) return;
    let active = true;
    const load = async () => {
      let numbers: number[];
      let previousNumber: number | undefined;
      let nextNumber: number | undefined;
      if (isSparse) {
        const catalog = await novelRepository.listChapters(bookId, { offset: 0, limit: Math.max(1, chapterCount ?? 1) });
        const startIndex = catalog.items.findIndex(chapter => chapter.number === startNumber);
        if (startIndex < 0) throw new Error(`Chương ${startNumber} không tồn tại trong truyện này.`);
        const selected = catalog.items.slice(startIndex, startIndex + pageSize);
        numbers = selected.map(chapter => chapter.number);
        previousNumber = startIndex > 0
          ? catalog.items[Math.max(0, startIndex - pageSize)]?.number
          : undefined;
        nextNumber = catalog.items[startIndex + selected.length]?.number;
      } else {
        numbers = Array.from({ length: endNumber - startNumber + 1 }, (_, index) => startNumber + index);
        previousNumber = startNumber > 1 ? Math.max(1, startNumber - pageSize) : undefined;
        nextNumber = totalChapters !== undefined && endNumber < totalChapters ? endNumber + 1 : undefined;
      }
      const values = await Promise.all(numbers.map(chapterNumber => novelRepository.getChapter(bookId, chapterNumber)));
      return { numbers, values, previousNumber, nextNumber };
    };
    load()
      .then(({ numbers, values, previousNumber, nextNumber }) => {
        if (!active) return;
        const loaded = values.filter((value): value is Chapter => Boolean(value));
        if (loaded.length !== numbers.length) throw new Error("Một hoặc nhiều chương trong khoảng này chưa có nội dung.");
        setResult({ key: requestKey, chapters: loaded, previousNumber, nextNumber, error: null });
      })
      .catch(err => {
        if (!active) return;
        setResult({ key: requestKey, chapters: [], error: err instanceof Error ? err : new Error(String(err)) });
      });
    return () => { active = false; };
  }, [bookId, startNumber, endNumber, requestKey, validStart, isSparse, chapterCount, pageSize, totalChapters]);

  const isCurrent = result.key === requestKey;
  return {
    chapters: isCurrent ? result.chapters : [],
    previousNumber: isCurrent ? result.previousNumber : undefined,
    nextNumber: isCurrent ? result.nextNumber : undefined,
    isLoading: Boolean(bookId) && validStart && !isCurrent,
    error: isCurrent ? result.error : null
  };
}
export function useAdjacentChapters(bookId?: string, chapterNumber?: number) {
  const [adjacent, setAdjacent] = useState<{ prev?: ChapterMetadata; next?: ChapterMetadata }>({});
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  const isValidNumber = chapterNumber !== undefined && Number.isInteger(chapterNumber) && chapterNumber >= 1;

  const [prevParams, setPrevParams] = useState({ bookId, chapterNumber });
  const isIdChanged = bookId !== prevParams.bookId;
  const isNumberChanged = (Number.isNaN(chapterNumber) && Number.isNaN(prevParams.chapterNumber))
    ? false
    : chapterNumber !== prevParams.chapterNumber;

  if (isIdChanged || isNumberChanged) {
    setPrevParams({ bookId, chapterNumber });
    setAdjacent({});
    setIsLoading(!!bookId && isValidNumber);
    setError(null);
  }

  useEffect(() => {
    if (!bookId || !isValidNumber) return;
    let active = true;
    novelRepository.getAdjacentChapters(bookId, chapterNumber)
      .then(res => {
        if (active) {
          setAdjacent(res);
          setIsLoading(false);
        }
      })
      .catch(err => {
        if (active) {
          setError(err instanceof Error ? err : new Error(String(err)));
          setIsLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [bookId, chapterNumber, isValidNumber]);

  return { ...adjacent, isLoading, error };
}

export function useFirstAudioChapter(bookId?: string) {
  const [chapterNumber, setChapterNumber] = useState<number | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(false);

  const [prevBookId, setPrevBookId] = useState<string | undefined>(bookId);
  if (bookId !== prevBookId) {
    setPrevBookId(bookId);
    setChapterNumber(undefined);
    setIsLoading(!!bookId);
  }

  useEffect(() => {
    if (!bookId) return;
    let active = true;
    novelRepository.getFirstAudioChapterNumber(bookId)
      .then(num => {
        if (active) {
          setChapterNumber(num);
          setIsLoading(false);
        }
      })
      .catch(() => {
        if (active) {
          setIsLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [bookId]);

  return { chapterNumber, isLoading };
}
