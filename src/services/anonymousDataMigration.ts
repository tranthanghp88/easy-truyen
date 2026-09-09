import {
  buildScopedKey,
  buildLocalScopedKey,
  isValidUserId,
  isValidDatasetId,
  STORAGE_DOMAINS,
  USER_DATA_DOMAINS,
  type StorageDomain,
  type StorageScope,
  getActiveLocalDatasetId,
  setActiveLocalDatasetId,
  notifyStorageScopeSelectionChanged,
} from "./storageScope";
import { isValidUuid, validateMutation } from "./syncValidators";
import { generateUuid, getOrInitializeDeviceId } from "./syncDevice";
import { getAuthGeneration } from "./syncTab";
import { createVerifiedDatasetBackup } from "./anonymousDataBackup";
import { buildAnonymousMergePlan } from "./anonymousDataMerge";
import { commitMigrationBatch } from "./syncTransaction";
import { getAllMutationsForUser, notifyOutboxChanged } from "./syncOutbox";

export type RecordDispositionStatus =
  | "compatible"
  | "unresolved"
  | "local-only"
  | "corrupt";

export interface RecordDisposition {
  domain: string;
  entityKey: string;
  status: RecordDispositionStatus;
  reason?: string;
}

export interface AnonymousDatasetInspection {
  datasetId: string;
  hasData: boolean;
  datasetSource: "legacy" | "anonymous" | "both" | "none";
  recordCounts: Record<string, number>;
  dispositions: RecordDisposition[];
  rawByteCount: number;
}

export type MigrationStatus =
  | "discovering"
  | "awaiting-choice"
  | "preparing"
  | "importing"
  | "pending-sync"
  | "completed"
  | "deferred"
  | "needs-attention"
  | "recovery";

import type { SyncMutation } from "./syncTypes";

export type MigrationConsent = "merge" | "use-cloud" | "keep-local";

export interface MigrationManifest {
  version: 1;
  operationId: string;
  datasetId: string;
  userId: string;
  sourceChecksum: string;
  sourceVersion: number;
  consent: MigrationConsent;
  status: MigrationStatus;
  recordDispositions: RecordDisposition[];
  enqueuedMutationIds: string[];
  intents?: SyncMutation[];
  sourceSnapshots?: SourceKeySnapshot[];
  backupReference?: string;
  createdAt: string;
  updatedAt: string;
}

const MANIFEST_PREFIX = "novel-reader:migration-manifest:";
const DEFERRED_KEY_PREFIX = "novel-reader:deferred-dataset:";
const PROVENANCE_KEY = "novel-reader:anonymous-provenance:v1";

export interface AnonymousProvenance {
  version: 1;
  claimedByUserId?: string;
  datasetId: string;
  legacyMigratedAt?: string;
  claimedAt?: string;
}

export function buildManifestKey(userId: string, datasetId: string): string {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  if (!isValidDatasetId(datasetId)) throw new Error("Invalid dataset id");
  return `${MANIFEST_PREFIX}${userId}:${datasetId}`;
}

export function buildDeferredDatasetKey(userId: string, datasetId: string): string {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  if (!isValidDatasetId(datasetId)) throw new Error("Invalid dataset id");
  return `${DEFERRED_KEY_PREFIX}${userId}:${datasetId}`;
}

export function clearDeferredDatasetMarker(userId: string, datasetId: string): void {
  if (!isValidUserId(userId) || !isValidDatasetId(datasetId)) return;
  localStorage.removeItem(buildDeferredDatasetKey(userId, datasetId));
}

export function inspectAnonymousDataset(): AnonymousDatasetInspection {
  const legacyKey = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.reading);
  const anonKey = buildScopedKey({ kind: "anonymous" }, STORAGE_DOMAINS.reading);

  const legacyV1Key = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.readingV1);
  const anonV1Key = buildScopedKey({ kind: "anonymous" }, STORAGE_DOMAINS.readingV1);

  const legacySpeech = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.speech);
  const anonSpeech = buildScopedKey({ kind: "anonymous" }, STORAGE_DOMAINS.speech);

  const legacyBookmarks = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.bookmarks);
  const anonBookmarks = buildScopedKey({ kind: "anonymous" }, STORAGE_DOMAINS.bookmarks);

  const legacyHistory = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.history);
  const anonHistory = buildScopedKey({ kind: "anonymous" }, STORAGE_DOMAINS.history);

  const legacySettings = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.settings);
  const anonSettings = buildScopedKey({ kind: "anonymous" }, STORAGE_DOMAINS.settings);

  const legacyTheme = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.theme);
  const anonTheme = buildScopedKey({ kind: "anonymous" }, STORAGE_DOMAINS.theme);

  const legacyChapters = buildScopedKey({ kind: "legacy" }, STORAGE_DOMAINS.chapterStates);
  const anonChapters = buildScopedKey({ kind: "anonymous" }, STORAGE_DOMAINS.chapterStates);

  let hasLegacy = false;
  let hasAnon = false;
  let totalBytes = 0;
  const dispositions: RecordDisposition[] = [];

  const counts = {
    readingProgress: 0,
    speechProgress: 0,
    bookmarks: 0,
    history: 0,
    settings: 0,
    chapterStates: 0,
  };

  // Inspect reading progress
  for (const [key, isLegacy] of [[anonKey, false], [legacyKey, true], [anonV1Key, false], [legacyV1Key, true]] as [string, boolean][]) {
    const raw = localStorage.getItem(key);
    if (raw) {
      // If legacy and anon keys contain identical content (copied), do not double-count
      if (isLegacy && localStorage.getItem(anonKey) === raw) {
        hasLegacy = true;
        continue;
      }
      if (isLegacy) hasLegacy = true; else hasAnon = true;
      totalBytes += raw.length;
      try {
        const parsed = JSON.parse(raw);
        if (typeof parsed === "object" && parsed !== null) {
          for (const [bookId, val] of Object.entries(parsed)) {
            counts.readingProgress += 1;
            dispositions.push({
              domain: "reading-progress",
              entityKey: bookId,
              status: typeof val === "object" && val !== null ? "compatible" : "corrupt",
            });
          }
        }
      } catch {
        dispositions.push({ domain: "reading-progress", entityKey: "raw", status: "corrupt", reason: "Invalid JSON" });
      }
    }
  }

  // Inspect speech progress
  for (const [key, isLegacy] of [[anonSpeech, false], [legacySpeech, true]] as [string, boolean][]) {
    const raw = localStorage.getItem(key);
    if (raw) {
      if (isLegacy && localStorage.getItem(anonSpeech) === raw) {
        hasLegacy = true;
        continue;
      }
      if (isLegacy) hasLegacy = true; else hasAnon = true;
      totalBytes += raw.length;
      try {
        const parsed = JSON.parse(raw);
        if (typeof parsed === "object" && parsed !== null) {
          for (const bookId of Object.keys(parsed)) {
            counts.speechProgress += 1;
            dispositions.push({
              domain: "speech-progress",
              entityKey: bookId,
              status: "local-only",
              reason: "Device-specific speech settings",
            });
          }
        }
      } catch {
        dispositions.push({ domain: "speech-progress", entityKey: "raw", status: "corrupt" });
      }
    }
  }

  // Inspect bookmarks
  for (const [key, isLegacy] of [[anonBookmarks, false], [legacyBookmarks, true]] as [string, boolean][]) {
    const raw = localStorage.getItem(key);
    if (raw) {
      if (isLegacy && localStorage.getItem(anonBookmarks) === raw) {
        hasLegacy = true;
        continue;
      }
      if (isLegacy) hasLegacy = true; else hasAnon = true;
      totalBytes += raw.length;
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            counts.bookmarks += 1;
            const bId = item?.id || item?.bookmarkId;
            const isUuid = typeof bId === "string" && isValidUuid(bId);
            dispositions.push({
              domain: "bookmark",
              entityKey: String(bId || "unknown"),
              status: isUuid ? "compatible" : "local-only",
              reason: isUuid ? undefined : "Bookmark ID is not valid UUID v4",
            });
          }
        }
      } catch {
        dispositions.push({ domain: "bookmark", entityKey: "raw", status: "corrupt" });
      }
    }
  }

  // Inspect history
  for (const [key, isLegacy] of [[anonHistory, false], [legacyHistory, true]] as [string, boolean][]) {
    const raw = localStorage.getItem(key);
    if (raw) {
      if (isLegacy && localStorage.getItem(anonHistory) === raw) {
        hasLegacy = true;
        continue;
      }
      if (isLegacy) hasLegacy = true; else hasAnon = true;
      totalBytes += raw.length;
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            counts.history += 1;
            dispositions.push({
              domain: "reading-history",
              entityKey: String(item?.bookId || "unknown"),
              status: item?.bookId ? "compatible" : "corrupt",
            });
          }
        }
      } catch {
        dispositions.push({ domain: "reading-history", entityKey: "raw", status: "corrupt" });
      }
    }
  }

  // Inspect settings & theme
  for (const [key, isLegacy] of [[anonSettings, false], [legacySettings, true], [anonTheme, false], [legacyTheme, true]] as [string, boolean][]) {
    const raw = localStorage.getItem(key);
    if (raw) {
      if (!isLegacy && key === anonTheme && (raw === "light" || raw === '"light"')) {
        continue;
      }
      if (isLegacy) hasLegacy = true; else hasAnon = true;
      totalBytes += raw.length;
      counts.settings += 1;
      dispositions.push({ domain: "user-setting", entityKey: key, status: "compatible" });
    }
  }

  // Inspect chapter states
  for (const [key, isLegacy] of [[anonChapters, false], [legacyChapters, true]] as [string, boolean][]) {
    const raw = localStorage.getItem(key);
    if (raw) {
      if (isLegacy && localStorage.getItem(anonChapters) === raw) {
        hasLegacy = true;
        continue;
      }
      if (isLegacy) hasLegacy = true; else hasAnon = true;
      totalBytes += raw.length;
      try {
        const parsed = JSON.parse(raw);
        if (typeof parsed === "object" && parsed !== null) {
          for (const [bId, chMap] of Object.entries(parsed)) {
            if (typeof chMap === "object" && chMap !== null) {
              for (const chNum of Object.keys(chMap)) {
                counts.chapterStates += 1;
                dispositions.push({
                  domain: "chapter-state",
                  entityKey: `${bId}:${chNum}`,
                  status: "compatible",
                });
              }
            }
          }
        }
      } catch {
        dispositions.push({ domain: "chapter-state", entityKey: "raw", status: "corrupt" });
      }
    }
  }

  const userActivityCount =
    counts.readingProgress +
    counts.speechProgress +
    counts.bookmarks +
    counts.history +
    counts.chapterStates;

  const hasData = (hasLegacy || hasAnon) && (userActivityCount > 0 || hasLegacy);
  let datasetSource: "legacy" | "anonymous" | "both" | "none" = "none";
  if (hasLegacy && hasAnon) datasetSource = "both";
  else if (hasLegacy) datasetSource = "legacy";
  else if (hasAnon) datasetSource = "anonymous";

  // Persistent datasetId using UUID (R1 requirement 1)
  let datasetId = "ds-empty";
  if (hasData) {
    const prov = readProvenance();
    if (prov?.datasetId) {
      datasetId = prov.datasetId;
    } else {
      const storedId = localStorage.getItem("novel-reader:dataset-id");
      if (storedId && isValidDatasetId(storedId)) {
        datasetId = storedId;
      } else {
        datasetId = `ds-${generateUuid()}`;
        try {
          localStorage.setItem("novel-reader:dataset-id", datasetId);
        } catch { /* ignore */ }
      }
    }
  }

  return {
    datasetId,
    hasData,
    datasetSource,
    recordCounts: counts,
    dispositions,
    rawByteCount: totalBytes,
  };
}

export function validateMigrationManifest(raw: unknown): MigrationManifest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid migration manifest: not an object");
  }
  const m = raw as Partial<MigrationManifest>;
  if (m.version !== 1) throw new Error("Invalid migration manifest version");
  if (typeof m.operationId !== "string" || !m.operationId) throw new Error("Invalid manifest operationId");
  if (typeof m.datasetId !== "string" || !isValidDatasetId(m.datasetId)) throw new Error("Invalid manifest datasetId");
  if (typeof m.userId !== "string" || !isValidUserId(m.userId)) throw new Error("Invalid manifest userId");
  if (typeof m.sourceChecksum !== "string") throw new Error("Invalid manifest sourceChecksum");
  if (typeof m.sourceVersion !== "number") throw new Error("Invalid manifest sourceVersion");
  if (!["merge", "use-cloud", "keep-local"].includes(m.consent as string)) throw new Error("Invalid manifest consent");
  if (!["discovering", "awaiting-choice", "preparing", "importing", "pending-sync", "completed", "deferred", "needs-attention", "recovery"].includes(m.status as string)) {
    throw new Error("Invalid manifest status");
  }
  if (!Array.isArray(m.recordDispositions)) throw new Error("Invalid manifest recordDispositions");
  if (!Array.isArray(m.enqueuedMutationIds)) throw new Error("Invalid manifest enqueuedMutationIds");
  if (typeof m.createdAt !== "string" || typeof m.updatedAt !== "string") throw new Error("Invalid manifest timestamps");

  if (m.intents !== undefined) {
    if (!Array.isArray(m.intents)) throw new Error("Invalid manifest intents: not an array");
    for (const mut of m.intents) {
      const v = validateMutation(mut, m.userId);
      if (!v.isValid) throw new Error(`Invalid manifest intent mutation: ${v.reason}`);
    }
  }

  return m as MigrationManifest;
}

const USER_ACTIVITY_DOMAINS: StorageDomain[] = [
  STORAGE_DOMAINS.readingV1,
  STORAGE_DOMAINS.reading,
  STORAGE_DOMAINS.audio,
  STORAGE_DOMAINS.speech,
  STORAGE_DOMAINS.bookmarks,
  STORAGE_DOMAINS.history,
  STORAGE_DOMAINS.chapterStates,
];

export function userHasAccountData(userId: string): boolean {
  if (!isValidUserId(userId)) return false;
  for (const domain of USER_ACTIVITY_DOMAINS) {
    const userKey = buildScopedKey({ kind: "user", userId }, domain);
    if (localStorage.getItem(userKey) !== null) {
      return true;
    }
  }
  return false;
}

export function getMigrationEligibility(userId: string): {
  eligible: boolean;
  inspection: AnonymousDatasetInspection;
  pendingManifest: MigrationManifest | null;
  deferredDatasetId: string | null;
} {
  const inspection = inspectAnonymousDataset();

  // Check ownership (R1 requirement 5)
  const provenance = readProvenance();
  if (provenance?.claimedByUserId && provenance.claimedByUserId !== userId) {
    return {
      eligible: false,
      inspection,
      pendingManifest: {
        version: 1,
        operationId: "claimed-by-other",
        datasetId: inspection.datasetId,
        userId: provenance.claimedByUserId,
        sourceChecksum: "claimed",
        sourceVersion: 1,
        consent: "keep-local",
        status: "needs-attention",
        recordDispositions: inspection.dispositions,
        enqueuedMutationIds: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      deferredDatasetId: null,
    };
  }

  // Check if there is an existing pending manifest
  let pendingManifest: MigrationManifest | null = null;
  if (inspection.hasData) {
    const manifestKey = buildManifestKey(userId, inspection.datasetId);
    const raw = localStorage.getItem(manifestKey);
    if (raw) {
      try {
        pendingManifest = validateMigrationManifest(JSON.parse(raw));
      } catch {
        // Corrupt manifest transitions to needs-attention / recovery (R1 requirement 6)
        pendingManifest = {
          version: 1,
          operationId: `corrupt-${Date.now()}`,
          datasetId: inspection.datasetId,
          userId,
          sourceChecksum: "corrupt",
          sourceVersion: 1,
          consent: "keep-local",
          status: "needs-attention",
          recordDispositions: inspection.dispositions,
          enqueuedMutationIds: [],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
      }
    }
  }

  // Check if user has deferred datasets
  let deferredDatasetId: string | null = null;
  const defKey = buildDeferredDatasetKey(userId, inspection.datasetId);
  const defRaw = localStorage.getItem(defKey);
  if (defRaw) {
    try {
      const parsed = JSON.parse(defRaw);
      if (parsed?.datasetId) deferredDatasetId = parsed.datasetId;
    } catch {
      /* ignore */
    }
  }

  if (pendingManifest && pendingManifest.status !== "deferred") {
    deferredDatasetId = null;
  }

  // Eligible if anonymous dataset has data, AND status is not completed/claimed-by-other, AND has compatible records
  // (R1 requirement 4: Do not skip onboarding just because account already has data)
  const completed = pendingManifest?.status === "completed";
  const needsAttention = pendingManifest?.status === "needs-attention" || pendingManifest?.status === "recovery";
  const compatibleCount = inspection.dispositions.filter((d) => d.status === "compatible").length;
  const eligible = inspection.hasData && !completed && !needsAttention && compatibleCount > 0;

  return {
    eligible,
    inspection,
    pendingManifest,
    deferredDatasetId,
  };
}

export function readProvenance(): AnonymousProvenance | null {
  const raw = localStorage.getItem(PROVENANCE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && parsed.version === 1 && typeof parsed.datasetId === "string") {
      return parsed as AnonymousProvenance;
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function writeProvenance(prov: AnonymousProvenance): void {
  const raw = JSON.stringify(prov);
  localStorage.setItem(PROVENANCE_KEY, raw);
  if (localStorage.getItem(PROVENANCE_KEY) !== raw) throw new Error("Provenance write verification failed");
}

export interface SourceKeySnapshot {
  key: string;
  expectedValue: string | null;
}

export function getSourceKeySnapshots(sourceScope: StorageScope): SourceKeySnapshot[] {
  return USER_DATA_DOMAINS.map((domain) => {
    const key = buildScopedKey(sourceScope, domain);
    return { key, expectedValue: localStorage.getItem(key) };
  });
}

export function finalizeSourceKeys(snapshots: SourceKeySnapshot[]): void {
  if (snapshots.some(({ key, expectedValue }) => localStorage.getItem(key) !== expectedValue)) {
    throw new Error("Source changed during migration; source cleanup cancelled");
  }
  for (const { key, expectedValue } of snapshots) {
    if (expectedValue !== null) {
      const currentValue = localStorage.getItem(key);
      if (currentValue === expectedValue) {
        localStorage.removeItem(key);
        if (localStorage.getItem(key) !== null) throw new Error("Source cleanup verification failed");
      }
    }
  }
}

export function clearAnonymousStorage(): void {
  const snapshots: SourceKeySnapshot[] = [];
  for (const domain of USER_DATA_DOMAINS) {
    const anonKey = buildScopedKey({ kind: "anonymous" }, domain);
    const legacyKey = buildScopedKey({ kind: "legacy" }, domain);
    snapshots.push({ key: anonKey, expectedValue: localStorage.getItem(anonKey) });
    snapshots.push({ key: legacyKey, expectedValue: localStorage.getItem(legacyKey) });
  }
  finalizeSourceKeys(snapshots);
}

export async function executeAnonymousDataMigration(
  userId: string,
  datasetId: string,
  consent: MigrationConsent,
  tabId: string = "tab-migration"
): Promise<MigrationManifest> {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  if (!isValidDatasetId(datasetId)) throw new Error("Invalid dataset id");
  const generation = getAuthGeneration();
  if (typeof navigator === "undefined" || !navigator.locks) {
    throw new Error("Migration requires an exclusive browser lock; source data was preserved");
  }
  return navigator.locks.request("novel-reader:anonymous-migration", async () => {
    if (getAuthGeneration() !== generation) throw new Error("Account changed while waiting for migration lock");
    return executeMigrationUnderLock(userId, datasetId, consent, tabId);
  });
}

async function executeMigrationUnderLock(
  userId: string,
  datasetId: string,
  consent: MigrationConsent,
  tabId: string = "tab-migration"
): Promise<MigrationManifest> {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  if (!isValidDatasetId(datasetId)) throw new Error("Invalid dataset id");
  const initialAuthGen = getAuthGeneration();

  // Ownership Service Boundary Check (R1 requirement 5)
  const prov = readProvenance();
  if (prov?.claimedByUserId && prov.claimedByUserId !== userId && getActiveLocalDatasetId(userId) !== datasetId) {
    throw new Error(`Dataset ${datasetId} is already claimed by user ${prov.claimedByUserId}`);
  }

  const inspection = inspectAnonymousDataset();
  if (datasetId === "ds-empty" || (!inspection.hasData && getActiveLocalDatasetId(userId) !== datasetId)) {
    throw new Error("Không có dữ liệu khách để chuyển đổi. Vui lòng đóng hộp thoại và thử lại sau khi có dữ liệu đọc.");
  }
  const targetDatasetId = getActiveLocalDatasetId(userId) || prov?.datasetId || inspection.datasetId;
  if (datasetId !== targetDatasetId) {
    throw new Error("Dataset ID mismatch with current source dataset");
  }

  // Pre-check manifest state BEFORE creating backup or mutating storage
  const manifestKey = buildManifestKey(userId, datasetId);
  const existingRaw = localStorage.getItem(manifestKey);
  let existingManifest: MigrationManifest | null = null;
  if (existingRaw) {
    try {
      existingManifest = validateMigrationManifest(JSON.parse(existingRaw));
    } catch {
      // Corrupt manifest: preserve raw manifest and throw recovery error without overwriting
      throw new Error("Corrupt migration manifest: recovery mode required");
    }
  }

  if (existingManifest) {
    if (existingManifest.userId !== userId || existingManifest.datasetId !== datasetId) {
      throw new Error("Migration manifest ownership mismatch");
    }
    if (existingManifest.status !== "completed" && existingManifest.consent !== consent) {
      throw new Error("An unfinished migration must be recovered before changing its consent");
    }
    if (consent === "merge" && existingManifest.status !== "completed" && !Array.isArray(existingManifest.intents)) {
      throw new Error("In-flight migration missing intent ledger; original manifest preserved for recovery");
    }
    if (existingManifest.status === "completed" && existingManifest.consent === consent) {
      return existingManifest;
    }
    if (existingManifest.status === "needs-attention" || existingManifest.status === "recovery") {
      throw new Error(`Migration manifest is in ${existingManifest.status} state`);
    }
  }

  // Determine source scope (legacy, anonymous, or owned-local if previously deferred)
  const isLocalSource =
    getActiveLocalDatasetId(userId) === datasetId || existingManifest?.consent === "keep-local";

  const sourceScope: StorageScope = isLocalSource
    ? { kind: "local", userId, datasetId }
    : inspection.datasetSource === "anonymous" || inspection.datasetSource === "both"
    ? { kind: "anonymous" }
    : { kind: "legacy" };

  const sourceSnapshots = getSourceKeySnapshots(sourceScope);

  // Resume or create backup reference
  let backupReference = existingManifest?.backupReference;
  if (!backupReference || existingManifest?.status === "completed") {
    const backup = createVerifiedDatasetBackup(userId, datasetId, sourceScope);
    backupReference = backup.backupId;
  }

  const isResumingInFlight =
    Boolean(
      existingManifest &&
      existingManifest.consent === consent &&
      ["awaiting-choice", "preparing", "importing", "pending-sync", "deferred"].includes(existingManifest.status)
    );

  const operationId = isResumingInFlight && existingManifest
    ? existingManifest.operationId
    : `op-${Date.now()}-${generateUuid().slice(0, 8)}`;
  const now = new Date().toISOString();

  const manifest: MigrationManifest = {
    version: 1,
    operationId,
    datasetId,
    userId,
    sourceChecksum: existingManifest?.sourceChecksum || backupReference,
    sourceVersion: 1,
    consent,
    status: "preparing",
    recordDispositions: inspection.dispositions,
    enqueuedMutationIds: isResumingInFlight && existingManifest ? existingManifest.enqueuedMutationIds : [],
    ...(isResumingInFlight && existingManifest?.intents ? { intents: existingManifest.intents } : {}),
    sourceSnapshots: isResumingInFlight && existingManifest?.sourceSnapshots ? existingManifest.sourceSnapshots : sourceSnapshots,
    backupReference,
    createdAt: isResumingInFlight && existingManifest ? existingManifest.createdAt : now,
    updatedAt: now,
  };

  const assertBoundary = () => {
    if (getAuthGeneration() !== initialAuthGen) throw new Error("Auth generation changed during migration execution");
    const owner = readProvenance();
    if (owner?.claimedByUserId && owner.claimedByUserId !== userId && !isLocalSource) {
      throw new Error("Dataset ownership changed during migration");
    }
  };
  assertBoundary();
  const serializedManifest = JSON.stringify(manifest);
  localStorage.setItem(manifestKey, serializedManifest);
  if (localStorage.getItem(manifestKey) !== serializedManifest) {
    throw new Error("Manifest write verification failed");
  }

  if (consent === "keep-local") {
    // Keep local temporarily: copy anonymous/legacy source keys to local scope with read-back verification
    manifest.status = "deferred";
    manifest.updatedAt = new Date().toISOString();
    localStorage.setItem(manifestKey, JSON.stringify(manifest));

    const localScope: StorageScope = { kind: "local", userId, datasetId };
    for (const domain of USER_DATA_DOMAINS) {
      const srcKey = buildScopedKey(sourceScope, domain);
      const val = localStorage.getItem(srcKey);
      if (val !== null) {
        const destKey = buildScopedKey(localScope, domain);
        localStorage.setItem(destKey, val);
        if (localStorage.getItem(destKey) !== val) {
          throw new Error(`Keep local copy verification failed for ${destKey}`);
        }
      }
    }

    // Write deferred dataset marker & active-local pointer ONLY AFTER copy succeeds
    const defKey = buildDeferredDatasetKey(userId, datasetId);
    localStorage.setItem(defKey, JSON.stringify({ userId, datasetId, deferredAt: new Date().toISOString() }));
    setActiveLocalDatasetId(userId, datasetId);

    writeProvenance({
      version: 1,
      claimedByUserId: userId,
      datasetId,
      claimedAt: new Date().toISOString(),
    });

    // The owned-local source is already the destination; never delete it on retry.
    if (!isLocalSource) finalizeSourceKeys(sourceSnapshots);
    manifest.status = "completed";
    manifest.updatedAt = new Date().toISOString();
    localStorage.setItem(manifestKey, JSON.stringify(manifest));
    return manifest;
  }

  // Merge or Use Cloud
  manifest.status = "importing";
  manifest.updatedAt = new Date().toISOString();
  localStorage.setItem(manifestKey, JSON.stringify(manifest));

  if (consent === "merge") {
    const sourceSnapshotMap: Record<string, string> = {};
    for (const snap of manifest.sourceSnapshots ?? sourceSnapshots) {
      if (snap.expectedValue !== null) {
        const domainMatch = USER_DATA_DOMAINS.find((d) => snap.key.endsWith(`:${d}`) || snap.key.endsWith(d));
        if (domainMatch) sourceSnapshotMap[domainMatch] = snap.expectedValue;
      }
    }

    const targetSnapshotMap: Record<string, string> = {};
    for (const domain of USER_DATA_DOMAINS) {
      const userKey = buildScopedKey({ kind: "user", userId }, domain);
      const val = localStorage.getItem(userKey);
      if (val !== null) targetSnapshotMap[domain] = val;
    }

    const plan = buildAnonymousMergePlan(userId, datasetId, sourceScope, {
      sourceSnapshots: sourceSnapshotMap,
      targetSnapshot: targetSnapshotMap,
    });

    // Requirement B: Strict Intent Ledger Preservation on Resume
    const deviceId = getOrInitializeDeviceId();
    const existingMutationIds = new Set(existingManifest?.enqueuedMutationIds || []);

    let mutationsToEnqueue: SyncMutation[] = [];
    if (isResumingInFlight) {
      if (!existingManifest?.intents || !Array.isArray(existingManifest.intents)) {
        throw new Error("In-flight migration manifest missing intent ledger: recovery mode required");
      }
      for (const mut of existingManifest.intents) {
        const validation = validateMutation(mut, userId);
        if (!validation.isValid) {
          throw new Error(`In-flight migration intent ledger corrupt: ${validation.reason}`);
        }
      }
      mutationsToEnqueue = existingManifest.intents;
      manifest.intents = existingManifest.intents;
    } else {
      mutationsToEnqueue = plan.actionsToEnqueue.map((act) => ({
        formatVersion: 1 as const,
        mutationId: generateUuid(),
        userId,
        deviceId,
        domain: act.domain,
        entityKey: act.entityKey,
        operation: act.operation,
        payload: act.payload,
        baseServerRevision: act.baseServerRevision,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        status: "pending" as const,
        retryCount: 0,
        nextRetryAt: null,
      }));
      manifest.intents = mutationsToEnqueue;
      manifest.updatedAt = new Date().toISOString();
      
      const serialized = JSON.stringify(manifest);
      localStorage.setItem(manifestKey, serialized);
      if (localStorage.getItem(manifestKey) !== serialized) {
        throw new Error("Manifest write verification failed");
      }
    }

    // Persist unresolved records with operationId (Requirement D3)
    if (plan.unresolvedRecords.length > 0) {
      const { addUnresolvedRecord } = await import("./syncUnresolved");
      for (const unres of plan.unresolvedRecords) {
        assertBoundary();
        await addUnresolvedRecord(userId, tabId, {
          operationId,
          domain: unres.domain as import("./syncTypes").SyncDomain,
          bookId: unres.bookId,
          chapterNumber: unres.chapterNumber,
          operation: "upsert",
          payload: unres.payload,
        });
      }
    }

    // Preserve canonical raw values, including corrupt/legacy records and device-only fields.
    // Reconstructing partial maps changes settings/history shapes and can overwrite the source.
    const archiveRecords: { key: string; value: string }[] = [];
    if (!isLocalSource) {
      for (const domain of USER_DATA_DOMAINS) {
        const value = sourceSnapshotMap[domain];
        if (value !== undefined) archiveRecords.push({ key: buildLocalScopedKey(userId, datasetId, domain), value });
      }
    }
    manifest.recordDispositions = [
      ...plan.localOnlyRecords.map((r) => ({ domain: r.domain, entityKey: r.entityKey, status: "local-only" as const, reason: r.reason })),
      ...plan.unresolvedRecords.map((r) => ({ domain: r.domain, entityKey: `${r.bookId}:${r.chapterNumber}`, status: "unresolved" as const, reason: "Awaiting catalog resolution" })),
    ];

    // Chunk mutations into batches of max 50 to respect capacity soft limits
    const BATCH_SIZE = 50;
    const accumulatedEnqueuedIds: string[] = [];

    const { syncOutbox } = await import("./syncOutbox");
    await syncOutbox.initialize(userId);

    assertBoundary();
    const totalSteps = Math.max(1, mutationsToEnqueue.length);
    for (let i = 0; i < totalSteps; i += BATCH_SIZE) {
      const chunk = mutationsToEnqueue.slice(i, i + BATCH_SIZE);
      const queued = getAllMutationsForUser(userId);
      if (chunk.some((m) => existingMutationIds.has(m.mutationId) && !queued.some((q) => q.mutationId === m.mutationId))) {
        manifest.status = "needs-attention";
        manifest.updatedAt = new Date().toISOString();
        localStorage.setItem(manifestKey, JSON.stringify(manifest));
        return manifest;
      }
      const isFirstBatch = i === 0;
      const archiveChunk = isFirstBatch ? archiveRecords : [];

      // Requirement C: Check outbox capacity before batch enqueue
      const { syncOutbox } = await import("./syncOutbox");
      const usage = syncOutbox.getCapacityUsage(userId);
      const newChunk = chunk.filter((m) => !queued.some((q) => q.mutationId === m.mutationId));
      const requiredBytes = newChunk.reduce((sum, m) => sum + new TextEncoder().encode(JSON.stringify(m)).byteLength, 0);
      if (usage.isOverCapacity || newChunk.length > usage.remainingItems || requiredBytes > usage.remainingBytes) {
        manifest.status = "pending-sync";
        manifest.updatedAt = new Date().toISOString();
        localStorage.setItem(manifestKey, JSON.stringify(manifest));
        notifyOutboxChanged(userId);
        return manifest;
      }

      await commitMigrationBatch(userId, tabId, chunk, archiveChunk, operationId, assertBoundary);
      assertBoundary();
      if (chunk.length > 0) {
        accumulatedEnqueuedIds.push(...chunk.map((m) => m.mutationId));
      }

      manifest.enqueuedMutationIds = Array.from(new Set([...existingMutationIds, ...accumulatedEnqueuedIds]));
      manifest.status = "pending-sync";
      manifest.updatedAt = new Date().toISOString();
      localStorage.setItem(manifestKey, JSON.stringify(manifest));

      notifyOutboxChanged(userId);
    }
  }

  if (getAuthGeneration() !== initialAuthGen) {
    throw new Error("Auth generation changed during migration execution");
  }

  // Requirement C: Reconcile outcomes before marking status completed
  if (consent === "merge" && manifest.enqueuedMutationIds.length > 0) {
    const { syncOutbox } = await import("./syncOutbox");
    const summary = await syncOutbox.getSummary(userId);
    if (summary.totalCount > 0) {
      manifest.status = "pending-sync";
      manifest.updatedAt = new Date().toISOString();
      localStorage.setItem(manifestKey, JSON.stringify(manifest));
      notifyOutboxChanged(userId);
      return manifest;
    }
    // Queue absence is not proof of server acceptance (discard/conflict can remove items).
    // Keep source and protected backup until per-intent outcomes can be verified.
    manifest.status = "needs-attention";
    manifest.updatedAt = new Date().toISOString();
    localStorage.setItem(manifestKey, JSON.stringify(manifest));
    return manifest;
  }

  // Clear active-local dataset pointer and deferred marker when switching to account scope
  setActiveLocalDatasetId(userId, null);
  clearDeferredDatasetMarker(userId, datasetId);

  writeProvenance({
    version: 1,
    claimedByUserId: userId,
    datasetId,
    claimedAt: new Date().toISOString(),
  });

  // Owned-local data remains available for restore/local-only records after scope changes.
  if (!isLocalSource) finalizeSourceKeys(sourceSnapshots);
  manifest.status = "completed";
  manifest.updatedAt = new Date().toISOString();
  localStorage.setItem(manifestKey, JSON.stringify(manifest));
  notifyStorageScopeSelectionChanged();
  return manifest;
}
