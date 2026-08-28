import { buildTransactionKey, buildMutationKey, buildScopedKey, STORAGE_DOMAINS } from "./storageScope";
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

function writeAndVerifyJournal(journalKey: string, journal: LocalSyncTransactionJournal): void {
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
