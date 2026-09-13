// Shared by browser and Edge. Never normalize source text or source identity.
export const TRANSFER_VERSION = "a01-a05/1";
export const MAX_PACKAGE_BYTES = 128 * 1024 * 1024;
export const MAX_MANIFEST_BYTES = 7 * 1024 * 1024;
export const MAX_CHAPTER_BYTES = 1024 * 1024;
export const MAX_CHAPTERS = 20000;
export interface TransferChapter {
  id: string; number: number; title: string; content: string[]; checksum: string;
}
export interface TransferPackage {
  schemaVersion: typeof TRANSFER_VERSION;
  source: { application: "a01"; bookId: string; revision: string; exportedAt: string; kind: "real" };
  book: { id: string; slug: string; title: string; author: string; description: string; status: "ongoing" | "completed"; tags: string[] };
  chapters: TransferChapter[];
  manifestChecksum: string;
}
export class TransferError extends Error {
  public field: string;
  constructor(field: string, message: string) { super(`${field}: ${message}`); this.field = field; }
}
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
  return JSON.stringify(value);
}
export async function checksum(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonical(value));
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte => byte.toString(16).padStart(2, "0")).join("");
}
function assert(condition: unknown, field: string, message: string): asserts condition {
  if (!condition) throw new TransferError(field, message);
}
function object(value: unknown, field: string, keys: string[]): asserts value is Record<string, unknown> {
  assert(value && typeof value === "object" && !Array.isArray(value), field, "phải là object");
  assert(Object.keys(value).every(key => keys.includes(key)) && keys.every(key => key in value), field, "thiếu trường hoặc có trường không được hỗ trợ");
}
function text(value: unknown, field: string, max: number, empty = false): asserts value is string {
  assert(typeof value === "string" && value.length <= max && (empty || value.trim().length > 0), field, "chuỗi rỗng hoặc vượt giới hạn");
}
function id(value: unknown, field: string) {
  text(value, field, 128);
  assert(value === value.trim() && !/[\\/\u0000-\u001f\u007f]/.test(value), field, "ID nguồn không hợp lệ");
}
export async function validateTransfer(value: unknown, manifestOnly = false): Promise<TransferPackage> {
  assert(new TextEncoder().encode(JSON.stringify(value)).byteLength <= MAX_PACKAGE_BYTES, "package", "vượt giới hạn 128 MiB");
  object(value, "package", ["schemaVersion", "source", "book", "chapters", "manifestChecksum"]);
  assert(value.schemaVersion === TRANSFER_VERSION, "schemaVersion", "phiên bản không được hỗ trợ");
  object(value.source, "source", ["application", "bookId", "revision", "exportedAt", "kind"]);
  assert(value.source.application === "a01" && value.source.kind === "real", "source", "chỉ nhận truyện thật được chọn từ a01");
  id(value.source.bookId, "source.bookId"); text(value.source.revision, "source.revision", 128);
  text(value.source.exportedAt, "source.exportedAt", 40);
  assert(/^\d{4}-\d\d-\d\dT/.test(value.source.exportedAt) && Number.isFinite(Date.parse(value.source.exportedAt)), "source.exportedAt", "thời gian không hợp lệ");
  object(value.book, "book", ["id", "slug", "title", "author", "description", "status", "tags"]);
  id(value.book.id, "book.id"); assert(value.book.id === value.source.bookId, "book.id", "khác ID nguồn");
  text(value.book.slug, "book.slug", 120); assert(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.book.slug), "book.slug", "slug không hợp lệ");
  text(value.book.title, "book.title", 300); text(value.book.author, "book.author", 300);
  text(value.book.description, "book.description", 2000, true);
  assert(typeof value.book.status === "string" && ["ongoing", "completed"].includes(value.book.status), "book.status", "trạng thái không hợp lệ");
  assert(Array.isArray(value.book.tags) && value.book.tags.length <= 50, "book.tags", "tối đa 50 tags");
  value.book.tags.forEach((tag, index) => text(tag, `book.tags[${index}]`, 50));
  assert(Array.isArray(value.chapters) && value.chapters.length > 0 && value.chapters.length <= MAX_CHAPTERS, "chapters", "cần 1–20000 chương");
  const ids = new Set<string>(); const orders = new Set<number>();
  let previousNumber: number | undefined;
  for (let index = 0; index < value.chapters.length; index++) {
    const chapter = value.chapters[index], field = `chapters[${index}]`;
    object(chapter, field, manifestOnly ? ["id", "number", "title", "checksum"] : ["id", "number", "title", "content", "checksum"]);
    id(chapter.id, `${field}.id`);
    assert(!ids.has(chapter.id as string), `${field}.id`, "trùng ID chương"); ids.add(chapter.id as string);
    assert(Number.isSafeInteger(chapter.number) && Number(chapter.number) >= 1 && !orders.has(chapter.number as number), `${field}.number`, "thứ tự không hợp lệ hoặc trùng");
    orders.add(chapter.number as number);
    if (previousNumber !== undefined) assert(chapter.number === previousNumber + 1, `${field}.number`, "khoảng chương phải liên tục và giữ nguyên số nguồn");
    previousNumber = chapter.number as number;
    text(chapter.title, `${field}.title`, 300);
    assert(typeof chapter.checksum === "string" && /^[a-f0-9]{64}$/.test(chapter.checksum), `${field}.checksum`, "SHA-256 không hợp lệ");
    if (!manifestOnly) {
    assert(Array.isArray(chapter.content) && chapter.content.length > 0, `${field}.content`, "thiếu nội dung");
    chapter.content.forEach((paragraph, p) => text(paragraph, `${field}.content[${p}]`, MAX_CHAPTER_BYTES));
    assert(new TextEncoder().encode(JSON.stringify(chapter)).byteLength <= MAX_CHAPTER_BYTES, field, "chương vượt 1 MiB");
    assert(chapter.checksum === await checksum(chapter.content), `${field}.checksum`, "checksum nội dung không khớp");
    }
  }
  const manifest = transferManifest(value as unknown as TransferPackage);
  assert(new TextEncoder().encode(JSON.stringify(manifest)).byteLength <= MAX_MANIFEST_BYTES, "manifest", "vượt giới hạn 7 MiB");
  assert(value.manifestChecksum === await checksum(manifest), "manifestChecksum", "checksum gói không khớp");
  return value as unknown as TransferPackage;
}

export interface TransferAttempt {
  requestId: string;
  expectedRevision: number;
  package: TransferPackage;
}
export async function validateAttempt(value: unknown): Promise<TransferAttempt> {
  object(value, "attempt", ["requestId", "expectedRevision", "package"]);
  assert(typeof value.requestId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.requestId), "requestId", "UUID v4 không hợp lệ");
  assert(Number.isSafeInteger(value.expectedRevision) && Number(value.expectedRevision) >= 0, "expectedRevision", "revision không hợp lệ");
  const pkg = await validateTransfer(value.package);
  assert(Number(value.expectedRevision) > 0 || pkg.chapters[0].number === 1, "package.chapters[0].number", "gói tạo truyện mới phải bắt đầu từ chương 1");
  return value as unknown as TransferAttempt;
}

export function transferManifest(pkg: TransferPackage) {
  return { schemaVersion: pkg.schemaVersion, source: pkg.source, book: pkg.book,
    chapters: pkg.chapters.map(ch => ({ id: ch.id, number: ch.number, title: ch.title, checksum: ch.checksum })) };
}