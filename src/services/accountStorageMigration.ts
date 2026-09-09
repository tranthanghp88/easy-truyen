import {
  buildScopedKey,
  STORAGE_DOMAINS,
  USER_DATA_DOMAINS,
  type StorageDomain,
} from "./storageScope";
import { readProvenance, writeProvenance } from "./anonymousDataMigration";
import { generateUuid } from "./syncDevice";

const MIGRATION_STATE_KEY = "novel-reader:scope-migration:v1";
const BACKUP_PREFIX = "novel-reader:scope-backup:";

export type ScopeMigrationResult =
  | { status: "completed" | "already-completed" | "nothing-to-migrate"; backupKey?: string }
  | { status: "target-conflict"; domains: StorageDomain[] };

interface ScopeMigrationJournal {
  migrationId: string;
  status: "running" | "completed" | "failed";
  backupKey: string;
  backupChecksum: string;
  startedAt: string;
}

interface ScopeBackup {
  formatVersion: 1;
  createdAt: string;
  entries: Record<string, string | null>;
  checksum: string;
}

function checksum(entries: Record<string, string | null>): string {
  const source = Object.keys(entries).sort().map((key) => `${key}:${entries[key]}`).join("|");
  let hash = 5381;
  for (let i = 0; i < source.length; i += 1) hash = (hash * 33) ^ source.charCodeAt(i);
  return String(hash >>> 0);
}

function parseJournal(): ScopeMigrationJournal | undefined {
  const raw = localStorage.getItem(MIGRATION_STATE_KEY);
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as ScopeMigrationJournal;
    return value && typeof value.backupKey === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

function restoreBackup(journal: ScopeMigrationJournal): void {
  const raw = localStorage.getItem(journal.backupKey);
  if (!raw) throw new Error("Scope migration backup is missing");
  const backup = JSON.parse(raw) as ScopeBackup;
  if (backup.checksum !== journal.backupChecksum || checksum(backup.entries) !== journal.backupChecksum) {
    throw new Error("Scope migration backup checksum mismatch");
  }
  for (const [key, value] of Object.entries(backup.entries)) {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  }
}

function pruneScopeBackups(): void {
  const now = Date.now();
  const maximumAge = 30 * 24 * 60 * 60 * 1000;
  const backups: Array<{ key: string; createdAt: number }> = [];
  const expired: string[] = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (!key?.startsWith(BACKUP_PREFIX)) continue;
    let createdAt = 0;
    try {
      createdAt = Date.parse((JSON.parse(localStorage.getItem(key) || "null") as ScopeBackup | null)?.createdAt || "") || 0;
    } catch { /* malformed backups are treated as oldest */ }
    if (!createdAt || now - createdAt > maximumAge) expired.push(key);
    else backups.push({ key, createdAt });
  }
  for (const key of expired) localStorage.removeItem(key);
  backups.sort((a, b) => b.createdAt - a.createdAt);
  for (const stale of backups.slice(2)) localStorage.removeItem(stale.key);
}

export function migrateLegacyStorageToAnonymous(): ScopeMigrationResult {
  const priorJournal = parseJournal();
  if (priorJournal?.status === "completed") return { status: "already-completed", backupKey: priorJournal.backupKey };
  if (priorJournal?.status === "running") {
    restoreBackup(priorJournal);
    localStorage.setItem(MIGRATION_STATE_KEY, JSON.stringify({ ...priorJournal, status: "failed" }));
    throw new Error("Interrupted account storage migration was rolled back");
  }
  if (priorJournal?.status === "failed") {
    throw new Error("Account storage migration is locked in recovery mode");
  }

  const sources = USER_DATA_DOMAINS.map((domain) => ({
    domain,
    source: buildScopedKey({ kind: "legacy" }, domain),
    target: buildScopedKey({ kind: "anonymous" }, domain),
  })).filter(({ source }) => localStorage.getItem(source) !== null);

  if (sources.length === 0) return { status: "nothing-to-migrate" };
  const conflicts = sources.filter(({ target }) => localStorage.getItem(target) !== null).map(({ domain }) => domain);
  if (conflicts.length > 0) return { status: "target-conflict", domains: conflicts };

  const entries: Record<string, string | null> = {};
  for (const { source, target } of sources) {
    entries[source] = localStorage.getItem(source);
    entries[target] = localStorage.getItem(target);
  }
  entries[MIGRATION_STATE_KEY] = localStorage.getItem(MIGRATION_STATE_KEY);

  const backupChecksum = checksum(entries);
  const backupKey = `${BACKUP_PREFIX}${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const backup: ScopeBackup = { formatVersion: 1, createdAt: new Date().toISOString(), entries, checksum: backupChecksum };
  pruneScopeBackups();
  localStorage.setItem(backupKey, JSON.stringify(backup));
  const verified = JSON.parse(localStorage.getItem(backupKey) || "null") as ScopeBackup | null;
  if (!verified || verified.checksum !== backupChecksum || checksum(verified.entries) !== backupChecksum) {
    throw new Error("Unable to verify account storage backup");
  }

  const journal: ScopeMigrationJournal = {
    migrationId: typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}`,
    status: "running",
    backupKey,
    backupChecksum,
    startedAt: new Date().toISOString(),
  };
  localStorage.setItem(MIGRATION_STATE_KEY, JSON.stringify(journal));

  try {
    for (const { source, target } of sources) {
      const raw = localStorage.getItem(source);
      if (raw !== null) localStorage.setItem(target, raw);
      if (localStorage.getItem(target) !== raw) throw new Error(`Verification failed for ${target}`);
    }
    const currentProv = readProvenance();
    const datasetId = currentProv?.datasetId || `ds-${generateUuid()}`;
    writeProvenance({
      version: 1,
      datasetId,
      legacyMigratedAt: new Date().toISOString(),
    });
    localStorage.setItem(MIGRATION_STATE_KEY, JSON.stringify({ ...journal, status: "completed" }));
    return { status: "completed", backupKey };
  } catch (error) {
    restoreBackup(journal);
    localStorage.setItem(MIGRATION_STATE_KEY, JSON.stringify({ ...journal, status: "failed" }));
    throw error;
  }
}

export const scopeMigrationKeys = {
  state: MIGRATION_STATE_KEY,
  backupPrefix: BACKUP_PREFIX,
  legacyReading: buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.reading),
};
