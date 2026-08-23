/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { validateBook, validateAudioMetadata } from "../src/utils/validators.js";

export interface RawBookMeta {
  id?: string;
  slug: string;
  title: string;
  author: string;
  description: string;
  cover: string;
  status: "ongoing" | "completed";
  tags: string[];
  color: string;
  catalogChunkSize?: number;
  contentChunkSize?: number;
  hasAudio?: boolean;
}

export interface NormalizedChapter {
  number: number;
  title: string;
  content: string[];
  audio?: { src?: string; duration: number };
  id?: string;
  slug?: string;
}

export interface NormalizedPackage {
  bookId: string;
  slug: string;
  meta: any; // Book object
  catalogChunkSize: number;
  contentChunkSize: number;
  chapters: Map<number, NormalizedChapter>;
  coverBuffer?: Buffer;
  coverMimeType?: string;
}

// Safe path validation helper
export function validateSafePath(baseDir: string, relativePath: string): string {
  const resolvedBase = fs.realpathSync(baseDir);
  const targetPath = path.resolve(resolvedBase, relativePath);
  
  let resolvedTarget: string;
  try {
    resolvedTarget = fs.realpathSync(targetPath);
  } catch (err: any) {
    throw new Error(`File does not exist or invalid path: ${relativePath}`);
  }

  const relative = path.relative(resolvedBase, resolvedTarget);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Security Exception: Path traversal attempt blocked for ${relativePath}`);
  }
  return resolvedTarget;
}

export async function buildNovelPackage(
  inputDir: string,
  existingManifest: any | null,
  isDryRun = false
): Promise<NormalizedPackage> {
  const metaPath = path.join(inputDir, "book.json");
  if (!fs.existsSync(metaPath)) {
    throw new Error(`Metadata file missing: ${metaPath}`);
  }

  let rawMeta: RawBookMeta;
  try {
    rawMeta = JSON.parse(fs.readFileSync(metaPath, "utf-8"));
  } catch (err: any) {
    throw new Error(`Failed to parse book.json: ${err.message}`);
  }

  // Validate slug format
  if (!rawMeta.slug || !/^[a-z0-9-]+$/.test(rawMeta.slug)) {
    throw new Error("Slug must contain only lowercase alphanumeric characters and dashes");
  }

  let bookId = rawMeta.id;
  if (existingManifest && bookId && bookId !== existingManifest.book.id) {
    throw new Error(
      `Book ID mismatch for '${rawMeta.slug}': input has '${bookId}' but published manifest has '${existingManifest.book.id}'`
    );
  }
  if (!bookId) {
    if (existingManifest) {
      throw new Error(`Missing book ID in raw input, but book already exists under slug ${rawMeta.slug}`);
    }
    // Generate new UUID
    bookId = crypto.randomUUID();
    if (!isDryRun) {
      rawMeta.id = bookId;
      try {
        fs.writeFileSync(metaPath, JSON.stringify(rawMeta, null, 2), "utf-8");
      } catch (err: any) {
        throw new Error(`Failed to write generated ID back to book.json: ${err.message}`);
      }
    }
  }

  // Handle Cover File
  let coverBuffer: Buffer | undefined;
  let coverMimeType: string | undefined;
  if (rawMeta.cover) {
    const safeCoverPath = validateSafePath(inputDir, rawMeta.cover);
    const stats = fs.statSync(safeCoverPath);
    if (stats.size > 5 * 1024 * 1024) {
      throw new Error("Cover file exceeds maximum size of 5MB");
    }

    const ext = path.extname(safeCoverPath).toLowerCase();
    const mimeTypes: Record<string, string> = {
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".png": "image/png",
      ".webp": "image/webp"
    };
    if (!mimeTypes[ext]) {
      throw new Error(`Unsupported cover image extension: ${ext}. Supported: .jpg, .jpeg, .png, .webp`);
    }

    coverBuffer = fs.readFileSync(safeCoverPath);
    coverMimeType = mimeTypes[ext];
  }

  // Chunks sizes configuration
  const catalogChunkSize = rawMeta.catalogChunkSize || existingManifest?.catalogChunkSize || 100;
  const contentChunkSize = rawMeta.contentChunkSize || existingManifest?.contentChunkSize || 10;

  // Chapter collection map
  const chaptersMap = new Map<number, NormalizedChapter>();

  // Parse raw chapters from folders
  const chaptersDir = path.join(inputDir, "chapters");
  if (fs.existsSync(chaptersDir)) {
    const files = fs.readdirSync(chaptersDir);
    for (const file of files) {
      const ext = path.extname(file).toLowerCase();
      const numStr = path.basename(file, ext);
      const chNum = parseInt(numStr, 10);
      if (Number.isNaN(chNum) || chNum <= 0) continue;

      const safeChapterPath = validateSafePath(chaptersDir, file);
      let chTitle = `Chương ${chNum}`;
      let chContent: string[] = [];
      let chAudio: any = undefined;

      if (ext === ".json") {
        let json: any;
        try {
          json = JSON.parse(fs.readFileSync(safeChapterPath, "utf-8"));
        } catch (err: any) {
          throw new Error(`Malformed JSON in chapter ${file}: ${err.message}`);
        }
        if (typeof json.title !== "string" || !json.title.trim()) {
          throw new Error(`Chapter ${file} title must be a non-empty string`);
        }
        if (!Array.isArray(json.content) || json.content.length === 0) {
          throw new Error(`Chapter ${file} content must be a non-empty array of strings`);
        }
        chTitle = json.title.trim();
        chContent = json.content.map((p: any) => {
          if (typeof p !== "string" || !p.trim()) {
            throw new Error(`Malformed paragraph in chapter ${file}`);
          }
          return p.trim();
        });
        if (json.audio) {
          chAudio = validateAudioMetadata(json.audio);
        }
      } else if (ext === ".txt") {
        const text = fs.readFileSync(safeChapterPath, "utf-8");
        const lines = text.split(/\r?\n/).map(l => l.trim());
        if (lines.length === 0 || !lines[0]) {
          throw new Error(`Txt chapter ${file} must have a title on the first line`);
        }
        chTitle = lines[0];
        const rawParagraphs = lines.slice(1).join("\n").split(/\n{2,}/);
        chContent = rawParagraphs
          .map(p => p.replace(/\s+/g, " ").trim())
          .filter(Boolean);
        if (chContent.length === 0) {
          throw new Error(`Txt chapter ${file} must have at least one paragraph`);
        }
      } else {
        continue;
      }

      chaptersMap.set(chNum, {
        number: chNum,
        title: chTitle,
        content: chContent,
        ...(chAudio ? { audio: chAudio } : {})
      });
    }
  }

  // Merge with existing book content if any
  let hasAudio = false;
  if (rawMeta.hasAudio !== undefined) {
    hasAudio = rawMeta.hasAudio;
  } else if (existingManifest?.book?.hasAudio !== undefined) {
    hasAudio = existingManifest.book.hasAudio;
  } else {
    hasAudio = Array.from(chaptersMap.values()).some(ch => !!ch.audio);
  }

  // Validate the Book parameters via standard validator
  const bookObject = validateBook({
    id: bookId,
    slug: rawMeta.slug,
    title: rawMeta.title,
    author: rawMeta.author,
    description: rawMeta.description,
    cover: rawMeta.cover ? `novels/${rawMeta.slug}/cover${path.extname(rawMeta.cover).toLowerCase()}` : (existingManifest?.book?.cover || ""),
    status: rawMeta.status,
    totalChapters: 0, // Will be computed post-merging
    tags: rawMeta.tags,
    color: rawMeta.color,
    hasAudio: hasAudio,
    updatedAt: new Date().toISOString()
  });

  return {
    bookId,
    slug: rawMeta.slug,
    meta: bookObject,
    catalogChunkSize,
    contentChunkSize,
    chapters: chaptersMap,
    ...(coverBuffer ? { coverBuffer, coverMimeType } : {})
  };
}
