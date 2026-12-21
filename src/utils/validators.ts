import type { Book, ChapterMetadata, AudioMetadata } from "../types/models";
import { SchemaValidationError, DataIntegrityError } from "../data/errors";

function isObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

export const SUPPORTED_NOVEL_SCHEMA_VERSIONS = ["1.0.0"];

export function validateAudioMetadata(data: unknown): AudioMetadata | undefined {
  if (data === undefined || data === null) return undefined;
  if (!isObject(data)) {
    throw new SchemaValidationError("Audio metadata must be an object");
  }

  if (data.src !== undefined) {
    if (typeof data.src !== "string" || !data.src.trim()) {
      throw new SchemaValidationError("Audio src must be a non-empty string");
    }
  }

  if (data.duration === undefined || data.duration === null) {
    throw new SchemaValidationError("Audio duration is required");
  }

  const dur = Number(data.duration);
  if (typeof data.duration !== "number" || !Number.isFinite(dur) || dur < 0) {
    throw new SchemaValidationError("Audio duration must be a finite, non-negative number");
  }

  return {
    src: data.src,
    duration: dur
  };
}

export function validateBook(data: unknown): Book {
  if (!isObject(data)) {
    throw new SchemaValidationError("Book data must be an object");
  }
  if (typeof data.id !== "string" || !data.id.trim()) {
    throw new SchemaValidationError("Book id must be a non-empty string");
  }
  if (typeof data.slug !== "string" || !data.slug.trim() || !/^[a-z0-9-]+$/.test(data.slug)) {
    throw new SchemaValidationError("Book slug must be a non-empty string containing only lowercase letters, numbers, and dashes");
  }
  if (typeof data.title !== "string" || !data.title.trim()) {
    throw new SchemaValidationError("Book title must be a non-empty string");
  }
  if (typeof data.author !== "string" || !data.author.trim()) {
    throw new SchemaValidationError("Book author must be a non-empty string");
  }
  if (typeof data.description !== "string") {
    throw new SchemaValidationError("Book description must be a string");
  }
  if (typeof data.cover !== "string") {
    throw new SchemaValidationError("Book cover must be a string");
  }
  if (data.status !== "ongoing" && data.status !== "completed") {
    throw new SchemaValidationError("Book status must be 'ongoing' or 'completed'");
  }
  if (typeof data.totalChapters !== "number" || !Number.isInteger(data.totalChapters) || data.totalChapters < 0) {
    throw new SchemaValidationError("Book totalChapters must be a non-negative integer");
  }
  if (data.chapterCount !== undefined && (
    typeof data.chapterCount !== "number" ||
    !Number.isInteger(data.chapterCount) ||
    data.chapterCount < 0 ||
    data.chapterCount > data.totalChapters
  )) {
    throw new SchemaValidationError("Book chapterCount must be an integer between 0 and totalChapters");
  }
  if (!Array.isArray(data.tags) || data.tags.some(t => typeof t !== "string" || !t.trim())) {
    throw new SchemaValidationError("Book tags must be an array of non-empty strings");
  }
  if (typeof data.updatedAt !== "string" || isNaN(Date.parse(data.updatedAt))) {
    throw new SchemaValidationError("Book updatedAt must be a valid ISO date string");
  }
  if (typeof data.hasAudio !== "boolean") {
    throw new SchemaValidationError("Book hasAudio must be a boolean");
  }
  if (typeof data.color !== "string" || !data.color.trim()) {
    throw new SchemaValidationError("Book color must be a non-empty string");
  }

  return {
    id: data.id,
    slug: data.slug,
    title: data.title,
    author: data.author,
    description: data.description,
    cover: data.cover,
    status: data.status,
    totalChapters: data.totalChapters,
    ...(data.chapterCount !== undefined ? { chapterCount: data.chapterCount } : {}),
    tags: data.tags as string[],
    updatedAt: data.updatedAt,
    hasAudio: data.hasAudio,
    color: data.color
  };
}

export function validateChapterMetadata(data: unknown): ChapterMetadata {
  if (!isObject(data)) {
    throw new SchemaValidationError("Chapter metadata must be an object");
  }
  if (typeof data.id !== "string" || !data.id.trim()) {
    throw new SchemaValidationError("Chapter id must be a non-empty string");
  }
  if (typeof data.bookId !== "string" || !data.bookId.trim()) {
    throw new SchemaValidationError("Chapter bookId must be a non-empty string");
  }
  if (typeof data.number !== "number" || !Number.isInteger(data.number) || data.number <= 0) {
    throw new SchemaValidationError("Chapter number must be a positive integer");
  }
  if (typeof data.slug !== "string" || !data.slug.trim()) {
    throw new SchemaValidationError("Chapter slug must be a non-empty string");
  }
  if (typeof data.title !== "string" || !data.title.trim()) {
    throw new SchemaValidationError("Chapter title must be a non-empty string");
  }

  const audio = validateAudioMetadata(data.audio);

  return {
    id: data.id,
    bookId: data.bookId,
    number: data.number,
    slug: data.slug,
    title: data.title,
    audio
  };
}

export interface LibraryManifest {
  schemaVersion: string;
  books: Book[];
}

export function validateLibraryManifest(data: unknown): LibraryManifest {
  if (!isObject(data)) {
    throw new SchemaValidationError("Library manifest must be an object");
  }
  if (!SUPPORTED_NOVEL_SCHEMA_VERSIONS.includes(String(data.schemaVersion))) {
    throw new SchemaValidationError(`Library manifest schemaVersion '${data.schemaVersion}' is not supported. Supported: ${SUPPORTED_NOVEL_SCHEMA_VERSIONS.join(", ")}`);
  }
  if (!Array.isArray(data.books)) {
    throw new SchemaValidationError("Library manifest books must be an array");
  }

  const books: Book[] = [];
  for (const item of data.books) {
    books.push(validateBook(item));
  }

  return {
    schemaVersion: data.schemaVersion as string,
    books
  };
}

export interface BookManifest {
  schemaVersion: string;
  book: Book;
  catalogChunkSize: number;
  contentChunkSize: number;
  catalogChunks?: Record<string, string>;
  contentChunks?: Record<string, string>;
  revision?: number;
}

export function validateBookManifest(data: unknown): BookManifest {
  if (!isObject(data)) {
    throw new SchemaValidationError("Book manifest must be an object");
  }
  if (!SUPPORTED_NOVEL_SCHEMA_VERSIONS.includes(String(data.schemaVersion))) {
    throw new SchemaValidationError(`Book manifest schemaVersion '${data.schemaVersion}' is not supported. Supported: ${SUPPORTED_NOVEL_SCHEMA_VERSIONS.join(", ")}`);
  }

  const book = validateBook(data.book);

  const catalogChunkSize = Number(data.catalogChunkSize);
  const contentChunkSize = Number(data.contentChunkSize);

  if (!Number.isInteger(catalogChunkSize) || catalogChunkSize <= 0) {
    throw new SchemaValidationError("Book manifest catalogChunkSize must be a positive integer");
  }
  if (!Number.isInteger(contentChunkSize) || contentChunkSize <= 0) {
    throw new SchemaValidationError("Book manifest contentChunkSize must be a positive integer");
  }

  const catalogChunks: Record<string, string> = {};
  if (data.catalogChunks !== undefined && data.catalogChunks !== null) {
    if (!isObject(data.catalogChunks)) {
      throw new SchemaValidationError("Book manifest catalogChunks must be an object");
    }
    for (const [key, val] of Object.entries(data.catalogChunks)) {
      if (typeof val !== "string") {
        throw new SchemaValidationError(`Book manifest catalogChunks value for key '${key}' must be a string`);
      }
      catalogChunks[key] = val;
    }
  }

  const contentChunks: Record<string, string> = {};
  if (data.contentChunks !== undefined && data.contentChunks !== null) {
    if (!isObject(data.contentChunks)) {
      throw new SchemaValidationError("Book manifest contentChunks must be an object");
    }
    for (const [key, val] of Object.entries(data.contentChunks)) {
      if (typeof val !== "string") {
        throw new SchemaValidationError(`Book manifest contentChunks value for key '${key}' must be a string`);
      }
      contentChunks[key] = val;
    }
  }

  let revision: number | undefined = undefined;
  if (data.revision !== undefined && data.revision !== null) {
    revision = Number(data.revision);
    if (!Number.isInteger(revision) || revision < 0) {
      throw new SchemaValidationError("Book manifest revision must be a non-negative integer");
    }
  }

  return {
    schemaVersion: data.schemaVersion as string,
    book,
    catalogChunkSize,
    contentChunkSize,
    ...(data.catalogChunks !== undefined ? { catalogChunks } : {}),
    ...(data.contentChunks !== undefined ? { contentChunks } : {}),
    ...(revision !== undefined ? { revision } : {})
  };
}

export interface CatalogChunk {
  schemaVersion: string;
  chunkNumber: number;
  chapters: ChapterMetadata[];
}

export function validateCatalogChunk(
  data: unknown,
  expectedChunkNumber?: number,
  bookId?: string,
  catalogChunkSize?: number,
  totalChapters?: number
): CatalogChunk {
  if (!isObject(data)) {
    throw new SchemaValidationError("Catalog chunk must be an object");
  }
  if (!SUPPORTED_NOVEL_SCHEMA_VERSIONS.includes(String(data.schemaVersion))) {
    throw new SchemaValidationError(`Catalog chunk schemaVersion '${data.schemaVersion}' is not supported. Supported: ${SUPPORTED_NOVEL_SCHEMA_VERSIONS.join(", ")}`);
  }

  const chunkNumber = Number(data.chunkNumber);
  if (!Number.isInteger(chunkNumber) || chunkNumber <= 0) {
    throw new SchemaValidationError("Catalog chunk chunkNumber must be a positive integer");
  }

  if (expectedChunkNumber !== undefined && chunkNumber !== expectedChunkNumber) {
    throw new DataIntegrityError(`Catalog chunk chunkNumber ${chunkNumber} does not match requested ${expectedChunkNumber}`);
  }

  if (!Array.isArray(data.chapters)) {
    throw new SchemaValidationError("Catalog chunk chapters must be an array");
  }

  const chapters: ChapterMetadata[] = [];
  const numbersSet = new Set<number>();
  const idsSet = new Set<string>();

  let lastNumber = 0;

  for (const item of data.chapters) {
    const ch = validateChapterMetadata(item);

    // Integrity Checks
    if (bookId !== undefined && ch.bookId !== bookId) {
      throw new DataIntegrityError(`Chapter bookId '${ch.bookId}' does not match book id '${bookId}'`);
    }

    if (totalChapters !== undefined && ch.number > totalChapters) {
      throw new DataIntegrityError(`Chapter number ${ch.number} exceeds totalChapters ${totalChapters}`);
    }

    if (catalogChunkSize !== undefined && expectedChunkNumber !== undefined) {
      const minVal = (expectedChunkNumber - 1) * catalogChunkSize + 1;
      const maxVal = expectedChunkNumber * catalogChunkSize;
      if (ch.number < minVal || ch.number > maxVal) {
        throw new DataIntegrityError(`Chapter number ${ch.number} is outside the range [${minVal}, ${maxVal}] for chunk ${expectedChunkNumber}`);
      }
    }

    if (numbersSet.has(ch.number)) {
      throw new DataIntegrityError(`Duplicate chapter number ${ch.number} detected in catalog`);
    }
    numbersSet.add(ch.number);

    if (idsSet.has(ch.id)) {
      throw new DataIntegrityError(`Duplicate chapter ID '${ch.id}' detected in catalog`);
    }
    idsSet.add(ch.id);

    if (ch.number <= lastNumber) {
      throw new DataIntegrityError(`Catalog chapters are not sorted in ascending order (chapter ${ch.number} follows ${lastNumber})`);
    }
    lastNumber = ch.number;

    chapters.push(ch);
  }

  return {
    schemaVersion: data.schemaVersion as string,
    chunkNumber,
    chapters
  };
}

export interface ChapterContentChunk {
  schemaVersion: string;
  chunkNumber: number;
  chapters: Record<string, string[]>;
}

export function validateChapterContentChunk(
  data: unknown,
  expectedChunkNumber?: number,
  contentChunkSize?: number,
  totalChapters?: number
): ChapterContentChunk {
  if (!isObject(data)) {
    throw new SchemaValidationError("Content chunk must be an object");
  }
  if (!SUPPORTED_NOVEL_SCHEMA_VERSIONS.includes(String(data.schemaVersion))) {
    throw new SchemaValidationError(`Content chunk schemaVersion '${data.schemaVersion}' is not supported. Supported: ${SUPPORTED_NOVEL_SCHEMA_VERSIONS.join(", ")}`);
  }

  const chunkNumber = Number(data.chunkNumber);
  if (!Number.isInteger(chunkNumber) || chunkNumber <= 0) {
    throw new SchemaValidationError("Content chunk chunkNumber must be a positive integer");
  }

  if (expectedChunkNumber !== undefined && chunkNumber !== expectedChunkNumber) {
    throw new DataIntegrityError(`Content chunk chunkNumber ${chunkNumber} does not match requested ${expectedChunkNumber}`);
  }

  if (!isObject(data.chapters)) {
    throw new SchemaValidationError("Content chunk chapters must be an object mapping chapter numbers to paragraph lists");
  }

  const chapters: Record<string, string[]> = {};
  for (const [key, val] of Object.entries(data.chapters)) {
    const num = Number(key);
    if (!Number.isInteger(num) || num <= 0) {
      throw new SchemaValidationError(`Chapter content key '${key}' must be a positive integer`);
    }

    if (totalChapters !== undefined && num > totalChapters) {
      throw new DataIntegrityError(`Content chapter number ${num} exceeds totalChapters ${totalChapters}`);
    }

    if (contentChunkSize !== undefined && expectedChunkNumber !== undefined) {
      const minVal = (expectedChunkNumber - 1) * contentChunkSize + 1;
      const maxVal = expectedChunkNumber * contentChunkSize;
      if (num < minVal || num > maxVal) {
        throw new DataIntegrityError(`Content chapter number ${num} is outside the range [${minVal}, ${maxVal}] for chunk ${expectedChunkNumber}`);
      }
    }

    if (!Array.isArray(val) || val.length === 0) {
      throw new SchemaValidationError(`Content for chapter ${num} must be a non-empty array of strings`);
    }

    const trimmedParagraphs: string[] = [];
    for (const p of val) {
      if (typeof p !== "string" || !p.trim()) {
        throw new SchemaValidationError(`Paragraph content for chapter ${num} must be a non-empty string`);
      }
      trimmedParagraphs.push(p.trim());
    }

    chapters[key] = trimmedParagraphs;
  }

  return {
    schemaVersion: data.schemaVersion as string,
    chunkNumber,
    chapters
  };
}
