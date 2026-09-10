import { commitLocalAndEnqueue, recoverInterruptedTransactions } from "../services/syncTransaction";
import { syncOutbox } from "../services/syncOutbox";

export function installE2eSyncBridge(): void {
  if (!import.meta.env.DEV) return;
  window.__commitLocalAndEnqueue = commitLocalAndEnqueue;
  window.__recoverInterruptedTransactions = recoverInterruptedTransactions;
  window.__syncOutbox = syncOutbox;
}
