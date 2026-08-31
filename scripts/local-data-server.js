/* eslint-disable no-useless-escape */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const PORT = 3001;
const STORAGE_PATH = process.env.NOVEL_LOCAL_STORAGE_PATH || path.resolve(".local-storage/novels");

const MIME_TYPES = {
  ".json": "application/json",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".txt": "text/plain"
};

const server = http.createServer((req, res) => {
  // CORS Headers
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { "Content-Type": "text/plain" });
    res.end("Method Not Allowed");
    return;
  }

  // Parse URL path
  const parsedUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  let pathname = parsedUrl.pathname;

  // Clean pathname to prevent traversal
  pathname = path.normalize(pathname).replace(/^(\.\.[\/\\])+/, "");

  const filePath = path.join(STORAGE_PATH, pathname);

  // Check if file is inside STORAGE_PATH
  const relative = path.relative(STORAGE_PATH, filePath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    res.writeHead(403, { "Content-Type": "text/plain" });
    res.end("Forbidden");
    return;
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not Found");
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";

    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": stats.size,
      "Cache-Control": ext === ".json" && (filePath.endsWith("index.json") || filePath.endsWith("manifest.json"))
        ? "no-cache"
        : "public, max-age=31536000, immutable"
    });

    if (req.method === "HEAD") {
      res.end();
      return;
    }

    fs.readFile(filePath, (readError, data) => {
      if (readError) {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "text/plain" });
        res.end("Internal Server Error");
      }
        return;
      }
      res.end(data);
    });
  });
});

server.listen(PORT, () => {
  console.log(`Local Novel Data Server running at http://localhost:${PORT}/`);
  console.log(`Serving files from: ${STORAGE_PATH}`);
});
