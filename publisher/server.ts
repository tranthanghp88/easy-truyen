import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { LocalNovelStorageProvider, type NovelStorageProvider } from "./storage";
import { publishBookCommand, BridgeError, type BridgeOptions } from "./applicationBridge";
import { verifyAuthToken, type AuthResult } from "./auth";
import type { PublishBookCommand } from "../src/publishing/contracts";

// Load environment variables from .env and .env.local files
function loadEnvFiles(): void {
  for (const file of [".env", ".env.local"]) {
    const fullPath = path.resolve(file);
    if (fs.existsSync(fullPath)) {
      const content = fs.readFileSync(fullPath, "utf-8");
      for (const line of content.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const index = trimmed.indexOf("=");
        if (index !== -1) {
          const key = trimmed.substring(0, index).trim();
          const val = trimmed.substring(index + 1).trim().replace(/^['"]|['"]$/g, "");
          if (process.env[key] === undefined) {
            process.env[key] = val;
          }
        }
      }
    }
  }
}

loadEnvFiles();

const PORT = parseInt(process.env.PUBLISHER_PORT || "3006", 10);
const STORAGE_PATH = process.env.NOVEL_LOCAL_STORAGE_PATH || ".local-storage/novels";
const ALLOWED_ORIGINS = (process.env.PUBLISHER_ALLOWED_ORIGINS || "http://localhost:3005,http://127.0.0.1:3005")
  .split(",")
  .map((o) => o.trim());


interface MultipartPart {
  name: string;
  filename?: string;
  contentType?: string;
  data: Buffer;
}


export interface PublisherServerOptions {
  storage: NovelStorageProvider;
  verifyToken?: (token: string) => Promise<AuthResult>;
  allowedOrigins?: string[];
  bridgeOptions?: Omit<BridgeOptions, "storage">;
  maxBodyBytes?: number;
}
export function parseMultipartData(body: Buffer, boundary: string): MultipartPart[] {
  if (
    boundary.length < 1 ||
    boundary.length > 200 ||
    !/^[0-9A-Za-z'()+_,\-./:=?]+$/.test(boundary)
  ) {
    throw new BridgeError(400, "INVALID_REQUEST", "Invalid multipart boundary");
  }

  const parts: MultipartPart[] = [];
  const delimiter = Buffer.from(`\r\n--${boundary}`);
  const endDelimiter = Buffer.from(`\r\n--${boundary}--`);

  const normalizedBody = Buffer.concat([Buffer.from("\r\n"), body]);
  if (normalizedBody.indexOf(endDelimiter) === -1) {
    throw new BridgeError(400, "INVALID_REQUEST", "Incomplete multipart body");
  }

  let searchIndex = 0;
  while (searchIndex < normalizedBody.length) {
    const boundaryIndex = normalizedBody.indexOf(delimiter, searchIndex);
    if (boundaryIndex === -1) break;

    if (normalizedBody.indexOf(endDelimiter, boundaryIndex) === boundaryIndex) {
      break;
    }

    const nextBoundaryIndex = normalizedBody.indexOf(delimiter, boundaryIndex + delimiter.length);
    if (nextBoundaryIndex === -1) break;

    const partRaw = normalizedBody.subarray(boundaryIndex + delimiter.length, nextBoundaryIndex);
    searchIndex = nextBoundaryIndex;

    const headerSeparatorIndex = partRaw.indexOf("\r\n\r\n");
    if (headerSeparatorIndex === -1 || headerSeparatorIndex > 16 * 1024) {
      throw new BridgeError(400, "INVALID_REQUEST", "Malformed multipart headers");
    }

    const headersRaw = partRaw.subarray(0, headerSeparatorIndex).toString("utf-8");
    const data = partRaw.subarray(headerSeparatorIndex + 4);

    let name = "";
    let filename: string | undefined;
    let contentType: string | undefined;

    const dispositionMatch = /Content-Disposition:\s*form-data;\s*name="([^"]+)"/i.exec(headersRaw);
    if (dispositionMatch) {
      name = dispositionMatch[1];
    }
    const filenameMatch = /filename="([^"]+)"/i.exec(headersRaw);
    if (!name) {
      throw new BridgeError(400, "INVALID_REQUEST", "Multipart field is missing a name");
    }

    if (filenameMatch) {
      filename = filenameMatch[1];
    }

    const contentTypeMatch = /Content-Type:\s*([^\s;]+)/i.exec(headersRaw);
    if (contentTypeMatch) {
      contentType = contentTypeMatch[1];
    }

    parts.push({
      name,
      filename,
      contentType,
      data
    });
  }

  return parts;
}

function handleCors(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  allowedOrigins: Set<string>
): boolean {
  const origin = req.headers.origin;
  if (origin && !allowedOrigins.has(origin)) {
    res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: { code: "ORIGIN_FORBIDDEN", message: "Request origin is not allowed" } }));
    return true;
  }
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Access-Control-Max-Age", "86400");
  }

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return true;
  }
  return false;
}

export function createPublisherServer(options: PublisherServerOptions): http.Server {
  const allowedOrigins = new Set(options.allowedOrigins || [
    "http://localhost:3005",
    "http://127.0.0.1:3005"
  ]);
  const authenticate = options.verifyToken || verifyAuthToken;
  const bodyLimit = options.maxBodyBytes || (10 * 1024 * 1024 + 128 * 1024);

  return http.createServer((req, res) => {
    void (async () => {
  if (handleCors(req, res, allowedOrigins)) return;

  const url = req.url || "";
  const method = req.method || "";

  if (url === "/api/publisher/health" && method === "GET") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok" }));
    return;
  }

  if (url === "/api/publisher/publish" && method === "POST") {
    // 1. Authenticate Request
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Missing or invalid authorization header" } }));
      return;
    }

    const token = authHeader.substring(7);
    const auth = await authenticate(token);
    if (!auth.isAuthenticated) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Authentication failed" } }));
      return;
    }

    if (!auth.isAdmin) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: "FORBIDDEN", message: "Only administrators can publish novels" } }));
      return;
    }

    // 2. Parse Multipart Body
    const contentType = req.headers["content-type"];
    if (!contentType || !/^multipart\/form-data(?:;|$)/i.test(contentType)) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: "INVALID_REQUEST", message: "Content-Type must be multipart/form-data" } }));
      return;
    }

    const boundaryMatch = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
    if (!boundaryMatch) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: "INVALID_REQUEST", message: "Missing boundary in Content-Type" } }));
      return;
    }
    const boundary = boundaryMatch[1] || boundaryMatch[2];

    const chunks: Buffer[] = [];
    let totalLength = 0;
    let tooLarge = false;

    req.on("data", (chunk) => {
      if (tooLarge) return;
      totalLength += chunk.length;
      if (totalLength > bodyLimit) {
        tooLarge = true;
        chunks.length = 0;
        res.writeHead(413, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { code: "PAYLOAD_TOO_LARGE", message: "Request body exceeds the allowed size" } }));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    const declaredLength = Number(req.headers["content-length"]);
    if (Number.isFinite(declaredLength) && declaredLength > bodyLimit) {
      tooLarge = true;
      res.writeHead(413, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: "PAYLOAD_TOO_LARGE", message: "Request body exceeds the allowed size" } }));
      req.resume();
    }

    req.on("end", async () => {
      if (res.writableEnded) return;

      const body = Buffer.concat(chunks);
      try {
        const parts = parseMultipartData(body, boundary);
        if (parts.some((part) => part.name !== "command" && part.name !== "cover")) {
          throw new BridgeError(400, "INVALID_REQUEST", "Multipart body contains an unsupported field");
        }
        const commandParts = parts.filter((part) => part.name === "command");
        const coverParts = parts.filter((part) => part.name === "cover");
        if (commandParts.length !== 1 || coverParts.length > 1) {
          throw new BridgeError(400, "INVALID_REQUEST", "Multipart fields must contain exactly one command and at most one cover");
        }
        const commandPart = commandParts[0];
        const coverPart = coverParts[0];

        if (commandPart.data.length > 5 * 1024 * 1024) {
          throw new BridgeError(413, "PAYLOAD_TOO_LARGE", "Publish command exceeds 5MB");
        }
        if (coverPart && coverPart.data.length > 5 * 1024 * 1024) {
          throw new BridgeError(413, "PAYLOAD_TOO_LARGE", "Cover image exceeds 5MB");
        }

        let command: PublishBookCommand;
        try {
          command = JSON.parse(commandPart.data.toString("utf-8"));
        } catch {
          throw new BridgeError(400, "INVALID_REQUEST", "Command field must contain valid JSON");
        }

        const coverBuffer = coverPart && coverPart.data.length > 0 ? coverPart.data : null;

        // Execute publish command
        const result = await publishBookCommand(command, coverBuffer, {
          storage: options.storage,
          ...options.bridgeOptions
        });

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: true, result }));

      } catch (err: unknown) {
        if (res.writableEnded) return;

        const status = err instanceof BridgeError ? err.status : 500;
        const code = err instanceof BridgeError ? err.code : "INTERNAL_ERROR";
        const message = status >= 500
          ? "Publisher service failed to process the request"
          : err instanceof Error
            ? err.message
            : "Invalid request";
        if (status >= 500) {
          console.error("[Publisher Server] Request failed", err);
        }

        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { code, message } }));
      }
    });

    return;
  }

  // Not Found
  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: { code: "NOT_FOUND", message: "Resource not found" } }));
    })().catch((err: unknown) => {
      if (res.writableEnded) return;
      const status = err instanceof BridgeError ? err.status : 500;
      const code = err instanceof BridgeError ? err.code : "INTERNAL_ERROR";
      const message = status >= 500
        ? "Publisher service failed to process the request"
        : err instanceof Error
          ? err.message
          : "Invalid request";
      if (status >= 500) {
        console.error("[Publisher Server] Request failed", err);
      }
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: { code, message } }));
    });
  });
}

const server = createPublisherServer({
  storage: new LocalNovelStorageProvider(path.resolve(STORAGE_PATH)),
  allowedOrigins: ALLOWED_ORIGINS
});

const isMainFile = process.argv[1] && (
  path.basename(process.argv[1]) === "server.ts" ||
  path.basename(process.argv[1]) === "server.js"
);

if (isMainFile && process.env.NODE_ENV !== "test" && typeof (global as any).test !== "function") {
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`[Publisher Bridge Server] Running at http://localhost:${PORT}`);
    console.log(`[Publisher Bridge Server] Local storage path: ${path.resolve(STORAGE_PATH)}`);
  });
  process.once("SIGINT", gracefulShutdown);
  process.once("SIGTERM", gracefulShutdown);
}

// Graceful Shutdown
function gracefulShutdown(): void {
  console.log("\n[Publisher Bridge Server] Shutting down gracefully...");
  server.close(() => {
    console.log("[Publisher Bridge Server] Stopped.");
    process.exit(0);
  });
}


export { server };
