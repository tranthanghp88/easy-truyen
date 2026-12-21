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
  setStorageScope,
  notifyStorageScopeSelectionChanged,
} from "./storageScope";
import { isValidUuid, validateMutation } from "./syncValidators";
import { generateUuid, getOrInitializeDeviceId } from "./syncDevice";
import { getAuthGeneration } from "./syncTab";
import { createVerifiedDatasetBackup, buildBackupKey, validateBackupEnvelope, consolidateSourceEntries } from "./anonymousDataBackup";
import { beginDurableWrites, recoverDurableWrites, writeRawVerified, canonicalJson, registerMigrationLedger,
  getMigrationLedger, getReceipt, getReceiptOutcome, assertReceiptIntent, hasPendingDurableWrites } from "./anonymousDataReceipts";
import { acquireWriteLock } from "./syncWriteLock";
import { fetchCloudDatasetSnapshot, resolveCatalogChapters } from "./anonymousDataSnapshot";
import { syncOutbox, getAllMutationsForUser } from "./syncOutbox";
import { listConflicts } from "./syncConflictStore";
import { buildUnresolvedKey, getUnresolvedRecords } from "./syncUnresolved";
import type { UnresolvedRecord } from "./syncDomainTypes";
import { buildAnonymousMergePlan } from "./anonymousDataMerge";
import { commitMigrationBatch } from "./syncTransaction";
import { notifyOutboxChanged } from "./syncOutbox";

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
  sourceScope: StorageScope;
  datasetId: string;
  userId?: string;
  hasData: boolean;
  datasetSource: "legacy" | "anonymous" | "local" | "both" | "none";
  recordCounts: {
    readingProgress: number;
    speechProgress: number;
    bookmarks: number;
    history: number;
    settings: number;
    chapterStates: number;
  };
  dispositions: RecordDisposition[];
  rawByteCount: number;
  rawSnapshots: Record<string, string | null>;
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
  sourceScope?: StorageScope;
  handoffComplete?: boolean;
  unresolvedIntents?: UnresolvedRecord[];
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

export function inspectStorageDataset(
  scope: StorageScope = { kind: "anonymous" },
  targetUserId?: string
): AnonymousDatasetInspection {
  const counts = {
    readingProgress: 0,
    speechProgress: 0,
    bookmarks: 0,
    history: 0,
    settings: 0,
    chapterStates: 0,
  };
  const dispositions: RecordDisposition[] = [];
  const rawSnapshots: Record<string, string | null> = {};
  let totalBytes = 0;

  if (scope.kind === "local") {
    const userId = scope.userId;
    const datasetId = scope.datasetId;

    for (const domain of USER_DATA_DOMAINS) {
      const key = buildLocalScopedKey(userId, datasetId, domain);
      const raw = localStorage.getItem(key);
      rawSnapshots[key] = raw;
      if (raw !== null) {
        totalBytes += raw.length;
        if (domain === STORAGE_DOMAINS.reading || domain === STORAGE_DOMAINS.readingV1) {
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
            dispositions.push({ domain: "reading-progress", entityKey: "raw", status: "corrupt" });
          }
        } else if (domain === STORAGE_DOMAINS.speech) {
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
        } else if (domain === STORAGE_DOMAINS.bookmarks) {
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
        } else if (domain === STORAGE_DOMAINS.history) {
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
        } else if (domain === STORAGE_DOMAINS.settings || domain === STORAGE_DOMAINS.theme) {
          counts.settings += 1;
          dispositions.push({ domain: "user-setting", entityKey: key, status: "compatible" });
        } else if (domain === STORAGE_DOMAINS.chapterStates) {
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
    }

    const userActivityCount =
      counts.readingProgress +
      counts.speechProgress +
      counts.bookmarks +
      counts.history +
      counts.chapterStates;
    const hasData = userActivityCount > 0;

    return {
      sourceScope: scope,
      datasetId,
      userId,
      hasData,
      datasetSource: "local",
      recordCounts: counts,
      dispositions,
      rawByteCount: totalBytes,
      rawSnapshots,
    };
  }

  // Anonymous / legacy inspection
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

  for (const domain of USER_DATA_DOMAINS) {
    const aKey = buildScopedKey({ kind: "anonymous" }, domain);
    const lKey = buildScopedKey({ kind: "legacy" }, domain);
    rawSnapshots[aKey] = localStorage.getItem(aKey);
    rawSnapshots[lKey] = localStorage.getItem(lKey);
  }

  let hasLegacy = false;
  let hasAnon = false;

  // Inspect reading progress
  for (const [key, isLegacy] of [[anonKey, false], [legacyKey, true], [anonV1Key, false], [legacyV1Key, true]] as [string, boolean][]) {
    const raw = localStorage.getItem(key);
    if (raw) {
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

  let datasetId = "ds-empty";
  if (hasData) {
    let prov: AnonymousProvenance | null = null;
    let provCorrupt = false;
    try {
      prov = readProvenance();
    } catch {
      provCorrupt = true;
    }
    if (provCorrupt) {
      datasetId = "ds-corrupt";
    } else if (prov?.datasetId) {
      datasetId = prov.datasetId;
    } else {
      const storedId = localStorage.getItem("novel-reader:dataset-id");
      if (storedId && isValidDatasetId(storedId)) {
        datasetId = storedId;
        try {
          writeProvenance({
            version: 1,
            datasetId: storedId,
            claimedAt: new Date().toISOString(),
          });
        } catch { /* ignore */ }
      } else {
        datasetId = `ds-${generateUuid()}`;
        try {
          localStorage.setItem("novel-reader:dataset-id", datasetId);
        } catch { /* ignore */ }
      }
    }
  }

  return {
    sourceScope: { kind: "anonymous" },
    datasetId,
    userId: targetUserId,
    hasData,
    datasetSource,
    recordCounts: counts,
    dispositions,
    rawByteCount: totalBytes,
    rawSnapshots,
  };
}

export function inspectAnonymousDataset(): AnonymousDatasetInspection {
  return inspectStorageDataset({ kind: "anonymous" });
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

  if (m.sourceScope !== undefined) {
    const scope = m.sourceScope;
    if (!["local", "legacy", "anonymous"].includes(scope.kind) ||
        (scope.kind === "local" && (scope.userId !== m.userId || scope.datasetId !== m.datasetId))) {
      throw new Error("Invalid migration source scope");
    }
  }
  if (m.sourceSnapshots !== undefined) {
    const scopes: StorageScope[] = m.sourceScope ? (m.sourceScope.kind === "anonymous" ? [m.sourceScope, { kind: "legacy" }] : [m.sourceScope]) : [
      { kind: "anonymous" }, { kind: "legacy" }, { kind: "local", userId: m.userId!, datasetId: m.datasetId! },
    ];
    const allowed = new Set(scopes.flatMap((scope) => USER_DATA_DOMAINS.map((domain) => buildScopedKey(scope, domain))));
    if (!Array.isArray(m.sourceSnapshots) || new Set(m.sourceSnapshots.map((item) => item?.key)).size !== m.sourceSnapshots.length ||
        m.sourceSnapshots.some((item) => !item || !allowed.has(item.key) ||
          (item.expectedValue !== null && typeof item.expectedValue !== "string"))) {
      throw new Error("Invalid migration source snapshot allowlist");
    }
  }
  if (m.handoffComplete !== undefined && typeof m.handoffComplete !== "boolean") throw new Error("Invalid handoff status");
  if (m.unresolvedIntents !== undefined && (!Array.isArray(m.unresolvedIntents) || m.unresolvedIntents.some((r) =>
      r.datasetId !== m.datasetId || r.operationId !== m.operationId || !isValidUuid(r.id) || !r.mutationId || !isValidUuid(r.mutationId)))) throw new Error("Invalid unresolved intent ownership");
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
  const activeLocalId = getActiveLocalDatasetId(userId);
  const inspection = activeLocalId
    ? inspectStorageDataset({ kind: "local", userId, datasetId: activeLocalId }, userId)
    : inspectStorageDataset({ kind: "anonymous" }, userId);

  // Check ownership (R1 requirement 5)
  let provenance: AnonymousProvenance | null = null;
  try {
    provenance = readProvenance();
  } catch {
    return {
      eligible: false,
      inspection,
      pendingManifest: {
        version: 1,
        operationId: `corrupt-${Date.now()}`,
        datasetId: inspection.datasetId,
        userId,
        sourceChecksum: "corrupt",
        sourceVersion: 1,
        consent: "keep-local",
        status: "recovery",
        recordDispositions: inspection.dispositions,
        enqueuedMutationIds: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      deferredDatasetId: null,
    };
  }

  if (provenance?.claimedByUserId && provenance.claimedByUserId !== userId && !activeLocalId) {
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
  let deferredDatasetId: string | null = activeLocalId || null;
  if (!deferredDatasetId) {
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
  }

  if (pendingManifest && pendingManifest.status !== "deferred" && !activeLocalId) {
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
    if (parsed && parsed.version === 1 && typeof parsed.datasetId === "string" && isValidDatasetId(parsed.datasetId)) {
      return parsed as AnonymousProvenance;
    }
  } catch {
    /* ignore */
  }
  throw new Error("Corrupt anonymous provenance format; recovery mode required");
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
  if (sourceScope.kind === "anonymous") {
    const snapshots: SourceKeySnapshot[] = [];
    for (const domain of USER_DATA_DOMAINS) {
      const anonKey = buildScopedKey({ kind: "anonymous" }, domain);
      const legacyKey = buildScopedKey({ kind: "legacy" }, domain);
      snapshots.push({ key: anonKey, expectedValue: localStorage.getItem(anonKey) });
      const legVal = localStorage.getItem(legacyKey);
      if (legVal !== null) {
        snapshots.push({ key: legacyKey, expectedValue: legVal });
      }
    }
    return snapshots;
  }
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

export interface MigrationExecutionOptions {
  tabId?: string;
  transport?: import("./syncTypes").SyncTransport;
  signal?: AbortSignal;
}

export async function executeAnonymousDataMigration(
  userId: string,
  datasetId: string,
  consent: MigrationConsent,
  tabIdOrOptions: string | MigrationExecutionOptions = "tab-migration"
): Promise<MigrationManifest> {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  if (!isValidDatasetId(datasetId)) throw new Error("Invalid dataset id");
  const options: MigrationExecutionOptions = typeof tabIdOrOptions === "string"
    ? { tabId: tabIdOrOptions }
    : tabIdOrOptions;
  const generation = getAuthGeneration();
  if (typeof navigator === "undefined" || !navigator.locks) {
    throw new Error("Migration requires an exclusive browser lock; source data was preserved");
  }
  return navigator.locks.request("novel-reader:anonymous-migration", async () => {
    if (getAuthGeneration() !== generation) throw new Error("Account changed while waiting for migration lock");
    recoverDurableWrites(undefined, true);
    return executeMigrationUnderLock(userId, datasetId, consent, options);
  });
}

async function executeMigrationUnderLock(userId: string, datasetId: string, consent: MigrationConsent,
  options: MigrationExecutionOptions = {}): Promise<MigrationManifest> {
  const tabId = options.tabId ?? "tab-migration";
  const generation = getAuthGeneration();
  const boundary = () => {
    if (options.signal?.aborted || generation !== getAuthGeneration()) throw new Error("Account changed or migration aborted");
  };
  boundary();
  await acquireWriteLock(userId, tabId, () => recoverDurableWrites(userId));
  boundary();
  const key = buildManifestKey(userId, datasetId);
  const raw = localStorage.getItem(key);
  let previous: MigrationManifest | null = null;
  if (raw !== null) {
    try { previous = validateMigrationManifest(JSON.parse(raw)); }
    catch { throw new Error("Corrupt migration manifest: recovery mode required"); }
    if (previous.userId !== userId || previous.datasetId !== datasetId) throw new Error("Migration manifest ownership mismatch");
    if (previous.status === "completed" && previous.consent === consent) return previous;
    if (["needs-attention", "recovery"].includes(previous.status)) throw new Error("Migration requires recovery; original preserved");
    if (previous.status !== "completed" && previous.consent !== consent) throw new Error("An unfinished migration must be recovered before changing its consent");
  }
  const resuming = previous !== null && previous.status !== "completed";
  const localId = getActiveLocalDatasetId(userId);
  let manifest: MigrationManifest;
  if (resuming && previous) {
    if (consent === "merge" && !previous.intents && previous.enqueuedMutationIds.length > 0) throw new Error("In-flight migration missing intent ledger; original preserved");
    if (!previous.sourceScope || !previous.sourceSnapshots || !previous.backupReference) throw new Error("In-flight migration missing source proof; original preserved");
    manifest = previous;
  } else {
    const sourceScope: StorageScope = localId === datasetId ? { kind: "local", userId, datasetId } : { kind: "anonymous" };
    for (let i = 0; i < localStorage.length; i++) {
      const candidate = localStorage.key(i);
      if (candidate?.startsWith(MANIFEST_PREFIX) && candidate.endsWith(`:${datasetId}`) && candidate !== key) {
        const owner = candidate.slice(MANIFEST_PREFIX.length, -(`:${datasetId}`).length);
        throw new Error(`Dataset ${datasetId} is already claimed by user ${owner}`);
      }
    }
    const inspection = inspectStorageDataset(sourceScope, userId);
    const provenance = readProvenance();
    if (sourceScope.kind !== "local" && provenance?.claimedByUserId && provenance.claimedByUserId !== userId) throw new Error(`Dataset ${datasetId} is already claimed by user ${provenance.claimedByUserId}`);
    if (!inspection.hasData || datasetId === "ds-empty") throw new Error("Không có dữ liệu khách để chuyển đổi.");
    if (inspection.datasetId !== datasetId) throw new Error("Dataset ID mismatch with current source dataset");
    if (consent === "merge" && !options.transport) throw new Error("Cloud snapshot transport is required before Merge");
    const snapshots = getSourceKeySnapshots(sourceScope);
    const backup = createVerifiedDatasetBackup(userId, datasetId, sourceScope, snapshots);
    const now = new Date().toISOString();
    manifest = { version: 1, operationId: `op-${generateUuid()}`, datasetId, userId, sourceChecksum: backup.checksum,
      sourceVersion: 1, sourceScope, sourceSnapshots: snapshots, backupReference: backup.backupId,
      consent, status: "preparing", recordDispositions: inspection.dispositions,
      enqueuedMutationIds: [], createdAt: now, updatedAt: now };
    writeRawVerified(key, JSON.stringify(manifest));
  }
  const backupRaw = localStorage.getItem(buildBackupKey(userId, manifest.backupReference!));
  if (!backupRaw) throw new Error("Migration verified backup is missing");
  const backup = validateBackupEnvelope(JSON.parse(backupRaw), userId);
  if (backup.datasetId !== datasetId || backup.backupId !== manifest.backupReference || backup.checksum !== manifest.sourceChecksum) throw new Error("Migration source checksum or backup binding mismatch; preserved");
  const sources = manifest.sourceSnapshots!;
  const frozenSources = Object.fromEntries(sources.filter((item) => item.expectedValue !== null).map((item) => [item.key, item.expectedValue]));
  if (!backup.sourceEntries || canonicalJson(backup.sourceEntries) !== canonicalJson(frozenSources)) throw new Error("Legacy migration lacks complete source backup proof; preserved");
  const entries = consolidateSourceEntries(sources);
  const sourceUnchanged = () => {
    boundary();
    if (sources.some((item) => localStorage.getItem(item.key) !== item.expectedValue)) throw new Error("Source changed during migration; source cleanup cancelled");
  };

  if (consent === "merge" && !manifest.intents) {
    if (!options.transport) throw new Error("Cloud snapshot transport is required before Merge");
    const cloudSnapshot = await fetchCloudDatasetSnapshot(userId, options.transport, options.signal);
    boundary();
    const candidates: Array<{ bookId: string; chapterNumber: number }> = [];
    for (const [domain, value] of Object.entries(entries)) {
      try {
        const parsed = JSON.parse(value);
        if (domain === STORAGE_DOMAINS.chapterStates) {
          for (const [bookId, chapters] of Object.entries(parsed)) for (const chapter of Object.keys(chapters as object)) candidates.push({ bookId, chapterNumber: Number(chapter) });
        } else if (([STORAGE_DOMAINS.reading, STORAGE_DOMAINS.speech, STORAGE_DOMAINS.history, STORAGE_DOMAINS.bookmarks] as string[]).includes(domain)) {
          for (const [id, item] of Object.entries(parsed)) {
            const row = item as Record<string, unknown>;
            if (row && typeof row.chapterNumber === "number") candidates.push({ bookId: typeof row.bookId === "string" ? row.bookId : id, chapterNumber: row.chapterNumber });
          }
        }
      } catch { /* planner retains malformed source records locally */ }
    }
    const resolvedChapters = await resolveCatalogChapters(candidates);
    sourceUnchanged();
    const plan = buildAnonymousMergePlan(userId, datasetId, manifest.sourceScope!, {
      sourceSnapshots: entries, targetSnapshot: {}, cloudSnapshot,
      pendingMutations: getAllMutationsForUser(userId), conflicts: listConflicts(userId), resolvedChapters,
    });
    const now = new Date().toISOString();
    manifest.intents = plan.actionsToEnqueue.map((action) => ({ ...action, formatVersion: 1,
      mutationId: generateUuid(), userId, deviceId: getOrInitializeDeviceId(), createdAt: now, updatedAt: now,
      status: "pending", retryCount: 0, nextRetryAt: null }));
    manifest.unresolvedIntents = plan.unresolvedRecords.map((record) => ({ ...record,
      domain: record.domain as import("./syncTypes").SyncDomain, id: generateUuid(), mutationId: generateUuid(),
      datasetId, operationId: manifest.operationId, payloadFormat: "local", operation: "upsert", createdAt: now }));
    manifest.recordDispositions = [
      ...manifest.recordDispositions.filter((item) => item.status === "corrupt"),
      ...plan.localOnlyRecords.map((r) => ({ domain: r.domain, entityKey: r.entityKey, status: "local-only" as const, reason: r.reason })),
      ...plan.unresolvedRecords.map((r) => ({ domain: r.domain, entityKey: `${r.bookId}:${r.chapterNumber}`, status: "unresolved" as const, reason: "Awaiting catalog resolution" })),
      ...manifest.intents.map((m) => ({ domain: m.domain, entityKey: m.entityKey, status: "compatible" as const })),
    ];
    writeRawVerified(key, JSON.stringify(manifest));
  }
  if (consent === "merge") {
    await acquireWriteLock(userId, tabId, () => {
      recoverDurableWrites(userId);
      boundary();
      const transaction = beginDurableWrites(userId, "sync", [datasetId]);
      try {
        const priorLedger = getMigrationLedger(userId, datasetId);
        registerMigrationLedger(userId, datasetId, manifest.operationId, manifest.sourceChecksum,
          manifest.intents!, manifest.backupReference, transaction.write, manifest.unresolvedIntents?.map((r) => r.id) ?? []);
        if (!priorLedger && manifest.unresolvedIntents?.length) {
          const unresolved = getUnresolvedRecords(userId);
          transaction.write(buildUnresolvedKey(userId), JSON.stringify([...unresolved, ...manifest.unresolvedIntents]));
        }
        transaction.commit();
      } catch (error) { transaction.rollback(); throw error; }
    });
    boundary();
  }

  if (!manifest.handoffComplete) {
    sourceUnchanged();
    const localSource = manifest.sourceScope!.kind === "local";
    const transaction = beginDurableWrites(userId, "handoff", [datasetId]);
    try {
      // Publish no scope event until archive, exact cleanup and rotation are durable.
      if (!localSource) {
        const owner = readProvenance();
        if (owner && (owner.datasetId !== datasetId || (owner.claimedByUserId && owner.claimedByUserId !== userId))) throw new Error("Dataset ownership changed before handoff");
        transaction.write(PROVENANCE_KEY, JSON.stringify({ version: 1, datasetId, claimedByUserId: userId, claimedAt: new Date().toISOString() }));
        for (const [domain, value] of Object.entries(entries)) {
          const target = buildLocalScopedKey(userId, datasetId, domain as StorageDomain);
          if (localStorage.getItem(target) !== null && localStorage.getItem(target) !== value) throw new Error("Owned archive changed; preserved");
          transaction.write(target, value);
        }
        sourceUnchanged();
        for (const source of sources) if (source.expectedValue !== null) transaction.write(source.key, null);
        const nextId = `ds-${generateUuid()}`;
        transaction.write(PROVENANCE_KEY, JSON.stringify({ version: 1, datasetId: nextId }));
        transaction.write("novel-reader:dataset-id", nextId);
      }
      transaction.write(`novel-reader:active-local-dataset:${userId}`, consent === "keep-local" ? datasetId : null);
      transaction.write(buildDeferredDatasetKey(userId, datasetId), consent === "keep-local"
        ? JSON.stringify({ userId, datasetId, deferredAt: new Date().toISOString() }) : null);
      manifest = { ...manifest, handoffComplete: true, status: consent === "merge" ? "pending-sync" : "completed", updatedAt: new Date().toISOString() };
      transaction.write(key, JSON.stringify(manifest));
      boundary();
      transaction.commit();
    } catch (error) { transaction.rollback(); throw error; }
    setStorageScope(consent === "keep-local" ? { kind: "local", userId, datasetId } : { kind: "user", userId });
    notifyStorageScopeSelectionChanged();
  }
  if (consent !== "merge") return manifest;

  await syncOutbox.initialize(userId);
  boundary();
  // Retain the existing total-capacity safety guard.
  if (syncOutbox.getCapacityUsage(userId).isOverCapacity) return manifest;
  let index = 0;
  while (index < manifest.intents!.length) {
    const queued = getAllMutationsForUser(userId);
    const available = syncOutbox.getCapacityUsage(userId);
    const chunk: SyncMutation[] = [];
    let bytes = 0;
    while (index < manifest.intents!.length && chunk.length < 50) {
      const mutation = manifest.intents![index];
      assertReceiptIntent(userId, mutation);
      const receipt = getReceipt(userId, mutation.mutationId);
      if (getReceiptOutcome(userId, mutation.mutationId) === "accepted" || receipt?.replacementMutationId ||
          receipt?.status === "conflict" || receipt?.status === "discarded" || queued.some((m) => m.mutationId === mutation.mutationId)) { index++; continue; }
      if (receipt?.status === "submitted" || manifest.enqueuedMutationIds.includes(mutation.mutationId)) {
        manifest.status = "needs-attention";
        writeRawVerified(key, JSON.stringify(manifest));
        return manifest;
      }
      const size = new TextEncoder().encode(JSON.stringify(mutation)).byteLength;
      if (chunk.length >= available.remainingItems || bytes + size > available.remainingBytes) break;
      chunk.push(mutation); bytes += size; index++;
    }
    if (chunk.length === 0) { if (index === manifest.intents!.length) break; return manifest; }
    await commitMigrationBatch(userId, tabId, chunk, [], manifest.operationId, boundary, datasetId);
    boundary();
    manifest.enqueuedMutationIds = [...new Set([...manifest.enqueuedMutationIds, ...chunk.map((m) => m.mutationId)])];
    writeRawVerified(key, JSON.stringify(manifest));
    notifyOutboxChanged(userId);
  }
  const ledger = getMigrationLedger(userId, datasetId);
  if (!ledger) throw new Error("Migration ledger disappeared; completion refused");
  const outcomes = ledger.mutationIds.map((id) => getReceiptOutcome(userId, id));
  if (outcomes.includes("discarded")) manifest.status = "needs-attention";
  else if (!ledger.unresolvedIds?.length && !getUnresolvedRecords(userId).some((r) => r.operationId === manifest.operationId) &&
      outcomes.every((outcome) => outcome === "accepted")) manifest.status = "completed";
  manifest.updatedAt = new Date().toISOString();
  writeRawVerified(key, JSON.stringify(manifest));
  return manifest;
}

/** Recover shared handoffs before a reader is mounted; uses the executor's global lock. */
export async function recoverMigrationHandoffs(): Promise<void> {
  if (typeof navigator === "undefined" || !navigator.locks) {
    // Ordinary account-sync journals are recovered under the per-user fallback
    // lock during persistence initialization. Only a shared handoff requires the
    // browser-wide lock that Safari does not provide.
    if (hasPendingDurableWrites("handoff")) throw new Error("Recovery requires an exclusive browser lock");
    return;
  }
  await navigator.locks.request(
    "novel-reader:anonymous-migration",
    { ifAvailable: true },
    (lock) => {
      if (!lock) return;
      recoverDurableWrites(undefined, true);
    }
  );
}

export async function resumePendingMigration(
  userId: string,
  options?: MigrationExecutionOptions
): Promise<MigrationManifest | null> {
  if (!isValidUserId(userId)) return null;
  const prefix = `${MANIFEST_PREFIX}${userId}:`;
  const manifestKeys: string[] = [];
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (key?.startsWith(prefix)) manifestKeys.push(key);
  }
  for (const key of manifestKeys.sort()) {
    const raw = localStorage.getItem(key);
    if (!raw) continue;
    const manifest = validateMigrationManifest(JSON.parse(raw));
    if (manifest.userId !== userId || buildManifestKey(userId, manifest.datasetId) !== key) {
      throw new Error("Migration manifest key ownership mismatch");
    }
    if (manifest.status === "pending-sync" || (manifest.sourceScope !== undefined &&
        ["preparing", "importing"].includes(manifest.status) && manifest.enqueuedMutationIds.length === 0)) {
      return executeAnonymousDataMigration(userId, manifest.datasetId, manifest.consent, options);
    }
  }
  return null;
}
