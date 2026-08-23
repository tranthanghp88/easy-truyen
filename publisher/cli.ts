/* eslint-disable @typescript-eslint/no-explicit-any */
import path from "node:path";
import { LocalNovelStorageProvider } from "./storage.js";
import { executePublish, executeRollback } from "./transaction.js";

async function main() {
  const args = process.argv.slice(2);
  const command = args[0];

  if (!command || (command !== "publish" && command !== "rollback")) {
    console.log(`
Novel Reader Publisher CLI
Usage:
  npx tsx publisher/cli.ts publish <input-folder> [--target local|r2] [--dry-run] [--force]
  npx tsx publisher/cli.ts rollback <publish-id> [--target local|r2]
`);
    process.exit(1);
  }

  if (command === "publish") {
    const inputDir = args[1];
    if (!inputDir) {
      console.error("Error: Missing input directory path");
      process.exit(1);
    }

    const isDryRun = args.includes("--dry-run");
    const force = args.includes("--force");
    
    // Parse target
    let target = "local";
    const targetIdx = args.indexOf("--target");
    if (targetIdx !== -1 && args[targetIdx + 1]) {
      target = args[targetIdx + 1];
    }

    if (target !== "local" && target !== "r2") {
      console.error(`Error: Unsupported target '${target}'. Supported: local, r2`);
      process.exit(1);
    }

    console.log(`Starting publish for input: ${inputDir}`);
    console.log(`Target: ${target} ${isDryRun ? "[DRY RUN]" : ""}`);

    let storage;
    if (target === "local") {
      storage = new LocalNovelStorageProvider();
    } else {
      console.error("Error: R2 provider is not implemented in Checkpoint 6A");
      process.exit(1);
    }

    try {
      const journal = await executePublish({
        inputDir: path.resolve(inputDir),
        storage,
        isDryRun,
        forceUnlock: force
      });

      console.log("\n================ PUBLISH REPORT ================");
      console.log(`Publish ID: ${journal.publishId}`);
      console.log(`Timestamp:  ${journal.timestamp}`);
      console.log(`Status:     ${journal.status}`);
      console.log(`Book Slug:  ${journal.slug}`);
      console.log(`Book ID:    ${journal.bookId}`);
      console.log("\nChanges Summary:");
      for (const [file, diff] of Object.entries(journal.changes)) {
        console.log(`  - ${file.padEnd(20)} [${diff.status}] (Hash: ${diff.localHash})`);
      }
      console.log("================================================");
      process.exit(0);
    } catch (err: any) {
      console.error(`\nPublish Failed: ${err.message}`);
      process.exit(1);
    }
  }

  if (command === "rollback") {
    const publishId = args[1];
    if (!publishId) {
      console.error("Error: Missing publish-id parameter");
      process.exit(1);
    }

    const force = args.includes("--force");
    const confirmDestructive = args.includes("--confirm-destructive-rollback");

    if (force && !confirmDestructive) {
      console.error("Error: Force rollback requires double flag verification. Please run with both --force and --confirm-destructive-rollback flags.");
      process.exit(1);
    }

    // Parse target
    let target = "local";
    const targetIdx = args.indexOf("--target");
    if (targetIdx !== -1 && args[targetIdx + 1]) {
      target = args[targetIdx + 1];
    }

    if (target !== "local" && target !== "r2") {
      console.error(`Error: Unsupported target '${target}'. Supported: local, r2`);
      process.exit(1);
    }

    let storage;
    if (target === "local") {
      storage = new LocalNovelStorageProvider();
    } else {
      console.error("Error: R2 provider is not implemented in Checkpoint 6A");
      process.exit(1);
    }

    try {
      console.log(`Initiating rollback for Publish ID: ${publishId} ${force ? "[FORCE-DESTRUCTIVE]" : ""}`);
      await executeRollback({ publishId, storage, force });
      console.log("Rollback completed successfully.");
      process.exit(0);
    } catch (err: any) {
      console.error(`Rollback Failed: ${err.message}`);
      process.exit(1);
    }
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
