/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars, no-empty */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { LocalNovelStorageProvider, type NovelStorageProvider } from "./storage.js";
import { buildNovelPackage, type NormalizedPackage, type NormalizedChapter } from "./builder.js";
import { validatePackageComponents } from "./validator.js";
import { computeDiff, calculateContentHash, type DiffResult } from "./diff.js";
import { validateLibraryManifest, validateBookManifest } from "../src/utils/validators.js";

export interface PublishJournal {
  publishId: string;
  timestamp: string;
  bookId: string;
  slug: string;
  status: "SUCCESS" | "ROLLED_BACK" | "ROLLBACK_FAILED" | "DRY_RUN";
  target: string;
  changes: Record<string, { status: string; localHash: string; remoteHash?: string }>;
  validationResult?: string;
  error?: string;
  backupManifest?: string | null;
  backupIndex?: string | null;
  beforeIndexHash?: string | null;
  afterIndexHash?: string | null;
  committedManifestHash?: string | null;
}

function isPidRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e.code !== "ESRCH";
  }
}

export function acquireLockAtomically(lockPath: string, bookSlug: string, bookId: string, force = false): void {
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let fd: number | null = null;
    try {
      fd = fs.openSync(lockPath, "wx");
      const data = JSON.stringify({
        pid: process.pid,
        timestamp: Date.now(),
        bookId,
        hostname: os.hostname()
      });
      fs.writeFileSync(fd, data, "utf-8");
      fs.closeSync(fd);
      return; // Lock acquired successfully
    } catch (err: any) {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch {}
        try { fs.unlinkSync(lockPath); } catch {}
      }

      if (err.code === "EEXIST") {
        let raw: string;
        try {
          raw = fs.readFileSync(lockPath, "utf-8");
        } catch {
          throw new Error(`Lock conflict: Lock file ${lockPath} exists but is unreadable.`);
        }

        let lockData: any;
        try {
          lockData = JSON.parse(raw);
        } catch {
          if (force) {
            try { fs.unlinkSync(lockPath); } catch {}
            continue; // Loop back to wx
          } else {
            throw new Error(`Lock conflict: Lock file ${lockPath} is malformed. Clean it manually or use force.`);
          }
        }

        if (lockData && typeof lockData.pid === "number") {
          const isAlive = lockData.hostname === os.hostname() ? isPidRunning(lockData.pid) : true;
          if (isAlive) {
            if (lockData.hostname !== os.hostname() && force) {
              try { fs.unlinkSync(lockPath); } catch {}
              continue; // Loop back to wx
            } else {
              const msg = bookSlug === "library-index"
                ? `Lock conflict: Another publisher process (PID ${lockData.pid} on ${lockData.hostname}) is currently working on library index.`
                : `Lock conflict: Another publisher process (PID ${lockData.pid} on ${lockData.hostname}) is currently working on book ${bookSlug}.`;
              throw new Error(msg);
            }
          } else {
            try { fs.unlinkSync(lockPath); } catch {}
            continue; // Loop back to wx
          }
        } else {
          if (force) {
            try { fs.unlinkSync(lockPath); } catch {}
            continue; // Loop back to wx
          } else {
            throw new Error(`Lock conflict: Lock file ${lockPath} contains invalid structure. Use force to overwrite.`);
          }
        }
      } else {
        throw err;
      }
    }
  }
  throw new Error(`Lock conflict: Failed to acquire lock at ${lockPath} after ${maxAttempts} attempts.`);
}

export function acquireLock(bookSlug: string, bookId: string, force = false, locksDir = ".publisher/locks"): void {
  const lockDir = path.resolve(locksDir);
  if (!fs.existsSync(lockDir)) {
    fs.mkdirSync(lockDir, { recursive: true });
  }
  const lockPath = path.join(lockDir, `${bookSlug}.lock`);
  acquireLockAtomically(lockPath, bookSlug, bookId, force);
}

export function releaseLock(bookSlug: string, locksDir = ".publisher/locks"): void {
  const lockPath = path.join(path.resolve(locksDir), `${bookSlug}.lock`);
  if (fs.existsSync(lockPath)) {
    fs.unlinkSync(lockPath);
  }
}

export function acquireLibraryIndexLock(force = false, locksDir = ".publisher/locks"): void {
  const lockDir = path.resolve(locksDir);
  if (!fs.existsSync(lockDir)) {
    fs.mkdirSync(lockDir, { recursive: true });
  }
  const lockPath = path.join(lockDir, "library-index.lock");
  acquireLockAtomically(lockPath, "library-index", "library-index", force);
}

export function releaseLibraryIndexLock(locksDir = ".publisher/locks"): void {
  const lockPath = path.join(path.resolve(locksDir), "library-index.lock");
  if (fs.existsSync(lockPath)) {
    fs.unlinkSync(lockPath);
  }
}

export async function performRollbackWithValidation(options: {
  slug: string;
  bookId: string;
  backupManifest: string | null;
  backupIndex: string | null;
  committedManifestHash: string | null;
  afterIndexHash: string | null;
  storage: NovelStorageProvider;
  force: boolean;
}): Promise<void> {
  const { slug, bookId, backupManifest, backupIndex, committedManifestHash, afterIndexHash, storage, force } = options;
  const manifestKey = `${slug}/manifest.json`;

  if (!force) {
    if (await storage.exists(manifestKey)) {
      const currentManifestRaw = await storage.read(manifestKey);
      if (currentManifestRaw) {
        const currentManifestHash = calculateContentHash(Buffer.from(currentManifestRaw, "utf-8"));
        if (currentManifestHash !== committedManifestHash) {
          throw new Error(`Rollback rejected: manifest.json has been modified since publish (current hash: ${currentManifestHash}, expected: ${committedManifestHash}). Use --force to override.`);
        }
      }
    } else if (committedManifestHash !== null) {
      throw new Error(`Rollback rejected: manifest.json does not exist but was expected to. Use --force to override.`);
    }

    if (await storage.exists("index.json")) {
      const currentIndexRaw = await storage.read("index.json");
      if (currentIndexRaw) {
        const currentIndexHash = calculateContentHash(Buffer.from(currentIndexRaw, "utf-8"));
        if (currentIndexHash !== afterIndexHash) {
          throw new Error(`Rollback rejected: index.json has been modified since publish (current hash: ${currentIndexHash}, expected: ${afterIndexHash}). Use --force to override.`);
        }
      }
    } else if (afterIndexHash !== null) {
      throw new Error(`Rollback rejected: index.json does not exist but was expected to. Use --force to override.`);
    }
  }

  if (backupManifest === undefined || backupManifest === null) {
    if (await storage.exists(manifestKey)) {
      await storage.delete(manifestKey);
    }
  } else {
    await storage.write(manifestKey, backupManifest, "application/json");
  }

  if (backupIndex === undefined || backupIndex === null) {
    if (await storage.exists("index.json")) {
      await storage.delete("index.json");
    }
  } else {
    await storage.write("index.json", backupIndex, "application/json");
  }

  try {
    const isNewBook = backupManifest === undefined || backupManifest === null;
    if (isNewBook) {
    if (await storage.exists(manifestKey)) {
      throw new Error(`Rollback validation failed: manifest.json still exists for brand new book`);
    }
    if (await storage.exists("index.json")) {
      const indexRaw = await storage.read("index.json");
      if (indexRaw) {
        const indexObj = JSON.parse(indexRaw);
        const hasBook = indexObj.books.some((b: any) => b.id === bookId || b.slug === slug);
        if (hasBook) {
          throw new Error(`Rollback validation failed: Book entry still exists in index.json`);
        }
      }
    }
    } else {
    const manifestRaw = await storage.read(manifestKey);
    if (!manifestRaw) {
      throw new Error(`Rollback validation failed: restored manifest.json is missing`);
    }
    const restoredManifest = JSON.parse(manifestRaw);

    const catChunks = new Map<number, any>();
    const isLegacy = restoredManifest.catalogChunks === undefined && restoredManifest.contentChunks === undefined;
    const catalogEntries: Array<[string, unknown]> = isLegacy
      ? Array.from(
          { length: Math.ceil(restoredManifest.book.totalChapters / restoredManifest.catalogChunkSize) },
          (_, index) => [String(index + 1), undefined] as [string, unknown]
        )
      : Object.entries(restoredManifest.catalogChunks || {});
    for (const [c, hash] of catalogEntries) {
      const catKey = isLegacy ? `${slug}/catalog/${c}.json` : `${slug}/catalog/${c}.${hash}.json`;
      const catRaw = await storage.read(catKey);
      if (!catRaw) {
        throw new Error(`Rollback validation failed: restored catalog chunk ${catKey} is missing`);
      }
      catChunks.set(Number(c), JSON.parse(catRaw));
    }

    const contentChunks = new Map<number, any>();
    const contentEntries: Array<[string, unknown]> = isLegacy
      ? Array.from(
          { length: Math.ceil(restoredManifest.book.totalChapters / restoredManifest.contentChunkSize) },
          (_, index) => [String(index + 1), undefined] as [string, unknown]
        )
      : Object.entries(restoredManifest.contentChunks || {});
    for (const [c, hash] of contentEntries) {
      const contentKey = isLegacy ? `${slug}/chapters/${c}.json` : `${slug}/chapters/${c}.${hash}.json`;
      const contentRaw = await storage.read(contentKey);
      if (!contentRaw) {
        throw new Error(`Rollback validation failed: restored content chunk ${contentKey} is missing`);
      }
      contentChunks.set(Number(c), JSON.parse(contentRaw));
    }

    const indexRaw = await storage.read("index.json");
    if (!indexRaw) {
      throw new Error(`Rollback validation failed: restored index.json is missing`);
    }
    const restoredIndex = JSON.parse(indexRaw);

      validatePackageComponents(restoredManifest, catChunks, contentChunks, restoredIndex);
    }
  } catch (error: any) {
    if (error instanceof Error && error.message.startsWith("Rollback validation failed:")) {
      throw error;
    }
    throw new Error(`Rollback validation failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function executePublish(options: {
  inputDir: string;
  storage: NovelStorageProvider;
  isDryRun?: boolean;
  forceUnlock?: boolean;
  expectedRevision?: number;
  publishId?: string;
  journalDir?: string;
  locksDir?: string;
}): Promise<PublishJournal> {
  const { inputDir, storage, isDryRun = false, forceUnlock = false, expectedRevision, publishId: customPublishId } = options;
  const publishId = customPublishId || crypto.randomUUID();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(publishId)) {
    throw new Error("Invalid publish ID: expected a secure UUID v4");
  }

  const timestamp = new Date().toISOString();

  const metaPath = path.join(inputDir, "book.json");
  if (!fs.existsSync(metaPath)) {
    throw new Error(`Metadata file missing: ${metaPath}`);
  }
  const rawMeta = JSON.parse(fs.readFileSync(metaPath, "utf-8"));
  const slug = rawMeta.slug;
  if (!slug || !/^[a-z0-9-]+$/.test(slug)) {
    throw new Error("Invalid slug in book.json");
  }

  const manifestKey = `${slug}/manifest.json`;
  let existingManifest: any = null;
  if (await storage.exists(manifestKey)) {
    const raw = await storage.read(manifestKey);
    if (raw) {
      try {
        existingManifest = JSON.parse(raw);
      } catch (err: any) {
        throw new Error(`Failed to parse existing manifest for ${slug}: ${err.message}`);
      }
    }
  }

  const bookId = existingManifest?.book?.id || rawMeta.id || crypto.randomUUID();

  let bookLockAcquired = false;
  let indexLockAcquired = false;

  const journalsDir = path.resolve(options.journalDir || ".publisher/journals");
  const locksDir = path.resolve(options.locksDir || ".publisher/locks");
  if (!fs.existsSync(journalsDir)) {
    fs.mkdirSync(journalsDir, { recursive: true });
  }

  const journalPath = path.join(journalsDir, `${publishId}.json`);

  const diffReport: Record<string, DiffResult> = {};

  try {
    if (!isDryRun) {
      acquireLock(slug, bookId, forceUnlock, locksDir);
      bookLockAcquired = true;

      acquireLibraryIndexLock(forceUnlock, locksDir);
      indexLockAcquired = true;

      // Critical Section: Re-read manifest from storage to verify revision before storage writes
      let criticalManifest: any = null;
      if (await storage.exists(manifestKey)) {
        const raw = await storage.read(manifestKey);
        if (raw) {
          try {
            criticalManifest = JSON.parse(raw);
          } catch (err: any) {
            throw new Error(`Failed to parse critical manifest for ${slug}: ${err.message}`);
          }
        }
      }

      if (criticalManifest?.book?.id && rawMeta.id && criticalManifest.book.id !== rawMeta.id) {
        throw new Error(
          `Book ID mismatch: slug ${slug} belongs to ${criticalManifest.book.id}, not ${rawMeta.id}`
        );
      }

      if (expectedRevision !== undefined) {
        const currentRevision = criticalManifest?.revision ?? 0;
        if (currentRevision !== expectedRevision) {
          throw new Error(`Revision conflict: expected revision ${expectedRevision} but found ${currentRevision}`);
        }
      }
      existingManifest = criticalManifest;
    }

    const pkg: NormalizedPackage = await buildNovelPackage(inputDir, existingManifest, isDryRun);

    const fullChapters = new Map<number, NormalizedChapter>();
    const contentChunkCache = new Map<string, any>();

    if (existingManifest) {
      try {
        validateBookManifest(existingManifest);
      } catch (err: any) {
        throw new Error(`Failed to validate existing manifest: ${err.message}`);
      }

      const catSize = existingManifest.catalogChunkSize;
      const contentSize = existingManifest.contentChunkSize;
      const total = existingManifest.book.totalChapters;

      const isLegacy = !existingManifest.catalogChunks && !existingManifest.contentChunks;

      if (isLegacy) {
        if (total > 0) {
          const catChunksCount = Math.ceil(total / catSize);
          for (let c = 1; c <= catChunksCount; c++) {
            const catFilename = `${c}.json`;
            const catRaw = await storage.read(`${slug}/catalog/${catFilename}`);
            if (!catRaw) {
              throw new Error(`Legacy migration error: Missing catalog chunk ${slug}/catalog/${catFilename}`);
            }
            let cat: any;
            try {
              cat = JSON.parse(catRaw);
            } catch (err: any) {
              throw new Error(`Legacy migration error: Failed to parse catalog chunk ${catFilename}: ${err.message}`);
            }

            for (const chMeta of cat.chapters) {
              const contentChunkNum = Math.ceil(chMeta.number / contentSize);
              const contentFilename = `${contentChunkNum}.json`;
              
              const contentCacheKey = `legacy:${contentChunkNum}`;
              let contentObj = contentChunkCache.get(contentCacheKey);
              if (!contentObj) {
                const contentRaw = await storage.read(`${slug}/chapters/${contentFilename}`);
                if (!contentRaw) {
                  throw new Error(`Legacy migration error: Missing chapter content chunk ${slug}/chapters/${contentFilename}`);
                }
                try {
                  contentObj = JSON.parse(contentRaw);
                  contentChunkCache.set(contentCacheKey, contentObj);
                } catch (err: any) {
                  throw new Error(`Legacy migration error: Failed to parse chapter content chunk ${contentFilename}: ${err.message}`);
                }
              }

              const pList = contentObj.chapters[String(chMeta.number)];
              if (!pList) {
                throw new Error(`Legacy migration error: Chapter ${chMeta.number} content missing in content chunk ${contentFilename}`);
              }

              fullChapters.set(chMeta.number, {
                number: chMeta.number,
                title: chMeta.title,
                content: pList,
                audio: chMeta.audio,
                id: chMeta.id,
                slug: chMeta.slug
              });
            }
          }
        }
      } else {
        const catalogChunkNumbers = Object.keys(existingManifest.catalogChunks || {}).map(Number).sort((a, b) => a - b);

        for (const c of catalogChunkNumbers) {
          const hash = existingManifest.catalogChunks[String(c)];
          const filename = hash ? `${c}.${hash}.json` : `${c}.json`;
          const catRaw = await storage.read(`${slug}/catalog/${filename}`);
          if (!catRaw) {
            throw new Error(`Migration error: Missing catalog chunk ${slug}/catalog/${filename}`);
          }
          let cat: any;
          try {
            cat = JSON.parse(catRaw);
          } catch (err: any) {
            throw new Error(`Migration error: Failed to parse catalog chunk ${filename}: ${err.message}`);
          }

          for (const chMeta of cat.chapters) {
            const contentChunkNum = Math.ceil(chMeta.number / contentSize);
            const contentHash = existingManifest.contentChunks?.[String(contentChunkNum)];
            const contentFilename = contentHash ? `${contentChunkNum}.${contentHash}.json` : `${contentChunkNum}.json`;
            const contentCacheKey = `${contentChunkNum}:${contentHash}`;

            let contentObj = contentChunkCache.get(contentCacheKey);
            if (!contentObj) {
              const contentRaw = await storage.read(`${slug}/chapters/${contentFilename}`);
              if (!contentRaw) {
                throw new Error(`Migration error: Missing chapter content chunk ${slug}/chapters/${contentFilename}`);
              }
              try {
                contentObj = JSON.parse(contentRaw);
                contentChunkCache.set(contentCacheKey, contentObj);
              } catch (err: any) {
                throw new Error(`Migration error: Failed to parse chapter content chunk ${contentFilename}: ${err.message}`);
              }
            }

            const pList = contentObj.chapters[String(chMeta.number)];
            if (!pList) {
              throw new Error(`Migration error: Chapter ${chMeta.number} content missing in content chunk ${contentFilename}`);
            }

            fullChapters.set(chMeta.number, {
              number: chMeta.number,
              title: chMeta.title,
              content: pList,
              audio: chMeta.audio,
              id: chMeta.id,
              slug: chMeta.slug
            });
          }
        }
      }
    }

    for (const [chNum, chData] of pkg.chapters.entries()) {
      const previous = fullChapters.get(chNum);
      fullChapters.set(chNum, {
        ...chData,
        id: chData.id ?? previous?.id,
        slug: chData.slug ?? previous?.slug
      });
    }

    const sortedNums = Array.from(fullChapters.keys()).sort((a, b) => a - b);

    const uniqueNums = new Set<number>();
    for (const num of sortedNums) {
      if (num <= 0 || !Number.isInteger(num)) {
        throw new Error(`Invalid chapter number detected: ${num}. Must be a positive integer.`);
      }
      if (uniqueNums.has(num)) {
        throw new Error(`Duplicate chapter number detected: ${num}`);
      }
      uniqueNums.add(num);
    }

    pkg.meta.totalChapters = sortedNums.length > 0 ? Math.max(...sortedNums) : 0;

    const compiledCatalog = new Map<number, any>();
    const compiledContent = new Map<number, any>();
    const catalogChunksMap: Record<string, string> = {};
    const contentChunksMap: Record<string, string> = {};

    const catSize = pkg.catalogChunkSize;
    const contentSize = pkg.contentChunkSize;

    const catalogGroups = new Map<number, NormalizedChapter[]>();
    const contentGroups = new Map<number, NormalizedChapter[]>();

    for (const chNum of sortedNums) {
      const ch = fullChapters.get(chNum)!;
      
      const catChunkIndex = Math.ceil(ch.number / catSize);
      if (!catalogGroups.has(catChunkIndex)) {
        catalogGroups.set(catChunkIndex, []);
      }
      catalogGroups.get(catChunkIndex)!.push(ch);

      const contentChunkIndex = Math.ceil(ch.number / contentSize);
      if (!contentGroups.has(contentChunkIndex)) {
        contentGroups.set(contentChunkIndex, []);
      }
      contentGroups.get(contentChunkIndex)!.push(ch);
    }

    // Compile catalog chunks
    for (const [c, chaptersList] of catalogGroups.entries()) {
      chaptersList.sort((a, b) => a.number - b.number);
      const chaptersMetaList = chaptersList.map(ch => ({
        id: ch.id || `${pkg.bookId}-${ch.number}`,
        bookId: pkg.bookId,
        number: ch.number,
        slug: ch.slug || `chuong-${ch.number}`,
        title: ch.title,
        ...(ch.audio ? { audio: ch.audio } : {})
      }));
      const chunkObj = {
        schemaVersion: "1.0.0",
        chunkNumber: c,
        chapters: chaptersMetaList
      };
      compiledCatalog.set(c, chunkObj);

      const rawChunk = JSON.stringify(chunkObj);
      catalogChunksMap[String(c)] = calculateContentHash(Buffer.from(rawChunk, "utf-8"));
    }

    // Compile content chunks
    for (const [c, chaptersList] of contentGroups.entries()) {
      const chMap: Record<string, string[]> = {};
      for (const ch of chaptersList) {
        chMap[String(ch.number)] = ch.content;
      }
      const chunkObj = {
        schemaVersion: "1.0.0",
        chunkNumber: c,
        chapters: chMap
      };
      compiledContent.set(c, chunkObj);

      const rawChunk = JSON.stringify(chunkObj);
      contentChunksMap[String(c)] = calculateContentHash(Buffer.from(rawChunk, "utf-8"));
    }

    let hasAudio = false;
    if (rawMeta.hasAudio !== undefined) {
      hasAudio = rawMeta.hasAudio;
    } else {
      hasAudio = (existingManifest?.book?.hasAudio || false) || Array.from(fullChapters.values()).some(ch => !!ch.audio);
    }

    let metaChanged = false;
    if (!existingManifest) {
      metaChanged = true;
    } else {
      const prev = existingManifest.book;
      metaChanged =
        prev.title !== pkg.meta.title ||
        prev.author !== pkg.meta.author ||
        prev.description !== pkg.meta.description ||
        prev.status !== pkg.meta.status ||
        prev.color !== pkg.meta.color ||
        prev.cover !== pkg.meta.cover ||
        prev.hasAudio !== hasAudio ||
        prev.totalChapters !== pkg.meta.totalChapters ||
        JSON.stringify(prev.tags) !== JSON.stringify(pkg.meta.tags);
    }

    let chunksChanged = false;
    if (!existingManifest) {
      chunksChanged = true;
    } else {
      const prevCat = existingManifest.catalogChunks || {};
      if (Object.keys(prevCat).length !== Object.keys(catalogChunksMap).length) {
        chunksChanged = true;
      } else {
        for (const [k, v] of Object.entries(catalogChunksMap)) {
          if (prevCat[k] !== v) {
            chunksChanged = true;
            break;
          }
        }
      }

      if (!chunksChanged) {
        const prevContent = existingManifest.contentChunks || {};
        if (Object.keys(prevContent).length !== Object.keys(contentChunksMap).length) {
          chunksChanged = true;
        } else {
          for (const [k, v] of Object.entries(contentChunksMap)) {
            if (prevContent[k] !== v) {
              chunksChanged = true;
              break;
            }
          }
        }
      }
    }

    let coverChanged = false;
    if (pkg.coverBuffer) {
      const coverExt = path.extname(rawMeta.cover).toLowerCase();
      const coverKey = `${slug}/cover${coverExt}`;
      const localHash = calculateContentHash(pkg.coverBuffer);
      if (await storage.exists(coverKey)) {
        const remoteBuffer = await storage.readBuffer(coverKey);
        if (remoteBuffer) {
          const remoteHash = calculateContentHash(remoteBuffer);
          if (localHash !== remoteHash) {
            coverChanged = true;
          }
        } else {
          coverChanged = true;
        }
      } else {
        coverChanged = true;
      }
    }

    const hasRealChanges = metaChanged || chunksChanged || coverChanged;

    let finalManifest: any;
    let nextRevision = existingManifest?.revision || 1;
    let finalUpdatedAt = existingManifest?.book?.updatedAt || new Date().toISOString();

    if (hasRealChanges) {
      if (existingManifest) {
        nextRevision = (existingManifest.revision || 0) + 1;
        finalUpdatedAt = new Date().toISOString();
      }
      pkg.meta.updatedAt = finalUpdatedAt;
      pkg.meta.hasAudio = hasAudio;

      finalManifest = {
        schemaVersion: "1.0.0",
        book: pkg.meta,
        catalogChunkSize: catSize,
        contentChunkSize: contentSize,
        catalogChunks: catalogChunksMap,
        contentChunks: contentChunksMap,
        revision: nextRevision
      };
    } else {
      finalManifest = {
        ...existingManifest,
        book: {
          ...existingManifest.book,
          updatedAt: finalUpdatedAt
        }
      };
    }

    let libraryIndex: any = { schemaVersion: "1.0.0", books: [] };
    let indexExisted = false;
    if (await storage.exists("index.json")) {
      const raw = await storage.read("index.json");
      if (raw) {
        libraryIndex = JSON.parse(raw);
        indexExisted = true;
      }
    }

    const idx = libraryIndex.books.findIndex((b: any) => b.id === pkg.bookId || b.slug === pkg.slug);
    let indexUpdated = false;
    
    if (hasRealChanges) {
      if (idx === -1) {
        libraryIndex.books.push(pkg.meta);
        indexUpdated = true;
      } else {
        libraryIndex.books[idx] = pkg.meta;
        indexUpdated = true;
      }
    } else {
      if (idx === -1) {
        libraryIndex.books.push(existingManifest.book);
        indexUpdated = true;
      }
    }

    validatePackageComponents(finalManifest, compiledCatalog, compiledContent, libraryIndex);

    const uploadTasks: { key: string; content: string | Buffer; type: string }[] = [];

    // Check catalog chunk changes
    for (const [c, chunkObj] of compiledCatalog.entries()) {
      const hash = catalogChunksMap[String(c)];
      const key = `${slug}/catalog/${c}.${hash}.json`;
      const content = JSON.stringify(chunkObj);
      const diff = await computeDiff(key, Buffer.from(content, "utf-8"), storage, existingManifest?.catalogChunks?.[String(c)]);
      diffReport[`catalog/${c}.json`] = diff;
      if (diff.status !== "UNCHANGED") {
        uploadTasks.push({ key, content, type: "application/json" });
      }
    }

    // Check content chunk changes
    for (const [c, chunkObj] of compiledContent.entries()) {
      const hash = contentChunksMap[String(c)];
      const key = `${slug}/chapters/${c}.${hash}.json`;
      const content = JSON.stringify(chunkObj);
      const diff = await computeDiff(key, Buffer.from(content, "utf-8"), storage, existingManifest?.contentChunks?.[String(c)]);
      diffReport[`chapters/${c}.json`] = diff;
      if (diff.status !== "UNCHANGED") {
        uploadTasks.push({ key, content, type: "application/json" });
      }
    }

    // Check Cover File (Binary check)
    if (pkg.coverBuffer) {
      const coverExt = path.extname(rawMeta.cover).toLowerCase();
      const coverKey = `${slug}/cover${coverExt}`;
      const localHash = calculateContentHash(pkg.coverBuffer);
      let coverDiff: DiffResult = { status: "NEW", localHash };
      if (await storage.exists(coverKey)) {
        const remoteBuffer = await storage.readBuffer(coverKey);
        if (remoteBuffer) {
          const remoteHash = calculateContentHash(remoteBuffer);
          if (localHash === remoteHash) {
            coverDiff = { status: "UNCHANGED", localHash, remoteHash };
          } else {
            coverDiff = { status: "MODIFIED", localHash, remoteHash };
          }
        }
      }
      diffReport["cover"] = coverDiff;
      if (coverDiff.status !== "UNCHANGED") {
        uploadTasks.push({ key: coverKey, content: pkg.coverBuffer, type: pkg.coverMimeType || "application/octet-stream" });
      }
    }

    const manifestContent = JSON.stringify(finalManifest, null, 2);
    const manifestDiff = await computeDiff(manifestKey, Buffer.from(manifestContent, "utf-8"), storage);
    diffReport["manifest.json"] = manifestDiff;
    if (manifestDiff.status !== "UNCHANGED") {
      uploadTasks.push({ key: manifestKey, content: manifestContent, type: "application/json" });
    }

    const indexContent = JSON.stringify(libraryIndex, null, 2);
    let indexDiff: DiffResult = { status: "UNCHANGED", localHash: calculateContentHash(Buffer.from(indexContent, "utf-8")) };
    if (indexUpdated) {
      indexDiff = await computeDiff("index.json", Buffer.from(indexContent, "utf-8"), storage);
    }
    diffReport["index.json"] = indexDiff;
    if (indexDiff.status !== "UNCHANGED") {
      uploadTasks.push({ key: "index.json", content: indexContent, type: "application/json" });
    }

    if (isDryRun) {
      const journal: PublishJournal = {
        publishId,
        timestamp,
        bookId: pkg.bookId,
        slug: pkg.slug,
        status: "DRY_RUN",
        target: storage instanceof LocalNovelStorageProvider ? "local" : "r2",
        changes: diffReport
      };
      fs.writeFileSync(journalPath, JSON.stringify(journal, null, 2), "utf-8");
      return journal;
    }

    const backupManifestRaw = existingManifest ? JSON.stringify(existingManifest, null, 2) : null;
    let backupIndexRaw: string | null = null;
    if (indexExisted) {
      backupIndexRaw = await storage.read("index.json");
    }

    const beforeIndexHash = backupIndexRaw ? calculateContentHash(Buffer.from(backupIndexRaw, "utf-8")) : null;

    // 1. Upload Chunks (content & catalog)
    for (const task of uploadTasks) {
      if (task.key !== manifestKey && task.key !== "index.json") {
        await storage.write(task.key, task.content, task.type);
      }
    }

    // 2. Commit Manifest & Index
    let manifestCommitted = false;
    let indexCommitted = false;
    try {
      if (manifestDiff.status !== "UNCHANGED") {
        await storage.write(manifestKey, manifestContent, "application/json");
        manifestCommitted = true;
      }
      if (indexDiff.status !== "UNCHANGED") {
        await storage.write("index.json", indexContent, "application/json");
        indexCommitted = true;
      }
    } catch (err: any) {
      if (manifestCommitted) {
        if (backupManifestRaw === null) {
          await storage.delete(manifestKey);
        } else {
          await storage.write(manifestKey, backupManifestRaw, "application/json");
        }
      }
      if (indexCommitted) {
        if (backupIndexRaw === null) {
          await storage.delete("index.json");
        } else {
          await storage.write("index.json", backupIndexRaw, "application/json");
        }
      }
      throw err;
    }

    // 3. Post-Publish Validation
    try {
      const readIndex = JSON.parse((await storage.read("index.json")) || "{}");
      const readManifest = JSON.parse((await storage.read(manifestKey)) || "{}");

      const catalogChunksToValidate = new Map<number, any>();
      for (const [c, hash] of Object.entries(finalManifest.catalogChunks)) {
        const catRaw = await storage.read(`${slug}/catalog/${c}.${hash}.json`);
        if (!catRaw) throw new Error(`Committed catalog chunk ${c} missing`);
        catalogChunksToValidate.set(Number(c), JSON.parse(catRaw));
      }

      const contentChunksToValidate = new Map<number, any>();
      for (const [c, hash] of Object.entries(finalManifest.contentChunks)) {
        const contentRaw = await storage.read(`${slug}/chapters/${c}.${hash}.json`);
        if (!contentRaw) throw new Error(`Committed content chunk ${c} missing`);
        contentChunksToValidate.set(Number(c), JSON.parse(contentRaw));
      }

      validatePackageComponents(readManifest, catalogChunksToValidate, contentChunksToValidate, readIndex);
    } catch (valErr: any) {
      console.error("Post-publish validation failed. Initiating transaction rollback...", valErr);
      
      const journal: PublishJournal = {
        publishId,
        timestamp,
        bookId: pkg.bookId,
        slug: pkg.slug,
        status: "ROLLBACK_FAILED",
        target: storage instanceof LocalNovelStorageProvider ? "local" : "r2",
        changes: diffReport,
        validationResult: `FAIL: ${valErr.message}`,
        error: `Post-publish validation failed: ${valErr.message}`
      };

      try {
        await performRollbackWithValidation({
          slug,
          bookId: pkg.bookId,
          backupManifest: backupManifestRaw,
          backupIndex: backupIndexRaw,
          committedManifestHash: null,
          afterIndexHash: null,
          storage,
          force: true
        });

        journal.status = "ROLLED_BACK";
        journal.error = `Post-publish validation failed: ${valErr.message}. Rollback successful.`;
        fs.writeFileSync(journalPath, JSON.stringify(journal, null, 2), "utf-8");
      } catch (rollbackErr: any) {
        journal.status = "ROLLBACK_FAILED";
        journal.error = `Post-publish validation failed: ${valErr.message}. Rollback failed: ${rollbackErr.message}`;
        fs.writeFileSync(journalPath, JSON.stringify(journal, null, 2), "utf-8");
        throw new Error(`Post-publish validation failed: ${valErr.message}. Rollback failed: ${rollbackErr.message}`);
      }

      throw new Error(`Post-publish validation failed: ${valErr.message}. Rollback successful.`);
    }

    const afterIndexHash = calculateContentHash(Buffer.from(indexContent, "utf-8"));
    const committedManifestHash = calculateContentHash(Buffer.from(manifestContent, "utf-8"));

    const journal: PublishJournal = {
      publishId,
      timestamp,
      bookId: pkg.bookId,
      slug: pkg.slug,
      status: "SUCCESS",
      target: storage instanceof LocalNovelStorageProvider ? "local" : "r2",
      changes: diffReport,
      validationResult: "PASS",
      backupManifest: backupManifestRaw,
      backupIndex: backupIndexRaw,
      beforeIndexHash,
      afterIndexHash,
      committedManifestHash
    };
    fs.writeFileSync(journalPath, JSON.stringify(journal, null, 2), "utf-8");
    return journal;

  } catch (err: any) {
    const journalExists = fs.existsSync(journalPath);
    if (!journalExists) {
      const journal: PublishJournal = {
        publishId,
        timestamp,
        bookId: bookId,
        slug: slug,
        status: "ROLLBACK_FAILED",
        target: storage instanceof LocalNovelStorageProvider ? "local" : "r2",
        changes: diffReport,
        error: err.message
      };
      fs.writeFileSync(journalPath, JSON.stringify(journal, null, 2), "utf-8");
    }
    throw err;
  } finally {
    if (!isDryRun) {
      if (indexLockAcquired) {
        try { releaseLibraryIndexLock(locksDir); } catch {}
      }
      if (bookLockAcquired) {
        try { releaseLock(slug, locksDir); } catch {}
      }
    }
  }
}

export async function executeRollback(options: {
  publishId: string;
  storage: NovelStorageProvider;
  force?: boolean;
}): Promise<void> {
  const { publishId, storage, force = false } = options;
  const journalPath = path.resolve(`.publisher/journals/${publishId}.json`);
  if (!fs.existsSync(journalPath)) {
    throw new Error(`Journal not found for publish ID: ${publishId}`);
  }

  const journal: PublishJournal = JSON.parse(fs.readFileSync(journalPath, "utf-8"));
  if (journal.status !== "SUCCESS") {
    throw new Error(`Rollback aborted: Journal status is '${journal.status}', only SUCCESS publishes can be rolled back`);
  }

  let bookLockAcquired = false;
  let indexLockAcquired = false;

  try {
    acquireLock(journal.slug, journal.bookId, force);
    bookLockAcquired = true;

    acquireLibraryIndexLock(force);
    indexLockAcquired = true;

    await performRollbackWithValidation({
      slug: journal.slug,
      bookId: journal.bookId,
      backupManifest: journal.backupManifest || null,
      backupIndex: journal.backupIndex || null,
      committedManifestHash: journal.committedManifestHash || null,
      afterIndexHash: journal.afterIndexHash || null,
      storage,
      force
    });

    journal.status = "ROLLED_BACK";
    fs.writeFileSync(journalPath, JSON.stringify(journal, null, 2), "utf-8");

  } catch (rollbackErr: any) {
    journal.status = "ROLLBACK_FAILED";
    journal.error = rollbackErr.message;
    fs.writeFileSync(journalPath, JSON.stringify(journal, null, 2), "utf-8");
    throw rollbackErr;
  } finally {
    if (indexLockAcquired) {
      try { releaseLibraryIndexLock(); } catch {}
    }
    if (bookLockAcquired) {
      try { releaseLock(journal.slug); } catch {}
    }
  }
}
