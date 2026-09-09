export type StorageScope =
  | { kind: "legacy" }
  | { kind: "anonymous" }
  | { kind: "user"; userId: string }
  | { kind: "local"; userId: string; datasetId: string };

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

export function isValidDatasetId(datasetId: string): boolean {
  return /^[A-Za-z0-9_-]{1,128}$/.test(datasetId);
}

export function buildLocalScopedKey(userId: string, datasetId: string, domain: StorageDomain): string {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  if (!isValidDatasetId(datasetId)) throw new Error("Invalid dataset id");
  return `novel-reader:local:${userId}:${datasetId}:${domain}`;
}

export function buildScopedKey(scope: StorageScope, domain: StorageDomain): string {
  if (scope.kind === "legacy") return `novel-reader:${domain}`;
  if (scope.kind === "anonymous") return `novel-reader:anonymous:${domain}`;
  if (scope.kind === "local") {
    return buildLocalScopedKey(scope.userId, scope.datasetId, domain);
  }
  if (!isValidUserId(scope.userId)) throw new Error("Invalid storage user id");
  return `novel-reader:user:${scope.userId}:${domain}`;
}

export function getScopeIdentity(scope: StorageScope): string {
  if (scope.kind === "legacy") return "legacy";
  if (scope.kind === "anonymous") return "anonymous";
  if (scope.kind === "user") return `user:${scope.userId}`;
  return `local:${scope.userId}:${scope.datasetId}`;
}

export function notifyStorageScopeSelectionChanged(): void {
  if (
    typeof window !== "undefined" &&
    typeof window.dispatchEvent === "function" &&
    typeof CustomEvent !== "undefined"
  ) {
    window.dispatchEvent(new CustomEvent("storage-scope-changed"));
  }
}

export function setStorageScope(scope: StorageScope): void {
  if (scope.kind === "user" && !isValidUserId(scope.userId)) {
    throw new Error("Invalid storage user id");
  }
  if (scope.kind === "local") {
    if (!isValidUserId(scope.userId)) throw new Error("Invalid storage user id");
    if (!isValidDatasetId(scope.datasetId)) throw new Error("Invalid dataset id");
  }
  activeScope = scope;
  if (
    typeof window !== "undefined" &&
    typeof window.dispatchEvent === "function" &&
    typeof CustomEvent !== "undefined"
  ) {
    window.dispatchEvent(new CustomEvent("novel-storage-scope", { detail: { scope, identity: getScopeIdentity(scope) } }));
  }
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

export function getActiveLocalDatasetId(userId: string): string | null {
  if (!isValidUserId(userId)) return null;
  return localStorage.getItem(`novel-reader:active-local-dataset:${userId}`);
}

export function setActiveLocalDatasetId(userId: string, datasetId: string | null): void {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  const key = `novel-reader:active-local-dataset:${userId}`;
  if (datasetId === null) {
    localStorage.removeItem(key);
  } else {
    if (!isValidDatasetId(datasetId)) throw new Error("Invalid dataset id");
    localStorage.setItem(key, datasetId);
  }
  notifyStorageScopeSelectionChanged();
}
