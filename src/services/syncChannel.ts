export interface SyncEventMessage {
  type: "outbox-changed" | "lease-changed" | "sync-status-changed" | "engine-stopped" | "conflict-changed" | "pull-completed";
  userId: string;
  mutationId?: string;
  domain?: string;
  entityKey?: string;
  cutoff?: string;
  timestamp: string;
}

type SyncEventListener = (msg: SyncEventMessage) => void;

export class SyncChannel {
  private userId: string;
  private channel: BroadcastChannel | null = null;
  private listeners: Set<SyncEventListener> = new Set();
  private storageListener: ((e: StorageEvent) => void) | null = null;

  constructor(userId: string) {
    this.userId = userId;

    if (typeof window !== "undefined") {
      // Use BroadcastChannel if available
      if (typeof BroadcastChannel !== "undefined") {
        this.channel = new BroadcastChannel(`novel-reader:sync-channel:${userId}`);
        this.channel.onmessage = (event) => {
          const msg = event.data as SyncEventMessage;
          if (msg && msg.userId === this.userId) {
            this.notifyListeners(msg);
          }
        };
      }

      // Fallback/parallel storage event listener (for cross-origin/wider compatibility)
      this.storageListener = (e: StorageEvent) => {
        if (e.key === `novel-reader:sync-event-trigger:${userId}` && e.newValue) {
          try {
            const msg = JSON.parse(e.newValue) as SyncEventMessage;
            if (msg && msg.userId === this.userId) {
              this.notifyListeners(msg);
            }
          } catch { /* ignored */ }
        }
      };
      window.addEventListener("storage", this.storageListener);
    }
  }

  public subscribe(listener: SyncEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public publish(type: SyncEventMessage["type"], mutationId?: string): void {
    const msg: SyncEventMessage = {
      type,
      userId: this.userId,
      mutationId,
      timestamp: new Date().toISOString(),
    };

    if (this.channel) {
      try {
        this.channel.postMessage(msg);
      } catch { /* ignored */ }
    }

    if (typeof window !== "undefined") {
      try {
        localStorage.setItem(`novel-reader:sync-event-trigger:${this.userId}`, JSON.stringify(msg));
        // Remove it immediately to allow trigger on next write
        localStorage.removeItem(`novel-reader:sync-event-trigger:${this.userId}`);
      } catch { /* ignored */ }
    }

    // Notify local listeners
    this.notifyListeners(msg);
  }

  public close(): void {
    this.listeners.clear();
    if (this.channel) {
      this.channel.close();
      this.channel = null;
    }
    if (typeof window !== "undefined" && this.storageListener) {
      window.removeEventListener("storage", this.storageListener);
      this.storageListener = null;
    }
  }

  private notifyListeners(msg: SyncEventMessage): void {
    for (const listener of this.listeners) {
      try {
        listener(msg);
      } catch { /* ignored */ }
    }
  }
}
