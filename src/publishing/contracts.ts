export interface PublishBookCommand {
  requestId: string;
  mode: "create" | "update";
  bookId: string;
  expectedRevision?: number;
  book: {
    title: string;
    author: string;
    description: string;
    status: "ongoing" | "completed";
    tags: string[];
  };
  existingBookSlug?: string;
  chapters: Array<{
    number: number;
    title: string;
    content: string[];
  }>;
}

export interface PublishBookResult {
  publishId: string;
  bookId: string;
  slug: string;
  revision: number;
  status: "applied" | "duplicate" | "unchanged" | "conflict";
}

export const ERROR_CODES = {
  INVALID_UUID: "INVALID_UUID",
  INVALID_METADATA: "INVALID_METADATA",
  EMPTY_CHAPTERS: "EMPTY_CHAPTERS",
  DUPLICATE_CHAPTER_NUMBERS: "DUPLICATE_CHAPTER_NUMBERS",
  PAYLOAD_TOO_LARGE: "PAYLOAD_TOO_LARGE",
  INVALID_CHAPTER_CONTENT: "INVALID_CHAPTER_CONTENT",
  INVALID_MODE: "INVALID_MODE",
} as const;

export type ErrorCode = typeof ERROR_CODES[keyof typeof ERROR_CODES];

export function isValidUuid(val: unknown): boolean {
  if (typeof val !== "string") return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val);
}

export function isValidStableBookId(val: unknown): val is string {
  if (typeof val !== "string") return false;
  const trimmed = val.trim();
  if (trimmed.length === 0 || trimmed.length > 128) return false;
  for (const character of trimmed) {
    const code = character.charCodeAt(0);
    if (character === "/" || character === "\\" || code <= 0x1f || code === 0x7f) {
      return false;
    }
  }
  return true;
}

export function convertTextToParagraphs(text: string): string[] {
  if (!text) return [];

  // Normalize CRLF/CR to LF
  const normalized = text
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");

  // Mỗi dòng không rỗng là một đoạn văn
  return normalized
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function validatePublishBookCommand(command: unknown): {
  isValid: boolean;
  errorCode?: ErrorCode;
  reason?: string;
} {
  if (!command || typeof command !== "object") {
    return { isValid: false, errorCode: ERROR_CODES.INVALID_METADATA, reason: "Command must be an object" };
  }

  // Payload size limit check (approximate via stringification)
  try {
    const size = new TextEncoder().encode(JSON.stringify(command)).byteLength;
    if (size > 5 * 1024 * 1024) {
      return { isValid: false, errorCode: ERROR_CODES.PAYLOAD_TOO_LARGE, reason: "Payload size exceeds 5MB limit" };
    }
  } catch {
    return { isValid: false, errorCode: ERROR_CODES.INVALID_METADATA, reason: "Unable to calculate command size" };
  }

  const cmd = command as Partial<PublishBookCommand>;

  if (!cmd.requestId || !isValidUuid(cmd.requestId)) {
    return { isValid: false, errorCode: ERROR_CODES.INVALID_UUID, reason: "Invalid or missing requestId UUID" };
  }

  if (cmd.mode !== "create" && cmd.mode !== "update") {
    return { isValid: false, errorCode: ERROR_CODES.INVALID_MODE, reason: "Mode must be 'create' or 'update'" };
  }

  if (!isValidStableBookId(cmd.bookId)) {
    return { isValid: false, errorCode: ERROR_CODES.INVALID_METADATA, reason: "Invalid or missing stable bookId" };
  }

  if (cmd.mode === "create" && !isValidUuid(cmd.bookId)) {
    return { isValid: false, errorCode: ERROR_CODES.INVALID_UUID, reason: "New bookId must be a secure UUID v4" };
  }

  if (cmd.expectedRevision !== undefined && (!Number.isInteger(cmd.expectedRevision) || cmd.expectedRevision < 0)) {
    return { isValid: false, errorCode: ERROR_CODES.INVALID_METADATA, reason: "expectedRevision must be a non-negative integer" };
  }

  if (cmd.mode === "update" && cmd.expectedRevision === undefined) {
    return { isValid: false, errorCode: ERROR_CODES.INVALID_METADATA, reason: "expectedRevision is required when updating a book" };
  }

  const book = cmd.book;
  if (!book || typeof book !== "object") {
    return { isValid: false, errorCode: ERROR_CODES.INVALID_METADATA, reason: "Book metadata is required" };
  }

  if (typeof book.title !== "string" || book.title.trim() === "" || book.title.length > 300) {
    return { isValid: false, errorCode: ERROR_CODES.INVALID_METADATA, reason: "Book title must be a non-empty string up to 300 characters" };
  }

  if (typeof book.author !== "string" || book.author.trim() === "" || book.author.length > 300) {
    return { isValid: false, errorCode: ERROR_CODES.INVALID_METADATA, reason: "Book author must be a non-empty string up to 300 characters" };
  }

  if (typeof book.description !== "string" || book.description.length > 2000) {
    return { isValid: false, errorCode: ERROR_CODES.INVALID_METADATA, reason: "Book description must be a string up to 2000 characters" };
  }

  if (book.status !== "ongoing" && book.status !== "completed") {
    return { isValid: false, errorCode: ERROR_CODES.INVALID_METADATA, reason: "Book status must be 'ongoing' or 'completed'" };
  }

  if (!Array.isArray(book.tags) || !book.tags.every((tag) => typeof tag === "string" && tag.trim().length > 0 && tag.length <= 50)) {
    return { isValid: false, errorCode: ERROR_CODES.INVALID_METADATA, reason: "Book tags must be an array of non-empty strings up to 50 characters" };
  }

  if (cmd.existingBookSlug !== undefined && (typeof cmd.existingBookSlug !== "string" || !/^[a-z0-9-]+$/.test(cmd.existingBookSlug))) {
    return { isValid: false, errorCode: ERROR_CODES.INVALID_METADATA, reason: "existingBookSlug must be a valid lowercase alphanumeric slug" };
  }

  const chapters = cmd.chapters;
  if (!Array.isArray(chapters)) {
    return { isValid: false, errorCode: ERROR_CODES.INVALID_METADATA, reason: "Chapters list must be an array" };
  }

  if (cmd.mode === "create" && chapters.length === 0) {
    return { isValid: false, errorCode: ERROR_CODES.EMPTY_CHAPTERS, reason: "New books must contain at least one chapter" };
  }

  const chapterNumbers = new Set<number>();
  for (const ch of chapters) {
    if (!ch || typeof ch !== "object") {
      return { isValid: false, errorCode: ERROR_CODES.INVALID_CHAPTER_CONTENT, reason: "Chapter item must be an object" };
    }

    if (typeof ch.number !== "number" || !Number.isInteger(ch.number) || ch.number < 1) {
      return { isValid: false, errorCode: ERROR_CODES.INVALID_CHAPTER_CONTENT, reason: "Chapter number must be a positive integer" };
    }

    if (chapterNumbers.has(ch.number)) {
      return { isValid: false, errorCode: ERROR_CODES.DUPLICATE_CHAPTER_NUMBERS, reason: `Duplicate chapter number found: ${ch.number}` };
    }
    chapterNumbers.add(ch.number);

    if (typeof ch.title !== "string" || ch.title.trim() === "" || ch.title.length > 300) {
      return { isValid: false, errorCode: ERROR_CODES.INVALID_CHAPTER_CONTENT, reason: `Chapter ${ch.number} title must be a non-empty string up to 300 characters` };
    }

    if (!Array.isArray(ch.content) || ch.content.length === 0 || !ch.content.every((p) => typeof p === "string" && p.trim().length > 0)) {
      return { isValid: false, errorCode: ERROR_CODES.INVALID_CHAPTER_CONTENT, reason: `Chapter ${ch.number} content must be an array of non-empty strings` };
    }
  }

  return { isValid: true };
}
