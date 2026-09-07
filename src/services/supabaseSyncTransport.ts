import { supabase } from "../lib/supabase";
import type { SyncDomain, SyncMutation, SyncTransport, SyncTransportResult } from "./syncTypes";
import {
  validateReadingProgressPayload,
  validateSpeechProgressPayload,
  validateChapterStatePayload,
  validateBookmarkPayload,
  validateReadingHistoryPayload,
  validateUserSettingPayload,
  validateDomainPayload,
} from "./syncDomainValidators";
import type {
  BookmarkPayload,
  ChapterStatePayload,
  ReadingHistoryPayload,
  ReadingProgressPayload,
  SpeechProgressPayload,
  UserSettingPayload,
} from "./syncDomainTypes";

export type SyncTransportErrorType =
  | "auth"
  | "rate-limit"
  | "transient"
  | "timeout"
  | "aborted"
  | "contract"
  | "permanent";

export class SyncTransportError extends Error {
  public kind: SyncTransportErrorType;
  public status?: number;
  public headers?: Record<string, string>;

  constructor(kind: SyncTransportErrorType, message: string, status?: number, headers?: Record<string, string>) {
    super(message);
    this.name = "SyncTransportError";
    this.kind = kind;
    this.status = status;
    this.headers = headers;
  }
}

function retryAfterHeader(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const headers = (error as { headers?: unknown }).headers;
  if (headers && typeof (headers as { get?: unknown }).get === "function") {
    const value = (headers as { get: (name: string) => string | null }).get("Retry-After");
    if (value) return value;
  }
  if (headers && typeof headers === "object") {
    const record = headers as Record<string, unknown>;
    const value = record["retry-after"] ?? record["Retry-After"];
    if (typeof value === "string") return value;
  }
  const details = (error as { details?: unknown }).details;
  if (typeof details === "string") {
    const match = /retry-after\s*:?\s*(\d+)/i.exec(details);
    return match?.[1];
  }
  return undefined;
}

function safeErrorMessage(kind: SyncTransportErrorType): string {
  switch (kind) {
    case "auth": return "Authentication required";
    case "rate-limit": return "Sync rate limit exceeded";
    case "contract": return "Sync response contract rejected";
    case "permanent": return "Sync request rejected";
    case "timeout": return "Sync request timed out";
    case "aborted": return "Sync request aborted";
    default: return "Sync request failed";
  }
}

export class SupabaseSyncTransport implements SyncTransport {
  public supports(domain: string): boolean {
    return [
      "reading-progress",
      "speech-progress",
      "chapter-state",
      "bookmark",
      "reading-history",
      "user-setting",
    ].includes(domain);
  }

  public async send(mutation: SyncMutation, signal: AbortSignal): Promise<SyncTransportResult> {
    if (signal.aborted) {
      throw new SyncTransportError("aborted", "The operation was aborted.", 499);
    }

    const domain = mutation.domain;
    const payload = mutation.payload;

    if (!validateDomainPayload(domain, payload)) {
      throw new SyncTransportError("contract", "Invalid mutation payload for domain " + domain, 400);
    }

    let rpcName = "";
    let args: Record<string, unknown> = {};

    switch (domain) {
      case "reading-progress": {
        const p = payload as ReadingProgressPayload;
        rpcName = "sync_reading_progress";
        args = {
          p_book_id: mutation.entityKey,
          p_chapter_id: p.chapterId,
          p_chapter_number: p.chapterNumber,
          p_progress_percent: p.progressPercent * 100, // Convert 0..1 to 0..100
          p_paragraph_index: p.paragraphIndex,
          p_paragraph_offset: p.paragraphOffset,
          p_paragraph_fingerprint: p.paragraphFingerprint,
          p_client_mutated_at: p.clientMutatedAt,
          p_client_device_id: mutation.deviceId,
          p_base_revision: mutation.baseServerRevision,
          p_is_explicit_jump: p.isExplicitJump || false,
          p_mutation_id: mutation.mutationId,
        };
        break;
      }
      case "speech-progress": {
        const p = payload as SpeechProgressPayload;
        rpcName = "sync_speech_progress";
        args = {
          p_book_id: mutation.entityKey,
          p_chapter_id: p.chapterId,
          p_chapter_number: p.chapterNumber,
          p_paragraph_index: p.paragraphIndex,
          p_paragraph_count: p.paragraphCount,
          p_playback_rate: p.playbackRate,
          p_auto_next: p.autoNext,
          p_client_mutated_at: p.clientMutatedAt,
          p_base_revision: mutation.baseServerRevision,
          p_voice_locale: p.voiceLocale,
          p_is_explicit_jump: p.isExplicitJump || false,
          p_mutation_id: mutation.mutationId,
        };
        break;
      }
      case "chapter-state": {
        const p = payload as ChapterStatePayload;
        const [bookId, chapterId] = mutation.entityKey.split(":");
        rpcName = "sync_chapter_states";
        args = {
          p_book_id: bookId,
          p_chapter_id: chapterId,
          p_chapter_number: p.chapterNumber,
          p_status: p.status,
          p_mutation_id: mutation.mutationId,
        };
        break;
      }
      case "bookmark": {
        const p = payload as BookmarkPayload;
        rpcName = "sync_bookmarks";
        args = {
          p_id: p.bookmarkId,
          p_book_id: p.bookId,
          p_chapter_id: p.chapterId,
          p_chapter_number: p.chapterNumber,
          p_paragraph_index: p.paragraphIndex,
          p_note: p.note,
          p_created_at: p.createdAt,
          p_is_deleted: p.isDeleted,
          p_mutation_id: mutation.mutationId,
        };
        break;
      }
      case "reading-history": {
        const p = payload as ReadingHistoryPayload;
        rpcName = "sync_reading_history";
        args = {
          p_book_id: mutation.entityKey,
          p_book_title: p.bookTitle,
          p_book_cover: p.bookCover,
          p_book_author: p.bookAuthor,
          p_chapter_id: p.chapterId,
          p_chapter_number: p.chapterNumber,
          p_progress_percent: p.progressPercent * 100, // Convert 0..1 to 0..100
          p_visited_at: p.visitedAt,
          p_mutation_id: mutation.mutationId,
        };
        break;
      }
      case "user-setting": {
        const p = payload as UserSettingPayload;
        rpcName = "sync_user_settings";
        args = {
          p_setting_key: p.settingKey,
          p_setting_value: p.settingValue,
          p_client_mutated_at: p.clientMutatedAt,
          p_base_revision: mutation.baseServerRevision,
          p_mutation_id: mutation.mutationId,
        };
        break;
      }
      default:
        throw new SyncTransportError("contract", "Unsupported domain: " + domain, 400);
    }

    const internalController = new AbortController();
    const onExternalAbort = () => {
      internalController.abort();
    };
    signal.addEventListener("abort", onExternalAbort);

    let timeoutTimer: NodeJS.Timeout | null = null;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutTimer = setTimeout(() => {
        internalController.abort();
        reject(new SyncTransportError("timeout", "Request timed out after 15 seconds", 408));
      }, 15000);
    });

    try {
      const queryPromise = (async () => {
        if (!supabase) throw new SyncTransportError("permanent", "Supabase client is not configured", 500);
        const builder = supabase.rpc(rpcName, args);
        
        // Attach AbortSignal to Postgrest Request Builder
        if (typeof (builder as unknown as { abortSignal?: (s: AbortSignal) => void }).abortSignal === "function") {
          (builder as unknown as { abortSignal: (s: AbortSignal) => void }).abortSignal(internalController.signal);
        }

        const { data, error, status } = await builder;

        if (error) {
          const statusNum = status ? Number(status) : 500;
          let kind: SyncTransportErrorType = "transient";
          if (statusNum === 401 || statusNum === 403) {
            kind = "auth";
          } else if (statusNum === 429) {
            kind = "rate-limit";
          } else if (statusNum >= 500) {
            kind = "transient";
          } else if (error.code && (error.code.startsWith("23") || error.code.startsWith("42"))) {
            kind = "contract";
          } else {
            kind = "permanent";
          }

          const retryAfter = retryAfterHeader(error);
          const headers: Record<string, string> | undefined = retryAfter
            ? { "retry-after": retryAfter }
            : undefined;

          throw new SyncTransportError(
            kind,
            safeErrorMessage(kind),
            statusNum,
            headers
          );
        }

        return data;
      })();

      const response = await Promise.race([queryPromise, timeoutPromise]);

      if (signal.aborted) {
        throw new SyncTransportError("aborted", "The operation was aborted.", 499);
      }

      return this.normalizeResult(mutation, response);
    } catch (err: unknown) {
      if (err instanceof SyncTransportError || (err && typeof err === "object" && (err as { name?: string }).name === "SyncTransportError")) {
        throw err;
      }
      
      const errorObj = err as Error & { status?: number; message?: string; name?: string };
      if (errorObj.name === "AbortError" || errorObj.message === "The user aborted a request." || signal.aborted) {
        throw new SyncTransportError("aborted", "The operation was aborted.", 499);
      }

      const status = typeof errorObj.status === "number" ? errorObj.status : undefined;
      const kind: SyncTransportErrorType = status && status >= 500 ? "transient" : "permanent";
      throw new SyncTransportError(kind, safeErrorMessage(kind), status);
    } finally {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      signal.removeEventListener("abort", onExternalAbort);
    }
  }

  private normalizeResult(mutation: SyncMutation, data: unknown): SyncTransportResult {
    const domain: SyncDomain = mutation.domain;
    if (!data || typeof data !== "object") {
      throw new SyncTransportError("contract", "Invalid database response payload", 502);
    }

    const dataObj = data as {
      status?: string;
      server_revision?: number;
      current?: Record<string, unknown>;
    };

    const status = dataObj.status;
    if (!status || !["applied", "duplicate", "unchanged", "conflict", "applied_and_pruned"].includes(status)) {
      throw new SyncTransportError("contract", "Invalid mutation execution status: " + status, 502);
    }

    const dbRow = dataObj.current;
    if (status !== "applied_and_pruned" && (!dbRow || typeof dbRow !== "object")) {
      throw new SyncTransportError("contract", "Response is missing current state snapshot for status: " + status, 502);
    }

    // Determine server revision
    let serverRevision: number | null = null;
    if (domain !== "reading-history") {
      if (
        typeof dataObj.server_revision === "number" &&
        Number.isInteger(dataObj.server_revision) &&
        dataObj.server_revision >= 1
      ) {
        serverRevision = dataObj.server_revision;
      } else if (
        dbRow &&
        typeof dbRow.server_revision === "number" &&
        Number.isInteger(dbRow.server_revision) &&
        dbRow.server_revision >= 1
      ) {
        serverRevision = dbRow.server_revision as number;
      } else {
        throw new SyncTransportError("contract", "Missing server revision in response", 502);
      }
      if (
        typeof dataObj.server_revision === "number" &&
        typeof dbRow?.server_revision === "number" &&
        dataObj.server_revision !== dbRow.server_revision
      ) {
        throw new SyncTransportError("contract", "Conflicting server revisions in response", 502);
      }
    }

    const mutationPayload = mutation.payload as Record<string, unknown>;
    let identityMatches = true;
    if (dbRow) {
      switch (domain) {
        case "reading-progress":
        case "speech-progress":
        case "reading-history":
          identityMatches = dbRow.book_id === mutation.entityKey;
          break;
        case "chapter-state": {
          const [bookId, chapterId] = mutation.entityKey.split(":");
          identityMatches = dbRow.book_id === bookId && dbRow.chapter_id === chapterId;
          break;
        }
        case "bookmark":
          identityMatches = dbRow.id === mutation.entityKey && dbRow.book_id === mutationPayload.bookId;
          break;
        case "user-setting":
          identityMatches = dbRow.setting_key === mutationPayload.settingKey;
          break;
      }
    }
    if (!identityMatches) {
      throw new SyncTransportError("contract", "Database row identity does not match mutation entity", 502);
    }

    // Validate the database row fields using domain payload validators
    if (dbRow) {
      switch (domain) {
        case "reading-progress": {
          const payloadToValidate: ReadingProgressPayload = {
            chapterId: dbRow.chapter_id as string,
            chapterNumber: dbRow.chapter_number as number,
            progressPercent: (dbRow.progress_percent as number) / 100,
            paragraphIndex: dbRow.paragraph_index as number,
            paragraphOffset: dbRow.paragraph_offset as number,
            paragraphFingerprint: dbRow.paragraph_fingerprint as string,
            clientMutatedAt: (dbRow.client_mutated_at || dbRow.updated_at) as string,
            isExplicitJump: (dbRow.is_explicit_jump as boolean) ?? false,
          };
          if (!validateReadingProgressPayload(payloadToValidate)) {
            throw new SyncTransportError("contract", "Database row fields fail validation for reading-progress", 502);
          }
          break;
        }
        case "speech-progress": {
          const payloadToValidate: SpeechProgressPayload = {
            chapterId: dbRow.chapter_id as string,
            chapterNumber: dbRow.chapter_number as number,
            paragraphIndex: dbRow.paragraph_index as number,
            paragraphCount: dbRow.paragraph_count as number,
            playbackRate: dbRow.playback_rate as number,
            autoNext: dbRow.auto_next as boolean,
            voiceLocale: dbRow.voice_locale as string,
            clientMutatedAt: (dbRow.client_mutated_at || dbRow.updated_at) as string,
          };
          if (!validateSpeechProgressPayload(payloadToValidate)) {
            throw new SyncTransportError("contract", "Database row fields fail validation for speech-progress", 502);
          }
          break;
        }
        case "chapter-state": {
          const payloadToValidate: ChapterStatePayload = {
            chapterId: dbRow.chapter_id as string,
            chapterNumber: dbRow.chapter_number as number,
            status: dbRow.status as "reading" | "completed",
          };
          if (!validateChapterStatePayload(payloadToValidate)) {
            throw new SyncTransportError("contract", "Database row fields fail validation for chapter-state", 502);
          }
          break;
        }
        case "bookmark": {
          const payloadToValidate: BookmarkPayload = {
            bookmarkId: dbRow.id as string,
            bookId: dbRow.book_id as string,
            chapterId: dbRow.chapter_id as string,
            chapterNumber: dbRow.chapter_number as number,
            paragraphIndex: dbRow.paragraph_index as number,
            note: dbRow.note as string,
            createdAt: dbRow.created_at as string,
            isDeleted: dbRow.deleted_at !== null,
          };
          if (!validateBookmarkPayload(payloadToValidate)) {
            throw new SyncTransportError("contract", "Database row fields fail validation for bookmark", 502);
          }
          break;
        }
        case "reading-history": {
          const payloadToValidate: ReadingHistoryPayload = {
            bookTitle: dbRow.book_title as string,
            bookCover: dbRow.book_cover as string,
            bookAuthor: dbRow.book_author as string,
            chapterId: dbRow.chapter_id as string,
            chapterNumber: dbRow.chapter_number as number,
            progressPercent: (dbRow.progress_percent as number) / 100,
            visitedAt: dbRow.visited_at as string,
          };
          if (!validateReadingHistoryPayload(payloadToValidate)) {
            throw new SyncTransportError("contract", "Database row fields fail validation for reading-history", 502);
          }
          break;
        }
        case "user-setting": {
          const payloadToValidate: UserSettingPayload = {
            settingKey: dbRow.setting_key as "theme" | "fontSize" | "width" | "preferredVoiceLocale",
            settingValue: dbRow.setting_value,
            clientMutatedAt: dbRow.updated_at as string,
          };
          if (!validateUserSettingPayload(payloadToValidate)) {
            throw new SyncTransportError("contract", "Database row fields fail validation for user-setting", 502);
          }
          break;
        }
      }
    }

    // Map database row back to canonical client format
    let current: unknown = null;

    if (dbRow) {
      switch (domain) {
        case "reading-progress":
          current = {
            bookId: dbRow.book_id,
            chapterNumber: dbRow.chapter_number,
            progressPercent: (dbRow.progress_percent as number) / 100, // 0..100 to 0..1
            paragraphIndex: dbRow.paragraph_index,
            paragraphOffset: dbRow.paragraph_offset,
            paragraphFingerprint: dbRow.paragraph_fingerprint,
            updatedAt: dbRow.client_mutated_at || dbRow.updated_at,
          };
          break;
        case "speech-progress":
          current = {
            bookId: dbRow.book_id,
            chapterNumber: dbRow.chapter_number,
            paragraphIndex: dbRow.paragraph_index,
            paragraphCount: dbRow.paragraph_count,
            playbackRate: dbRow.playback_rate,
            autoNext: dbRow.auto_next,
            voiceLocale: dbRow.voice_locale,
            updatedAt: dbRow.client_mutated_at || dbRow.updated_at,
          };
          break;
        case "chapter-state":
          current = {
            status: dbRow.status,
            updatedAt: dbRow.updated_at,
          };
          break;
        case "bookmark":
          current = {
            id: dbRow.id,
            bookId: dbRow.book_id,
            chapterNumber: dbRow.chapter_number,
            paragraphIndex: dbRow.paragraph_index,
            note: dbRow.note,
            createdAt: dbRow.created_at,
            isDeleted: dbRow.deleted_at !== null,
          };
          break;
        case "reading-history":
          current = {
            bookId: dbRow.book_id,
            bookTitle: dbRow.book_title,
            bookCover: dbRow.book_cover,
            bookAuthor: dbRow.book_author,
            chapterNumber: dbRow.chapter_number,
            progressPercent: (dbRow.progress_percent as number) / 100, // 0..100 to 0..1
            visitedAt: dbRow.visited_at,
          };
          break;
        case "user-setting":
          current = {
            settingKey: dbRow.setting_key,
            settingValue: dbRow.setting_value,
            clientMutatedAt: dbRow.updated_at,
          };
          break;
      }
    }

    if (status === "conflict") {
      if (serverRevision === null) throw new SyncTransportError("contract", "Conflict status must contain server revision", 502);
      if (!current) throw new SyncTransportError("contract", "Conflict response is missing current server snapshot", 502);
      return {
        status: "conflict",
        serverRevision,
        current,
      };
    }

    return {
      status: status as "applied" | "duplicate" | "unchanged" | "applied_and_pruned",
      serverRevision,
      current,
    };
  }

  private getClient() {
    if (!supabase) {
      throw new SyncTransportError("permanent", "Supabase client unconfigured", 500);
    }
    return supabase;
  }

  public async getSnapshotCutoff(signal: AbortSignal): Promise<string> {
    if (signal.aborted) {
      throw new SyncTransportError("aborted", "The operation was aborted.", 499);
    }
    const client = this.getClient();
    const res = await (client.rpc("get_sync_snapshot_cutoff") as ReturnType<typeof client.rpc> & { abortSignal: (s: AbortSignal) => Promise<{ data: unknown; error: { message?: string } | null; status: number }> }).abortSignal(signal);
    if (res.error) {
      if (res.status === 401) {
        throw new SyncTransportError("auth", safeErrorMessage("auth"), 401);
      }
      throw new SyncTransportError("transient", res.error.message || "Failed to fetch snapshot cutoff", res.status || 500);
    }
    if (!res.data || typeof res.data !== "string" || Number.isNaN(Date.parse(res.data))) {
      throw new SyncTransportError("contract", "Invalid snapshot cutoff returned from database", 502);
    }
    return res.data;
  }

  public async listDomainPage(
    domain: SyncDomain,
    window: { lastCompletedCutoff: string | null; currentCutoff: string },
    cursor: { updatedAt: string; id: string } | null,
    limit: number,
    signal: AbortSignal
  ): Promise<{ items: Array<{ domain: SyncDomain; entityKey: string; serverRevision: number; current: unknown; updatedAt: string; id: string }>; nextCursor: { updatedAt: string; id: string } | null; hasMore: boolean }> {
    if (signal.aborted) {
      throw new SyncTransportError("aborted", "The operation was aborted.", 499);
    }
    let tableName = "";
    switch (domain) {
      case "reading-progress": tableName = "reading_progress"; break;
      case "speech-progress": tableName = "speech_progress"; break;
      case "chapter-state": tableName = "chapter_states"; break;
      case "bookmark": tableName = "bookmarks"; break;
      case "user-setting": tableName = "user_settings"; break;
      default:
        throw new SyncTransportError("contract", "Domain does not support keyset pagination: " + domain, 400);
    }

    const client = this.getClient();

    const filterQuery = (client.from(tableName) as unknown as { select: (cols: string) => { lte: (col: string, val: string) => unknown } })
      .select("*") as unknown as Record<string, unknown>;

    let q = (filterQuery as { lte: (c: string, v: string) => Record<string, unknown> }).lte("updated_at", window.currentCutoff);

    if (window.lastCompletedCutoff) {
      q = (q as { gt: (c: string, v: string) => Record<string, unknown> }).gt("updated_at", window.lastCompletedCutoff);
    }

    if (cursor) {
      q = (q as { or: (cond: string) => Record<string, unknown> }).or(`updated_at.gt.${cursor.updatedAt},and(updated_at.eq.${cursor.updatedAt},id.gt.${cursor.id})`);
    }

    const orderedQuery = (q as { order: (c: string, o: { ascending: boolean }) => Record<string, unknown> }).order("updated_at", { ascending: true });
    const doubleOrderedQuery = (orderedQuery as { order: (c: string, o: { ascending: boolean }) => Record<string, unknown> }).order("id", { ascending: true });
    const limitedQuery = (doubleOrderedQuery as { limit: (n: number) => { abortSignal: (s: AbortSignal) => Promise<{ data: Array<Record<string, unknown>> | null; error: { message?: string } | null; status: number }> } }).limit(limit + 1);

    const res = await limitedQuery.abortSignal(signal);
    if (res.error) {
      if (res.status === 401) throw new SyncTransportError("auth", safeErrorMessage("auth"), 401);
      throw new SyncTransportError("transient", res.error.message || "Failed to list domain page", res.status || 500);
    }

    const rows = (res.data || []) as Array<Record<string, unknown>>;
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;

    const items: Array<{ domain: SyncDomain; entityKey: string; serverRevision: number; current: unknown; updatedAt: string; id: string }> = [];
    for (const dbRow of pageRows) {
      if (typeof dbRow.updated_at !== "string" || typeof dbRow.id !== "string" || typeof dbRow.server_revision !== "number") {
        throw new SyncTransportError("contract", "Database row missing required keyset/revision fields", 502);
      }

      let entityKey = "";
      let current: unknown = null;

      switch (domain) {
        case "reading-progress": {
          const payload: ReadingProgressPayload = {
            chapterId: dbRow.chapter_id as string,
            chapterNumber: dbRow.chapter_number as number,
            progressPercent: (dbRow.progress_percent as number) / 100,
            paragraphIndex: dbRow.paragraph_index as number,
            paragraphOffset: dbRow.paragraph_offset as number,
            paragraphFingerprint: dbRow.paragraph_fingerprint as string,
            clientMutatedAt: (dbRow.client_mutated_at || dbRow.updated_at) as string,
          };
          if (!validateReadingProgressPayload(payload)) {
            throw new SyncTransportError("contract", "Pulled row fails reading progress validation", 502);
          }
          entityKey = dbRow.book_id as string;
          current = { bookId: dbRow.book_id, ...payload };
          break;
        }
        case "speech-progress": {
          const payload: SpeechProgressPayload = {
            chapterId: dbRow.chapter_id as string,
            chapterNumber: dbRow.chapter_number as number,
            paragraphIndex: dbRow.paragraph_index as number,
            paragraphCount: dbRow.paragraph_count as number,
            playbackRate: dbRow.playback_rate as number,
            autoNext: dbRow.auto_next as boolean,
            voiceLocale: dbRow.voice_locale as string,
            clientMutatedAt: (dbRow.client_mutated_at || dbRow.updated_at) as string,
          };
          if (!validateSpeechProgressPayload(payload)) {
            throw new SyncTransportError("contract", "Pulled row fails speech progress validation", 502);
          }
          entityKey = dbRow.book_id as string;
          current = { bookId: dbRow.book_id, ...payload };
          break;
        }
        case "chapter-state": {
          const payload: ChapterStatePayload = {
            chapterId: dbRow.chapter_id as string,
            chapterNumber: dbRow.chapter_number as number,
            status: dbRow.status as "reading" | "completed",
          };
          if (!validateChapterStatePayload(payload)) {
            throw new SyncTransportError("contract", "Pulled row fails chapter state validation", 502);
          }
          entityKey = `${dbRow.book_id}:${dbRow.chapter_id}`;
          current = { chapterId: dbRow.chapter_id, chapterNumber: dbRow.chapter_number, status: dbRow.status, updatedAt: dbRow.updated_at };
          break;
        }
        case "bookmark": {
          const payload: BookmarkPayload = {
            bookmarkId: dbRow.id as string,
            bookId: dbRow.book_id as string,
            chapterId: dbRow.chapter_id as string,
            chapterNumber: dbRow.chapter_number as number,
            paragraphIndex: dbRow.paragraph_index as number,
            note: dbRow.note as string,
            createdAt: dbRow.created_at as string,
            isDeleted: dbRow.deleted_at !== null,
          };
          if (!validateBookmarkPayload(payload)) {
            throw new SyncTransportError("contract", "Pulled row fails bookmark validation", 502);
          }
          entityKey = dbRow.id as string;
          current = { id: dbRow.id, ...payload };
          break;
        }
        case "user-setting": {
          const payload: UserSettingPayload = {
            settingKey: dbRow.setting_key as "theme" | "fontSize" | "width" | "preferredVoiceLocale",
            settingValue: dbRow.setting_value,
            clientMutatedAt: dbRow.updated_at as string,
          };
          if (!validateUserSettingPayload(payload)) {
            throw new SyncTransportError("contract", "Pulled row fails user setting validation", 502);
          }
          entityKey = dbRow.setting_key as string;
          current = payload;
          break;
        }
      }

      items.push({
        domain,
        entityKey,
        serverRevision: dbRow.server_revision as number,
        current,
        updatedAt: dbRow.updated_at as string,
        id: dbRow.id as string,
      });
    }

    const lastItem = items.length > 0 ? items[items.length - 1] : null;
    const nextCursor = lastItem ? { updatedAt: lastItem.updatedAt, id: lastItem.id } : null;

    return { items, nextCursor, hasMore };
  }

  public async getReadingHistorySnapshot(signal: AbortSignal): Promise<Array<Record<string, unknown>>> {
    if (signal.aborted) {
      throw new SyncTransportError("aborted", "The operation was aborted.", 499);
    }
    const client = this.getClient();
    const query = (client.from("reading_history") as unknown as { select: (cols: string) => { order: (col: string, opts: { ascending: boolean }) => { limit: (n: number) => { abortSignal: (s: AbortSignal) => Promise<{ data: Array<Record<string, unknown>> | null; error: { message?: string } | null; status: number }> } } } })
      .select("*")
      .order("visited_at", { ascending: false })
      .limit(200);

    const res = await query.abortSignal(signal);
    if (res.error) {
      if (res.status === 401) throw new SyncTransportError("auth", safeErrorMessage("auth"), 401);
      throw new SyncTransportError("transient", res.error.message || "Failed to fetch reading history snapshot", res.status || 500);
    }

    const rows = (res.data || []) as Array<Record<string, unknown>>;
    const items: Array<Record<string, unknown>> = [];
    for (const dbRow of rows) {
      const payload: ReadingHistoryPayload = {
        bookTitle: dbRow.book_title as string,
        bookCover: dbRow.book_cover as string,
        bookAuthor: dbRow.book_author as string,
        chapterId: dbRow.chapter_id as string,
        chapterNumber: dbRow.chapter_number as number,
        progressPercent: (dbRow.progress_percent as number) / 100,
        visitedAt: dbRow.visited_at as string,
      };
      if (!validateReadingHistoryPayload(payload)) {
        throw new SyncTransportError("contract", "Pulled reading history row fails validation", 502);
      }
      items.push({
        bookId: dbRow.book_id,
        ...payload,
      });
    }
    return items;
  }
}
