import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { type NovelStorageProvider } from "./storage";
import { executePublish, type PublishJournal } from "./transaction";
import {
  type PublishBookCommand,
  type PublishBookResult,
  validatePublishBookCommand
} from "../src/publishing/contracts";

export interface BridgeOptions {
  storage: NovelStorageProvider;
  idempotencyDir?: string;
  journalDir?: string;
  locksDir?: string;
}

export class BridgeError extends Error {
  public status: number;
  public code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "BridgeError";
    this.status = status;
    this.code = code;
  }
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // remove accents
    .replace(/[đĐ]/g, "d")
    .replace(/[^a-z0-9]+/g, "-") // replace non-alphanumeric with -
    .replace(/^-+|-+$/g, ""); // trim hyphens
}

function detectCoverExtension(buffer: Buffer): "png" | "jpg" | null {
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4E &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0D &&
    buffer[5] === 0x0A &&
    buffer[6] === 0x1A &&
    buffer[7] === 0x0A
  ) {
    return "png";
  }

  // JPEG: FF D8 FF
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xFF &&
    buffer[1] === 0xD8 &&
    buffer[2] === 0xFF
  ) {
    return "jpg";
  }

  return null;
}

interface IdempotencyRecord {
  version: 1;
  state: "PROCESSING" | "SUCCESS" | "FAILED";
  payloadHash: string;
  bookId: string;
  slug: string;
  ownerPid: number;
  ownerHostname: string;
  result?: PublishBookResult;
  updatedAt: string;
  error?: { status: number; code: string; message: string };
}

const activeRequests = new Set<string>();

function calculatePayloadHash(command: PublishBookCommand, coverBuffer: Buffer | null): string {
  const hash = crypto.createHash("sha256");
  hash.update(JSON.stringify(command), "utf-8");
  hash.update("\0", "utf-8");
  if (coverBuffer) hash.update(coverBuffer);
  return hash.digest("hex");
}

function createRecordExclusively(filePath: string, record: IdempotencyRecord): void {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, "wx");
    fs.writeFileSync(fd, JSON.stringify(record, null, 2), "utf-8");
    fs.fsyncSync(fd);
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

function replaceRecordAtomically(filePath: string, record: IdempotencyRecord): void {
  const tempPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tempPath, "wx");
    fs.writeFileSync(fd, JSON.stringify(record, null, 2), "utf-8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tempPath, filePath);
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* best effort */ }
    }
    if (fs.existsSync(tempPath)) {
      try { fs.unlinkSync(tempPath); } catch { /* best effort */ }
    }
  }
}

function readRecord(filePath: string): IdempotencyRecord {
  let value: unknown;
  try {
    value = JSON.parse(fs.readFileSync(filePath, "utf-8"));
  } catch {
    throw new BridgeError(
      409,
      "IDEMPOTENCY_CORRUPT",
      "Saved publish metadata is corrupted; inspect its journal before retrying"
    );
  }
  if (!value || typeof value !== "object") {
    throw new BridgeError(409, "IDEMPOTENCY_CORRUPT", "Saved publish metadata has an invalid structure");
  }
  const record = value as Partial<IdempotencyRecord>;
  if (
    record.version !== 1 ||
    !["PROCESSING", "SUCCESS", "FAILED"].includes(record.state || "") ||
    typeof record.payloadHash !== "string" ||
    typeof record.bookId !== "string" ||
    typeof record.slug !== "string" ||
    typeof record.ownerPid !== "number" ||
    typeof record.ownerHostname !== "string"
  ) {
    throw new BridgeError(409, "IDEMPOTENCY_CORRUPT", "Saved publish metadata has an invalid structure");
  }
  return record as IdempotencyRecord;
}

function readJournal(journalDir: string, requestId: string): PublishJournal | null {
  const journalPath = path.join(journalDir, `${requestId}.json`);
  if (!fs.existsSync(journalPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(journalPath, "utf-8")) as PublishJournal;
  } catch {
    throw new BridgeError(
      409,
      "JOURNAL_CORRUPT",
      "The publish journal is corrupted; manual recovery is required"
    );
  }
}

function isPidRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    return !(error instanceof Error && "code" in error && error.code === "ESRCH");
  }
}

async function recoverCommittedResult(
  requestId: string,
  record: IdempotencyRecord,
  storage: NovelStorageProvider
): Promise<PublishBookResult> {
  const raw = await storage.read(`${record.slug}/manifest.json`);
  if (!raw) {
    throw new BridgeError(409, "UNRESOLVED_PUBLISH", "Committed manifest is missing");
  }
  let manifest: { revision?: number; book?: { id?: string } };
  try {
    manifest = JSON.parse(raw);
  } catch {
    throw new BridgeError(409, "UNRESOLVED_PUBLISH", "Committed manifest is corrupted");
  }
  if (manifest.book?.id !== record.bookId || !Number.isInteger(manifest.revision)) {
    throw new BridgeError(409, "UNRESOLVED_PUBLISH", "Committed manifest does not match this request");
  }
  return {
    publishId: requestId,
    bookId: record.bookId,
    slug: record.slug,
    revision: manifest.revision as number,
    status: "duplicate"
  };
}

async function reserveRequest(options: {
  command: PublishBookCommand;
  payloadHash: string;
  slug: string;
  idempotencyPath: string;
  journalDir: string;
  storage: NovelStorageProvider;
}): Promise<{ record: IdempotencyRecord; duplicate?: PublishBookResult }> {
  const { command, payloadHash, slug, idempotencyPath, journalDir, storage } = options;
  const record: IdempotencyRecord = {
    version: 1,
    state: "PROCESSING",
    payloadHash,
    bookId: command.bookId,
    slug,
    ownerPid: process.pid,
    ownerHostname: os.hostname(),
    updatedAt: new Date().toISOString()
  };

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      createRecordExclusively(idempotencyPath, record);
      activeRequests.add(command.requestId);
      return { record };
    } catch (error: unknown) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    }

    const saved = readRecord(idempotencyPath);
    if (saved.payloadHash !== payloadHash) {
      throw new BridgeError(409, "CONFLICT", "Idempotency key was already used with a different payload");
    }
    if (saved.state === "SUCCESS" && saved.result) {
      return { record: saved, duplicate: { ...saved.result, status: "duplicate" } };
    }

    const journal = readJournal(journalDir, command.requestId);
    if (journal?.status === "SUCCESS") {
      const duplicate = await recoverCommittedResult(command.requestId, saved, storage);
      replaceRecordAtomically(idempotencyPath, {
        ...saved,
        state: "SUCCESS",
        result: { ...duplicate, status: "applied" },
        updatedAt: new Date().toISOString(),
        error: undefined
      });
      return { record: saved, duplicate };
    }
    if (
      journal?.status === "ROLLBACK_FAILED" &&
      (journal.validationResult || journal.backupManifest !== undefined || journal.backupIndex !== undefined)
    ) {
      throw new BridgeError(409, "UNRESOLVED_PUBLISH", "A previous publish requires manual recovery");
    }

    const isActive =
      saved.ownerHostname !== os.hostname() ||
      (saved.ownerPid === process.pid
        ? activeRequests.has(command.requestId)
        : isPidRunning(saved.ownerPid));
    if (saved.state === "PROCESSING" && isActive) {
      throw new BridgeError(409, "REQUEST_IN_PROGRESS", "This publish request is already in progress");
    }

    try {
      fs.renameSync(idempotencyPath, `${idempotencyPath}.stale-${crypto.randomUUID()}`);
    } catch (error: unknown) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") continue;
      throw error;
    }
  }
  throw new BridgeError(409, "REQUEST_IN_PROGRESS", "Unable to acquire this publish request");
}

function classifyError(error: unknown): BridgeError {
  if (error instanceof BridgeError) return error;
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("Revision conflict")) return new BridgeError(409, "CONFLICT", message);
  if (message.includes("Lock conflict")) return new BridgeError(409, "LOCK_CONFLICT", message);
  if (message.includes("Book ID mismatch")) {
    return new BridgeError(409, "SLUG_CONFLICT", "This slug now belongs to another book; retry the publish");
  }
  console.error(
    "[Publisher Bridge] Unclassified publish failure",
    error instanceof Error ? error.stack || error.message : error
  );
  return new BridgeError(500, "INTERNAL_ERROR", "Publishing failed unexpectedly");
}

export async function publishBookCommand(
  command: PublishBookCommand,
  coverBuffer: Buffer | null,
  options: BridgeOptions
): Promise<PublishBookResult> {
  // 1. Contract validation
  const validation = validatePublishBookCommand(command);
  if (!validation.isValid) {
    throw new BridgeError(400, validation.errorCode || "INVALID_METADATA", validation.reason || "Invalid command");
  }

  // 2. Cover binary validation
  let coverExt: "png" | "jpg" | null = null;
  if (coverBuffer !== null) {
    if (coverBuffer.length > 5 * 1024 * 1024) {
      throw new BridgeError(400, "INVALID_METADATA", "Cover image size exceeds 5MB limit");
    }
    coverExt = detectCoverExtension(coverBuffer);
    if (!coverExt) {
      throw new BridgeError(400, "INVALID_METADATA", "Cover image must be a valid PNG or JPEG");
    }
  } else if (command.mode === "create") {
    throw new BridgeError(400, "INVALID_METADATA", "Cover image is required for new books");
  }

  const idempotencyDir = path.resolve(options.idempotencyDir || ".publisher/idempotency");
  const journalDir = path.resolve(options.journalDir || ".publisher/journals");
  const locksDir = path.resolve(options.locksDir || ".publisher/locks");
  fs.mkdirSync(idempotencyDir, { recursive: true });
  fs.mkdirSync(journalDir, { recursive: true });
  fs.mkdirSync(locksDir, { recursive: true });
  const idempotencyPath = path.join(idempotencyDir, `${command.requestId}.json`);
  const payloadHash = calculatePayloadHash(command, coverBuffer);
  let savedRequest: IdempotencyRecord | null = null;
  if (fs.existsSync(idempotencyPath)) {
    savedRequest = readRecord(idempotencyPath);
    if (savedRequest.payloadHash !== payloadHash) {
      throw new BridgeError(409, "CONFLICT", "Idempotency key was already used with a different payload");
    }
    if (savedRequest.state === "SUCCESS" && savedRequest.result) {
      return {
        ...savedRequest.result,
        status: "duplicate"
      };
    }
  }


  // 4. Resolve slug and check collision
  const indexRaw = await options.storage.read("index.json");
  let index: { books: Array<{ id: string; slug: string }> } = { books: [] };
  if (indexRaw) {
    try {
      const parsed = JSON.parse(indexRaw) as { books?: unknown };
      if (!Array.isArray(parsed.books)) throw new Error("books must be an array");
      const books = parsed.books.map((book: unknown) => {
        if (!book || typeof book !== "object") throw new Error("invalid book entry");
        const entry = book as { id?: unknown; slug?: unknown };
        if (typeof entry.id !== "string" || typeof entry.slug !== "string") {
          throw new Error("invalid book identity");
        }
        return { id: entry.id, slug: entry.slug };
      });
      index = { books };
    } catch {
      throw new BridgeError(500, "INTERNAL_ERROR", "Published library metadata is corrupted");
    }
  }

  let slug = savedRequest?.slug || "";
  if (slug) {
    // A retry must retain the exact target selected by its first attempt.
  } else if (command.mode === "create") {
    if (index.books.some((book) => book.id === command.bookId)) {
      throw new BridgeError(409, "CONFLICT", "This book ID has already been published");
    }


    const baseSlug = slugify(command.book.title);
    if (!baseSlug) {
      throw new BridgeError(400, "INVALID_METADATA", "Book title cannot produce a valid slug");
    }

    let resolvedSlug = baseSlug;
    let counter = 1;
    const existingSlugs = new Set(index.books.map((book) => book.slug));
    while (existingSlugs.has(resolvedSlug)) {
      counter++;
      resolvedSlug = `${baseSlug}-${counter}`;
    }
    slug = resolvedSlug;
  } else {
    // mode === "update"
    const existingBook = index.books.find((book) => book.id === command.bookId);
    if (!existingBook) {
      throw new BridgeError(404, "NOT_FOUND", "Book not found to update");
    }
    if (command.existingBookSlug && command.existingBookSlug !== existingBook.slug) {
      throw new BridgeError(409, "CONFLICT", "The selected book identity has changed; reload it before publishing");
    }
    slug = existingBook.slug;
  }

  // 5. Create temporary package directory
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "publisher-bridge-"));
  const chaptersDir = path.join(tempDir, "chapters");
  fs.mkdirSync(chaptersDir, { recursive: true });

  const manifestKey = `${slug}/manifest.json`;
  let existingManifest: any = null;

  let reservation: { record: IdempotencyRecord; duplicate?: PublishBookResult } | null = null;
  try {
  if (await options.storage.exists(manifestKey)) {
    const raw = await options.storage.read(manifestKey);
    if (raw) {
      try {
        existingManifest = JSON.parse(raw);
      } catch {
        throw new BridgeError(409, "UNRESOLVED_PUBLISH", "Existing manifest is corrupted");
      }
      if (existingManifest?.book?.id !== command.bookId) {
        throw new BridgeError(409, "CONFLICT", "The selected book no longer matches its manifest");
      }
    }
  }

  const bookColor = existingManifest?.book?.color || "#000000";

    reservation = await reserveRequest({
      command,
      payloadHash,
      slug,
      idempotencyPath,
      journalDir,
      storage: options.storage
    });
    if (reservation.duplicate) return reservation.duplicate;

    // Write cover image if uploaded
    let coverFilename = "";
    if (coverBuffer !== null && coverExt) {
      coverFilename = `cover.${coverExt}`;
      fs.writeFileSync(path.join(tempDir, coverFilename), coverBuffer);
    }

    // Write book.json
    const bookJson = {
      id: command.bookId,
      title: command.book.title,
      author: command.book.author,
      description: command.book.description,
      status: command.book.status,
      tags: command.book.tags,
      slug,
      cover: coverFilename, // empty if keeping existing
      color: bookColor
    };
    fs.writeFileSync(path.join(tempDir, "book.json"), JSON.stringify(bookJson, null, 2), "utf-8");

    // Write chapters
    for (const ch of command.chapters) {
      const chJson = {
        number: ch.number,
        title: ch.title,
        content: ch.content
      };
      fs.writeFileSync(path.join(chaptersDir, `${ch.number}.json`), JSON.stringify(chJson, null, 2), "utf-8");
    }

    // 6. Execute publish
    let journal: PublishJournal;
    try {
      journal = await executePublish({
        inputDir: tempDir,
        storage: options.storage,
        isDryRun: false,
        forceUnlock: false,
        expectedRevision: command.mode === "create"
          ? 0
          : command.expectedRevision,
        publishId: command.requestId,
        journalDir,
        locksDir
      });
    } catch (error: unknown) {
      throw classifyError(error);
    }

    // Read the updated manifest to obtain the committed revision
    const manifestRaw = await options.storage.read(`${slug}/manifest.json`);
    if (!manifestRaw) {
      throw new BridgeError(500, "INTERNAL_ERROR", "Failed to read manifest post-publish");
    }
    const manifest = JSON.parse(manifestRaw) as { revision?: number; book?: { id?: string } };
    if (manifest.book?.id !== command.bookId || !Number.isInteger(manifest.revision)) {
      throw new BridgeError(500, "INTERNAL_ERROR", "Published manifest identity is invalid");
    }
    const revision = manifest.revision as number;
    const resultStatus = Object.values(journal.changes).every((change) => change.status === "UNCHANGED")
      ? "unchanged"
      : "applied";

    const result: PublishBookResult = {
      publishId: command.requestId,
      bookId: command.bookId,
      slug,
      revision,
      status: resultStatus
    };

    replaceRecordAtomically(idempotencyPath, {
      ...reservation.record,
      state: "SUCCESS",
      result,
      updatedAt: new Date().toISOString(),
      error: undefined
    });

    return result;
  } catch (error: unknown) {
    const bridgeError = classifyError(error);
    if (reservation) {
      try {
        replaceRecordAtomically(idempotencyPath, {
          ...reservation.record,
          state: "FAILED",
          updatedAt: new Date().toISOString(),
          error: {
            status: bridgeError.status,
            code: bridgeError.code,
            message: bridgeError.message
          }
        });
      } catch { /* journal remains the recovery source of truth */ }
    }
    throw bridgeError;
  } finally {
    activeRequests.delete(command.requestId);
    // 7. Cleanup temp folder
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch { /* best effort */ }
  }
}
