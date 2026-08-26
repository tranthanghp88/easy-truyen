import { isValidUserId } from "./storageScope";
import type { SyncDomain, SyncMutation } from "./syncTypes";

export function isValidUuid(id: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
}

const VALID_DOMAINS: Set<SyncDomain> = new Set([
  "reading-progress",
  "speech-progress",
  "chapter-state",
  "bookmark",
  "reading-history",
  "user-setting",
]);

function hasCircularReferences(obj: unknown): boolean {
  const seen = new Set<object>();
  function detect(val: unknown): boolean {
    if (val && typeof val === "object") {
      if (seen.has(val)) return true;
      seen.add(val);
      for (const child of Object.values(val as Record<string, unknown>)) {
        if (detect(child)) return true;
      }
      seen.delete(val);
    }
    return false;
  }
  return detect(obj);
}

function hasSensitiveKeysOrInvalidValues(obj: unknown): boolean {
  const SENSITIVE_KEYS = new Set([
    "password",
    "token",
    "session",
    "jwt",
    "access_token",
    "refresh_token",
    "error",
    "stack",
    "email",
  ]);
  const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;

  function scan(val: unknown): boolean {
    if (val === null || val === undefined) return false;
    if (typeof val === "number") {
      return Number.isNaN(val) || !Number.isFinite(val);
    }
    if (typeof val === "string") return EMAIL_PATTERN.test(val);
    if (typeof val === "function" || typeof val === "symbol" || typeof val === "bigint") return true;
    if (typeof val === "object") {
      for (const [key, child] of Object.entries(val as Record<string, unknown>)) {
        if (SENSITIVE_KEYS.has(key.toLowerCase())) return true;
        if (scan(child)) return true;
      }
    }
    return false;
  }
  return scan(obj);
}

function isIsoDate(value: unknown): value is string {
  return typeof value === "string" && value.length <= 40 && !Number.isNaN(Date.parse(value));
}

export function validateMutation(mutation: unknown, expectedUserId: string): { isValid: boolean; reason?: string } {
  if (!mutation || typeof mutation !== "object") {
    return { isValid: false, reason: "Mutation must be an object" };
  }

  const candidate = mutation as Partial<SyncMutation>;
  if (candidate.formatVersion !== 1) {
    return { isValid: false, reason: "Invalid formatVersion" };
  }

  if (typeof candidate.mutationId !== "string" || !isValidUuid(candidate.mutationId)) {
    return { isValid: false, reason: "Invalid mutationId UUID" };
  }

  if (typeof candidate.userId !== "string" || !isValidUserId(candidate.userId) || candidate.userId !== expectedUserId) {
    return { isValid: false, reason: "userId mismatch or invalid" };
  }

  if (typeof candidate.deviceId !== "string" || !isValidUuid(candidate.deviceId)) {
    return { isValid: false, reason: "Invalid deviceId UUID" };
  }

  if (!candidate.domain || !VALID_DOMAINS.has(candidate.domain)) {
    return { isValid: false, reason: "Invalid domain" };
  }

  if (candidate.operation !== "upsert" && candidate.operation !== "delete") {
    return { isValid: false, reason: "Invalid operation" };
  }

  if (candidate.status !== "pending" && candidate.status !== "syncing" && candidate.status !== "blocked") {
    return { isValid: false, reason: "Invalid status" };
  }

  if (typeof candidate.entityKey !== "string" || candidate.entityKey.trim() === "" || candidate.entityKey.length > 300 ||
      Array.from(candidate.entityKey).some((character) => character.charCodeAt(0) < 32)) {
    return { isValid: false, reason: "Invalid entityKey" };
  }
  if (candidate.baseServerRevision !== null && (!Number.isInteger(candidate.baseServerRevision) || Number(candidate.baseServerRevision) < 0)) {
    return { isValid: false, reason: "Invalid baseServerRevision" };
  }
  if (!isIsoDate(candidate.createdAt) || !isIsoDate(candidate.updatedAt)) {
    return { isValid: false, reason: "Invalid timestamps" };
  }
  if (!Number.isInteger(candidate.retryCount) || Number(candidate.retryCount) < 0 || Number(candidate.retryCount) > 1000) {
    return { isValid: false, reason: "Invalid retryCount" };
  }
  if (candidate.nextRetryAt !== null && !isIsoDate(candidate.nextRetryAt)) {
    return { isValid: false, reason: "Invalid nextRetryAt" };
  }
  if (candidate.status === "blocked" && !candidate.blockedReason) {
    return { isValid: false, reason: "Blocked mutation requires a reason" };
  }

  // Validate payload
  if (candidate.payload !== undefined) {
    if (hasCircularReferences(candidate.payload)) {
      return { isValid: false, reason: "Payload contains circular references" };
    }

    if (hasSensitiveKeysOrInvalidValues(candidate.payload)) {
      return { isValid: false, reason: "Payload contains sensitive keys, NaN, Infinity, or function values" };
    }

    try {
      const serialized = JSON.stringify(candidate.payload);
      if (new TextEncoder().encode(serialized).length > 32768) {
        return { isValid: false, reason: "Payload exceeds maximum size of 32KB" };
      }
    } catch {
      return { isValid: false, reason: "Payload cannot be serialized to JSON" };
    }
  }

  try {
    if (new TextEncoder().encode(JSON.stringify(candidate)).length > 36 * 1024) {
      return { isValid: false, reason: "Mutation exceeds maximum serialized size" };
    }
  } catch {
    return { isValid: false, reason: "Mutation cannot be serialized" };
  }

  return { isValid: true };
}
