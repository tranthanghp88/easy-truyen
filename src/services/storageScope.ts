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

export function buildOutboxMetadataKey(userId: string): string {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  return `novel-reader:user:${userId}:sync-outbox:v1`;
}

export function buildMutationKey(userId: string, mutationId: string): string {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(mutationId)) throw new Error("Invalid mutation id");
  return `novel-reader:user:${userId}:sync-outbox:v1:mutation:${mutationId}`;
}

export function buildTransactionKey(userId: string, transactionId: string): string {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(transactionId)) throw new Error("Invalid transaction id");
  return `novel-reader:user:${userId}:sync-transaction:v1:${transactionId}`;
}

export function buildProcessingLeaseKey(userId: string): string {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  return `novel-reader:user:${userId}:sync-lease:v1`;
}

export function buildWriteLeaseKey(userId: string): string {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  return `novel-reader:user:${userId}:sync-write-lock:v1`;
}
