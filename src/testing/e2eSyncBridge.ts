import { commitLocalAndEnqueue, recoverInterruptedTransactions } from "../services/syncTransaction";

export function installE2eSyncBridge(): void {
  if (!import.meta.env.DEV || window.__E2E_MODE__ !== true) return;
  window.__commitLocalAndEnqueue = commitLocalAndEnqueue;
  window.__recoverInterruptedTransactions = recoverInterruptedTransactions;
}
