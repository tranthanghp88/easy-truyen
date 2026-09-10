import { SyncDomain } from "./syncTypes";

export interface SyncMetadata {
  serverRevision: number | null;
  lastMutationId: string | null;
  lastPulledAt?: string;
  updatedAt: string;
}

export type LocalSyncMetadataRegistry = Record<string, SyncMetadata>; // key: scopedEntityKey

export interface UnresolvedRecord {
  id: string; // unique UUID for the unresolved record
  operationId?: string;
  datasetId?: string;
  payloadFormat?: "local" | "wire";
  mutationId?: string;
  domain: SyncDomain;
  bookId: string;
  chapterNumber: number;
  operation: "upsert" | "delete";
  payload: unknown;
  createdAt: string;
}

export interface ReadingProgressPayload {
  chapterId: string;
  chapterNumber: number;
  progressPercent: number;
  paragraphIndex: number;
  paragraphOffset: number;
  paragraphFingerprint: string;
  clientMutatedAt: string;
  isExplicitJump?: boolean;
}

export interface SpeechProgressPayload {
  chapterId: string;
  chapterNumber: number;
  paragraphIndex: number;
  paragraphCount: number;
  playbackRate: number;
  autoNext: boolean;
  clientMutatedAt: string;
  voiceLocale: string;
  isExplicitJump?: boolean;
}

export interface ChapterStatePayload {
  chapterId: string;
  chapterNumber: number;
  status: "reading" | "completed";
}

export interface BookmarkPayload {
  bookmarkId: string;
  bookId: string;
  chapterId: string;
  chapterNumber: number;
  paragraphIndex: number;
  note: string;
  createdAt: string;
  isDeleted: boolean;
}

export interface ReadingHistoryPayload {
  bookTitle: string;
  bookCover: string;
  bookAuthor: string;
  chapterId: string;
  chapterNumber: number;
  progressPercent: number;
  visitedAt: string;
}

export interface UserSettingPayload {
  settingKey: "fontSize" | "theme" | "width" | "preferredVoiceLocale";
  settingValue: unknown;
  clientMutatedAt: string;
}
