import type { NovelRepository, Book, ChapterMetadata, ChapterPage, Chapter, ListChaptersOptions } from "../types/models";
import {
  validateLibraryManifest,
  validateBookManifest,
  validateCatalogChunk,
  validateChapterContentChunk,
  type BookManifest
} from "../utils/validators";
import { NotFoundError, NetworkError, DataIntegrityError } from "./errors";
import { normalizeChapterContent } from "../utils/chapterContent";

const MAX_CACHED_CONTENT_CHUNKS = 4;

function joinUrl(base: string, path: string): string {
  const cleanBase = base.endsWith("/") ? base.slice(0, -1) : base;
  const cleanPath = path.startsWith("/") ? path.slice(1) : path;
  return `${cleanBase}/${cleanPath}`;
}

function withRevision(url: string, revision?: number): string {
  return revision === undefined ? url : `${url}?revision=${revision}`;
}

export class JsonNovelRepository implements NovelRepository {
  private libraryPromise: Promise<Book[]> | null = null;
  private bookManifestPromises = new Map<string, Promise<BookManifest>>(); // key: slug
  private catalogPromises = new Map<string, Promise<ChapterMetadata[]>>(); // key: "slug:chunkNum"
  private contentPromises = new Map<string, Promise<Record<string, string[]>>>(); // key: "slug:chunkNum"
  private cachedContent = new Map<string, Record<string, string[]>>();
  private configPromise: Promise<string> | null = null;

  private idToSlugMap = new Map<string, string>();

  private getBaseUrlPromise(): Promise<string> {
    if (this.configPromise) return this.configPromise;
    const defaultUrl = (typeof import.meta.env !== "undefined" && import.meta.env.VITE_NOVEL_DATA_BASE_URL) || "/novels";
    if (typeof window === "undefined" || typeof fetch !== "function") {
      this.configPromise = Promise.resolve(defaultUrl);
      return this.configPromise;
    }
    this.configPromise = fetch("/config.json")
      .then(res => {
        if (!res.ok) throw new Error("config.json not found");
        return res.json();
      })
      .then((data: unknown) => {
        const obj = data as Record<string, unknown>;
        if (obj && typeof obj.novelDataBaseUrl === "string") {
          return obj.novelDataBaseUrl;
        }
        return defaultUrl;
      })
      .catch(() => {
        return defaultUrl;
      });
    return this.configPromise;
  }

  private async fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
    try {
      const res = await fetch(url, init);
      if (!res.ok) {
        if (res.status === 404) {
          throw new NotFoundError(`Resource not found: ${url}`);
        }
        throw new NetworkError(`HTTP Error ${res.status}: ${res.statusText}`, res.status);
      }
      return await res.json() as T;
    } catch (err: unknown) {
      if (err instanceof NotFoundError || err instanceof NetworkError) {
        throw err;
      }
      throw new NetworkError(err instanceof Error ? err.message : String(err));
    }
  }

  private getSlug(bookIdOrSlug: string): string {
    if (this.idToSlugMap.has(bookIdOrSlug)) {
      return this.idToSlugMap.get(bookIdOrSlug)!;
    }
    return bookIdOrSlug;
  }

  async listBooks(): Promise<Book[]> {
    if (this.libraryPromise) return this.libraryPromise;

    this.libraryPromise = this.getBaseUrlPromise()
      .then(baseUrl => this.fetchJson<unknown>(joinUrl(baseUrl, "index.json"), { cache: "no-store" }))
      .then(data => {
        const manifest = validateLibraryManifest(data);
        for (const b of manifest.books) {
          this.idToSlugMap.set(b.id, b.slug);
        }
        return manifest.books;
      })
      .catch(err => {
        this.libraryPromise = null; // Allow retry on failure
        throw err;
      });

    return this.libraryPromise;
  }

  async getBook(slug: string): Promise<Book | undefined> {
    try {
      const manifest = await this.getBookManifest(slug);
      return manifest.book;
    } catch (err) {
      if (err instanceof NotFoundError) {
        return undefined;
      }
      throw err;
    }
  }

  private async getBookManifest(bookIdOrSlug: string, bypassCache = false): Promise<BookManifest> {
    const slug = this.getSlug(bookIdOrSlug);
    let promise = this.bookManifestPromises.get(slug);
    if (!promise || bypassCache) {
      promise = this.getBaseUrlPromise()
        .then(baseUrl => {
          let url = joinUrl(baseUrl, `${slug}/manifest.json`);
          if (bypassCache) {
            url += `?t=${Date.now()}`;
          }
          return this.fetchJson<unknown>(url, { cache: "no-store" });
        })
        .then(data => {
          const manifest = validateBookManifest(data);
          this.idToSlugMap.set(manifest.book.id, manifest.book.slug);
          return manifest;
        })
        .catch(err => {
          this.bookManifestPromises.delete(slug); // Allow retry on failure
          throw err;
        });
      this.bookManifestPromises.set(slug, promise);
    }
    return promise;
  }

  private async getCatalogChunk(
    bookIdOrSlug: string,
    chunkNumber: number,
    bookId: string,
    catalogChunkSize: number,
    totalChapters: number
  ): Promise<ChapterMetadata[]> {
    const slug = this.getSlug(bookIdOrSlug);
    const cacheKey = `${slug}:${chunkNumber}`;
    let promise = this.catalogPromises.get(cacheKey);
    if (!promise) {
      promise = Promise.all([this.getBaseUrlPromise(), this.getBookManifest(slug)])
        .then(([baseUrl, manifest]) => {
          const hash = manifest.catalogChunks?.[String(chunkNumber)];
          const filename = hash ? `${chunkNumber}.${hash}.json` : `${chunkNumber}.json`;
          return this.fetchJson<unknown>(withRevision(joinUrl(baseUrl, `${slug}/catalog/${filename}`), manifest.revision));
        })
        .then(data => {
          const chunk = validateCatalogChunk(data, chunkNumber, bookId, catalogChunkSize, totalChapters);
          return chunk.chapters;
        })
        .catch(err => {
          this.catalogPromises.delete(cacheKey); // Allow retry on failure
          throw err;
        });
      this.catalogPromises.set(cacheKey, promise);
    }
    return promise;
  }

  private async getContentChunk(
    bookIdOrSlug: string,
    chunkNumber: number,
    contentChunkSize: number,
    totalChapters: number
  ): Promise<Record<string, string[]>> {
    const slug = this.getSlug(bookIdOrSlug);
    const cacheKey = `${slug}:${chunkNumber}`;
    const cached = this.cachedContent.get(cacheKey);
    if (cached) {
      this.cachedContent.delete(cacheKey);
      this.cachedContent.set(cacheKey, cached);
      return cached;
    }
    let promise = this.contentPromises.get(cacheKey);
    if (!promise) {
      promise = Promise.all([this.getBaseUrlPromise(), this.getBookManifest(slug)])
        .then(([baseUrl, manifest]) => {
          const hash = manifest.contentChunks?.[String(chunkNumber)];
          const filename = hash ? `${chunkNumber}.${hash}.json` : `${chunkNumber}.json`;
          return this.fetchJson<unknown>(withRevision(joinUrl(baseUrl, `${slug}/chapters/${filename}`), manifest.revision));
        })
        .then(data => {
          const chunk = validateChapterContentChunk(data, chunkNumber, contentChunkSize, totalChapters);
          const content = Object.fromEntries(Object.entries(chunk.chapters).map(([number, content]) => [
            number, normalizeChapterContent(content)
          ]));
          if (this.contentPromises.get(cacheKey) === promise) {
            this.cachedContent.set(cacheKey, content);
            if (this.cachedContent.size > MAX_CACHED_CONTENT_CHUNKS) {
              const oldestKey = this.cachedContent.keys().next().value;
              if (oldestKey !== undefined) this.cachedContent.delete(oldestKey);
            }
          }
          return content;
        })
        .finally(() => {
          if (this.contentPromises.get(cacheKey) === promise) this.contentPromises.delete(cacheKey);
        });
      this.contentPromises.set(cacheKey, promise);
    }
    return promise;
  }

  async listChapters(bookId: string, options: ListChaptersOptions): Promise<ChapterPage> {
    const manifest = await this.getBookManifest(bookId);
    const slug = manifest.book.slug;
    const catalogChunkSize = manifest.catalogChunkSize;
    const totalChapters = manifest.book.totalChapters;
    const chapterCount = manifest.book.chapterCount ?? totalChapters;
    const isSparse = chapterCount < totalChapters;

    const query = options.query?.toLowerCase() || "";
    let allMetadata: ChapterMetadata[] = [];

    if (query || isSparse) {
      // Search and sparse books need the actual ordered catalog before row-based pagination.
      const chunksCount = Math.ceil(totalChapters / catalogChunkSize);
      const promises = [];
      for (let c = 1; c <= chunksCount; c++) {
        promises.push(this.getCatalogChunk(slug, c, manifest.book.id, catalogChunkSize, totalChapters));
      }
      const allChunks = await Promise.all(promises);
      allMetadata = allChunks.flat();
    } else {
      // Only fetch chunks covering the pagination range
      const offset = Math.max(0, options.offset);
      const limit = Math.max(1, options.limit);
      const startNum = offset + 1;
      const endNum = Math.min(totalChapters, offset + limit);

      if (startNum <= endNum) {
        const startChunk = Math.ceil(startNum / catalogChunkSize);
        const endChunk = Math.ceil(endNum / catalogChunkSize);
        const promises = [];
        for (let c = startChunk; c <= endChunk; c++) {
          promises.push(this.getCatalogChunk(slug, c, manifest.book.id, catalogChunkSize, totalChapters));
        }
        const chunks = await Promise.all(promises);
        allMetadata = chunks.flat();
      }
    }

    const filtered = query
      ? allMetadata.filter(c => `${c.number} ${c.title}`.toLowerCase().includes(query))
      : allMetadata;

    let sliceStart = 0;
    if (!query && !isSparse) {
      const startChunk = Math.ceil((options.offset + 1) / catalogChunkSize);
      const chunkOffset = (startChunk - 1) * catalogChunkSize;
      sliceStart = options.offset - chunkOffset;
    } else {
      sliceStart = options.offset;
    }

    const offset = Math.max(0, options.offset);
    const limit = Math.max(1, options.limit);
    const sliced = filtered.slice(sliceStart, sliceStart + limit);
    const actualTotal = query ? filtered.length : chapterCount;
    const hasNext = offset + limit < actualTotal;

    return {
      items: sliced,
      total: actualTotal,
      offset,
      limit,
      hasNext
    };
  }

  async getChapter(bookId: string, chapterNumber: number): Promise<Chapter | undefined> {
    const manifest = await this.getBookManifest(bookId);
    const slug = manifest.book.slug;
    const contentChunkSize = manifest.contentChunkSize;
    const catalogChunkSize = manifest.catalogChunkSize;
    const totalChapters = manifest.book.totalChapters;

    if (chapterNumber < 1 || chapterNumber > totalChapters || Number.isNaN(chapterNumber)) {
      return undefined;
    }

    const contentChunkNum = Math.ceil(chapterNumber / contentChunkSize);
    const contentChunk = await this.getContentChunk(slug, contentChunkNum, contentChunkSize, totalChapters);
    const content = contentChunk[String(chapterNumber)];
    if (!content) return undefined;

    const catalogChunkNum = Math.ceil(chapterNumber / catalogChunkSize);
    const catalogChapters = await this.getCatalogChunk(slug, catalogChunkNum, manifest.book.id, catalogChunkSize, totalChapters);
    const metadata = catalogChapters.find(c => c.number === chapterNumber);
    if (!metadata) {
      throw new DataIntegrityError(`Content exists for chapter ${chapterNumber} but metadata is missing in catalog chunk ${catalogChunkNum}`);
    }

    return {
      ...metadata,
      content
    };
  }

  async getAdjacentChapters(bookId: string, chapterNumber: number): Promise<{ prev?: ChapterMetadata; next?: ChapterMetadata }> {
    const manifest = await this.getBookManifest(bookId);
    const slug = manifest.book.slug;
    const catalogChunkSize = manifest.catalogChunkSize;
    const totalChapters = manifest.book.totalChapters;

    if (chapterNumber < 1 || chapterNumber > totalChapters || Number.isNaN(chapterNumber)) {
      throw new DataIntegrityError(`Invalid chapter number: ${chapterNumber}`);
    }

    const chunkNumber = Math.ceil(chapterNumber / catalogChunkSize);
    const catalogChapters = await this.getCatalogChunk(slug, chunkNumber, manifest.book.id, catalogChunkSize, totalChapters);
    const idx = catalogChapters.findIndex(c => c.number === chapterNumber);

    if (idx === -1) {
      throw new DataIntegrityError(`Chapter ${chapterNumber} not found in catalog chunk ${chunkNumber}`);
    }

    let prev: ChapterMetadata | undefined;
    let next: ChapterMetadata | undefined;

    if (idx > 0) {
      prev = catalogChapters[idx - 1];
    } else {
      for (let candidate = chunkNumber - 1; candidate >= 1 && !prev; candidate--) {
        const prevCatalog = await this.getCatalogChunk(slug, candidate, manifest.book.id, catalogChunkSize, totalChapters);
        prev = prevCatalog[prevCatalog.length - 1];
      }
    }

    if (idx < catalogChapters.length - 1) {
      next = catalogChapters[idx + 1];
    } else {
      const lastChunkNum = Math.ceil(totalChapters / catalogChunkSize);
      for (let candidate = chunkNumber + 1; candidate <= lastChunkNum && !next; candidate++) {
        const nextCatalog = await this.getCatalogChunk(slug, candidate, manifest.book.id, catalogChunkSize, totalChapters);
        next = nextCatalog[0];
      }
    }

    return { prev, next };
  }

  async getFirstAudioChapterNumber(bookId: string): Promise<number | undefined> {
    const manifest = await this.getBookManifest(bookId);
    const slug = manifest.book.slug;
    const catalogChunkSize = manifest.catalogChunkSize;
    const totalChapters = manifest.book.totalChapters;
    const chunksCount = Math.ceil(totalChapters / catalogChunkSize);

    for (let c = 1; c <= chunksCount; c++) {
      const catalog = await this.getCatalogChunk(slug, c, manifest.book.id, catalogChunkSize, totalChapters);
      const found = catalog.find(ch => ch.audio !== undefined);
      if (found) {
        return found.number;
      }
    }
    return undefined;
  }

  invalidateBook(slug: string): void {
    const cleanSlug = this.getSlug(slug);
    this.bookManifestPromises.delete(cleanSlug);
    for (const key of Array.from(this.catalogPromises.keys())) {
      if (key.startsWith(`${cleanSlug}:`)) {
        this.catalogPromises.delete(key);
      }
    }
    for (const key of Array.from(this.contentPromises.keys())) {
      if (key.startsWith(`${cleanSlug}:`)) {
        this.contentPromises.delete(key);
      }
    }
    for (const key of this.cachedContent.keys()) {
      if (key.startsWith(`${cleanSlug}:`)) this.cachedContent.delete(key);
    }
    this.libraryPromise = null;
  }

  async refreshBook(slug: string): Promise<Book | undefined> {
    this.invalidateBook(slug);
    await this.getBookManifest(slug, true);
    return this.getBook(slug);
  }

  clearCatalogCache(slug: string): void {
    const cleanSlug = this.getSlug(slug);
    for (const key of Array.from(this.catalogPromises.keys())) {
      if (key.startsWith(`${cleanSlug}:`)) {
        this.catalogPromises.delete(key);
      }
    }
  }
}

export const novelRepository: NovelRepository = new JsonNovelRepository();
