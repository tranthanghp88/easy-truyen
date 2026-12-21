import type { SyncDomain, SyncMutation } from "./syncTypes";
import { buildScopedKey, USER_DATA_DOMAINS, isValidUserId, isValidDatasetId } from "./storageScope";
import { isValidUuid } from "./syncValidators";
import { generateUuid } from "./syncDevice";
import { markSyncRecovery } from "./syncRecovery";

export type MigrationReceiptStatus =
  | "registered"
  | "submitted"
  | "acknowledged"
  | "conflict"
  | "discarded";

export interface MigrationReceipt {
  formatVersion: 1;
  mutationId: string;
  operationId: string;
  datasetId: string;
  userId: string;
  domain: SyncDomain;
  entityKey: string;
  intentIdentity?: string;
  serverOutcome?: "applied" | "duplicate" | "unchanged" | "applied_and_pruned";
  status: MigrationReceiptStatus;
  serverRevision: number | null;
  replacementMutationId?: string;
  conflictAction?: "keep-cloud" | "use-device";
  createdAt: string;
  updatedAt: string;
}

export interface MigrationReceiptLedger {
  version: 1;
  operationId: string;
  datasetId: string;
  userId: string;
  sourceChecksum: string;
  backupReference?: string;
  mutationIds: string[];
  unresolvedIds?: string[];
  createdAt: string;
  updatedAt: string;
}

export function buildReceiptKey(userId: string, mutationId: string): string {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  if (!isValidUuid(mutationId)) throw new Error("Invalid mutation id");
  return `novel-reader:user:${userId}:migration-receipt:${mutationId}:v1`;
}

export function buildLedgerKey(userId: string, datasetId: string): string {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  if (!isValidDatasetId(datasetId)) throw new Error("Invalid dataset id");
  return `novel-reader:user:${userId}:migration-ledger:${datasetId}:v1`;
}

export function validateReceipt(data: unknown): MigrationReceipt {
  if (!data || typeof data !== "object") {
    throw new Error("Invalid migration receipt: not an object");
  }
  const r = data as Partial<MigrationReceipt>;
  if (r.formatVersion !== 1) {
    throw new Error("Invalid migration receipt formatVersion");
  }
  if (!r.mutationId || !isValidUuid(r.mutationId)) {
    throw new Error("Invalid migration receipt mutationId");
  }
  if (!r.userId || !isValidUserId(r.userId)) {
    throw new Error("Invalid migration receipt userId");
  }
  if (!r.datasetId || !isValidDatasetId(r.datasetId)) {
    throw new Error("Invalid migration receipt datasetId");
  }
  if (!r.operationId || typeof r.operationId !== "string" || !r.operationId.trim()) {
    throw new Error("Invalid migration receipt operationId");
  }
  if (!["reading-progress", "speech-progress", "chapter-state", "bookmark", "reading-history", "user-setting"].includes(String(r.domain))) {
    throw new Error("Invalid migration receipt domain");
  }
  if (!r.entityKey || typeof r.entityKey !== "string") {
    throw new Error("Invalid migration receipt entityKey");
  }
  const validStatuses: MigrationReceiptStatus[] = ["registered", "submitted", "acknowledged", "conflict", "discarded"];
  if (!r.status || !validStatuses.includes(r.status)) {
    throw new Error(`Invalid migration receipt status: ${r.status}`);
  }
  if (!(r.serverRevision === null || (Number.isInteger(r.serverRevision) && Number(r.serverRevision) >= 1)) ||
      typeof r.createdAt !== "string" || !Number.isFinite(Date.parse(r.createdAt)) ||
      typeof r.updatedAt !== "string" || !Number.isFinite(Date.parse(r.updatedAt)) ||
      (r.replacementMutationId !== undefined && !isValidUuid(r.replacementMutationId)) ||
      (r.conflictAction !== undefined && !["keep-cloud", "use-device"].includes(r.conflictAction))) {
    throw new Error("Invalid migration receipt outcome metadata");
  }
  if ((r.intentIdentity !== undefined && typeof r.intentIdentity !== "string") ||
      (r.serverOutcome !== undefined && !["applied", "duplicate", "unchanged", "applied_and_pruned"].includes(r.serverOutcome))) throw new Error("Invalid immutable receipt proof");
  return data as MigrationReceipt;
}

export function validateLedger(data: unknown): MigrationReceiptLedger {
  if (!data || typeof data !== "object") {
    throw new Error("Invalid migration ledger: not an object");
  }
  const l = data as Partial<MigrationReceiptLedger>;
  if (l.version !== 1) {
    throw new Error("Invalid migration ledger version");
  }
  if (!l.userId || !isValidUserId(l.userId)) {
    throw new Error("Invalid migration ledger userId");
  }
  if (!l.datasetId || !isValidDatasetId(l.datasetId)) {
    throw new Error("Invalid migration ledger datasetId");
  }
  if (!l.operationId || typeof l.operationId !== "string") {
    throw new Error("Invalid migration ledger operationId");
  }
  if (!Array.isArray(l.mutationIds)) {
    throw new Error("Invalid migration ledger mutationIds: expected array");
  }
  if (new Set(l.mutationIds).size !== l.mutationIds.length || l.mutationIds.some((id) => !isValidUuid(id)) ||
      typeof l.sourceChecksum !== "string" || !l.sourceChecksum ||
      typeof l.createdAt !== "string" || !Number.isFinite(Date.parse(l.createdAt)) ||
      typeof l.updatedAt !== "string" || !Number.isFinite(Date.parse(l.updatedAt))) {
    throw new Error("Invalid migration ledger contents");
  }
  if (l.unresolvedIds !== undefined && (!Array.isArray(l.unresolvedIds) ||
      l.unresolvedIds.some((id) => !isValidUuid(id)) || new Set(l.unresolvedIds).size !== l.unresolvedIds.length)) throw new Error("Invalid unresolved ledger IDs");
  return data as MigrationReceiptLedger;
}

export function registerMigrationLedger(
  userId: string,
  datasetId: string,
  operationId: string,
  sourceChecksum: string,
  mutations: SyncMutation[],
  backupReference?: string,
  writer: DurableWriter = writeRawVerified,
  unresolvedIds: string[] = []
): void {
  if (!isValidUserId(userId)) throw new Error("Invalid storage user id");
  if (!isValidDatasetId(datasetId)) throw new Error("Invalid dataset id");

  const ledgerKey = buildLedgerKey(userId, datasetId);
  const now = new Date().toISOString();
  const mutationIds = mutations.map((m) => m.mutationId);

  const ledger: MigrationReceiptLedger = {
    version: 1,
    operationId,
    datasetId,
    userId,
    sourceChecksum,
    ...(backupReference ? { backupReference } : {}),
    mutationIds,
    unresolvedIds,
    createdAt: now,
    updatedAt: now,
  };

  validateLedger(ledger);
  const previous = getMigrationLedger(userId, datasetId);
  if (previous && (previous.operationId !== operationId || previous.sourceChecksum !== sourceChecksum ||
      previous.backupReference !== backupReference || mutationIds.some((id) => !previous.mutationIds.includes(id)))) {
    throw new Error("Existing migration ledger mismatch; original preserved");
  }
  // Validate all existing receipt bindings before writing any part of this registration.
  for (const mutation of mutations) {
    const receipt = getReceipt(userId, mutation.mutationId);
    if (mutation.userId !== userId || (receipt && (receipt.operationId !== operationId || receipt.datasetId !== datasetId ||
        receipt.domain !== mutation.domain || receipt.entityKey !== mutation.entityKey ||
        (receipt.intentIdentity !== undefined && receipt.intentIdentity !== mutationIdentity(mutation))))) {
      throw new Error("Migration receipt intent binding mismatch");
    }
  }
  const serializedLedger = JSON.stringify(previous ?? ledger);
  writer(ledgerKey, serializedLedger);
  if (localStorage.getItem(ledgerKey) !== serializedLedger) {
    throw new Error("Migration ledger write verification failed");
  }

  for (const mut of mutations) {
    const receiptKey = buildReceiptKey(userId, mut.mutationId);
    const existingRaw = localStorage.getItem(receiptKey);
    if (existingRaw) {
      const previousReceipt = getReceipt(userId, mut.mutationId)!;
      if (previousReceipt.intentIdentity === undefined) {
        if (previousReceipt.status !== "registered") throw new Error("Legacy receipt lacks immutable intent proof");
        writer(receiptKey, JSON.stringify({ ...previousReceipt, intentIdentity: mutationIdentity(mut) }));
      }
      continue;
    }
    const receipt: MigrationReceipt = {
      formatVersion: 1,
      mutationId: mut.mutationId,
      operationId,
      datasetId,
      userId,
      domain: mut.domain,
      entityKey: mut.entityKey,
      intentIdentity: mutationIdentity(mut),
      status: "registered",
      serverRevision: mut.baseServerRevision,
      createdAt: now,
      updatedAt: now,
    };
    const serializedReceipt = JSON.stringify(receipt);
    writer(receiptKey, serializedReceipt);
    if (localStorage.getItem(receiptKey) !== serializedReceipt) {
      throw new Error(`Migration receipt write verification failed for ${mut.mutationId}`);
    }
  }
}

export function markReceiptSubmitted(
  userId: string,
  mutationId: string,
  operationIdOrWriter?: string | DurableWriter,
  explicitWriter?: DurableWriter,
): void {
  const writer = typeof operationIdOrWriter === "function"
    ? operationIdOrWriter
    : explicitWriter ?? writeRawVerified;
  const key = buildReceiptKey(userId, mutationId);
  const raw = localStorage.getItem(key);
  if (!raw) return; // Not a migration mutation
  const receipt = getReceipt(userId, mutationId)!;
  if (typeof operationIdOrWriter === "string" && receipt.operationId !== operationIdOrWriter) {
    throw new Error("Migration receipt operation mismatch");
  }
  if (receipt.status === "registered") {
    receipt.status = "submitted";
    receipt.updatedAt = new Date().toISOString();
    const serialized = JSON.stringify(receipt);
    writer(key, serialized);
    if (localStorage.getItem(key) !== serialized) {
      throw new Error("Failed to verify submitted receipt write");
    }
  }
}

export function recordTerminalReceipt(
  userId: string,
  mutationId: string,
  status: "acknowledged" | "conflict" | "discarded",
  serverRevision: number | null = null,
  extra?: { replacementMutationId?: string; conflictAction?: "keep-cloud" | "use-device"; serverOutcome?: MigrationReceipt["serverOutcome"] },
  writer: DurableWriter = writeRawVerified
): { key: string; previousRaw: string | null } | null {
  const key = buildReceiptKey(userId, mutationId);
  const previousRaw = localStorage.getItem(key);
  if (!previousRaw) return null; // Not a migration mutation

  const receipt = getReceipt(userId, mutationId)!;
  receipt.status = status;
  if (status === "acknowledged") receipt.serverOutcome = extra?.serverOutcome;
  receipt.serverRevision = serverRevision ?? null;
  if (extra?.replacementMutationId) {
    receipt.replacementMutationId = extra.replacementMutationId;
  }
  if (extra?.conflictAction) {
    receipt.conflictAction = extra.conflictAction;
  }
  receipt.updatedAt = new Date().toISOString();

  const serialized = JSON.stringify(receipt);
  writer(key, serialized);
  if (localStorage.getItem(key) !== serialized) {
    throw new Error("Failed to verify terminal receipt write");
  }

  return { key, previousRaw };
}

export function linkReplacementMutation(
  userId: string,
  originalMutationId: string,
  replacementMutationId: string,
  replacement?: SyncMutation,
  writer: DurableWriter = writeRawVerified
): void {
  const originalKey = buildReceiptKey(userId, originalMutationId);
  const originalRaw = localStorage.getItem(originalKey);
  if (!originalRaw) return;

  const originalReceipt = getReceipt(userId, originalMutationId)!;
  if (localStorage.getItem(buildReceiptKey(userId, replacementMutationId)) !== null) {
    throw new Error("Replacement receipt already exists; preserved");
  }
  originalReceipt.replacementMutationId = replacementMutationId;
  originalReceipt.conflictAction = "use-device";
  originalReceipt.updatedAt = new Date().toISOString();

  const serializedOrig = JSON.stringify(originalReceipt);
  writer(originalKey, serializedOrig);
  if (localStorage.getItem(originalKey) !== serializedOrig) {
    throw new Error("Failed to verify replacement receipt link");
  }

  // Create child receipt for the replacement mutation
  const replacementKey = buildReceiptKey(userId, replacementMutationId);
  const replacementReceipt: MigrationReceipt = {
    formatVersion: 1,
    mutationId: replacementMutationId,
    operationId: originalReceipt.operationId,
    datasetId: originalReceipt.datasetId,
    userId,
    domain: originalReceipt.domain,
    entityKey: originalReceipt.entityKey,
    ...(replacement ? { intentIdentity: mutationIdentity(replacement) } : {}),
    status: "submitted",
    serverRevision: originalReceipt.serverRevision,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const serializedRepl = JSON.stringify(replacementReceipt);
  writer(replacementKey, serializedRepl);
  if (localStorage.getItem(replacementKey) !== serializedRepl) {
    throw new Error("Failed to verify replacement child receipt write");
  }
}

export function getReceipt(userId: string, mutationId: string): MigrationReceipt | null {
  const key = buildReceiptKey(userId, mutationId);
  const raw = localStorage.getItem(key);
  if (!raw) return null;
  const receipt = validateReceipt(JSON.parse(raw));
  if (receipt.userId !== userId || receipt.mutationId !== mutationId) throw new Error("Migration receipt key ownership mismatch");
  return receipt;
}

export function getMigrationLedger(userId: string, datasetId: string): MigrationReceiptLedger | null {
  const key = buildLedgerKey(userId, datasetId);
  const raw = localStorage.getItem(key);
  if (!raw) return null;
  const ledger = validateLedger(JSON.parse(raw));
  if (ledger.userId !== userId || ledger.datasetId !== datasetId) throw new Error("Migration ledger key ownership mismatch");
  return ledger;
}

export function isMigrationMutation(userId: string, mutationId: string): boolean {
  if (!isValidUserId(userId) || !isValidUuid(mutationId)) return false;
  return localStorage.getItem(buildReceiptKey(userId, mutationId)) !== null;
}

export function captureReceiptSnapshot(userId: string, mutationId: string): { key: string; raw: string | null } {
  const key = buildReceiptKey(userId, mutationId);
  return { key, raw: localStorage.getItem(key) };
}

export function restoreReceiptSnapshotVerified(snapshot: { key: string; raw: string | null }): void {
  if (snapshot.raw === null) {
    localStorage.removeItem(snapshot.key);
    if (localStorage.getItem(snapshot.key) !== null) {
      throw new Error("Receipt snapshot rollback removal failed");
    }
  } else {
    localStorage.setItem(snapshot.key, snapshot.raw);
    if (localStorage.getItem(snapshot.key) !== snapshot.raw) {
      throw new Error("Receipt snapshot rollback restore failed");
    }
  }
}

/** Conflict choices are terminal only when the explicit choice has committed. */
export function getReceiptOutcome(userId: string, mutationId: string): "waiting" | "accepted" | "discarded" {
  const visited = new Set<string>();
  const origin = getReceipt(userId, mutationId);
  if (!origin) return "waiting";
  let receipt: MigrationReceipt | null = origin;
  while (receipt) {
    if (visited.has(receipt.mutationId)) throw new Error("Cyclic migration replacement receipts");
    visited.add(receipt.mutationId);
    if (receipt.operationId !== origin.operationId || receipt.datasetId !== origin.datasetId ||
        receipt.domain !== origin.domain || receipt.entityKey !== origin.entityKey) {
      throw new Error("Replacement receipt ownership mismatch");
    }
    if (receipt.replacementMutationId) {
      receipt = getReceipt(userId, receipt.replacementMutationId);
      continue;
    }
    if (receipt.status === "acknowledged") return receipt.intentIdentity && receipt.serverOutcome ? "accepted" : "waiting";
    if (receipt.status === "conflict" && receipt.conflictAction === "keep-cloud") return receipt.intentIdentity ? "accepted" : "waiting";
    return receipt.status === "discarded" ? "discarded" : "waiting";
  }
  return "waiting";
}

/** Exact, deterministic JSON identity; no shortened hash can hide a payload change. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const raw = JSON.stringify(value);
    if (raw === undefined) throw new Error("Non-JSON identity value");
    return raw;
  }
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(value).sort().filter((key) => (value as Record<string, unknown>)[key] !== undefined)
    .map((key) => JSON.stringify(key) + ":" + canonicalJson((value as Record<string, unknown>)[key])).join(",") + "}";
}

export function mutationIdentity(m: Pick<SyncMutation, "userId" | "mutationId" | "deviceId" | "domain" | "entityKey" | "operation" | "payload" | "explicitIntent">): string {
  // Retries, processing attempts and revision rebases are not new intent.
  return canonicalJson({ userId: m.userId, mutationId: m.mutationId, deviceId: m.deviceId,
    domain: m.domain, entityKey: m.entityKey, operation: m.operation, payload: m.payload, explicitIntent: m.explicitIntent });
}

export type DurableWriter = (key: string, value: string | null) => void;
export function writeRawVerified(key: string, value: string | null): void {
  if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value);
  if (localStorage.getItem(key) !== value) throw new Error("Durable write verification failed");
}

export interface DurableJournal {
  version: 1;
  id: string;
  userId: string;
  kind: "sync" | "handoff";
  datasetIds: string[];
  stage: "writing" | "rolling-back" | "completed";
  entries: Array<{ key: string; before: string | null; values: Array<string | null> }>;
}
const DURABLE_PREFIX = "novel-reader:durable-writes:";
export function durableJournalKey(userId: string, id: string): string {
  if (!isValidUserId(userId) || !isValidUuid(id)) throw new Error("Invalid durable journal identity");
  return `${DURABLE_PREFIX}${userId}:${id}`;
}

function assertJournalKey(j: DurableJournal, key: string): void {
  const uid = j.userId;
  const prefix = `novel-reader:user:${uid}:`;
  if (j.kind === "sync") {
    if (USER_DATA_DOMAINS.some((domain) => buildScopedKey({ kind: "user", userId: uid }, domain) === key)) return;
    if (["sync-metadata:v1", "sync-conflicts:v1", "unresolved-sync:v1"].some((suffix) => key === prefix + suffix)) return;
    const outboxPrefix = prefix + "sync-outbox:v1:mutation:";
    if (key.startsWith(outboxPrefix) && isValidUuid(key.slice(outboxPrefix.length))) return;
    const receiptPrefix = prefix + "migration-receipt:";
    if (key.startsWith(receiptPrefix) && key.endsWith(":v1") && isValidUuid(key.slice(receiptPrefix.length, -3))) return;
    if (j.datasetIds.some((id) => key === buildLedgerKey(uid, id))) return;
  }
  if (j.datasetIds.some((id) => USER_DATA_DOMAINS.some((domain) =>
      key === buildScopedKey({ kind: "local", userId: uid, datasetId: id }, domain)))) return;
  if (j.kind === "handoff") {
    if (["novel-reader:dataset-id", "novel-reader:anonymous-provenance:v1", `novel-reader:active-local-dataset:${uid}`].includes(key)) return;
    if (USER_DATA_DOMAINS.some((domain) => key === buildScopedKey({ kind: "anonymous" }, domain) || key === buildScopedKey({ kind: "legacy" }, domain))) return;
    if (j.datasetIds.some((id) => key === `novel-reader:migration-manifest:${uid}:${id}` || key === `novel-reader:deferred-dataset:${uid}:${id}`)) return;
  }
  throw new Error("Durable journal key outside operation allowlist");
}

function validateDurableJournal(raw: string, key: string): DurableJournal {
  const j = JSON.parse(raw) as DurableJournal;
  if (!j || j.version !== 1 || durableJournalKey(j.userId, j.id) !== key ||
      !["sync", "handoff"].includes(j.kind) || !["writing", "rolling-back", "completed"].includes(j.stage) ||
      !Array.isArray(j.datasetIds) || j.datasetIds.some((id) => !isValidDatasetId(id)) ||
      !Array.isArray(j.entries) || new Set(j.entries.map((e) => e?.key)).size !== j.entries.length) throw new Error("Invalid durable journal");
  for (const e of j.entries) {
    assertJournalKey(j, e.key);
    if ((e.before !== null && typeof e.before !== "string") || !Array.isArray(e.values) || e.values.length === 0 ||
        e.values.some((v) => v !== null && typeof v !== "string")) throw new Error("Invalid durable journal values");
  }
  return j;
}

function rollbackDurableJournal(j: DurableJournal): void {
  const key = durableJournalKey(j.userId, j.id);
  // Validate ALL values before any restoration; changed data is preserved.
  for (const e of j.entries) {
    const actual = localStorage.getItem(e.key);
    if (actual !== e.before && !e.values.includes(actual)) throw new Error("Durable recovery target changed; preserved");
  }
  j.stage = "rolling-back";
  writeRawVerified(key, JSON.stringify(j));
  for (const e of [...j.entries].reverse()) writeRawVerified(e.key, e.before);
  writeRawVerified(key, null);
}

/** Caller holds account lock, or global migration lock for shared guest handoffs. */
export function recoverDurableWrites(userId?: string, handoffsOnly = false): void {
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
    .filter((key): key is string => Boolean(key?.startsWith(userId ? `${DURABLE_PREFIX}${userId}:` : DURABLE_PREFIX)));
  for (const key of keys) {
    try {
      const j = validateDurableJournal(localStorage.getItem(key)!, key);
      if (userId && j.userId !== userId) throw new Error("Durable journal owner mismatch");
      if (handoffsOnly !== (j.kind === "handoff")) continue;
      if (j.stage === "completed") writeRawVerified(key, null);
      else rollbackDurableJournal(j);
    } catch (error) { markSyncRecovery("durable-journal-recovery-failed"); throw error; }
  }
}

export function hasPendingDurableWrites(kind: DurableJournal["kind"]): boolean {
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
    .filter((key): key is string => Boolean(key?.startsWith(DURABLE_PREFIX)));
  for (const key of keys) {
    const raw = localStorage.getItem(key);
    if (!raw) continue;
    let candidate: unknown;
    try {
      candidate = JSON.parse(raw);
    } catch {
      throw new Error("Invalid durable journal");
    }
    if (!candidate || typeof candidate !== "object" || !("kind" in candidate)) {
      throw new Error("Invalid durable journal");
    }
    if ((candidate as { kind?: unknown }).kind !== kind) continue;
    if (validateDurableJournal(raw, key).kind === kind) return true;
  }
  return false;
}

export function beginDurableWrites(userId: string, kind: DurableJournal["kind"] = "sync", datasetIds: string[] = []) {
  if (datasetIds.some((id) => !isValidDatasetId(id))) throw new Error("Invalid journal dataset");
  const j: DurableJournal = { version: 1, id: generateUuid(), userId, kind, datasetIds, stage: "writing", entries: [] };
  const key = durableJournalKey(userId, j.id);
  writeRawVerified(key, JSON.stringify(j));
  let committed = false;
  const write: DurableWriter = (target, value) => {
    if (committed) throw new Error("Durable transaction already committed");
    assertJournalKey(j, target);
    let e = j.entries.find((entry) => entry.key === target);
    if (!e) { e = { key: target, before: localStorage.getItem(target), values: [] }; j.entries.push(e); }
    else if (localStorage.getItem(target) !== e.values.at(-1)) throw new Error("Durable transaction target changed");
    e.values.push(value);
    writeRawVerified(key, JSON.stringify(j));
    writeRawVerified(target, value);
  };
  return {
    write,
    commit() {
      for (const e of j.entries) if (localStorage.getItem(e.key) !== e.values.at(-1)) throw new Error("Durable commit mismatch");
      j.stage = "completed";
      writeRawVerified(key, JSON.stringify(j));
      committed = true;
      try { writeRawVerified(key, null); } catch { /* committed cleanup is retried on startup */ }
    },
    rollback() {
      if (committed) return;
      try { rollbackDurableJournal(j); }
      catch (error) { markSyncRecovery("durable-rollback-failed"); throw error; }
    },
  };
}

export function assertReceiptIntent(userId: string, mutation: SyncMutation): void {
  const receipt = getReceipt(userId, mutation.mutationId);
  if (receipt && receipt.intentIdentity !== mutationIdentity(mutation)) throw new Error("Migration immutable intent mismatch");
}

export function attachResolvedIntent(userId: string, datasetId: string, operationId: string, unresolvedId: string,
  mutation: SyncMutation, writer: DurableWriter): void {
  const ledger = getMigrationLedger(userId, datasetId);
  if (!ledger || ledger.operationId !== operationId || !ledger.unresolvedIds?.includes(unresolvedId)) throw new Error("Unresolved intent is not owned by original ledger");
  if (getReceipt(userId, mutation.mutationId)) throw new Error("Resolved receipt already exists without atomic removal");
  const now = new Date().toISOString();
  const receipt: MigrationReceipt = { formatVersion: 1, userId, datasetId, operationId,
    mutationId: mutation.mutationId, domain: mutation.domain, entityKey: mutation.entityKey,
    intentIdentity: mutationIdentity(mutation), status: "submitted", serverRevision: mutation.baseServerRevision,
    createdAt: now, updatedAt: now };
  writer(buildReceiptKey(userId, mutation.mutationId), JSON.stringify(receipt));
  writer(buildLedgerKey(userId, datasetId), JSON.stringify({ ...ledger,
    mutationIds: [...ledger.mutationIds, mutation.mutationId],
    unresolvedIds: ledger.unresolvedIds.filter((id) => id !== unresolvedId), updatedAt: now }));
}
