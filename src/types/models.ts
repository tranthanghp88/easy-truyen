export type BookStatus = "ongoing" | "completed";
export type ReaderTheme = "light" | "warm" | "dark";

export interface AudioMetadata { src?: string; duration: number }

export interface ChapterMetadata {
  id: string;
  bookId: string;
  number: number;
  slug: string;
  title: string;
  audio?: AudioMetadata;
}

export interface Chapter extends ChapterMetadata {
  content: string[];
}

export interface Book {
  id: string;
  slug: string;
  title: string;
  author: string;
  description: string;
  cover: string;
  status: BookStatus;
  totalChapters: number;
  tags: string[];
  updatedAt: string;
  hasAudio: boolean;
  color: string;
}

export interface ChapterPage {
  items: ChapterMetadata[];
  total: number;
  offset: number;
  limit: number;
  hasNext: boolean;
}

export interface ListChaptersOptions {
  offset: number;
  limit: number;
  query?: string;
}

export interface ReadingProgress {
  bookId: string;
  chapterNumber: number;
  progressPercent: number;
  updatedAt: string;
}

export interface AudioProgress {
  bookId: string;
  chapterNumber: number;
  currentTime: number;
  duration: number;
  playbackRate: number;
  autoNext: boolean;
  updatedAt: string;
}

export interface ReaderSettings {
  theme: ReaderTheme;
  fontSize: number;
  width: number;
}

export interface PlayerSettings {
  playbackRate: number;
  autoNext: boolean;
}

export interface NovelRepository {
  listBooks(): Promise<Book[]>;
  getBook(slug: string): Promise<Book | undefined>;
  listChapters(bookId: string, options: ListChaptersOptions): Promise<ChapterPage>;
  getChapter(bookId: string, chapterNumber: number): Promise<Chapter | undefined>;
  getAdjacentChapters(bookId: string, chapterNumber: number): Promise<{ prev?: ChapterMetadata; next?: ChapterMetadata }>;
  getFirstAudioChapterNumber(bookId: string): Promise<number | undefined>;
}
