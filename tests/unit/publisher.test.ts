/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars, prefer-const */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { LocalNovelStorageProvider } from "../../publisher/storage.js";
import { buildNovelPackage, validateSafePath } from "../../publisher/builder.js";
import {
  executePublish,
  executeRollback,
  acquireLock,
  releaseLock,
  acquireLibraryIndexLock,
  releaseLibraryIndexLock
} from "../../publisher/transaction.js";
import { JsonNovelRepository } from "../../src/data/repository.js";
import { validateBookManifest } from "../../src/utils/validators.js";

// Helper to create a temp input directory for a book
function createTempInputBook(slug: string, chapters: Record<number, string | any>, bookId?: string): string {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `novel-publisher-test-${slug}-`));
  
  const bookMeta: any = {
    slug,
    title: `Book ${slug}`,
    author: "Test Author",
    description: "Test description",
    cover: "cover.jpg",
    status: "ongoing",
    tags: ["Fantasy"],
    color: "#ff0000",
    catalogChunkSize: 10,
    contentChunkSize: 2
  };
  if (bookId) {
    bookMeta.id = bookId;
  }
  fs.writeFileSync(path.join(tmpDir, "book.json"), JSON.stringify(bookMeta, null, 2), "utf-8");
  fs.writeFileSync(path.join(tmpDir, "cover.jpg"), "fake cover content data");

  const chDir = path.join(tmpDir, "chapters");
  fs.mkdirSync(chDir);

  for (const [num, data] of Object.entries(chapters)) {
    if (typeof data === "string") {
      fs.writeFileSync(path.join(chDir, `${num}.txt`), data, "utf-8");
    } else {
      fs.writeFileSync(path.join(chDir, `${num}.json`), JSON.stringify(data, null, 2), "utf-8");
    }
  }

  return tmpDir;
}

function deleteFolderRecursive(dir: string) {
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Mock fetch to serve from storage provider
function mockGlobalFetchForStorage(storage: LocalNovelStorageProvider) {
  globalThis.fetch = async (urlInput: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = urlInput.toString();
    let key = urlStr;
    if (urlStr.startsWith("http://") || urlStr.startsWith("https://")) {
      const parsed = new URL(urlStr);
      key = parsed.pathname;
    }
    if (key.startsWith("/novels/")) {
      key = key.substring("/novels/".length);
    } else if (key.startsWith("novels/")) {
      key = key.substring("novels/".length);
    }
    
    const cleanKey = key.split("?")[0];

    const exists = await storage.exists(cleanKey);
    if (!exists) {
      return {
        ok: false,
        status: 404,
        statusText: "Not Found",
        json: async () => { throw new Error("404"); },
        text: async () => "404"
      } as Response;
    }

    const content = await storage.read(cleanKey);
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => JSON.parse(content || "{}"),
      text: async () => content || ""
    } as Response;
  };
}

test("Publisher Builder - Validates input and creates stable UUID", async () => {
  const slug = "builder-test";
  const inputDir = createTempInputBook(slug, {
    1: "Chương 1: Khoi Dau\nNoi dung chuong 1 dong 1.\nNoi dung dong 2.",
    2: { title: "Chương 2: Gap Go", content: ["Noi dung chuong 2."] }
  });

  try {
    const pkgDry = await buildNovelPackage(inputDir, null, true);
    assert.ok(pkgDry);
    assert.ok(pkgDry.bookId);
    
    const metaDry = JSON.parse(fs.readFileSync(path.join(inputDir, "book.json"), "utf-8"));
    assert.equal(metaDry.id, undefined);

    const pkgReal1 = await buildNovelPackage(inputDir, null, false);
    assert.ok(pkgReal1);
    assert.ok(pkgReal1.bookId);

    const metaReal1 = JSON.parse(fs.readFileSync(path.join(inputDir, "book.json"), "utf-8"));
    assert.equal(metaReal1.id, pkgReal1.bookId);

    const pkgReal2 = await buildNovelPackage(inputDir, null, false);
    assert.equal(pkgReal2.bookId, pkgReal1.bookId);

    const relativeBase = path.resolve(inputDir);
    assert.throws(() => {
      validateSafePath(relativeBase, "../builder-test-malicious/cover.jpg");
    });
  } finally {
    deleteFolderRecursive(inputDir);
  }
});

test("Publisher Storage - Path traversal and symlink validation inside provider", async () => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "novel-storage-base-"));
  const storage = new LocalNovelStorageProvider(baseDir);

  try {
    await assert.rejects(async () => {
      await storage.read("../traversal.json");
    }, /Path traversal attempt blocked/);

    await assert.rejects(async () => {
      await storage.write("../traversal.json", "data");
    }, /Path traversal attempt blocked/);

    // Symlink protection tests
    const realDir = path.join(baseDir, "real_dir");
    fs.mkdirSync(realDir);
    const secretDir = fs.mkdtempSync(path.join(os.tmpdir(), "novel-secret-dir-"));
    fs.writeFileSync(path.join(secretDir, "secret.json"), "secret_data");

    const linkPath = path.join(realDir, "linked_dir");
    try {
      fs.symlinkSync(secretDir, linkPath, "dir");
    } catch {
      // Skip symlink sync checks if OS permissions don't allow symlink creation in tests
      return;
    }

    await assert.rejects(async () => {
      await storage.read("real_dir/linked_dir/secret.json");
    }, /Symlink detected/);

    await assert.rejects(async () => {
      await storage.write("real_dir/linked_dir/new_file.json", "data");
    }, /Symlink detected/);

  } finally {
    deleteFolderRecursive(baseDir);
  }
});

test("Publisher Transaction - Lock logic handles alive/dead PIDs and hostname", () => {
  const slug = "lock-test";
  const bookId = "test-uuid";

  releaseLock(slug);
  releaseLibraryIndexLock();

  try {
    acquireLock(slug, bookId, false);
    acquireLibraryIndexLock(false);
    
    assert.throws(() => {
      acquireLock(slug, bookId, false);
    }, /Lock conflict/);

    assert.throws(() => {
      acquireLibraryIndexLock(false);
    }, /Lock conflict/);

    const lockPath = path.resolve(`.publisher/locks/${slug}.lock`);
    fs.writeFileSync(
      lockPath,
      JSON.stringify({
        pid: 999999,
        timestamp: Date.now(),
        bookId,
        hostname: os.hostname()
      }),
      "utf-8"
    );

    acquireLock(slug, bookId, false);
    assert.ok(fs.existsSync(lockPath));
  } finally {
    releaseLock(slug);
    releaseLibraryIndexLock();
  }
});

test("Publisher Transaction - 5,000 -> 5,001 incremental write delta test", async () => {
  const slug = "sieu-pham-5000";
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "novel-storage-test-"));
  const storage = new LocalNovelStorageProvider(storageDir);

  const inputDir = fs.mkdtempSync(path.join(os.tmpdir(), "novel-5000-input-"));
  const bookMeta = {
    slug,
    title: "Siêu phẩm 5000",
    author: "Tác giả test",
    description: "Mô tả siêu phẩm",
    cover: "cover.jpg",
    status: "ongoing",
    tags: ["Action"],
    color: "#000000",
    catalogChunkSize: 100,
    contentChunkSize: 10
  };
  fs.writeFileSync(path.join(inputDir, "book.json"), JSON.stringify(bookMeta, null, 2), "utf-8");
  fs.writeFileSync(path.join(inputDir, "cover.jpg"), "fake cover image");

  const chDir = path.join(inputDir, "chapters");
  fs.mkdirSync(chDir);

  for (let i = 1; i <= 5000; i++) {
    fs.writeFileSync(path.join(chDir, `${i}.txt`), `Chương ${i}\nNội dung chương ${i}.`, "utf-8");
  }

  const startTime = Date.now();
  try {
    const journal1 = await executePublish({ inputDir, storage });
    const publishTime = Date.now() - startTime;
    console.log(`Published 5,000 chapters in: ${publishTime}ms`);
    assert.equal(journal1.status, "SUCCESS");

    for (let i = 1; i <= 5000; i++) {
      fs.unlinkSync(path.join(chDir, `${i}.txt`));
    }
    fs.writeFileSync(path.join(chDir, "5001.txt"), "Chương 5001\nNội dung chương 5001.", "utf-8");

    let writtenKeys: string[] = [];
    const originalWrite = storage.write.bind(storage);
    storage.write = async (key: string, content: string | Buffer, contentType?: string) => {
      writtenKeys.push(key);
      return originalWrite(key, content, contentType);
    };

    const journal2 = await executePublish({ inputDir, storage });
    assert.equal(journal2.status, "SUCCESS");

    // 1. Assert exact 4 writes
    assert.equal(writtenKeys.length, 4);

    const expectedWrites = [
      `${slug}/catalog/51.`,  
      `${slug}/chapters/501.`, 
      `${slug}/manifest.json`,
      "index.json"
    ];

    for (const key of writtenKeys) {
      const ok = expectedWrites.some(exp => key.startsWith(exp));
      if (!ok) {
        assert.fail(`Unnecessary incremental write detected: ${key}`);
      }
    }

    // 2. Validate revision increment and total chapters
    const manifestContent = await storage.read(`${slug}/manifest.json`);
    assert.ok(manifestContent);
    const manifest = JSON.parse(manifestContent);
    validateBookManifest(manifest);
    assert.equal(manifest.revision, 2);
    assert.equal(manifest.book.totalChapters, 5001);

    // 3. Verify repository reads chapter 5001 content
    const originalFetch = globalThis.fetch;
    try {
      mockGlobalFetchForStorage(storage);
      const repo = new JsonNovelRepository();
      const ch5001 = await repo.getChapter(slug, 5001);
      assert.ok(ch5001);
      assert.equal(ch5001.title, "Chương 5001");
      assert.deepEqual(ch5001.content, ["Nội dung chương 5001."]);
    } finally {
      globalThis.fetch = originalFetch;
    }

  } finally {
    deleteFolderRecursive(inputDir);
    deleteFolderRecursive(storageDir);
  }
});

test("Publisher Transaction - No-Op Publish logic", async () => {
  const slug = "noop-publish-test";
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "noop-storage-"));
  const storage = new LocalNovelStorageProvider(storageDir);

  const inputDir = createTempInputBook(slug, {
    1: "Chương 1\nNội dung chương 1."
  });

  try {
    const journal1 = await executePublish({ inputDir, storage });
    assert.equal(journal1.status, "SUCCESS");

    const manifest1 = JSON.parse((await storage.read(`${slug}/manifest.json`)) || "{}");
    const originalRevision = manifest1.revision;
    const originalUpdatedAt = manifest1.book.updatedAt;

    let writtenKeys: string[] = [];
    const originalWrite = storage.write.bind(storage);
    storage.write = async (key: string, content: string | Buffer, contentType?: string) => {
      writtenKeys.push(key);
      return originalWrite(key, content, contentType);
    };

    const journal2 = await executePublish({ inputDir, storage });
    assert.equal(journal2.status, "SUCCESS");

    assert.equal(writtenKeys.length, 0);

    const manifest2 = JSON.parse((await storage.read(`${slug}/manifest.json`)) || "{}");
    assert.equal(manifest2.revision, originalRevision);
    assert.equal(manifest2.book.updatedAt, originalUpdatedAt);

  } finally {
    deleteFolderRecursive(inputDir);
    deleteFolderRecursive(storageDir);
  }
});

test("Publisher Transaction - Rejects a mismatched stable book ID before storage writes", async () => {
  const slug = "stable-book-id-test";
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "stable-book-id-storage-"));
  const storage = new LocalNovelStorageProvider(storageDir);
  const inputDir = createTempInputBook(slug, { 1: "Chương 1\nNội dung chương 1." });

  try {
    await executePublish({ inputDir, storage });
    const metaPath = path.join(inputDir, "book.json");
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf-8"));
    meta.id = "wrong-book-id";
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), "utf-8");

    const originalWrite = storage.write.bind(storage);
    const writtenKeys: string[] = [];
    storage.write = async (key: string, content: string | Buffer, contentType?: string) => {
      writtenKeys.push(key);
      return originalWrite(key, content, contentType);
    };

    await assert.rejects(
      executePublish({ inputDir, storage }),
      /Book ID mismatch/
    );
    assert.deepEqual(writtenKeys, []);
  } finally {
    deleteFolderRecursive(inputDir);
    deleteFolderRecursive(storageDir);
  }
});

test("Publisher Transaction - Legacy Manifest Migration and fail-fast corruption tests", async () => {
  const slug = "legacy-migration-test";
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "legacy-storage-"));
  const storage = new LocalNovelStorageProvider(storageDir);

  // 1. Manually construct legacy manifest structure (no catalogChunks/contentChunks mappings)
  const legacyBook = {
    id: "legacy-id",
    slug,
    title: "Legacy Book Title",
    author: "Old Author",
    description: "Legacy description",
    cover: "cover.jpg",
    status: "ongoing",
    tags: ["Classic"],
    color: "#ff0000",
    totalChapters: 2,
    hasAudio: false,
    updatedAt: new Date().toISOString()
  };
  const legacyManifest = {
    schemaVersion: "1.0.0",
    book: legacyBook,
    catalogChunkSize: 10,
    contentChunkSize: 2,
    revision: 1
  };
  
  const legacyCatalog = {
    schemaVersion: "1.0.0",
    chunkNumber: 1,
    chapters: [
      { id: "chapter-original-abc", bookId: "legacy-id", number: 1, slug: "chuong-custom-slug", title: "Chương 1" },
      { id: "legacy-id-2", bookId: "legacy-id", number: 2, slug: "chuong-2", title: "Chương 2" }
    ]
  };

  const legacyContent = {
    schemaVersion: "1.0.0",
    chunkNumber: 1,
    chapters: {
      "1": ["Legacy chapter 1 content line."],
      "2": ["Legacy chapter 2 content line."]
    }
  };

  await storage.write(`${slug}/manifest.json`, JSON.stringify(legacyManifest, null, 2), "application/json");
  await storage.write(`${slug}/catalog/1.json`, JSON.stringify(legacyCatalog, null, 2), "application/json");
  await storage.write(`${slug}/chapters/1.json`, JSON.stringify(legacyContent, null, 2), "application/json");

  // Create delta input for Chapter 3
  const inputDir = createTempInputBook(slug, {
    3: "Chương 3\nNew chapter 3 content."
  }, "legacy-id");

  try {
    // Test 3.1: Normal legacy migration delta update
    const journal = await executePublish({ inputDir, storage });
    assert.equal(journal.status, "SUCCESS");

    const newManifest = JSON.parse((await storage.read(`${slug}/manifest.json`)) || "{}");
    assert.ok(newManifest.catalogChunks);
    assert.ok(newManifest.contentChunks);
    assert.equal(newManifest.book.totalChapters, 3);

    const originalFetch = globalThis.fetch;
    try {
      mockGlobalFetchForStorage(storage);
      const repo = new JsonNovelRepository();
      
      const ch1 = await repo.getChapter(slug, 1);
      assert.ok(ch1);
      assert.equal(ch1.id, "chapter-original-abc");
      assert.equal(ch1.slug, "chuong-custom-slug");
      assert.deepEqual(ch1.content, ["Legacy chapter 1 content line."]);

      const ch3 = await repo.getChapter(slug, 3);
      assert.ok(ch3);
      assert.deepEqual(ch3.content, ["New chapter 3 content."]);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // Editing an existing custom-ID chapter must preserve its stable ID and slug.
    fs.unlinkSync(path.join(inputDir, "chapters", "3.txt"));
    fs.writeFileSync(
      path.join(inputDir, "chapters", "1.txt"),
      "Chương 1 đã sửa\nNội dung chương 1 đã cập nhật.",
      "utf-8"
    );
    await executePublish({ inputDir, storage });
    const editedManifest = JSON.parse((await storage.read(`${slug}/manifest.json`)) || "{}");
    const editedCatalogHash = editedManifest.catalogChunks["1"];
    const editedCatalog = JSON.parse(
      (await storage.read(`${slug}/catalog/1.${editedCatalogHash}.json`)) || "{}"
    );
    const editedChapter = editedCatalog.chapters.find((chapter: any) => chapter.number === 1);
    assert.equal(editedChapter.id, "chapter-original-abc");
    assert.equal(editedChapter.slug, "chuong-custom-slug");

    // Test 3.2: Legacy package corrupt JSON chunk
    await storage.write(`${slug}/manifest.json`, JSON.stringify(legacyManifest, null, 2), "application/json");
    await storage.write(`${slug}/catalog/1.json`, "{ corrupted json", "application/json");

    await assert.rejects(async () => {
      await executePublish({ inputDir, storage });
    }, /Failed to parse catalog chunk/);

    // Test 3.3: Legacy package missing mandatory chunk
    await storage.delete(`${slug}/catalog/1.json`);
    await assert.rejects(async () => {
      await executePublish({ inputDir, storage });
    }, /Missing catalog chunk/);

    // Test 3.4: Rolling a migration back to a legacy package validates legacy chunks.
    await storage.write(`${slug}/manifest.json`, JSON.stringify(legacyManifest, null, 2), "application/json");
    await storage.write(`${slug}/catalog/1.json`, JSON.stringify(legacyCatalog, null, 2), "application/json");
    await storage.write(`${slug}/chapters/1.json`, JSON.stringify(legacyContent, null, 2), "application/json");
    fs.rmSync(path.join(inputDir, "chapters"), { recursive: true, force: true });
    fs.mkdirSync(path.join(inputDir, "chapters"));
    fs.writeFileSync(path.join(inputDir, "chapters", "3.txt"), "Chương 3\nNội dung mới.", "utf-8");
    const migrationJournal = await executePublish({ inputDir, storage });
    await executeRollback({ publishId: migrationJournal.publishId, storage });
    const restoredLegacyManifest = JSON.parse((await storage.read(`${slug}/manifest.json`)) || "{}");
    assert.equal(restoredLegacyManifest.catalogChunks, undefined);
    assert.equal(restoredLegacyManifest.contentChunks, undefined);

    const secondMigration = await executePublish({ inputDir, storage });
    await storage.write(`${slug}/chapters/1.json`, "{ corrupted legacy content", "application/json");
    await assert.rejects(
      executeRollback({ publishId: secondMigration.publishId, storage }),
      /Rollback validation failed/
    );
    const failedRollbackJournal = JSON.parse(
      fs.readFileSync(path.resolve(`.publisher/journals/${secondMigration.publishId}.json`), "utf-8")
    );
    assert.equal(failedRollbackJournal.status, "ROLLBACK_FAILED");

  } finally {
    deleteFolderRecursive(inputDir);
    deleteFolderRecursive(storageDir);
  }
});

test("Publisher Transaction - Lock failure cleans up already acquired book lock", async () => {
  const slug = "cleanup-lock-test";
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "lock-cleanup-storage-"));
  const storage = new LocalNovelStorageProvider(storageDir);

  const inputDir = createTempInputBook(slug, {
    1: "Chương 1\nNội dung chương 1"
  });

  releaseLock(slug);
  releaseLibraryIndexLock();

  try {
    acquireLibraryIndexLock(false);

    await assert.rejects(async () => {
      await executePublish({ inputDir, storage });
    }, /library index/);

    const bookLockPath = path.resolve(`.publisher/locks/${slug}.lock`);
    assert.equal(fs.existsSync(bookLockPath), false);

  } finally {
    releaseLibraryIndexLock();
    deleteFolderRecursive(inputDir);
    deleteFolderRecursive(storageDir);
  }
});

test("Publisher Transaction - Rollback post-validation checks", async () => {
  const slug = "rollback-validation-test";
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "rollback-validation-storage-"));
  const storage = new LocalNovelStorageProvider(storageDir);

  const inputDir = createTempInputBook(slug, {
    1: "Chương 1\nNội dung chương 1"
  });

  try {
    const journal = await executePublish({ inputDir, storage });
    assert.equal(journal.status, "SUCCESS");

    const journalPath = path.resolve(`.publisher/journals/${journal.publishId}.json`);
    const journalData = JSON.parse(fs.readFileSync(journalPath, "utf-8"));
    journalData.backupIndex = "{ corrupted json backup }";
    fs.writeFileSync(journalPath, JSON.stringify(journalData, null, 2), "utf-8");

    await assert.rejects(async () => {
      await executeRollback({ publishId: journal.publishId, storage, force: true });
    }, /Rollback validation failed/);

    const updatedJournal = JSON.parse(fs.readFileSync(journalPath, "utf-8"));
    assert.equal(updatedJournal.status, "ROLLBACK_FAILED");

  } finally {
    deleteFolderRecursive(inputDir);
    deleteFolderRecursive(storageDir);
  }
});

test("Publisher Transaction - Concurrency Same Book true child processes conflict", async () => {
  const slug = "concurrency-same-slug-process";
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "concurrency-process-storage-"));
  
  const inputDir1 = createTempInputBook(slug, { 1: "Process 1 Chapter 1\nParagraph 1" });
  const inputDir2 = createTempInputBook(slug, { 1: "Process 2 Chapter 1\nParagraph 1" });

  releaseLock(slug);
  releaseLibraryIndexLock();

  try {
    // Run two processes concurrently using child_process spawn
    const proc1 = spawn("node", ["--import", "tsx", "publisher/cli.ts", "publish", inputDir1], {
      env: { ...process.env, NOVEL_LOCAL_STORAGE_PATH: storageDir }
    });
    const proc2 = spawn("node", ["--import", "tsx", "publisher/cli.ts", "publish", inputDir2], {
      env: { ...process.env, NOVEL_LOCAL_STORAGE_PATH: storageDir }
    });

    let code1: number | null = null;
    let code2: number | null = null;

    const p1 = new Promise<void>(resolve => {
      proc1.on("close", (code) => { code1 = code; resolve(); });
    });
    const p2 = new Promise<void>(resolve => {
      proc2.on("close", (code) => { code2 = code; resolve(); });
    });

    await Promise.all([p1, p2]);

    // One must succeed (exit code 0), and the other must fail with conflict (exit code 1)
    const successCount = (code1 === 0 ? 1 : 0) + (code2 === 0 ? 1 : 0);
    const failureCount = (code1 === 1 ? 1 : 0) + (code2 === 1 ? 1 : 0);

    assert.equal(successCount, 1);
    assert.equal(failureCount, 1);

    // Verify locks are released
    const bookLockExists = fs.existsSync(path.resolve(`.publisher/locks/${slug}.lock`));
    const indexLockExists = fs.existsSync(path.resolve(`.publisher/locks/library-index.lock`));
    assert.equal(bookLockExists, false);
    assert.equal(indexLockExists, false);

  } finally {
    deleteFolderRecursive(inputDir1);
    deleteFolderRecursive(inputDir2);
    deleteFolderRecursive(storageDir);
    releaseLock(slug);
    releaseLibraryIndexLock();
  }
});

test("Publisher Transaction - Concurrency Different Books true child processes retry sync", async () => {
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "concurrency-process-diff-storage-"));
  
  const inputDir1 = createTempInputBook("book-one", { 1: "Book One Chapter 1\nParagraph 1" });
  const inputDir2 = createTempInputBook("book-two", { 1: "Book Two Chapter 1\nParagraph 1" });

  releaseLock("book-one");
  releaseLock("book-two");
  releaseLibraryIndexLock();

  try {
    const runPublish = (inputDir: string): Promise<number | null> => {
      return new Promise(resolve => {
        const proc = spawn("node", ["--import", "tsx", "publisher/cli.ts", "publish", inputDir], {
          env: { ...process.env, NOVEL_LOCAL_STORAGE_PATH: storageDir }
        });
        proc.on("close", (code) => resolve(code));
      });
    };

    let code1: number | null = null;
    let code2: number | null = null;

    const p1 = runPublish(inputDir1).then(async (code) => {
      if (code === 1) {
        // Retry logic on conflict
        await new Promise(r => setTimeout(r, 200));
        code1 = await runPublish(inputDir1);
      } else {
        code1 = code;
      }
    });

    const p2 = runPublish(inputDir2).then(async (code) => {
      if (code === 1) {
        // Retry logic on conflict
        await new Promise(r => setTimeout(r, 200));
        code2 = await runPublish(inputDir2);
      } else {
        code2 = code;
      }
    });

    await Promise.all([p1, p2]);

    assert.equal(code1, 0);
    assert.equal(code2, 0);

    const storage = new LocalNovelStorageProvider(storageDir);
    const indexRaw = await storage.read("index.json");
    assert.ok(indexRaw);
    const indexObj = JSON.parse(indexRaw);
    const slugs = indexObj.books.map((b: any) => b.slug);
    assert.ok(slugs.includes("book-one"));
    assert.ok(slugs.includes("book-two"));

    const indexLockExists = fs.existsSync(path.resolve(`.publisher/locks/library-index.lock`));
    assert.equal(indexLockExists, false);

  } finally {
    deleteFolderRecursive(inputDir1);
    deleteFolderRecursive(inputDir2);
    deleteFolderRecursive(storageDir);
    releaseLock("book-one");
    releaseLock("book-two");
    releaseLibraryIndexLock();
  }
});
