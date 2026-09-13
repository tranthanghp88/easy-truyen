import { validateAttempt, transferManifest, type TransferAttempt } from "../../supabase/functions/_shared/transfer";
import type { PublishBookResult } from "../publishing/contracts";
import { PublisherClientError } from "./publisherClient";

async function journal<T>(owner: string, action: "get" | "save" | "clear", value?: TransferAttempt): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("easy-truyen-publisher", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("pending");
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction("pending", action === "get" ? "readonly" : "readwrite");
      const store = tx.objectStore("pending");
      const request = action === "get" ? store.get(owner) : action === "save" ? store.put(value, owner) : store.delete(owner);
      tx.oncomplete = () => resolve(request.result as T);
      tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error || new Error("Không lưu được yêu cầu"));
    });
  } finally { db.close(); }
}
export const loadTransfer = (owner: string) => journal<TransferAttempt | undefined>(owner, "get");
export async function saveTransfer(owner: string, attempt: TransferAttempt) {
  await validateAttempt(attempt);
  await journal(owner, "save", attempt);
  const stored = await loadTransfer(owner);
  if (JSON.stringify(stored) !== JSON.stringify(attempt)) throw new Error("Không xác minh được yêu cầu đã lưu");
}
export const clearTransfer = (owner: string) => journal(owner, "clear");

export function validateReceivedNumbers(value: unknown, attempt: TransferAttempt): number[] {
  const packageNumbers = new Set(attempt.package.chapters.map(chapter => chapter.number));
  if (!Array.isArray(value) || !value.every(number => Number.isSafeInteger(number) && packageNumbers.has(Number(number)))) {
    throw new PublisherClientError(0, "UNKNOWN_RESULT", "Trạng thái phiên không hợp lệ");
  }
  return value as number[];
}

function endpoint() {
  const url = (typeof window !== "undefined" && window.__PUBLISHER_API_URL__) || import.meta.env.VITE_PUBLISHER_API_URL || "/api/publisher/publish";
  return url.replace(/\/publish\/?$/, "/transfer");
}
function result(value: unknown, attempt: TransferAttempt): PublishBookResult {
  const r = value as PublishBookResult;
  if (!r || r.publishId !== attempt.requestId || r.bookId !== attempt.package.book.id || r.slug !== attempt.package.book.slug || !Number.isSafeInteger(r.revision) || !["applied", "duplicate", "conflict"].includes(r.status)) throw new PublisherClientError(0, "UNKNOWN_RESULT", "Chưa xác minh được kết quả; hãy thử lại cùng yêu cầu");
  if (r.status === "conflict") throw new PublisherClientError(409, "CONFLICT", "Phiên bản trên máy chủ đã thay đổi. Yêu cầu này không ghi đè dữ liệu.");
  if (r.revision !== attempt.expectedRevision + 1) throw new PublisherClientError(0, "UNKNOWN_RESULT", "Revision trả về không khớp");
  return r;
}
export async function sendTransfer(attempt: TransferAttempt, token: string, signal: AbortSignal, progress: (received: number) => void): Promise<PublishBookResult> {
  await validateAttempt(attempt);
  async function post(body: Record<string, unknown>) {
    let response: Response;
    try {
      response = await fetch(endpoint(), { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ ...body, requestId: attempt.requestId }), signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) });
    } catch { throw new PublisherClientError(0, "UNKNOWN_RESULT", "Kết nối gián đoạn; kết quả chưa xác định. Dùng Tiếp tục để kiểm tra cùng yêu cầu."); }
    let data;
    try { data = await response.json(); } catch { throw new PublisherClientError(0, "UNKNOWN_RESULT", "Không đọc được kết quả; hãy tiếp tục cùng yêu cầu"); }
    if (!response.ok) throw new PublisherClientError(response.status, data.error?.code || "SERVER_ERROR", data.error?.message || "Không thể xuất bản");
    return data.result;
  }
  const state = await post({ action: "begin", expectedRevision: attempt.expectedRevision, header: { ...transferManifest(attempt.package), manifestChecksum: attempt.package.manifestChecksum } });
  if (state?.result) return result(state.result, attempt);
  const received = new Set<number>(validateReceivedNumbers(state?.received, attempt));
  progress(received.size);
  for (const chapter of attempt.package.chapters) {
    if (signal.aborted) throw new Error("Đã dừng phiên; có thể tiếp tục sau");
    if (received.has(chapter.number)) continue;
    await post({ action: "chapter", chapter });
    received.add(chapter.number); progress(received.size);
  }
  return result(await post({ action: "commit" }), attempt);
}
