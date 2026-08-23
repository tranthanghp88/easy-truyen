import crypto from "node:crypto";
import type { NovelStorageProvider } from "./storage.js";

export function calculateContentHash(content: string | Buffer): string {
  const hash = crypto.createHash("sha256");
  hash.update(content);
  return hash.digest("hex").slice(0, 16);
}

export interface DiffResult {
  status: "NEW" | "MODIFIED" | "UNCHANGED";
  localHash: string;
  remoteHash?: string;
}

export async function computeDiff(
  key: string,
  localContent: string | Buffer,
  storage: NovelStorageProvider,
  existingHash?: string
): Promise<DiffResult> {
  const localHash = calculateContentHash(localContent);

  // If we already have the hash from target manifest mapping
  if (existingHash) {
    if (localHash === existingHash) {
      return { status: "UNCHANGED", localHash, remoteHash: existingHash };
    }
    return { status: "MODIFIED", localHash, remoteHash: existingHash };
  }

  // Check if file exists in target storage
  const fileExists = await storage.exists(key);
  if (!fileExists) {
    return { status: "NEW", localHash };
  }

  // Read target storage contents to calculate hash
  const remoteContent = await storage.read(key);
  if (remoteContent === null) {
    return { status: "NEW", localHash };
  }

  const remoteHash = calculateContentHash(Buffer.from(remoteContent, "utf-8"));
  if (localHash === remoteHash) {
    return { status: "UNCHANGED", localHash, remoteHash };
  }
  return { status: "MODIFIED", localHash, remoteHash };
}
