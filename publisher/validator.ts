/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  validateBookManifest,
  validateCatalogChunk,
  validateChapterContentChunk,
  validateLibraryManifest
} from "../src/utils/validators.js";

export function validatePackageComponents(
  manifest: any,
  catalogChunks: Map<number, any>,
  contentChunks: Map<number, any>,
  libraryIndex?: any
): void {
  // Validate manifest
  validateBookManifest(manifest);

  const bookId = manifest.book.id;
  const catalogChunkSize = manifest.catalogChunkSize;
  const contentChunkSize = manifest.contentChunkSize;
  const totalChapters = manifest.book.totalChapters;

  // Validate catalogs
  for (const [chunkNum, chunk] of catalogChunks.entries()) {
    validateCatalogChunk(chunk, chunkNum, bookId, catalogChunkSize, totalChapters);
  }

  // Validate contents
  for (const [chunkNum, chunk] of contentChunks.entries()) {
    validateChapterContentChunk(chunk, chunkNum, contentChunkSize, totalChapters);
  }

  // Validate library index if passed
  if (libraryIndex) {
    validateLibraryManifest(libraryIndex);
  }
}
