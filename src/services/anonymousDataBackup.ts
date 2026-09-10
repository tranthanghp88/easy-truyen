import {
  buildScopedKey,
  isValidUserId,
  isValidDatasetId,
  USER_DATA_DOMAINS,
  type StorageDomain,
  type StorageScope,
} from "./storageScope";
import { generateUuid } from "./syncDevice";
import { canonicalJson } from "./anonymousDataReceipts";

export interface DatasetBackupEnvelope {
  version: 1;
  backupId: string;
  ownerUserId: string;
  datasetId: string;
  createdAt: string;
  expiresAt: string;
  checksum: string;
  entries: Record<string, string>;
  sourceEntries?: Record<string, string>;
  isProtected?: boolean;
}

const BACKUP_PREFIX = "novel-reader:dataset-backup:";
const RESTORE_JOURNAL_PREFIX = "novel-reader:restore-journal:";

import { markSyncRecovery } from "./syncRecovery";

export interface RestoreJournal {
  restoreId: string;
  backupId: string;
  userId: string;
  restoredDatasetId: string;
  plannedKeys?: string[];
  writtenKeys: string[];
  status: "running" | "completed" | "failed" | "rolled-back";
  startedAt: string;
  updatedAt?: string;
}

export function buildBackupKey(userId: string, backupId: string): string {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(backupId)) throw new Error("Invalid backup id");
  return `${BACKUP_PREFIX}${userId}:${backupId}`;
}

export function buildRestoreJournalKey(userId: string, restoreId: string): string {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  return `${RESTORE_JOURNAL_PREFIX}${userId}:${restoreId}`;
}

export function computeChecksum(entries: Record<string, string>): string {
  const sortedKeys = Object.keys(entries).sort();
  let str = "";
  for (const k of sortedKeys) {
    str += `${k}:${entries[k]};`;
  }
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 33) ^ str.charCodeAt(i);
  }
  return (hash >>> 0).toString(16);
}

export function validateBackupEnvelope(raw: unknown, userId: string): DatasetBackupEnvelope {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid dataset backup: not an object");
  }
  const b = raw as Partial<DatasetBackupEnvelope>;
  if (b.version !== 1) throw new Error("Invalid backup envelope version");
  if (typeof b.backupId !== "string" || !b.backupId) throw new Error("Invalid backup id");
  if (typeof b.ownerUserId !== "string" || b.ownerUserId !== userId) {
    throw new Error("Backup owner mismatch");
  }
  if (typeof b.datasetId !== "string" || !isValidDatasetId(b.datasetId)) throw new Error("Invalid backup datasetId");
  if (typeof b.checksum !== "string") throw new Error("Invalid backup checksum");
  if (!b.entries || typeof b.entries !== "object" || Array.isArray(b.entries)) {
    throw new Error("Invalid backup entries");
  }

  // Validate domain allowlist and value types (R2 requirement 2)
  for (const [domain, value] of Object.entries(b.entries)) {
    if (!USER_DATA_DOMAINS.includes(domain as StorageDomain)) {
      throw new Error(`Invalid or disallowed storage domain in backup: ${domain}`);
    }
    if (typeof value !== "string") {
      throw new Error(`Invalid entry value type for domain ${domain} in backup`);
    }
  }

  if (b.sourceEntries !== undefined) {
    if (!b.sourceEntries || typeof b.sourceEntries !== "object" || Array.isArray(b.sourceEntries)) throw new Error("Invalid backup source entries");
    const allowed = new Set(USER_DATA_DOMAINS.flatMap((domain) => [
      buildScopedKey({ kind: "anonymous" }, domain), buildScopedKey({ kind: "legacy" }, domain),
      buildScopedKey({ kind: "local", userId, datasetId: b.datasetId! }, domain),
    ]));
    if (Object.entries(b.sourceEntries).some(([key, value]) => !allowed.has(key) || typeof value !== "string")) throw new Error("Invalid backup source ownership");
  }
  const checksumEntries = b.sourceEntries ? { ...b.entries, "$sources": canonicalJson(b.sourceEntries) } : b.entries;
  if (computeChecksum(checksumEntries) !== b.checksum) {
    throw new Error("Dataset backup checksum verification failed");
  }

  return b as DatasetBackupEnvelope;
}

export function createVerifiedDatasetBackup(
  userId: string,
  datasetId: string,
  sourceScope: StorageScope,
  snapshots?: Array<{ key: string; expectedValue: string | null }>
): DatasetBackupEnvelope {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  if (!isValidDatasetId(datasetId)) throw new Error("Invalid dataset id");

  // Read raw entries from source scope
  const entries: Record<string, string> = snapshots ? consolidateSourceEntries(snapshots) : {};
  for (const domain of USER_DATA_DOMAINS) {
    const key = buildScopedKey(sourceScope, domain);
    const val = localStorage.getItem(key);
    if (!snapshots && val !== null) {
      entries[domain] = val;
    }
  }

  const backupId = `bak-${Date.now()}-${generateUuid().slice(0, 8)}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
  const sourceEntries = snapshots ? Object.fromEntries(snapshots.filter((s) => s.expectedValue !== null).map((s) => [s.key, s.expectedValue!])) : undefined;
  const checksum = computeChecksum(sourceEntries ? { ...entries, "$sources": canonicalJson(sourceEntries) } : entries);

  const envelope: DatasetBackupEnvelope = {
    version: 1,
    backupId,
    ownerUserId: userId,
    datasetId,
    createdAt: now.toISOString(),
    expiresAt,
    checksum,
    entries,
    ...(sourceEntries ? { sourceEntries } : {}),
    isProtected: true,
  };

  validateBackupEnvelope(envelope, userId);

  // Enforce backup count limits (leave room for new backup)
  pruneExcessBackups(userId, 2);

  const backupKey = buildBackupKey(userId, backupId);
  const serialized = JSON.stringify(envelope);

  try {
    localStorage.setItem(backupKey, serialized);
  } catch (err) {
    throw new Error("QuotaExceededError during dataset backup creation", { cause: err });
  }

  // Exact read-back verification
  const readBack = localStorage.getItem(backupKey);
  if (readBack !== serialized) {
    localStorage.removeItem(backupKey);
    throw new Error("Dataset backup verification failed after write");
  }

  return envelope;
}

export function listRestorableDatasetBackups(userId: string): DatasetBackupEnvelope[] {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");

  const backups: DatasetBackupEnvelope[] = [];
  const prefix = `${BACKUP_PREFIX}${userId}:`;

  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key && key.startsWith(prefix)) {
      const raw = localStorage.getItem(key);
      if (raw) {
        try {
          const envelope = validateBackupEnvelope(JSON.parse(raw), userId);
          backups.push(envelope);
        } catch {
          /* invalid backup ignored */
        }
      }
    }
  }

  backups.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return backups;
}

export function restoreDatasetBackup(
  userId: string,
  backupId: string
): { restoredDatasetId: string; targetScope: StorageScope } {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");

  const backupKey = buildBackupKey(userId, backupId);
  const raw = localStorage.getItem(backupKey);

  if (!raw) {
    // Check if backupId exists under another owner
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(BACKUP_PREFIX) && key.endsWith(`:${backupId}`)) {
        throw new Error("Backup owner mismatch");
      }
    }
    throw new Error("Dataset backup not found");
  }

  let envelope: DatasetBackupEnvelope;
  try {
    envelope = validateBackupEnvelope(JSON.parse(raw), userId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Corrupt dataset backup format";
    throw new Error(msg);
  }

  const restoredDatasetId = `ds-${generateUuid()}`;
  const targetScope: StorageScope = { kind: "local", userId, datasetId: restoredDatasetId };

  const plannedKeys: string[] = Object.keys(envelope.entries).map((domain) =>
    buildScopedKey(targetScope, domain as StorageDomain)
  );

  const restoreId = `rst-${Date.now()}-${generateUuid().slice(0, 8)}`;
  const journalKey = buildRestoreJournalKey(userId, restoreId);

  const journal: RestoreJournal = {
    restoreId,
    backupId,
    userId,
    restoredDatasetId,
    plannedKeys,
    writtenKeys: [],
    status: "running",
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  // Write and verify journal before performing any target writes
  const serializedJournal = JSON.stringify(journal);
  try {
    localStorage.setItem(journalKey, serializedJournal);
  } catch (err) {
    throw new Error("QuotaExceededError during restore journal creation", { cause: err });
  }

  if (localStorage.getItem(journalKey) !== serializedJournal) {
    localStorage.removeItem(journalKey);
    throw new Error("Restore journal write verification failed");
  }

  // Write entries into target local scope with exact read-back verification
  const writtenKeys: string[] = [];
  let attemptedKey: string | null = null;
  try {
    for (const [domain, value] of Object.entries(envelope.entries)) {
      const key = buildScopedKey(targetScope, domain as StorageDomain);
      attemptedKey = key;
      localStorage.setItem(key, value);
      if (localStorage.getItem(key) !== value) {
        throw new Error(`Restore read-back failed for key ${key}`);
      }
      writtenKeys.push(key);
      attemptedKey = null;
      journal.writtenKeys = writtenKeys;
      journal.updatedAt = new Date().toISOString();
      const updatedJournal = JSON.stringify(journal);
      localStorage.setItem(journalKey, updatedJournal);
      if (localStorage.getItem(journalKey) !== updatedJournal) {
        throw new Error("Restore journal update verification failed");
      }
    }
    journal.status = "completed";
    journal.updatedAt = new Date().toISOString();
    const finalJournal = JSON.stringify(journal);
    localStorage.setItem(journalKey, finalJournal);
    if (localStorage.getItem(journalKey) !== finalJournal) {
      throw new Error("Restore journal completion verification failed");
    }
  } catch (err) {
    // Rollback written keys and attempted key on error and verify rollback
    journal.status = "failed";
    journal.updatedAt = new Date().toISOString();
    try {
      localStorage.setItem(journalKey, JSON.stringify(journal));
    } catch {
      /* ignore journal update on error path */
    }

    const keysToRollback = Array.from(new Set([...writtenKeys, ...(attemptedKey ? [attemptedKey] : [])]));
    let rollbackFailed = false;
    for (const key of keysToRollback) {
      try {
        localStorage.removeItem(key);
        if (localStorage.getItem(key) !== null) {
          rollbackFailed = true;
        }
      } catch {
        rollbackFailed = true;
      }
    }

    if (rollbackFailed) {
      markSyncRecovery("restore-rollback-failed");
      throw new Error("Restore rollback failed: recovery mode activated");
    }

    throw err;
  }

  return { restoredDatasetId, targetScope };
}

export function recoverInterruptedRestoreJournals(userId: string): void {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  const prefix = `${RESTORE_JOURNAL_PREFIX}${userId}:`;
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  for (const key of keys) {
    const raw = localStorage.getItem(key);
    if (!raw) continue;
    try {
      const journal = JSON.parse(raw) as RestoreJournal;
      if (!journal || journal.userId !== userId || !isValidDatasetId(journal.restoredDatasetId) ||
          typeof journal.restoreId !== "string" || buildRestoreJournalKey(userId, journal.restoreId) !== key ||
          !["running", "failed", "completed", "rolled-back"].includes(journal.status)) {
        throw new Error("Invalid restore journal ownership");
      }
      if (journal.status === "completed" || journal.status === "rolled-back") continue;
      const backupRaw = localStorage.getItem(buildBackupKey(userId, journal.backupId));
      if (!backupRaw) throw new Error("Restore backup is missing; recovery preserved");
      const backup = validateBackupEnvelope(JSON.parse(backupRaw), userId);
      if (backup.backupId !== journal.backupId) throw new Error("Restore backup identity mismatch");
      const scope: StorageScope = { kind: "local", userId, datasetId: journal.restoredDatasetId };
      const expected = new Map(Object.entries(backup.entries).map(([domain, value]) =>
        [buildScopedKey(scope, domain as StorageDomain), value]));
      if (!Array.isArray(journal.plannedKeys) || !Array.isArray(journal.writtenKeys) ||
          journal.plannedKeys.length !== expected.size || new Set(journal.plannedKeys).size !== expected.size ||
          journal.plannedKeys.some((k) => !expected.has(k)) || journal.writtenKeys.some((k) => !expected.has(k))) {
        throw new Error("Invalid restore planned-key allowlist");
      }
      // Validate ALL targets before deletion; preserve edits made after the interrupted restore.
      for (const [target, value] of expected) {
        const actual = localStorage.getItem(target);
        if (actual !== null && actual !== value) throw new Error("Restore target changed; recovery preserved");
      }
      for (const target of expected.keys()) {
        localStorage.removeItem(target);
        if (localStorage.getItem(target) !== null) throw new Error("Restore rollback verification failed");
      }
      journal.status = "rolled-back";
      journal.updatedAt = new Date().toISOString();
      const done = JSON.stringify(journal);
      localStorage.setItem(key, done);
      if (localStorage.getItem(key) !== done) throw new Error("Restore recovery journal verification failed");
    } catch (error) {
      markSyncRecovery("restore-journal-recovery-failed");
      throw error;
    }
  }
}

export function isBackupReferenced(userId: string, backupId: string): boolean {
  const prefix = `novel-reader:migration-manifest:${userId}:`;
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key && key.startsWith(prefix)) {
      const raw = localStorage.getItem(key);
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed?.backupReference === backupId || parsed?.backupId === backupId) {
            return true;
          }
        } catch {
          /* ignore */
        }
      }
    }
  }
  return false;
}

function pruneExcessBackups(userId: string, maxCount: number): void {
  const existing = listRestorableDatasetBackups(userId);
  const eligibleToPrune = existing.filter((b) => !b.isProtected && !isBackupReferenced(userId, b.backupId));

  if (eligibleToPrune.length > maxCount) {
    const toDelete = eligibleToPrune.slice(maxCount);
    for (const b of toDelete) {
      const key = buildBackupKey(userId, b.backupId);
      localStorage.removeItem(key);
    }
  }
}

/** Union readable records; every original raw string also remains in backup.sourceEntries. */
export function consolidateSourceEntries(snapshots: Array<{ key: string; expectedValue: string | null }>): Record<string, string> {
  const output: Record<string, string> = {};
  const choose = (left: unknown, right: unknown): unknown => {
    if (!left || typeof left !== "object" || !right || typeof right !== "object" || Array.isArray(left) || Array.isArray(right)) return right;
    const a = left as Record<string, unknown>, b = right as Record<string, unknown>;
    if (a.isDeleted || b.isDeleted) return b.isDeleted ? b : a;
    if (a.status === "completed" || b.status === "completed") return b.status === "completed" ? b : a;
    for (const field of ["chapterNumber", "paragraphIndex", "progressPercent"]) {
      if (typeof a[field] === "number" && typeof b[field] === "number" && a[field] !== b[field]) return Number(a[field]) > Number(b[field]) ? a : b;
    }
    const dateA = Date.parse(String(a.visitedAt ?? a.clientMutatedAt ?? a.updatedAt ?? ""));
    const dateB = Date.parse(String(b.visitedAt ?? b.clientMutatedAt ?? b.updatedAt ?? ""));
    if (Number.isFinite(dateA) && Number.isFinite(dateB)) return dateA > dateB ? a : b;
    const merged: Record<string, unknown> = { ...a };
    for (const [key, value] of Object.entries(b)) merged[key] = key in merged ? choose(merged[key], value) : value;
    return merged;
  };
  // Legacy first, anonymous last; owned-local is already one combined dataset.
  for (const snapshot of [...snapshots].sort((a, b) => Number(a.key.includes(":anonymous:")) - Number(b.key.includes(":anonymous:")))) {
    if (snapshot.expectedValue === null) continue;
    const domain = USER_DATA_DOMAINS.find((d) => snapshot.key.endsWith(":" + d));
    if (!domain) throw new Error("Unknown source domain");
    const previous = output[domain];
    if (previous === undefined || previous === snapshot.expectedValue) { output[domain] = snapshot.expectedValue; continue; }
    try {
      const a: unknown = JSON.parse(previous), b: unknown = JSON.parse(snapshot.expectedValue);
      if (Array.isArray(a) && Array.isArray(b)) {
        const rows = new Map<string, unknown>();
        for (const row of [...a, ...b]) {
          const item = row as Record<string, unknown> | null;
          const id = item && typeof item === "object" ? item.bookmarkId ?? item.id ?? item.bookId : undefined;
          const key = typeof id === "string" ? id : canonicalJson(row);
          rows.set(key, rows.has(key) ? choose(rows.get(key), row) : row);
        }
        output[domain] = JSON.stringify([...rows.values()]);
      } else output[domain] = JSON.stringify(choose(a, b));
    } catch {
      // Prefer a readable copy; raw corrupt copies are retained with origin in the envelope.
      try { JSON.parse(snapshot.expectedValue); output[domain] = snapshot.expectedValue; } catch { /* retain previous */ }
    }
  }
  return output;
}
