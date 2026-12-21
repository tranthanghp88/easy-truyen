export type BookStatus = "ongoing" | "completed";
export type ReaderTheme = "light" | "warm" | "dark" | "midnight";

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
  /** Highest source chapter number. This can be greater than chapterCount for sparse books. */
  totalChapters: number;
  /** Number of chapters that actually exist. Omitted by legacy/static manifests. */
  chapterCount?: number;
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

export interface ReadingProgressV2 {
  bookId: string;
  chapterNumber: number;
  paragraphIndex?: number;
  paragraphOffset?: number;
  paragraphFingerprint?: string;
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

export interface SpeechProgress {
  bookId: string;
  chapterNumber: number;
  paragraphIndex: number;
  paragraphCount: number;
  playbackRate: number;
  autoNext: boolean;
  voiceURI?: string;
  voiceLocale?: string;
  updatedAt: string;
}

export interface ReaderSettings {
  theme: ReaderTheme;
  fontSize: number;
  width: number;
  chaptersPerPage: number;
}

export interface PlayerSettings {
  playbackRate: number;
  autoNext: boolean;
}

export interface Bookmark {
  id: string;
  bookId: string;
  chapterNumber: number;
  paragraphIndex: number;
  note?: string;
  createdAt: string;
}

export interface HistoryEntry {
  bookId: string;
  bookTitle: string;
  bookCover: string;
  bookAuthor: string;
  chapterNumber: number;
  progressPercent: number;
  visitedAt: string;
}

export interface ChapterStatus {
  status: "reading" | "completed";
  updatedAt: string;
}

export type ChapterStatusMap = Record<string, Record<number, ChapterStatus>>;

export interface ThemeTokens {
  appBg: string;
  surface: string;
  surfaceElevated: string;
  textPrimary: string;
  textSecondary: string;
  border: string;
  accent: string;
  accentHover: string;

  readerBg: string;
  readerText: string;
  readerMuted: string;
  readerSelection: string;

  headerBg: string;
  drawerBg: string;
  cardBg: string;

  shadow: string;
  radius: string;
}

export interface ReaderThemeDefinition {
  id: string;
  name: string;
  mode: "light" | "dark";
  tokens: ThemeTokens;
  entitlement?: string;
}

export interface NovelRepository {
  listBooks(): Promise<Book[]>;
  getBook(slug: string): Promise<Book | undefined>;
  listChapters(bookId: string, options: ListChaptersOptions): Promise<ChapterPage>;
  getChapter(bookId: string, chapterNumber: number): Promise<Chapter | undefined>;
  getAdjacentChapters(bookId: string, chapterNumber: number): Promise<{ prev?: ChapterMetadata; next?: ChapterMetadata }>;
  getFirstAudioChapterNumber(bookId: string): Promise<number | undefined>;
  invalidateBook(slug: string): void;
  refreshBook(slug: string): Promise<Book | undefined>;
  clearCatalogCache(slug: string): void;
}
