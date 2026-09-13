import { checksum, validateTransfer, MAX_CHAPTER_BYTES, TransferError } from "../_shared/transfer.ts";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

export async function transferRoute(req: Request, service: SupabaseClient, owner: string) {
  // Bound the actual streamed body, not only an untrusted Content-Length header.
  const reader = req.body?.getReader();
  if (!reader) throw new TransferError("request", "thiếu dữ liệu");
  const chunks: Uint8Array[] = []; let size = 0;
  while (true) {
    const { value, done } = await reader.read(); if (done) break;
    size += value.byteLength;
    if (size > 8 * 1024 * 1024) { await reader.cancel(); throw new TransferError("request", "vượt 8 MiB"); }
    chunks.push(value);
  }
  const body = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.length; }
  let raw;
  try { raw = JSON.parse(new TextDecoder().decode(body)); } catch { throw new TransferError("request", "JSON không hợp lệ"); }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new TransferError("request", "phải là object");
  const { action, requestId } = raw;
  if (typeof requestId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) throw new TransferError("requestId", "UUID v4 không hợp lệ");
  const args: Record<string, unknown> = { p_action: action, p_request: requestId, p_owner: owner };
  if (action === "begin") {
    if (!Number.isSafeInteger(raw.expectedRevision) || raw.expectedRevision < 0) throw new TransferError("expectedRevision", "revision không hợp lệ");
    const header = await validateTransfer(raw.header, true);
    if (raw.expectedRevision === 0 && header.chapters[0].number !== 1) throw new TransferError("header.chapters[0].number", "gói tạo truyện mới phải bắt đầu từ chương 1");
    args.p_header = raw.header;
    args.p_revision = raw.expectedRevision;
    args.p_identity = await checksum({ header: raw.header, expectedRevision: raw.expectedRevision });
  } else if (action === "chapter") {
    const chapter = raw.chapter;
    if (!chapter || new TextEncoder().encode(JSON.stringify(chapter)).byteLength > MAX_CHAPTER_BYTES || !Array.isArray(chapter.content) || chapter.content.length === 0 || !chapter.content.every((p: unknown) => typeof p === "string" && p.trim())) throw new TransferError("chapter", "nội dung thiếu hoặc vượt giới hạn");
    if (chapter.checksum !== await checksum(chapter.content)) throw new TransferError("chapter.checksum", "checksum không khớp");
    args.p_chapter = chapter;
  } else if (action !== "status" && action !== "commit") throw new TransferError("action", "không hợp lệ");
  return action === "commit"
    ? await service.rpc("commit_novel_session", { p_request: requestId, p_owner: owner })
    : await service.rpc("stage_novel", args);
}
