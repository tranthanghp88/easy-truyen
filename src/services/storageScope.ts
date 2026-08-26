export type StorageScope =
  | { kind: "legacy" }
  | { kind: "anonymous" }
  | { kind: "user"; userId: string };

export const STORAGE_DOMAINS = {
  readingV1: "reading-progress:v1",
  reading: "reading-progress:v2",
  audio: "audio-progress:v1",
  speech: "speech-progress:v1",
  settings: "reader-settings:v1",
  playerSettings: "player-settings:v1",
  bookmarks: "bookmarks:v1",
  history: "reading-history:v1",
  chapterStates: "chapter-states:v1",
  theme: "theme:v1",
  versions: "schema-versions:v1",
  journal: "migration-journal:v1",
} as const;

export type StorageDomain = (typeof STORAGE_DOMAINS)[keyof typeof STORAGE_DOMAINS];

let activeScope: StorageScope = { kind: "legacy" };

export function isValidUserId(userId: string): boolean {
  return /^[A-Za-z0-9_-]{1,128}$/.test(userId);
}

export function buildScopedKey(scope: StorageScope, domain: StorageDomain): string {
  if (scope.kind === "legacy") return `novel-reader:${domain}`;
  if (scope.kind === "anonymous") return `novel-reader:anonymous:${domain}`;
  if (!isValidUserId(scope.userId)) throw new Error("Invalid storage user id");
  return `novel-reader:user:${scope.userId}:${domain}`;
}

export function setStorageScope(scope: StorageScope): void {
  if (scope.kind === "user" && !isValidUserId(scope.userId)) {
    throw new Error("Invalid storage user id");
  }
  activeScope = scope;
}

export function getStorageScope(): StorageScope {
  return activeScope;
}

export function activeStorageKey(domain: StorageDomain): string {
  return buildScopedKey(activeScope, domain);
}

export const USER_DATA_DOMAINS: StorageDomain[] = [
  STORAGE_DOMAINS.readingV1,
  STORAGE_DOMAINS.reading,
  STORAGE_DOMAINS.audio,
  STORAGE_DOMAINS.speech,
  STORAGE_DOMAINS.settings,
  STORAGE_DOMAINS.playerSettings,
  STORAGE_DOMAINS.bookmarks,
  STORAGE_DOMAINS.history,
  STORAGE_DOMAINS.chapterStates,
  STORAGE_DOMAINS.theme,
  STORAGE_DOMAINS.versions,
  STORAGE_DOMAINS.journal,
];

