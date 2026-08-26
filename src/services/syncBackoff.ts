
const BASE_DELAY_MS = 2000;
const MAX_DELAY_MS = 300000; // 5 minutes

export function calculateBackoffDelay(retryCount: number, randomValue?: number): number {
  const exponent = Math.min(30, retryCount); // Avoid integer overflow on Math.pow
  const upperBound = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * Math.pow(2, exponent));
  const rand = randomValue !== undefined ? randomValue : Math.random();
  return Math.floor(rand * upperBound);
}

export function parseRetryAfter(retryAfterHeader: string | null | undefined, nowMs: number): number | null {
  if (!retryAfterHeader) return null;
  const trimmed = retryAfterHeader.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = parseInt(trimmed, 10);
    if (seconds < 0) return null;
    const maxSecondsAllowed = 300;
    const capped = Math.min(seconds, maxSecondsAllowed);
    return capped * 1000;
  }
  
  // Parse as HTTP date
  const parsedDateMs = Date.parse(trimmed);
  if (Number.isNaN(parsedDateMs)) return null;
  const delayMs = parsedDateMs - nowMs;
  if (delayMs < 0) return null;
  const maxDelayAllowedMs = MAX_DELAY_MS;
  return Math.min(delayMs, maxDelayAllowedMs);
}

export function isPermanentError(errorCode: string | number): boolean {
  if (typeof errorCode === "number") {
    // 400 Bad Request, 401 Unauthorized, 403 Forbidden, 422 Unprocessable Entity
    // (but excluding 429 Rate Limit which is temporary)
    return (errorCode >= 400 && errorCode < 500) && errorCode !== 429;
  }
  const cleanCode = errorCode.trim().toLowerCase();
  const PERMANENT_CODES = new Set([
    "invalid_payload",
    "unsupported_domain",
    "bad_request",
    "unauthorized",
    "forbidden",
    "invalid_grant",
    "user_not_found",
  ]);
  return PERMANENT_CODES.has(cleanCode);
}
