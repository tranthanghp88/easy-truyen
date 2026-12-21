const READER_CONTINUATION_KEY = "novel-reader:reader-document-continuation:v1";
const CONTINUATION_TTL_MS = 30_000;

interface ReaderDocumentContinuation {
  version: 1;
  targetPath: string;
  storageIdentity: string;
  expiresAt: number;
}

let cachedContinuation: ReaderDocumentContinuation | null | undefined;

function readContinuation(): ReaderDocumentContinuation | null {
  if (cachedContinuation !== undefined) return cachedContinuation;
  cachedContinuation = null;
  if (typeof sessionStorage === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(READER_CONTINUATION_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<ReaderDocumentContinuation>;
    if (
      value.version !== 1 ||
      typeof value.targetPath !== "string" ||
      !/^\/truyen\/[^/]+\/chuong-\d+(?:\?[^#]*)?$/.test(value.targetPath) ||
      typeof value.storageIdentity !== "string" ||
      typeof value.expiresAt !== "number" ||
      value.expiresAt <= Date.now()
    ) {
      sessionStorage.removeItem(READER_CONTINUATION_KEY);
      return null;
    }
    cachedContinuation = value as ReaderDocumentContinuation;
    return cachedContinuation;
  } catch {
    return null;
  }
}

export function prepareReaderDocumentNavigation(targetPath: string, storageIdentity: string): boolean {
  if (!/^\/truyen\/[^/]+\/chuong-\d+(?:\?[^#]*)?$/.test(targetPath) || !storageIdentity) return false;
  const continuation: ReaderDocumentContinuation = {
    version: 1,
    targetPath,
    storageIdentity,
    expiresAt: Date.now() + CONTINUATION_TTL_MS,
  };
  cachedContinuation = continuation;
  try {
    sessionStorage.setItem(READER_CONTINUATION_KEY, JSON.stringify(continuation));
    return true;
  } catch {
    return false;
  }
}

export function isReaderDocumentContinuation(targetPath: string, storageIdentity: string): boolean {
  const continuation = readContinuation();
  return Boolean(
    continuation &&
    continuation.targetPath === targetPath &&
    continuation.storageIdentity === storageIdentity &&
    continuation.expiresAt > Date.now()
  );
}

export function isReaderDocumentPath(pathname: string): boolean {
  return /^\/truyen\/[^/]+\/chuong-\d+\/?$/.test(pathname);
}

export const readerDocumentNavigationKey = READER_CONTINUATION_KEY;
