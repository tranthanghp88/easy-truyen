import { checksum, canonical } from "../_shared/transfer.ts";
import { transferRoute } from "./transferRoute.ts";
import { TransferError } from "../_shared/transfer.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": status === 200 ? "no-store" : "no-cache" } });
const cachedJson = (body: unknown, cacheControl: string) => new Response(JSON.stringify(body), { status: 200, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": cacheControl } });
const fail = (status: number, code: string, message: string) => json({ error: { code, message } }, status);
const slugify = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 120);

async function chapterStats(service: ReturnType<typeof createClient>, bookId: string) {
  const [countResult, maximumResult] = await Promise.all([
    service.from("published_chapters").select("chapter_number", { count: "exact", head: true }).eq("book_id", bookId),
    service.from("published_chapters").select("chapter_number").eq("book_id", bookId).order("chapter_number", { ascending: false }).limit(1)
  ]);
  if (countResult.error) throw countResult.error;
  if (maximumResult.error) throw maximumResult.error;
  return {
    chapterCount: countResult.count || 0,
    totalChapters: Number(maximumResult.data?.[0]?.chapter_number || 0)
  };
}

function validateCommand(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object") return false;
  const c = value as Record<string, unknown>, book = c.book as Record<string, unknown>, chapters = c.chapters;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(c.requestId))) return false;
  if (!String(c.bookId || "").trim() || !["create", "update"].includes(String(c.mode))) return false;
  if (!book || !String(book.title || "").trim() || !String(book.author || "").trim() || !["ongoing", "completed"].includes(String(book.status))) return false;
  if (!Array.isArray(book.tags) || !Array.isArray(chapters) || (c.mode === "create" && chapters.length === 0)) return false;
  return chapters.every((item) => {
    const chapter = item as Record<string, unknown>;
    return Number.isInteger(chapter.number) && Number(chapter.number) > 0 && String(chapter.title || "").trim() && Array.isArray(chapter.content) && chapter.content.length > 0 && chapter.content.every((p) => typeof p === "string" && p.trim());
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const service = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
  const path = new URL(req.url).pathname.replace(/^.*\/novels\/?/, "");

  try {
    if (req.method === "POST" && (path === "publish" || path === "transfer" || path === "delete" || path === "delete-chapter")) {
      const bearer = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
      if (!bearer) return fail(401, "UNAUTHORIZED", "Missing authorization token");
      const { data: auth, error: authError } = await service.auth.getUser(bearer);
      if (authError || !auth.user) return fail(401, "UNAUTHORIZED", "Authentication failed");
      if (auth.user.app_metadata?.role !== "admin") return fail(403, "FORBIDDEN", "Only administrators can publish novels");
      if (path === "delete-chapter") {
        const text = await req.text();
        if (new TextEncoder().encode(text).byteLength > 4096) return fail(413, "PAYLOAD_TOO_LARGE", "Delete request is too large");
        let command: Record<string, unknown>;
        try { command = JSON.parse(text); } catch { return fail(400, "INVALID_REQUEST", "Delete request is not valid JSON"); }
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(command.requestId)) || !String(command.bookId || "").trim() || !Number.isSafeInteger(command.chapterNumber) || Number(command.chapterNumber) < 1 || !Number.isSafeInteger(command.expectedRevision) || Number(command.expectedRevision) < 1) return fail(400, "INVALID_REQUEST", "Delete chapter request is invalid");
        const { data, error } = await service.rpc("delete_published_chapter", { p_request: command.requestId, p_book_id: command.bookId, p_chapter_number: command.chapterNumber, p_expected_revision: command.expectedRevision });
        if (error) {
          if (error.code === "P0002") return fail(404, "BOOK_NOT_FOUND", "Book not found");
          if (error.code === "22023") return fail(409, "PAYLOAD_MISMATCH", "Request identity or revision is invalid");
          return fail(500, "DELETE_CHAPTER_FAILED", "The chapter delete transaction failed");
        }
        return json({ result: data });
      }      if (path === "delete") {
        const text = await req.text();
        if (new TextEncoder().encode(text).byteLength > 4096) return fail(413, "PAYLOAD_TOO_LARGE", "Delete request is too large");
        let command: Record<string, unknown>;
        try { command = JSON.parse(text); } catch { return fail(400, "INVALID_REQUEST", "Delete request is not valid JSON"); }
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(command.requestId)) || !String(command.bookId || "").trim() || !Number.isSafeInteger(command.expectedRevision) || Number(command.expectedRevision) < 1) return fail(400, "INVALID_REQUEST", "Delete request is invalid");
        const { data, error } = await service.rpc("delete_published_novel", { p_request: command.requestId, p_book_id: command.bookId, p_expected_revision: command.expectedRevision });
        if (error) {
          if (error.code === "P0002") return fail(404, "BOOK_NOT_FOUND", "Book not found");
          if (error.code === "22023") return fail(409, "PAYLOAD_MISMATCH", "Request identity or revision is invalid");
          return fail(500, "DELETE_FAILED", "The delete transaction failed");
        }
        if (data?.status === "conflict") return json({ result: data });
        const coverPath = typeof data?.coverPath === "string" ? data.coverPath : null;
        if (coverPath) {
          const { count } = await service.from("published_books").select("id", { count: "exact", head: true }).eq("cover_path", coverPath);
          if (!count) {
            await service.rpc("retire_publisher_cover", { p_path: coverPath });
            const removed = await service.storage.from("novel-covers").remove([coverPath]);
            if (!removed.error) await service.from("publisher_cover_objects").update({ state: "deleted" }).eq("path", coverPath);
          }
        }
        const { coverPath: _internalCoverPath, ...publicResult } = data as Record<string, unknown>;
        void _internalCoverPath;
        return json({ result: publicResult });
      }
      if (path === "transfer") {
        try {
          const { data, error } = await transferRoute(req, service, auth.user.id);
          if (error) {
            if (error.code === "23505") return fail(409, "SLUG_CONFLICT", "Slug or source ID already exists");
            if (error.code === "42501") return fail(403, "FORBIDDEN", "Operation belongs to another account");
            if (error.code === "22023") return fail(400, "INVALID_TRANSFER", error.message);
            return fail(500, "PUBLISH_FAILED", "Publish could not be confirmed; retry the same operation");
          }
          return json({ result: data });
        } catch (error) {
          if (error instanceof TransferError) return fail(400, "INVALID_TRANSFER", error.message);
          throw error;
        }
      }
      const form = await req.formData();
      const raw = form.get("command");
      if (typeof raw !== "string" || new TextEncoder().encode(raw).byteLength > 5 * 1024 * 1024) return fail(413, "PAYLOAD_TOO_LARGE", "Publish command is missing or too large");
      let command: unknown;
      try { command = JSON.parse(raw); } catch { return fail(400, "INVALID_REQUEST", "Publish command is not valid JSON"); }
      if (!validateCommand(command)) return fail(400, "INVALID_REQUEST", "Publish command is invalid");
      const cmd = command as Record<string, unknown>, book = cmd.book as Record<string, unknown>;
      const slug = cmd.mode === "update" ? String(cmd.existingBookSlug || "") : slugify(String(book.title));
      if (!/^[a-z0-9-]+$/.test(slug)) return fail(400, "INVALID_REQUEST", "Book slug is invalid");
      async function cleanup(path: string) {
        const { data, error } = await service.rpc("retire_publisher_cover", { p_path: path });
        if (!error && data === true) { const { error: removeError } = await service.storage.from("novel-covers").remove([path]); if (!removeError) await service.from("publisher_cover_objects").update({ state: "deleted" }).eq("path", path); }
      }
      // Retry failed cleanup from earlier invocations. A tombstone prevents late commits.
      const { data: garbage } = await service.from("publisher_cover_objects").select("path").in("state", ["pending", "deleting"]).lt("created_at", new Date(Date.now() - 3600000).toISOString()).limit(20);
      for (const object of garbage || []) await cleanup(object.path);
      let coverUrl: string | null = null, coverPath: string | null = null;
      const cover = form.get("cover");
      cmd.coverChecksum = null;
      if (cover instanceof File && cover.size > 0) {
        if (cover.size > 5 * 1024 * 1024 || !["image/jpeg", "image/png", "image/webp"].includes(cover.type)) return fail(400, "INVALID_COVER", "Cover must be JPG, PNG or WebP up to 5 MB");
        const extension = cover.type === "image/png" ? "png" : cover.type === "image/webp" ? "webp" : "jpg";
        coverPath = `${String(cmd.requestId)}/${crypto.randomUUID()}.${extension}`;
        cmd.coverChecksum = await checksum(Array.from(new Uint8Array(await cover.arrayBuffer())));
        const { data: prior, error: priorError } = await service.from("publish_requests").select("result,payload_identity").eq("request_id", cmd.requestId).maybeSingle();
        if (priorError) return fail(500, "PUBLISH_FAILED", "Could not check prior operation");
        if (prior) {
          if (canonical(prior.payload_identity) !== canonical({ command: cmd, slug })) return fail(409, "PAYLOAD_MISMATCH", "Request ID was used with a different payload");
          return json({ result: prior.result });
        }
        const { error: reservationError } = await service.from("publisher_cover_objects").insert({ path: coverPath, request_id: cmd.requestId });
        if (reservationError) return fail(500, "COVER_UPLOAD_FAILED", "Could not reserve the cover");
        const { error } = await service.storage.from("novel-covers").upload(coverPath, cover, { contentType: cover.type, upsert: false });
        if (error) { await cleanup(coverPath); return fail(500, "COVER_UPLOAD_FAILED", "Could not store the cover"); }
        coverUrl = service.storage.from("novel-covers").getPublicUrl(coverPath).data.publicUrl;
      }
      const { data, error } = await service.rpc("publish_novel", { p_command: command, p_slug: slug, p_cover: coverUrl, p_cover_path: coverPath });
      if (error) {
        if (coverPath) await cleanup(coverPath);
        if (error.code === "22023") return fail(409, "PAYLOAD_MISMATCH", "Request identity or revision is invalid");
        if (error.code === "23505") return fail(409, "SLUG_CONFLICT", "A book with this title or ID already exists");
        if (error.code === "P0002") return fail(404, "BOOK_NOT_FOUND", "Book not found");
        return fail(500, "PUBLISH_FAILED", "The publish transaction failed");
      }
      if (coverPath) await cleanup(coverPath);
      const { data: superseded } = await service.from("publisher_cover_objects").select("path").eq("request_id", cmd.requestId).eq("state", "pending");
      for (const object of superseded || []) await cleanup(object.path);
      return json({ result: data });
    }

    if (req.method !== "GET") return fail(405, "METHOD_NOT_ALLOWED", "Method not allowed");
    if (path === "index.json") {
      const { data, error } = await service.from("published_books").select("id,slug,title,author,description,cover,status,tags,updated_at,has_audio,color").order("updated_at", { ascending: false });
      if (error) throw error;
      const books = await Promise.all((data || []).map(async (book) => {
        const stats = await chapterStats(service, book.id);
        return { id: book.id, slug: book.slug, title: book.title, author: book.author, description: book.description, cover: book.cover, status: book.status, ...stats, tags: book.tags, updatedAt: book.updated_at, hasAudio: book.has_audio, color: book.color };
      }));
      return json({ schemaVersion: "1.0.0", books });
    }
    const match = /^([a-z0-9-]+)\/(manifest\.json|catalog\/(\d+)\.json|chapters\/(\d+)\.json)$/.exec(path);
    if (!match) return fail(404, "NOT_FOUND", "Novel resource not found");
    const slug = match[1];
    const { data: book, error: bookError } = await service.from("published_books").select("id,slug,title,author,description,cover,status,tags,updated_at,has_audio,color,revision").eq("slug", slug).single();
    if (bookError || !book) return fail(404, "NOT_FOUND", "Book not found");
    const stats = await chapterStats(service, book.id);
    const bookJson = { id: book.id, slug: book.slug, title: book.title, author: book.author, description: book.description, cover: book.cover, status: book.status, ...stats, tags: book.tags, updatedAt: book.updated_at, hasAudio: book.has_audio, color: book.color };
    if (match[2] === "manifest.json") return json({ schemaVersion: "1.0.0", book: bookJson, catalogChunkSize: 500, contentChunkSize: 50, revision: book.revision });
    const catalogChunk = match[3] ? Number(match[3]) : null;
    const contentChunk = match[4] ? Number(match[4]) : null;
    const size = catalogChunk ? 500 : 50, chunk = catalogChunk || contentChunk || 1;
    const from = (chunk - 1) * size + 1, to = chunk * size;
    const chapterColumns = catalogChunk
      ? "chapter_id,chapter_number,title"
      : "chapter_number,content";
    const { data: chapters, error } = await service.from("published_chapters").select(chapterColumns).eq("book_id", book.id).gte("chapter_number", from).lte("chapter_number", to).order("chapter_number");
    if (error) throw error;
    const revisionMatches = new URL(req.url).searchParams.get("revision") === String(book.revision);
    const cacheControl = revisionMatches
      ? "public, max-age=31536000, immutable"
      : "public, max-age=60, stale-while-revalidate=300";
    if (catalogChunk) return cachedJson({ schemaVersion: "1.0.0", chunkNumber: chunk, chapters: (chapters || []).map((c) => ({ id: c.chapter_id, bookId: book.id, number: c.chapter_number, slug: `chuong-${c.chapter_number}`, title: c.title })) }, cacheControl);
    return cachedJson({ schemaVersion: "1.0.0", chunkNumber: chunk, chapters: Object.fromEntries((chapters || []).map((c) => [String(c.chapter_number), c.content])) }, cacheControl);
  } catch {
    return fail(500, "SERVER_ERROR", "Hosted novel service failed");
  }
});
