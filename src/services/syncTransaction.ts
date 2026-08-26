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

export async function commitLocalAndEnqueue(
  userId: string,
  tabId: string,
  localKey: string,
  newValue: string | null,
  mutationInput: Omit<SyncMutation, "status" | "retryCount" | "nextRetryAt">
): Promise<void> {
  return acquireWriteLock(userId, tabId, async () => {
    validateLocalKeyNamespace(userId, localKey);

    const candidate: SyncMutation = { ...mutationInput, status: "pending", retryCount: 0, nextRetryAt: null };
    const mutationValidation = validateMutation(candidate, userId);
    if (!mutationValidation.isValid) throw new Error(`Invalid mutation payload: ${mutationValidation.reason}`);
    if (localStorage.getItem(buildMutationKey(userId, mutationInput.mutationId)) !== null) {
      throw new Error("duplicate-mutation-id");
    }

    const transactionId = mutationInput.mutationId; // Use mutationId as transactionId for simplicity and 1-to-1 tracking
    const journalKey = buildTransactionKey(userId, transactionId);

    // 1. Capture snapshot before raw
    const beforeRaw = localStorage.getItem(localKey);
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

    const serializedJournal = JSON.stringify(journal);

    // 3. Speculative write to verify capacity limits
    try {
      localStorage.setItem(journalKey, serializedJournal);
      const readBack = localStorage.getItem(journalKey);
      if (readBack !== serializedJournal) {
        throw new Error("Verification failure");
      }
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
    journal.stage = "local-written";
    journal.updatedAt = new Date().toISOString();
    localStorage.setItem(journalKey, JSON.stringify(journal));

    // 5. Enqueue mutation
    try {
      await enqueueInternal(userId, mutationInput);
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
    journal.stage = "outbox-written";
    journal.updatedAt = new Date().toISOString();
    localStorage.setItem(journalKey, JSON.stringify(journal));

    // 6. Complete stage
    journal.stage = "completed";
    journal.updatedAt = new Date().toISOString();
    localStorage.setItem(journalKey, JSON.stringify(journal));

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
        if (journal.formatVersion !== 1 || journal.userId !== userId ||
            buildTransactionKey(userId, journal.transactionId) !== key || journal.mutationId !== journal.transactionId) {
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
          } else if (calculateChecksum(localStorage.getItem(journal.localKey)) !== journal.afterRawChecksum) {
            throw new Error("Transaction checksum mismatch during recovery");
          }
          localStorage.removeItem(key);
        } else if (journal.stage === "outbox-written" || journal.stage === "completed") {
          // Check checksums
          const localVal = localStorage.getItem(journal.localKey);
          const localChecksum = calculateChecksum(localVal);
          const mutation = readVerifiedMutation(userId, journal.mutationId);

          if (localChecksum === journal.afterRawChecksum && mutation) {
            // Success -> Complete and clean up
            localStorage.removeItem(key);
          } else {
            // Unrecoverable state -> Downgrade to recovery mode
            setPersistenceMode("recovery");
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
