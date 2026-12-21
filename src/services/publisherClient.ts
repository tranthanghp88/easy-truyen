import { validatePublishBookCommand, type PublishBookCommand, type PublishBookResult } from "../publishing/contracts";

declare global {
  interface Window {
    __PUBLISHER_API_URL__?: string;
  }
}

export class PublisherClientError extends Error {
  public code: string;
  public status: number;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "PublisherClientError";
    this.status = status;
    this.code = code;
  }
}

export async function publishBook(
  command: PublishBookCommand,
  coverFile: File | null,
  accessToken: string
): Promise<PublishBookResult> {
  const validation = validatePublishBookCommand(command);
  if (!validation.isValid) throw new PublisherClientError(400, validation.errorCode || "INVALID_REQUEST", validation.reason || "Yêu cầu không hợp lệ");
  const formData = new FormData();
  formData.append("command", JSON.stringify(command));
  if (coverFile) {
    formData.append("cover", coverFile);
  }

  const baseUrl = (
    typeof window !== "undefined" && window.__PUBLISHER_API_URL__
  ) || import.meta.env.VITE_PUBLISHER_API_URL || "/api/publisher/publish";
  let response: Response;
  try {
    response = await fetch(baseUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`
    },
    body: formData
  });
  } catch {
    throw new PublisherClientError(0, "NETWORK_ERROR", "Không thể kết nối tới dịch vụ đăng truyện");
  }

  let rawJson: {
    result?: PublishBookResult;
    error?: {
      code: string;
      message: string;
    };
  };
  try {
    rawJson = await response.json();
  } catch {
    throw new PublisherClientError(response.status, "SERVER_ERROR", `Server returned status ${response.status}`);
  }

  if (!response.ok) {
    const errCode = rawJson.error?.code || "HTTP_ERROR";
    const errMessage = rawJson.error?.message || `Server returned status ${response.status}`;
    throw new PublisherClientError(response.status, errCode, errMessage);
  }

  const result = rawJson.result;
  if (
    !result ||
    typeof result.publishId !== "string" ||
    typeof result.bookId !== "string" ||
    typeof result.slug !== "string" ||
    !Number.isInteger(result.revision) ||
    !["applied", "duplicate", "unchanged", "conflict"].includes(result.status)
  ) {
    throw new PublisherClientError(response.status, "SERVER_ERROR", "Phản hồi đăng truyện không hợp lệ");
  }
  if (result.status === "conflict") throw new PublisherClientError(409, "CONFLICT", "Phiên bản truyện đã thay đổi");
  return result;
}

export interface DeleteBookResult {
  requestId: string;
  bookId: string;
  slug: string;
  revision: number;
  status: "deleted";
}

export async function deleteBook(bookId: string, expectedRevision: number, accessToken: string, requestId: string = globalThis.crypto.randomUUID()): Promise<DeleteBookResult> {
  const viteUrl = typeof import.meta.env !== "undefined" ? import.meta.env.VITE_PUBLISHER_API_URL : undefined;
  const publishUrl = (typeof window !== "undefined" && window.__PUBLISHER_API_URL__) || viteUrl || "/api/publisher/publish";
  const url = publishUrl.replace(/\/publish\/?$/, "/delete");
  let response: Response;
  try {
    response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` }, body: JSON.stringify({ requestId, bookId, expectedRevision }) });
  } catch { throw new PublisherClientError(0, "NETWORK_ERROR", "Không thể kết nối tới dịch vụ xóa truyện"); }
  let raw: { result?: DeleteBookResult | (Omit<DeleteBookResult, "status"> & { status: "conflict" }); error?: { code?: string; message?: string } };
  try { raw = await response.json(); } catch { throw new PublisherClientError(response.status, "SERVER_ERROR", "Phản hồi xóa truyện không hợp lệ"); }
  if (!response.ok) throw new PublisherClientError(response.status, raw.error?.code || "HTTP_ERROR", raw.error?.message || "Không thể xóa truyện");
  const result = raw.result;
  if (!result || result.requestId !== requestId || result.bookId !== bookId || !Number.isSafeInteger(result.revision) || !["deleted", "conflict"].includes(result.status)) throw new PublisherClientError(0, "UNKNOWN_RESULT", "Không xác minh được kết quả xóa truyện");
  if (result.status === "conflict") throw new PublisherClientError(409, "CONFLICT", "Truyện đã thay đổi; hãy tải lại trước khi xóa");
  return result;
}

export interface DeleteChapterResult {
  requestId: string;
  bookId: string;
  chapterNumber: number;
  revision: number;
  status: "deleted" | "already_deleted";
}

export async function deleteChapter(
  bookId: string,
  chapterNumber: number,
  expectedRevision: number,
  accessToken: string,
  requestId: string = globalThis.crypto.randomUUID()
): Promise<DeleteChapterResult> {
  if (!bookId.trim() || !Number.isSafeInteger(chapterNumber) || chapterNumber < 1 || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
    throw new PublisherClientError(400, "INVALID_REQUEST", "Yêu cầu xóa chương không hợp lệ");
  }
  const viteUrl = typeof import.meta.env !== "undefined" ? import.meta.env.VITE_PUBLISHER_API_URL : undefined;
  const publishUrl = (typeof window !== "undefined" && window.__PUBLISHER_API_URL__) || viteUrl || "/api/publisher/publish";
  const url = publishUrl.replace(/\/publish\/?$/, "/delete-chapter");
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ requestId, bookId, chapterNumber, expectedRevision })
    });
  } catch {
    throw new PublisherClientError(0, "NETWORK_ERROR", "Không thể kết nối tới dịch vụ xóa chương");
  }
  let raw: { result?: DeleteChapterResult | (Omit<DeleteChapterResult, "status"> & { status: "conflict" }); error?: { code?: string; message?: string } };
  try { raw = await response.json(); } catch { throw new PublisherClientError(response.status, "SERVER_ERROR", "Phản hồi xóa chương không hợp lệ"); }
  if (!response.ok) throw new PublisherClientError(response.status, raw.error?.code || "HTTP_ERROR", raw.error?.message || "Không thể xóa chương");
  const result = raw.result;
  if (!result || result.requestId !== requestId || result.bookId !== bookId || result.chapterNumber !== chapterNumber || !Number.isSafeInteger(result.revision) || !["deleted", "already_deleted", "conflict"].includes(result.status)) {
    throw new PublisherClientError(0, "UNKNOWN_RESULT", "Không xác minh được kết quả xóa chương");
  }
  if (result.status === "conflict") throw new PublisherClientError(409, "CONFLICT", "Truyện đã thay đổi; hãy tải lại trước khi xóa chương");
  return result;
}
