import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { JsonNovelRepository } from "../../src/data/repository.ts";
import { NotFoundError, NetworkError, SchemaValidationError, DataIntegrityError } from "../../src/data/errors.ts";
import { progressStorage } from "../../src/services/storage.ts";
import { normalizeChapterContent } from "../../src/utils/chapterContent.ts";
import {
  validateLibraryManifest,
  validateBookManifest,
  validateCatalogChunk,
  validateChapterContentChunk
} from "../../src/utils/validators.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FIXTURES_DIR = path.join(__dirname, "..", "fixtures", "a01-compatible");

test("chapter display model preserves source paragraph and line-break semantics", () => {
  assert.deepEqual(normalizeChapterContent(["Đoạn 1.\n\nĐoạn 2.\n\nĐoạn 3."]), ["Đoạn 1.", "Đoạn 2.", "Đoạn 3."]);
  assert.deepEqual(normalizeChapterContent(["Dòng 1\nDòng 2"]), ["Dòng 1", "Dòng 2"]);
  assert.deepEqual(normalizeChapterContent(["Dòng 1\r\n\r\nDòng 2"]), ["Dòng 1", "Dòng 2"]);
  assert.deepEqual(normalizeChapterContent(["<p>Đoạn 1.</p><p>Đoạn 2.</p>"]), ["Đoạn 1.", "Đoạn 2."]);
  assert.deepEqual(normalizeChapterContent(["Đoạn 1.<br><br>Đoạn 2."]), ["Đoạn 1.", "Đoạn 2."]);
  assert.deepEqual(normalizeChapterContent(["  Unicode tiếng Việt  中文", " giữ  khoảng trắng  "]), [
    "  Unicode tiếng Việt  中文", " giữ  khoảng trắng  "
  ]);
});
// Helper to read local test fixtures
function readFixtureFile(relativePath: string): unknown {
  const filePath = path.join(FIXTURES_DIR, relativePath);
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

test("Schema Validators - validateLibraryManifest", () => {
  const valid = readFixtureFile("index.json");
  const manifest = validateLibraryManifest(valid);
  assert.equal(manifest.schemaVersion, "1.0.0");
  assert.equal(manifest.books.length, 1);
  assert.equal(manifest.books[0].id, "a01-import");

  // Invalid version check
  const invalidVersion = { ...valid, schemaVersion: "2.0.0" };
  assert.throws(() => validateLibraryManifest(invalidVersion), SchemaValidationError);

  // Missing fields check
  const invalidBook = {
    schemaVersion: "1.0.0",
    books: [{ id: "rain" }] // missing fields
  };
  assert.throws(() => validateLibraryManifest(invalidBook), SchemaValidationError);
});

test("Schema Validators - validateBookManifest", () => {
  const valid = readFixtureFile("truyen-a01-export/manifest.json");
  const manifest = validateBookManifest(valid);
  assert.equal(manifest.schemaVersion, "1.0.0");
  assert.equal(manifest.book.slug, "truyen-a01-export");
  assert.equal(manifest.catalogChunkSize, 500);

  // Invalid chunk sizes
  assert.throws(() => validateBookManifest({ ...valid, catalogChunkSize: -5 }), SchemaValidationError);
  assert.throws(() => validateBookManifest({ ...valid, contentChunkSize: 0 }), SchemaValidationError);
});

test("Schema Validators - validateCatalogChunk integrity & sorting", () => {
  const valid = readFixtureFile("truyen-a01-export/catalog/1.json");
  const chunk = validateCatalogChunk(valid, 1, "a01-import", 500, 3);
  assert.equal(chunk.chunkNumber, 1);
  assert.equal(chunk.chapters.length, 3);

  // Mismatching book ID
  assert.throws(() => validateCatalogChunk(valid, 1, "wrong-book", 500, 3), DataIntegrityError);

  // Mismatching chunk number
  assert.throws(() => validateCatalogChunk(valid, 2, "a01-import", 500, 3), DataIntegrityError);

  // Out of range chapter numbers
  assert.throws(() => validateCatalogChunk(valid, 1, "a01-import", 2, 3), DataIntegrityError); // chapter 3 out of size 2 chunk

  // Duplicate ID detection
  const duplicateIdData = {
    schemaVersion: "1.0.0",
    chunkNumber: 1,
    chapters: [
      { id: "dup", bookId: "a01-import", number: 1, slug: "c1", title: "C1" },
      { id: "dup", bookId: "a01-import", number: 2, slug: "c2", title: "C2" }
    ]
  };
  assert.throws(() => validateCatalogChunk(duplicateIdData, 1, "a01-import", 500, 3), DataIntegrityError);

  // Duplicate number detection
  const duplicateNumData = {
    schemaVersion: "1.0.0",
    chunkNumber: 1,
    chapters: [
      { id: "id1", bookId: "a01-import", number: 1, slug: "c1", title: "C1" },
      { id: "id2", bookId: "a01-import", number: 1, slug: "c2", title: "C2" }
    ]
  };
  assert.throws(() => validateCatalogChunk(duplicateNumData, 1, "a01-import", 500, 3), DataIntegrityError);

  // Out of order chapters detection
  const unsortedData = {
    schemaVersion: "1.0.0",
    chunkNumber: 1,
    chapters: [
      { id: "id1", bookId: "a01-import", number: 2, slug: "c2", title: "C2" },
      { id: "id2", bookId: "a01-import", number: 1, slug: "c1", title: "C1" }
    ]
  };
  assert.throws(() => validateCatalogChunk(unsortedData, 1, "a01-import", 500, 3), DataIntegrityError);
});

test("Schema Validators - validateChapterContentChunk content validation", () => {
  const valid = readFixtureFile("truyen-a01-export/chapters/1.json");
  const chunk = validateChapterContentChunk(valid, 1, 50, 3);
  assert.equal(chunk.chunkNumber, 1);
  assert.deepEqual(chunk.chapters["1"], [
    "Đoạn văn đầu tiên của chương một truyện a01.",
    "Đoạn văn thứ hai của chương một truyện a01."
  ]);

  // Empty paragraph detection
  const emptyParagraph = {
    schemaVersion: "1.0.0",
    chunkNumber: 1,
    chapters: {
      "1": ["  ", "Paragraph"]
    }
  };
  assert.throws(() => validateChapterContentChunk(emptyParagraph, 1, 50, 3), SchemaValidationError);
});

test("JsonNovelRepository - read compatibility fixture correctly", async () => {
  const repo = new JsonNovelRepository();

  // Mock global fetch to return fixture files
  const originalFetch = global.fetch;
  global.fetch = async (input: RequestInfo | URL) => {
    const urlStr = input.toString();
    let fileContent: string;

    if (urlStr.endsWith("/novels/index.json")) {
      fileContent = fs.readFileSync(path.join(FIXTURES_DIR, "index.json"), "utf8");
    } else if (urlStr.endsWith("/manifest.json")) {
      fileContent = fs.readFileSync(path.join(FIXTURES_DIR, "truyen-a01-export", "manifest.json"), "utf8");
    } else if (urlStr.endsWith("/catalog/1.json")) {
      fileContent = fs.readFileSync(path.join(FIXTURES_DIR, "truyen-a01-export", "catalog", "1.json"), "utf8");
    } else if (urlStr.endsWith("/chapters/1.json")) {
      fileContent = fs.readFileSync(path.join(FIXTURES_DIR, "truyen-a01-export", "chapters", "1.json"), "utf8");
    } else {
      return new Response("Not Found", { status: 404 });
    }

    return new Response(fileContent, {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  };

  try {
    const books = await repo.listBooks();
    assert.equal(books.length, 1);
    assert.equal(books[0].slug, "truyen-a01-export");

    const book = await repo.getBook("truyen-a01-export");
    assert.ok(book);
    assert.equal(book.id, "a01-import");

    const chapter1 = await repo.getChapter("a01-import", 1);
    assert.ok(chapter1);
    assert.equal(chapter1.title, "Chương Một: Gặp Gỡ");
    assert.deepEqual(chapter1.content, [
      "Đoạn văn đầu tiên của chương một truyện a01.",
      "Đoạn văn thứ hai của chương một truyện a01."
    ]);
  } finally {
    global.fetch = originalFetch;
  }
});

test("JsonNovelRepository - Promise deduplication and retry mechanism", async () => {
  const repo = new JsonNovelRepository();
  let fetchCount = 0;

  const originalFetch = global.fetch;
  global.fetch = async () => {
    fetchCount++;
    return new Response(JSON.stringify(readFixtureFile("index.json")), { status: 200 });
  };

  try {
    // Run two listBooks calls simultaneously
    const [books1, books2] = await Promise.all([repo.listBooks(), repo.listBooks()]);
    assert.equal(books1.length, 1);
    assert.equal(books2.length, 1);
    assert.equal(fetchCount, 1); // Deduped! Only 1 fetch made.

    // Force failure
    global.fetch = async () => {
      fetchCount++;
      return new Response("Server error", { status: 500 });
    };

    const repo2 = new JsonNovelRepository();
    await assert.rejects(() => repo2.listBooks(), NetworkError);

    // After failure, we can retry and succeed when fetch works again
    global.fetch = async () => {
      fetchCount++;
      return new Response(JSON.stringify(readFixtureFile("index.json")), { status: 200 });
    };

    const booksRetry = await repo2.listBooks();
    assert.equal(booksRetry.length, 1);
  } finally {
    global.fetch = originalFetch;
  }
});

test("JsonNovelRepository - Catalog gaps and chunk boundaries", async () => {
  const repo = new JsonNovelRepository();

  const originalFetch = global.fetch;
  global.fetch = async (input: RequestInfo | URL) => {
    const urlStr = input.toString();

    if (urlStr.endsWith("/manifest.json")) {
      return new Response(JSON.stringify({
        schemaVersion: "1.0.0",
        book: {
          id: "gap-book",
          slug: "gap-book-slug",
          title: "Gap Book",
          author: "Author",
          description: "Desc",
          cover: "cover",
          status: "ongoing",
          totalChapters: 10,
          tags: ["Test"],
          updatedAt: "2026-08-21T18:00:00Z",
          hasAudio: false,
          color: "blue"
        },
        catalogChunkSize: 5, // chunk boundary is at chapter 5!
        contentChunkSize: 5
      }));
    }

    if (urlStr.endsWith("/catalog/1.json")) {
      // Chunk 1 has gaps: 1, 2, 3, 5 (chapter 4 is missing!)
      return new Response(JSON.stringify({
        schemaVersion: "1.0.0",
        chunkNumber: 1,
        chapters: [
          { id: "c-1", bookId: "gap-book", number: 1, slug: "c-1", title: "C1" },
          { id: "c-2", bookId: "gap-book", number: 2, slug: "c-2", title: "C2" },
          { id: "c-3", bookId: "gap-book", number: 3, slug: "c-3", title: "C3" },
          { id: "c-5", bookId: "gap-book", number: 5, slug: "c-5", title: "C5" }
        ]
      }));
    }

    if (urlStr.endsWith("/catalog/2.json")) {
      // Chunk 2 starts with chapter 6, 8, 10
      return new Response(JSON.stringify({
        schemaVersion: "1.0.0",
        chunkNumber: 2,
        chapters: [
          { id: "c-6", bookId: "gap-book", number: 6, slug: "c-6", title: "C6" },
          { id: "c-8", bookId: "gap-book", number: 8, slug: "c-8", title: "C8" },
          { id: "c-10", bookId: "gap-book", number: 10, slug: "c-10", title: "C10" }
        ]
      }));
    }

    return new Response("Not Found", { status: 404 });
  };

  try {
    // Gap inside same chunk (chapter 3 -> next should be 5, not 4!)
    const adj3 = await repo.getAdjacentChapters("gap-book", 3);
    assert.equal(adj3.prev?.number, 2);
    assert.equal(adj3.next?.number, 5);

    // Gap across chunk boundaries (chapter 5 -> next should be 6!)
    const adj5 = await repo.getAdjacentChapters("gap-book", 5);
    assert.equal(adj5.prev?.number, 3);
    assert.equal(adj5.next?.number, 6);

    // Chapter 6 -> prev should be 5!
    const adj6 = await repo.getAdjacentChapters("gap-book", 6);
    assert.equal(adj6.prev?.number, 5);
    assert.equal(adj6.next?.number, 8);

    // Boundaries: first chapter (prev is undefined)
    const adj1 = await repo.getAdjacentChapters("gap-book", 1);
    assert.equal(adj1.prev, undefined);
    assert.equal(adj1.next?.number, 2);

    // Boundaries: last chapter (next is undefined)
    const adj10 = await repo.getAdjacentChapters("gap-book", 10);
    assert.equal(adj10.prev?.number, 8);
    assert.equal(adj10.next, undefined);
  } finally {
    global.fetch = originalFetch;
  }
});

test("JsonNovelRepository - hosted sparse ranges keep source chapter numbers", async () => {
  const repo = new JsonNovelRepository();
  const originalFetch = global.fetch;
  const laterChapters = Array.from({ length: 40 }, (_, index) => {
    const number = 501 + index;
    return { id: `c-${number}`, bookId: "sparse-book", number, slug: `chuong-${number}`, title: `Chương ${number}` };
  });

  global.fetch = async (input: RequestInfo | URL) => {
    const url = input.toString();
    if (url.endsWith("/manifest.json")) return new Response(JSON.stringify({
      schemaVersion: "1.0.0",
      book: {
        id: "sparse-book", slug: "sparse-book", title: "Sparse Book", author: "Author",
        description: "", cover: "cover", status: "ongoing", totalChapters: 540, chapterCount: 41,
        tags: [], updatedAt: "2026-10-29T00:00:00.000Z", hasAudio: false, color: "blue"
      },
      catalogChunkSize: 500,
      contentChunkSize: 50
    }));
    if (url.endsWith("/catalog/1.json")) return new Response(JSON.stringify({
      schemaVersion: "1.0.0", chunkNumber: 1,
      chapters: [{ id: "c-1", bookId: "sparse-book", number: 1, slug: "chuong-1", title: "Chương 1" }]
    }));
    if (url.endsWith("/catalog/2.json")) return new Response(JSON.stringify({
      schemaVersion: "1.0.0", chunkNumber: 2, chapters: laterChapters
    }));
    if (url.endsWith("/chapters/11.json")) return new Response(JSON.stringify({
      schemaVersion: "1.0.0", chunkNumber: 11,
      chapters: { "501": ["Đoạn một.\n\nĐoạn hai."] }
    }));
    return new Response("Not Found", { status: 404 });
  };

  try {
    const chapter = await repo.getChapter("sparse-book", 501);
    assert.equal(chapter?.number, 501);
    assert.deepEqual(chapter?.content, ["Đoạn một.", "Đoạn hai."]);

    const page = await repo.listChapters("sparse-book", { offset: 0, limit: 100 });
    assert.equal(page.total, 41);
    assert.equal(page.items.length, 41);
    assert.deepEqual([page.items[0].number, page.items[1].number, page.items.at(-1)?.number], [1, 501, 540]);

    const adjacent = await repo.getAdjacentChapters("sparse-book", 1);
    assert.equal(adjacent.next?.number, 501);
  } finally {
    global.fetch = originalFetch;
  }
});

test("JsonNovelRepository retains recent chapter chunks and refetches evicted chunks", async () => {
  const repo = new JsonNovelRepository();
  const originalFetch = global.fetch;
  const manifest = validateBookManifest(readFixtureFile("truyen-a01-export/manifest.json"));
  const contentRequests = new Map<number, number>();
  global.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/manifest.json")) return Response.json({
      ...manifest, book: { ...manifest.book, totalChapters: 5 }, contentChunkSize: 1
    });
    if (url.endsWith("/catalog/1.json")) return Response.json({
      schemaVersion: "1.0.0", chunkNumber: 1,
      chapters: Array.from({ length: 5 }, (_, index) => {
        const number = index + 1;
        return { id: `ch-${number}`, bookId: manifest.book.id, number, slug: `chuong-${number}`, title: `Chương ${number}` };
      })
    });
    const match = /\/chapters\/(\d+)\.json$/.exec(url);
    assert.ok(match);
    const number = Number(match[1]);
    contentRequests.set(number, (contentRequests.get(number) ?? 0) + 1);
    return Response.json({
      schemaVersion: "1.0.0", chunkNumber: number,
      chapters: { [number]: ["Đoạn một.\n\nĐoạn hai."] }
    });
  };

  try {
    const read = (number: number) => repo.getChapter(manifest.book.slug, number);
    await Promise.all([read(1), read(1)]);
    for (const number of [2, 3, 4, 1, 5]) await read(number);
    assert.equal(contentRequests.get(1), 1);
    assert.deepEqual((await read(2))?.content, ["Đoạn một.", "Đoạn hai."]);
    assert.equal(contentRequests.get(2), 2);
    repo.invalidateBook(manifest.book.slug);
    await read(2);
    assert.equal(contentRequests.get(2), 3);
  } finally {
    global.fetch = originalFetch;
  }
});

test("LocalStorage Validators - reading progress validation", () => {
  const originalGet = global.localStorage?.getItem;
  const originalSet = global.localStorage?.setItem;

  let store: Record<string, string> = {};
  const mockLocalStorage = {
    getItem: (key: string) => store[key] || null,
    setItem: (key: string, val: string) => { store[key] = val; },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { store = {}; },
    key: (index: number) => Object.keys(store)[index] || null,
    get length() { return Object.keys(store).length; }
  };

  // Mock global localStorage
  Object.defineProperty(global, "localStorage", {
    value: mockLocalStorage,
    writable: true,
    configurable: true
  });

  try {
    // 1. Valid data
    progressStorage.saveReading({
      bookId: "rain",
      chapterNumber: 5,
      progressPercent: 42.5,
      updatedAt: "2026-08-21T18:00:00Z"
    });
    const reading = progressStorage.getReading("rain");
    assert.ok(reading);
    assert.equal(reading.chapterNumber, 5);
    assert.equal(reading.progressPercent, 42.5);

    // 2. Invalid data - NaN chapter
    store = {};
    store["novel-reader:reading-progress:v1"] = JSON.stringify({
      "rain": {
        bookId: "rain",
        chapterNumber: NaN,
        progressPercent: 42.5,
        updatedAt: "2026-08-21T18:00:00Z"
      }
    });
    const readingInvalid = progressStorage.getReading("rain");
    assert.equal(readingInvalid, undefined); // should be filtered out!

    // 3. Invalid progress percent > 100
    store = {};
    store["novel-reader:reading-progress:v1"] = JSON.stringify({
      "rain": {
        bookId: "rain",
        chapterNumber: 5,
        progressPercent: 150,
        updatedAt: "2026-08-21T18:00:00Z"
      }
    });
    const readingPercentInvalid = progressStorage.getReading("rain");
    assert.equal(readingPercentInvalid, undefined);

    // 4. Mismatching map key
    store = {};
    store["novel-reader:reading-progress:v1"] = JSON.stringify({
      "wrong-key": {
        bookId: "rain",
        chapterNumber: 5,
        progressPercent: 40,
        updatedAt: "2026-08-21T18:00:00Z"
      }
    });
    const readingMismatch = progressStorage.getReading("rain");
    assert.equal(readingMismatch, undefined);
  } finally {
    if (originalGet) {
      Object.defineProperty(global, "localStorage", {
        value: { getItem: originalGet, setItem: originalSet },
        writable: true,
        configurable: true
      });
    }
  }
});

test("JsonNovelRepository - getFirstAudioChapterNumber", async () => {
  const repo = new JsonNovelRepository();

  const originalFetch = global.fetch;
  global.fetch = async (input: RequestInfo | URL) => {
    const urlStr = input.toString();

    if (urlStr.endsWith("/manifest.json")) {
      return new Response(JSON.stringify({
        schemaVersion: "1.0.0",
        book: {
          id: "audio-book",
          slug: "audio-book-slug",
          title: "Audio Book",
          author: "Author",
          description: "Desc",
          cover: "cover",
          status: "ongoing",
          totalChapters: 3,
          tags: ["Test"],
          updatedAt: "2026-08-21T18:00:00Z",
          hasAudio: true,
          color: "blue"
        },
        catalogChunkSize: 500,
        contentChunkSize: 50
      }));
    }

    if (urlStr.endsWith("/catalog/1.json")) {
      // Chapter 1 and 2 don't have audio, Chapter 3 does!
      return new Response(JSON.stringify({
        schemaVersion: "1.0.0",
        chunkNumber: 1,
        chapters: [
          { id: "c-1", bookId: "audio-book", number: 1, slug: "c-1", title: "C1" },
          { id: "c-2", bookId: "audio-book", number: 2, slug: "c-2", title: "C2" },
          { id: "c-3", bookId: "audio-book", number: 3, slug: "c-3", title: "C3", audio: { src: "a3.mp3", duration: 120 } }
        ]
      }));
    }

    return new Response("Not Found", { status: 404 });
  };

  try {
    const firstAudio = await repo.getFirstAudioChapterNumber("audio-book");
    assert.equal(firstAudio, 3);
  } finally {
    global.fetch = originalFetch;
  }
});
