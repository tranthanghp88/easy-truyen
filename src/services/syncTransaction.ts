import { buildTransactionKey, buildMutationKey, buildScopedKey, isValidUserId, isValidDatasetId, STORAGE_DOMAINS, USER_DATA_DOMAINS, type StorageDomain } from "./storageScope";
import { acquireWriteLock } from "./syncWriteLock";
import { enqueueInternal } from "./syncOutbox";
import { setPersistenceMode } from "./storage";
import type { LocalSyncTransactionJournal, SyncMutation } from "./syncTypes";
import { validateMutation } from "./syncValidators";

function calculateChecksum(value: string | null): string {
  if (value === null) return "null-hash";
  let hash = 5381;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 33) ^ value.charCodeAt(i);
  }
  return String(hash >>> 0);
}

function hasSensitiveContent(value: string | null): boolean {
  if (!value) return false;
  const lower = value.toLowerCase();
  return (
    lower.includes("password") ||
    lower.includes("token") ||
    lower.includes("session") ||
    lower.includes("jwt") ||
    lower.includes("access_token") ||
    lower.includes("refresh_token")
  );
}

function restoreAndVerify(key: string, value: string | null): void {
  if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, value);
  if (localStorage.getItem(key) !== value) throw new Error("Transaction rollback verification failed");
}

function readVerifiedMutation(userId: string, mutationId: string): SyncMutation | null {
  const raw = localStorage.getItem(buildMutationKey(userId, mutationId));
  if (raw === null) return null;
  const value: unknown = JSON.parse(raw);
  const validation = validateMutation(value, userId);
  if (!validation.isValid || typeof value !== "object" || value === null ||
      (value as SyncMutation).mutationId !== mutationId) throw new Error("Transaction mutation verification failed");
  return value as SyncMutation;
}

export function validateLocalKeyNamespace(userId: string, key: string): void {
  const allowedDomains = [STORAGE_DOMAINS.reading, STORAGE_DOMAINS.speech, STORAGE_DOMAINS.settings,
    STORAGE_DOMAINS.playerSettings, STORAGE_DOMAINS.bookmarks, STORAGE_DOMAINS.history,
    STORAGE_DOMAINS.chapterStates, STORAGE_DOMAINS.theme] as const;
  const allowed = new Set(allowedDomains.map((domain) => buildScopedKey({ kind: "user", userId }, domain)));
  if (!allowed.has(key)) throw new Error("Key is not an approved user data domain");
}

function writeAndVerifyJournal<T>(journalKey: string, journal: T): void {
  const serialized = JSON.stringify(journal);
  localStorage.setItem(journalKey, serialized);
  if (localStorage.getItem(journalKey) !== serialized) {
    throw new Error("Journal write verification failed");
  }
}

export async function commitLocalAndEnqueue(
  userId: string,
  tabId: string,
  localKey: string,
  newValue: string | null,
  mutationInput: Omit<SyncMutation, "status" | "retryCount" | "nextRetryAt">,
  beforeRawOverride?: string | null
): Promise<void> {
  return acquireWriteLock(userId, tabId, async () => {
    validateLocalKeyNamespace(userId, localKey);

    const candidate: SyncMutation = { ...mutationInput, status: "pending", retryCount: 0, nextRetryAt: null };
    const mutationValidation = validateMutation(candidate, userId);
    if (!mutationValidation.isValid) {
      if (beforeRawOverride !== undefined && localStorage.getItem(localKey) === newValue) {
        restoreAndVerify(localKey, beforeRawOverride);
      }
      throw new Error(`Invalid mutation payload: ${mutationValidation.reason}`);
    }
    if (localStorage.getItem(buildMutationKey(userId, mutationInput.mutationId)) !== null) {
      if (beforeRawOverride !== undefined && localStorage.getItem(localKey) === newValue) {
        restoreAndVerify(localKey, beforeRawOverride);
      }
      throw new Error("duplicate-mutation-id");
    }

    const transactionId = mutationInput.mutationId; // Use mutationId as transactionId for simplicity and 1-to-1 tracking
    const journalKey = buildTransactionKey(userId, transactionId);

    // 1. Capture snapshot before raw
    const observedRaw = localStorage.getItem(localKey);
    const beforeRaw = beforeRawOverride === undefined ? observedRaw : beforeRawOverride;
    if (beforeRawOverride !== undefined && observedRaw !== newValue) {
      throw new Error("Local value changed before atomic enqueue");
    }
    if (hasSensitiveContent(beforeRaw) || hasSensitiveContent(newValue)) {
      throw new Error("Snapshot or new value contains sensitive credentials");
    }

    const afterRawChecksum = calculateChecksum(newValue);

    // 2. Prepared stage journal
    const journal: LocalSyncTransactionJournal = {
      formatVersion: 1,
      transactionId,
      userId,
      mutationId: mutationInput.mutationId,
      stage: "prepared",
      localKey,
      beforeRaw,
      afterRawChecksum,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    // 3. Speculative write to verify capacity limits
    try {
      writeAndVerifyJournal(journalKey, journal);
    } catch {
      localStorage.removeItem(journalKey);
      throw new Error("transaction-backup-capacity-exceeded");
    }

    // 4. Update stage to local-written & execute local write
    if (newValue === null) {
      localStorage.removeItem(localKey);
    } else {
      localStorage.setItem(localKey, newValue);
    }

    // Verify local write
    const localRead = localStorage.getItem(localKey);
    if (calculateChecksum(localRead) !== afterRawChecksum) {
      // Immediate local rollback if write mismatches
      if (beforeRaw === null) localStorage.removeItem(localKey);
      else localStorage.setItem(localKey, beforeRaw);
      localStorage.removeItem(journalKey);
      throw new Error("Local write verification failed");
    }

    // Update journal to local-written stage
    try {
      journal.stage = "local-written";
      journal.updatedAt = new Date().toISOString();
      writeAndVerifyJournal(journalKey, journal);
    } catch (err) {
      // If updating journal to local-written fails, rollback local write
      if (beforeRaw === null) localStorage.removeItem(localKey);
      else localStorage.setItem(localKey, beforeRaw);
      localStorage.removeItem(journalKey);
      if (localStorage.getItem(journalKey) !== null) {
        setPersistenceMode("recovery");
        throw new Error("Rollback journal cleanup verification failed");
      }
      throw err;
    }

    // 5. Enqueue mutation
    try {
      await enqueueInternal(userId, mutationInput);

      // Post-write verification of both local and mutation
      const postLocal = localStorage.getItem(localKey);
      if (calculateChecksum(postLocal) !== afterRawChecksum) {
        throw new Error("Local post-write verification mismatch");
      }
      const postMutation = readVerifiedMutation(userId, mutationInput.mutationId);
      if (!postMutation) {
        throw new Error("Mutation post-write verification mismatch");
      }
    } catch (error: unknown) {
      // Outbox enqueue failed -> perform local rollback
      try {
        if (beforeRaw === null) localStorage.removeItem(localKey);
        else localStorage.setItem(localKey, beforeRaw);

        // Verify rollback success
        const rolledBackValue = localStorage.getItem(localKey);
        if (rolledBackValue !== beforeRaw) {
          throw new Error("Verification mismatch");
        }
      } catch {
        // Rollback failed -> Lock system in Recovery / Read-Only mode
        setPersistenceMode("recovery");
        localStorage.removeItem(journalKey);
        throw new Error("Rollback failed. Persistence system downgraded to recovery mode.");
      }

      localStorage.removeItem(journalKey);
      throw error;
    }

    // Update journal to outbox-written stage
    try {
      journal.stage = "outbox-written";
      journal.updatedAt = new Date().toISOString();
      writeAndVerifyJournal(journalKey, journal);
    } catch {
      setPersistenceMode("recovery");
      throw new Error("Journal write failed at outbox-written stage. Downgraded to recovery.");
    }

    // 6. Complete stage
    try {
      journal.stage = "completed";
      journal.updatedAt = new Date().toISOString();
      writeAndVerifyJournal(journalKey, journal);
    } catch {
      setPersistenceMode("recovery");
      throw new Error("Journal write failed at completed stage. Downgraded to recovery.");
    }

    // 7. Clean up journal
    localStorage.removeItem(journalKey);
  });
}

export async function recoverInterruptedTransactions(userId: string, tabId: string): Promise<void> {
  await recoverInterruptedMigrationBatches(userId, tabId);
  return acquireWriteLock(userId, tabId, async () => {
    const prefix = `novel-reader:user:${userId}:sync-transaction:v1:`;
    const journalKeys: string[] = [];

    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith(prefix)) {
        journalKeys.push(key);
      }
    }

    for (const key of journalKeys) {
      const raw = localStorage.getItem(key);
      if (!raw) continue;

      try {
        const journal = JSON.parse(raw) as LocalSyncTransactionJournal;
        if (
          journal.formatVersion !== 1 ||
          journal.userId !== userId ||
          buildTransactionKey(userId, journal.transactionId) !== key ||
          journal.mutationId !== journal.transactionId
        ) {
          throw new Error("Invalid transaction journal");
        }
        validateLocalKeyNamespace(userId, journal.localKey);

        if (journal.stage === "prepared") {
          // Local was never written -> Rollback local
          restoreAndVerify(journal.localKey, journal.beforeRaw);
          // Delete outbox mutation if partial exists
          const mutationKey = buildMutationKey(userId, journal.mutationId);
          localStorage.removeItem(mutationKey);
          localStorage.removeItem(key);
        } else if (journal.stage === "local-written") {
          // Check if mutation exists in outbox
          const mutation = readVerifiedMutation(userId, journal.mutationId);

          if (!mutation) {
            // Mutation doesn't exist -> Rollback local to original state
            restoreAndVerify(journal.localKey, journal.beforeRaw);
            localStorage.removeItem(key);
          } else {
            // Mutation exists -> Validate local matches checksum
            const localVal = localStorage.getItem(journal.localKey);
            if (calculateChecksum(localVal) !== journal.afterRawChecksum) {
              throw new Error("Transaction local value checksum mismatch during local-written recovery");
            }
            localStorage.removeItem(key);
          }
        } else if (journal.stage === "outbox-written" || journal.stage === "completed") {
          // Check checksums and verify mutation exists and is valid
          const localVal = localStorage.getItem(journal.localKey);
          const localChecksum = calculateChecksum(localVal);
          const mutation = readVerifiedMutation(userId, journal.mutationId);

          if (localChecksum === journal.afterRawChecksum && mutation) {
            // Success -> Complete and clean up
            localStorage.removeItem(key);
          } else {
            // Unrecoverable state -> Downgrade to recovery mode
            throw new Error("Transaction verification mismatch during recovery");
          }
        }
      } catch (error) {
        // Force recovery mode on any parsing/execution failure
        setPersistenceMode("recovery");
        throw error;
      }
    }
  });
}

export interface MigrationBatchJournal {
  formatVersion: 1;
  batchId: string;
  userId: string;
  operationId?: string;
  mutationIds: string[];
  newlyEnqueuedMutationIds?: string[];
  preExistingMutationIds?: string[];
  mutations?: SyncMutation[];
  archiveKeys: string[];
  archiveSnapshots?: { key: string; prevValue: string | null; value: string }[];
  stage: "prepared" | "enqueued" | "completed";
  createdAt: string;
  updatedAt: string;
}

export function buildMigrationBatchKey(userId: string, batchId: string): string {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  return `novel-reader:user:${userId}:migration-batch:${batchId}`;
}

export function validateArchiveKeyAllowlist(userId: string, key: string): void {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  const validUserKey = USER_DATA_DOMAINS.some((domain) => buildScopedKey({ kind: "user", userId }, domain) === key);

  let validLocalKey = false;
  const localPrefix = `novel-reader:local:${userId}:`;
  if (key.startsWith(localPrefix)) {
    const remainder = key.slice(localPrefix.length);
    const firstColon = remainder.indexOf(":");
    if (firstColon > 0) {
      const datasetId = remainder.slice(0, firstColon);
      const domain = remainder.slice(firstColon + 1) as StorageDomain;
      if (isValidDatasetId(datasetId) && (USER_DATA_DOMAINS as readonly string[]).includes(domain)) {
        validLocalKey = true;
      }
    }
  }

  if (!validUserKey && !validLocalKey) {
    throw new Error(`Archive key ${key} is not within allowed user or local domain namespace`);
  }
}

export async function commitMigrationBatch(
  userId: string,
  tabId: string,
  mutationsToEnqueue: SyncMutation[],
  archiveRecords: { key: string; value: string }[],
  operationId?: string,
  assertBoundary: () => void = () => {}
): Promise<void> {
  return acquireWriteLock(userId, tabId, async () => {
    assertBoundary();
    const batchId = mutationsToEnqueue[0]?.mutationId || `mb-${Date.now()}`;
    const journalKey = buildMigrationBatchKey(userId, batchId);
    if (localStorage.getItem(journalKey) !== null) throw new Error("Unrecovered migration batch journal preserved");
    const mutationIds = mutationsToEnqueue.map((m) => m.mutationId);
    if (new Set(mutationIds).size !== mutationIds.length ||
        mutationsToEnqueue.some((m) => !validateMutation(m, userId).isValid) ||
        new Set(archiveRecords.map((r) => r.key)).size !== archiveRecords.length) {
      throw new Error("Invalid or duplicate migration batch input");
    }

    for (const rec of archiveRecords) {
      validateArchiveKeyAllowlist(userId, rec.key);
    }

    const archiveSnapshots = archiveRecords.map((rec) => ({
      key: rec.key,
      value: rec.value,
      prevValue: localStorage.getItem(rec.key),
    }));

    // 1. Prior to any write under lock, classify mutations into newlyEnqueued vs preExisting
    const newlyEnqueuedMutationIds: string[] = [];
    const preExistingMutationIds: string[] = [];

    for (const mut of mutationsToEnqueue) {
      const existingKey = buildMutationKey(userId, mut.mutationId);
      const existingRaw = localStorage.getItem(existingKey);
      if (existingRaw) {
        let existingMut: SyncMutation | null = null;
        try {
          existingMut = JSON.parse(existingRaw);
        } catch {
          throw new Error(`Corrupt existing mutation in outbox: ${mut.mutationId}`);
        }
        if (
          existingMut &&
          existingMut.userId === userId &&
          existingMut.mutationId === mut.mutationId &&
          existingMut.domain === mut.domain &&
          existingMut.entityKey === mut.entityKey &&
          existingMut.operation === mut.operation &&
          JSON.stringify(existingMut.payload) === JSON.stringify(mut.payload)
        ) {
          preExistingMutationIds.push(mut.mutationId);
          continue;
        }
        throw new Error(`Mutation payload collision or mismatch for ${mut.mutationId}`);
      }
      newlyEnqueuedMutationIds.push(mut.mutationId);
    }

    // 2. Persist and verify prepared journal containing explicit classification
    const journal: MigrationBatchJournal = {
      formatVersion: 1,
      batchId,
      userId,
      operationId,
      mutationIds,
      newlyEnqueuedMutationIds,
      preExistingMutationIds,
      mutations: mutationsToEnqueue,
      archiveKeys: archiveRecords.map((r) => r.key),
      archiveSnapshots,
      stage: "prepared",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    writeAndVerifyJournal(journalKey, journal);

    const writtenArchiveKeys: { key: string; prevValue: string | null }[] = [];
    const writtenNewMutations: string[] = [];

    try {
      // 3. Enqueue newly enqueued outbox mutations
      for (const mut of mutationsToEnqueue) {
        if (newlyEnqueuedMutationIds.includes(mut.mutationId)) {
          assertBoundary();
          // A write can succeed before its read-back throws. Roll back attempted writes too.
          writtenNewMutations.push(mut.mutationId);
          await enqueueInternal(userId, mut, { deferNotification: true });
        }
      }

      journal.stage = "enqueued";
      journal.updatedAt = new Date().toISOString();
      writeAndVerifyJournal(journalKey, journal);

      // 4. Write archive records with read-back verification
      assertBoundary();
      for (const rec of archiveSnapshots) {
        writtenArchiveKeys.push({ key: rec.key, prevValue: rec.prevValue });
        localStorage.setItem(rec.key, rec.value);
        if (localStorage.getItem(rec.key) !== rec.value) {
          throw new Error(`Archive record write verification failed for ${rec.key}`);
        }
      }

      journal.stage = "completed";
      journal.updatedAt = new Date().toISOString();
      writeAndVerifyJournal(journalKey, journal);

      localStorage.removeItem(journalKey);
      if (localStorage.getItem(journalKey) !== null) {
        throw new Error("Failed to remove completed migration batch journal key");
      }
    } catch (err) {
      // Verified Rollback discipline: rollback archive records & newly enqueued mutations, verifying each restoration
      try {
        for (const item of writtenArchiveKeys) {
          restoreAndVerify(item.key, item.prevValue);
        }
        for (const mutId of writtenNewMutations) {
          const mutKey = buildMutationKey(userId, mutId);
          localStorage.removeItem(mutKey);
          if (localStorage.getItem(mutKey) !== null) {
            throw new Error(`Rollback failed: could not remove new mutation ${mutId}`);
          }
        }
      } catch (rollbackErr) {
        setPersistenceMode("recovery");
        throw new Error(`Rollback verification failed: ${String(rollbackErr)}`);
      }

      localStorage.removeItem(journalKey);
      throw err;
    }
  });
}

export async function recoverInterruptedMigrationBatches(userId: string, tabId: string): Promise<void> {
  return acquireWriteLock(userId, tabId, async () => {
    const prefix = `novel-reader:user:${userId}:migration-batch:`;
    const journalKeys: string[] = [];

    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith(prefix)) {
        journalKeys.push(key);
      }
    }

    for (const key of journalKeys) {
      const raw = localStorage.getItem(key);
      if (!raw) continue;

      try {
        const journal = JSON.parse(raw) as MigrationBatchJournal;
        if (
          journal.formatVersion !== 1 ||
          journal.userId !== userId ||
          buildMigrationBatchKey(userId, journal.batchId) !== key
        ) {
          throw new Error("Invalid migration batch journal metadata");
        }

        // Validate every recovery instruction before deleting or restoring anything.
        const ids = journal.mutationIds;
        const fresh = journal.newlyEnqueuedMutationIds;
        const prior = journal.preExistingMutationIds;
        const mutations = journal.mutations;
        const snapshots = journal.archiveSnapshots;
        if (!["prepared", "enqueued", "completed"].includes(journal.stage) ||
            !Array.isArray(ids) || !Array.isArray(fresh) || !Array.isArray(prior) ||
            !Array.isArray(mutations) || !Array.isArray(snapshots) || !Array.isArray(journal.archiveKeys) ||
            new Set(ids).size !== ids.length || new Set([...fresh, ...prior]).size !== ids.length ||
            fresh.length + prior.length !== ids.length || [...fresh, ...prior].some((id) => !ids.includes(id)) ||
            mutations.length !== ids.length || mutations.some((m, i) =>
              !validateMutation(m, userId).isValid || m.mutationId !== ids[i]) ||
            snapshots.length !== journal.archiveKeys.length ||
            new Set(journal.archiveKeys).size !== journal.archiveKeys.length ||
            snapshots.some((s, i) => !s || s.key !== journal.archiveKeys[i] ||
              typeof s.value !== "string" || (s.prevValue !== null && typeof s.prevValue !== "string"))) {
          throw new Error("Invalid migration journal ownership or payload ledger; safety recovery required");
        }
        for (const expected of mutations) {
          const stored = localStorage.getItem(buildMutationKey(userId, expected.mutationId));
          if (stored === null) {
            if (journal.stage !== "prepared" || prior.includes(expected.mutationId)) {
              throw new Error("Missing migration mutation during recovery");
            }
            continue;
          }
          const actual = readVerifiedMutation(userId, expected.mutationId);
          if (!actual || actual.domain !== expected.domain || actual.entityKey !== expected.entityKey ||
              actual.operation !== expected.operation || actual.deviceId !== expected.deviceId ||
              actual.baseServerRevision !== expected.baseServerRevision ||
              JSON.stringify(actual.payload) !== JSON.stringify(expected.payload)) {
            throw new Error("Migration mutation payload changed; recovery preserved");
          }
        }
        for (const snapshot of snapshots) {
          validateArchiveKeyAllowlist(userId, snapshot.key);
          const current = localStorage.getItem(snapshot.key);
          if (current !== snapshot.prevValue && current !== snapshot.value) {
            throw new Error("Archive changed since migration; recovery preserved");
          }
        }

        if (journal.archiveKeys) {
          for (const archKey of journal.archiveKeys) {
            validateArchiveKeyAllowlist(userId, archKey);
          }
        }
        if (journal.archiveSnapshots) {
          for (const snap of journal.archiveSnapshots) {
            validateArchiveKeyAllowlist(userId, snap.key);
          }
        }

        if (journal.stage === "prepared") {
          // Strict ownership proof check: journal MUST contain newlyEnqueuedMutationIds & preExistingMutationIds
          if (!Array.isArray(journal.newlyEnqueuedMutationIds) || !Array.isArray(journal.preExistingMutationIds)) {
            throw new Error("Legacy or malformed migration journal missing newlyEnqueuedMutationIds ownership proof; safety recovery required");
          }

          // Revert archive keys to pre-migration value with read-back verification
          if (journal.archiveSnapshots) {
            for (const snap of journal.archiveSnapshots) {
              restoreAndVerify(snap.key, snap.prevValue);
            }
          }

          // Remove ONLY newly enqueued mutations verified by journal ownership proof
          for (const mutId of journal.newlyEnqueuedMutationIds) {
            const mutKey = buildMutationKey(userId, mutId);
            localStorage.removeItem(mutKey);
            if (localStorage.getItem(mutKey) !== null) {
              throw new Error(`Failed to remove newly enqueued mutation ${mutId} during recovery`);
            }
          }

          // Verify pre-existing mutations STILL exist intact in outbox
          for (const preId of journal.preExistingMutationIds) {
            const verified = readVerifiedMutation(userId, preId);
            if (!verified) {
              throw new Error(`Pre-existing mutation ${preId} missing or corrupt during prepared recovery`);
            }
          }

          localStorage.removeItem(key);
          if (localStorage.getItem(key) !== null) {
            throw new Error(`Failed to remove journal key ${key} after prepared recovery`);
          }
        } else if (journal.stage === "enqueued" || journal.stage === "completed") {
          // Verify all batch mutations exist and match full schema/ownership
          for (const mutId of journal.mutationIds) {
            const verified = readVerifiedMutation(userId, mutId);
            if (!verified) {
              throw new Error(`Missing or corrupt mutation ${mutId} in outbox during recovery`);
            }
          }
          // Complete archive writes if snapshots present
          if (journal.archiveSnapshots) {
            for (const snap of journal.archiveSnapshots) {
              restoreAndVerify(snap.key, snap.value);
            }
          }
          localStorage.removeItem(key);
          if (localStorage.getItem(key) !== null) {
            throw new Error(`Failed to remove journal key ${key} after recovery`);
          }
        }
      } catch (err) {
        setPersistenceMode("recovery");
        throw err;
      }
    }
  });
}
