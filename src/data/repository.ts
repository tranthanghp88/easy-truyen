import type { NovelRepository, Book, ChapterMetadata, ChapterPage, Chapter, ListChaptersOptions } from "../types/models";
import {
  validateLibraryManifest,
  validateBookManifest,
  validateCatalogChunk,
  validateChapterContentChunk,
  type BookManifest
} from "../utils/validators";
import { NotFoundError, NetworkError, DataIntegrityError } from "./errors";

export class JsonNovelRepository implements NovelRepository {
  private libraryPromise: Promise<Book[]> | null = null;
  private bookManifestPromises = new Map<string, Promise<BookManifest>>(); // key: slug
  private catalogPromises = new Map<string, Promise<ChapterMetadata[]>>(); // key: "slug:chunkNum"
  private contentPromises = new Map<string, Promise<Record<string, string[]>>>(); // key: "slug:chunkNum"

  private idToSlugMap = new Map<string, string>();

  private async fetchJson<T>(url: string): Promise<T> {
    try {
      const res = await fetch(url);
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

    this.libraryPromise = this.fetchJson<unknown>("/novels/index.json")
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

  private async getBookManifest(bookIdOrSlug: string): Promise<BookManifest> {
    const slug = this.getSlug(bookIdOrSlug);
    let promise = this.bookManifestPromises.get(slug);
    if (!promise) {
      promise = this.fetchJson<unknown>(`/novels/${slug}/manifest.json`)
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
      promise = this.fetchJson<unknown>(`/novels/${slug}/catalog/${chunkNumber}.json`)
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
    let promise = this.contentPromises.get(cacheKey);
    if (!promise) {
      promise = this.fetchJson<unknown>(`/novels/${slug}/chapters/${chunkNumber}.json`)
        .then(data => {
          const chunk = validateChapterContentChunk(data, chunkNumber, contentChunkSize, totalChapters);
          return chunk.chapters;
        })
        .catch(err => {
          this.contentPromises.delete(cacheKey); // Allow retry on failure
          throw err;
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

    const query = options.query?.toLowerCase() || "";
    let allMetadata: ChapterMetadata[] = [];

    if (query) {
      // Fetch all catalog chunks for client-side search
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
    if (!query) {
      const startChunk = Math.ceil((options.offset + 1) / catalogChunkSize);
      const chunkOffset = (startChunk - 1) * catalogChunkSize;
      sliceStart = options.offset - chunkOffset;
    } else {
      sliceStart = options.offset;
    }

    const offset = Math.max(0, options.offset);
    const limit = Math.max(1, options.limit);
    const sliced = filtered.slice(sliceStart, sliceStart + limit);
    const hasNext = query
      ? offset + limit < filtered.length
      : offset + limit < totalChapters;

    return {
      items: sliced,
      total: query ? filtered.length : totalChapters,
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
    } else if (chunkNumber > 1) {
      const prevCatalog = await this.getCatalogChunk(slug, chunkNumber - 1, manifest.book.id, catalogChunkSize, totalChapters);
      prev = prevCatalog[prevCatalog.length - 1];
    }

    if (idx < catalogChapters.length - 1) {
      next = catalogChapters[idx + 1];
    } else {
      const lastChunkNum = Math.ceil(totalChapters / catalogChunkSize);
      if (chunkNumber < lastChunkNum) {
        const nextCatalog = await this.getCatalogChunk(slug, chunkNumber + 1, manifest.book.id, catalogChunkSize, totalChapters);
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
}

export const novelRepository: NovelRepository = new JsonNovelRepository();
