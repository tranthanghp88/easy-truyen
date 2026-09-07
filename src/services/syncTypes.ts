export type SyncDomain =
  | "reading-progress"
  | "speech-progress"
  | "chapter-state"
  | "bookmark"
  | "reading-history"
  | "user-setting";

export type SyncMutationStatus = "pending" | "syncing" | "blocked";

export type SyncBlockedReason =
  | "permanent-error"
  | "conflict"
  | "unsupported-domain"
  | "invalid-payload";

export interface SyncMutation {
  formatVersion: 1;

  mutationId: string;
  userId: string;
  deviceId: string;

  domain: SyncDomain;
  entityKey: string;
  operation: "upsert" | "delete";

  payload: unknown;

  baseServerRevision: number | null;
  explicitIntent?: "forward" | "rewind" | "seek" | "delete";

  createdAt: string;
  updatedAt: string;

  retryCount: number;
  nextRetryAt: string | null;

  status: SyncMutationStatus;
  blockedReason?: SyncBlockedReason;
  lastErrorCode?: string;
  processingAttemptId?: string;
}

export interface LocalSyncTransactionJournal {
  formatVersion: 1;

  transactionId: string;
  userId: string;
  mutationId: string;

  stage: "prepared" | "local-written" | "outbox-written" | "completed";

  localKey: string;
  beforeRaw: string | null;
  afterRawChecksum: string;

  createdAt: string;
  updatedAt: string;
}

export interface SyncWriteLease {
  formatVersion: 1;
  ownerTabId: string;
  lockToken: string;
  acquiredAt: string;
  expiresAt: string;
}

export interface SyncLease {
  formatVersion: 1;
  ownerTabId: string;
  leaseToken: string;
  acquiredAt: string;
  heartbeatAt: string;
  expiresAt: string;
}

export interface SyncQueueSummary {
  totalCount: number;
  pendingCount: number;
  syncingCount: number;
  blockedCount: number;
  totalBytes: number;
  invalidCount: number;
}

export interface SyncRuntimeGuard {
  isCurrent(userId: string, generationId: number): boolean;
}

export type SyncTransportResult =
  | {
      status: "applied" | "duplicate" | "unchanged" | "applied_and_pruned";
      serverRevision: number | null;
      current: unknown;
    }
  | {
      status: "conflict";
      serverRevision: number;
      current: unknown;
    };

export interface SyncPullWindow {
  lastCompletedCutoff: string | null;
  currentCutoff: string;
}

export interface SyncPullCursor {
  updatedAt: string;
  id: string;
}

export interface SyncPageResult<T = unknown> {
  items: T[];
  nextCursor: SyncPullCursor | null;
  hasMore: boolean;
}

export interface SyncPullState {
  version: 1;
  lastCompletedCutoff: string | null;
}

export interface SyncConflictResolution {
  action: "keep-cloud" | "use-device";
  conflictId: string;
}

export interface SyncPulledItem {
  domain: SyncDomain;
  entityKey: string;
  serverRevision: number;
  current: unknown;
  updatedAt: string;
  id: string;
}

export interface SyncTransport {
  supports(domain: SyncDomain): boolean;
  send(mutation: SyncMutation, signal: AbortSignal): Promise<SyncTransportResult>;
  getSnapshotCutoff?(signal: AbortSignal): Promise<string>;
  listDomainPage?(
    domain: SyncDomain,
    window: SyncPullWindow,
    cursor: SyncPullCursor | null,
    limit: number,
    signal: AbortSignal
  ): Promise<SyncPageResult<SyncPulledItem>>;
  getReadingHistorySnapshot?(signal: AbortSignal): Promise<unknown[]>;
}

export type SyncStatus =
  | "disabled"
  | "idle"
  | "syncing"
  | "retry-wait"
  | "offline"
  | "auth-required"
  | "blocked"
  | "error";
