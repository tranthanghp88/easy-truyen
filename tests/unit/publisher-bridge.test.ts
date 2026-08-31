process.env.NODE_ENV = "test";
import { test } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import {
  isValidUuid,
  convertTextToParagraphs,
  validatePublishBookCommand,
  ERROR_CODES,
  type PublishBookCommand
} from "../../src/publishing/contracts";
import { LocalNovelStorageProvider } from "../../publisher/storage";
import { publishBookCommand, slugify } from "../../publisher/applicationBridge";
import { createPublisherServer } from "../../publisher/server";

test("isValidUuid - validation rules", () => {
  assert.strictEqual(isValidUuid("550e8400-e29b-41d4-a716-446655440000"), true);
  assert.strictEqual(isValidUuid("550e8400-e29b-41d4-a716-44665544000g"), false);
  assert.strictEqual(isValidUuid(""), false);
  assert.strictEqual(isValidUuid(123), false);
});

test("convertTextToParagraphs - normalizer rules", () => {
  const input = "\r\n  Paragraph 1  \r\n\r\n\r\nParagraph 2\n\n\n  \nParagraph 3\n\n";
  const output = convertTextToParagraphs(input);
  assert.deepStrictEqual(output, [
    "Paragraph 1",
    "Paragraph 2",
    "Paragraph 3"
  ]);
});

test("validatePublishBookCommand - metadata and structure validation", () => {
  const validCommand: PublishBookCommand = {
    requestId: "550e8400-e29b-41d4-a716-446655440001",
    mode: "create",
    bookId: "550e8400-e29b-41d4-a716-446655440002",
    book: {
      title: "Valid Title",
      author: "Valid Author",
      description: "Valid Description",
      status: "ongoing",
      tags: ["tag1", "tag2"]
    },
    chapters: [
      {
        number: 1,
        title: "Chapter 1",
        content: ["Paragraph 1"]
      }
    ]
  };

  // Valid command passes
  const res1 = validatePublishBookCommand(validCommand);
  assert.strictEqual(res1.isValid, true);

  // Invalid requestId UUID
  const res2 = validatePublishBookCommand({
    ...validCommand,
    requestId: "invalid-uuid"
  });
  assert.strictEqual(res2.isValid, false);
  assert.strictEqual(res2.errorCode, ERROR_CODES.INVALID_UUID);

  // Mode validation
  const res3 = validatePublishBookCommand({
    ...validCommand,
    mode: "invalid" as any
  });
  assert.strictEqual(res3.isValid, false);
  assert.strictEqual(res3.errorCode, ERROR_CODES.INVALID_MODE);

  // Empty chapters on create
  const res4 = validatePublishBookCommand({
    ...validCommand,
    chapters: []
  });
  assert.strictEqual(res4.isValid, false);
  assert.strictEqual(res4.errorCode, ERROR_CODES.EMPTY_CHAPTERS);

  // Duplicate chapter numbers
  const res5 = validatePublishBookCommand({
    ...validCommand,
    chapters: [
      { number: 1, title: "Ch 1", content: ["P1"] },
      { number: 1, title: "Ch 1 copy", content: ["P1"] }
    ]
  });
  assert.strictEqual(res5.isValid, false);
  assert.strictEqual(res5.errorCode, ERROR_CODES.DUPLICATE_CHAPTER_NUMBERS);

  const legacyUpdate = {
    ...validCommand,
    mode: "update" as const,
    bookId: "winter",
    expectedRevision: 3
  };
  assert.strictEqual(validatePublishBookCommand(legacyUpdate).isValid, true);

  const missingRevision = {
    ...legacyUpdate,
    expectedRevision: undefined
  };
  assert.strictEqual(validatePublishBookCommand(missingRevision).isValid, false);

  const legacyCreate = {
    ...validCommand,
    bookId: "winter"
  };
  assert.strictEqual(validatePublishBookCommand(legacyCreate).errorCode, ERROR_CODES.INVALID_UUID);

  const emptyParagraph = {
    ...validCommand,
    chapters: [
      {
        number: 1,
        title: "Chapter 1",
        content: ["   "]
      }
    ]
  };
  assert.strictEqual(validatePublishBookCommand(emptyParagraph).errorCode, ERROR_CODES.INVALID_CHAPTER_CONTENT);
});

test("slugify - Vietnamese accents and normalization", () => {
  assert.strictEqual(slugify("Đường Cách Mạng Tháng 8!"), "duong-cach-mang-thang-8");
  assert.strictEqual(slugify("  Truyện Hay 2026   "), "truyen-hay-2026");
});

test("publishBookCommand - create, update, collision, expectedRevision, idempotency", async (t) => {
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-storage-test-"));
  const idempotencyDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-idempotency-test-"));
  const journalDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-journal-test-"));
  const locksDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-locks-test-"));
  const storage = new LocalNovelStorageProvider(storageDir);
  const options = { storage, idempotencyDir, journalDir, locksDir };
  t.after(() => {
    for (const dir of [storageDir, idempotencyDir, journalDir, locksDir]) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // PNG magic bytes cover buffer
  const validPngCover = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x01]);
  const invalidCover = Buffer.from([0x00, 0x01, 0x02, 0x03]);

  const command1: PublishBookCommand = {
    requestId: "550e8400-e29b-41d4-a716-446655440001",
    mode: "create",
    bookId: "550e8400-e29b-41d4-a716-446655440002",
    book: {
      title: "Truyện Kiều",
      author: "Nguyễn Du",
      description: "Thơ Nôm lục bát",
      status: "completed",
      tags: ["Gia huấn", "Lục bát"]
    },
    chapters: [
      {
        number: 1,
        title: "Gặp gỡ Kim Trọng",
        content: ["Trăm năm trong cõi người ta", "Chữ tài chữ mệnh khéo là ghét nhau"]
      }
    ]
  };

  // 1. Invalid cover throws error
  await assert.rejects(
    publishBookCommand(command1, invalidCover, options),
    /Cover image must be a valid PNG or JPEG/
  );

  // 2. Missing cover on create throws error
  await assert.rejects(
    publishBookCommand(command1, null, options),
    /Cover image is required for new books/
  );

  // 3. Success Create
  const resCreate = await publishBookCommand(command1, validPngCover, options);
  assert.strictEqual(resCreate.slug, "truyen-kieu");
  assert.strictEqual(resCreate.bookId, command1.bookId);
  assert.strictEqual(resCreate.status, "applied");
  assert.strictEqual(resCreate.revision, 1);

  const duplicateBookIdCommand: PublishBookCommand = {
    ...command1,
    requestId: "550e8400-e29b-41d4-a716-446655440023",
    book: { ...command1.book, title: "A Different Slug" }
  };
  await assert.rejects(
    publishBookCommand(duplicateBookIdCommand, validPngCover, options),
    (err: any) => err.status === 409 && err.code === "CONFLICT"
  );

  // 4. Collision slug resolution: Create second book with same title
  const command2: PublishBookCommand = {
    ...command1,
    requestId: "550e8400-e29b-41d4-a716-446655440003",
    bookId: "550e8400-e29b-41d4-a716-446655440004"
  };
  const resCreate2 = await publishBookCommand(command2, validPngCover, options);
  assert.strictEqual(resCreate2.slug, "truyen-kieu-2"); // Suffix -2 resolved collision
  assert.strictEqual(resCreate2.status, "applied");

  // 5. Idempotency Key - Retry same command1
  const resRetry = await publishBookCommand(command1, validPngCover, options);
  assert.deepStrictEqual({ ...resRetry, status: "applied" }, resCreate);
  assert.strictEqual(resRetry.status, "duplicate");

  // 6. Idempotency Key - Same request ID but different payload throws 409
  const commandDiffPayload: PublishBookCommand = {
    ...command1,
    book: {
      ...command1.book,
      title: "Title Changed"
    }
  };
  await assert.rejects(
    publishBookCommand(commandDiffPayload, validPngCover, options),
    (err: any) => err.status === 409 && err.code === "CONFLICT"
  );

  const differentCover = Buffer.concat([validPngCover, Buffer.from([0x02])]);
  await assert.rejects(
    publishBookCommand(command1, differentCover, options),
    (err: any) => err.status === 409 && err.code === "CONFLICT"
  );

  // 7. Update - Success incremental chapter add
  const commandUpdate: PublishBookCommand = {
    requestId: "550e8400-e29b-41d4-a716-446655440005",
    mode: "update",
    bookId: command1.bookId,
    expectedRevision: 1,
    book: command1.book,
    chapters: [
      {
        number: 2,
        title: "Tảo mộ Đạm Tiên",
        content: ["Sè sè nấm đất bên đường", "Rầu rầu ngọn cỏ nửa vàng nửa xanh"]
      }
    ]
  };

  const resUpdate = await publishBookCommand(commandUpdate, null, options); // no new cover, preserves old cover
  assert.strictEqual(resUpdate.slug, "truyen-kieu");
  assert.strictEqual(resUpdate.revision, 2);
  assert.strictEqual(resUpdate.status, "applied");

  // Verify second chapter was written
  const manifestRaw = await storage.read("truyen-kieu/manifest.json");
  assert.ok(manifestRaw);
  const manifest = JSON.parse(manifestRaw);
  assert.strictEqual(manifest.book.totalChapters, 2);
  const catalogRaw = await storage.read(`truyen-kieu/catalog/1.${manifest.catalogChunks["1"]}.json`);
  assert.ok(catalogRaw);
  const catalog = JSON.parse(catalogRaw);
  assert.deepStrictEqual(catalog.chapters.map((chapter: { number: number }) => chapter.number), [1, 2]);
  const oldContentRaw = await storage.read(`truyen-kieu/chapters/1.${manifest.contentChunks["1"]}.json`);
  assert.ok(oldContentRaw);
  const mergedContent = JSON.parse(oldContentRaw);
  assert.ok(mergedContent.chapters["1"]);
  assert.ok(mergedContent.chapters["2"]);


  const unchangedCommand: PublishBookCommand = {
    ...commandUpdate,
    requestId: "550e8400-e29b-41d4-a716-446655440007",
    expectedRevision: 2,
    chapters: []
  };
  const unchangedResult = await publishBookCommand(unchangedCommand, null, options);
  assert.strictEqual(unchangedResult.status, "unchanged");
  assert.strictEqual(unchangedResult.revision, 2);

  const manifestAfterNoOp = JSON.parse((await storage.read("truyen-kieu/manifest.json")) || "{}");
  assert.strictEqual(manifestAfterNoOp.revision, 2);

  // 8. Update - Expected Revision Mismatch throws 409
  const commandStaleUpdate: PublishBookCommand = {
    ...commandUpdate,
    requestId: "550e8400-e29b-41d4-a716-446655440006",
    expectedRevision: 1 // Stale revision, current is 2
  };
  await assert.rejects(
    publishBookCommand(commandStaleUpdate, null, options),
    (err: any) => err.status === 409 && err.code === "CONFLICT" && err.message.includes("Revision conflict")
  );

});

test("publishBookCommand updates an existing non-UUID stable book ID", async (t) => {
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-legacy-storage-"));
  const idempotencyDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-legacy-idempotency-"));
  const journalDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-legacy-journals-"));
  const locksDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-legacy-locks-"));
  const storage = new LocalNovelStorageProvider(storageDir);
  const options = { storage, idempotencyDir, journalDir, locksDir };
  t.after(() => {
    for (const dir of [storageDir, idempotencyDir, journalDir, locksDir]) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const cover = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x01]);
  const seed: PublishBookCommand = {
    requestId: "550e8400-e29b-41d4-a716-446655440011",
    mode: "create",
    bookId: "550e8400-e29b-41d4-a716-446655440012",
    book: {
      title: "Winter Legacy",
      author: "Legacy Author",
      description: "Seed legacy identity",
      status: "ongoing",
      tags: ["legacy"]
    },
    chapters: [{ number: 1, title: "Chapter 1", content: ["First paragraph"] }]
  };
  const created = await publishBookCommand(seed, cover, options);

  const manifestKey = `${created.slug}/manifest.json`;
  const manifest = JSON.parse((await storage.read(manifestKey)) || "{}");
  manifest.book.id = "winter";
  await storage.write(manifestKey, JSON.stringify(manifest, null, 2), "application/json");

  const index = JSON.parse((await storage.read("index.json")) || "{}");
  index.books[0].id = "winter";
  await storage.write("index.json", JSON.stringify(index, null, 2), "application/json");

  const update: PublishBookCommand = {
    requestId: "550e8400-e29b-41d4-a716-446655440013",
    mode: "update",
    bookId: "winter",
    existingBookSlug: created.slug,
    expectedRevision: 1,
    book: seed.book,
    chapters: [{ number: 2, title: "Chapter 2", content: ["Second paragraph"] }]
  };
  const result = await publishBookCommand(update, null, options);
  assert.strictEqual(result.bookId, "winter");
  assert.strictEqual(result.revision, 2);
  assert.strictEqual(result.status, "applied");
});

test("publishBookCommand atomically claims concurrent identical requests", async (t) => {
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-race-storage-"));
  const idempotencyDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-race-idempotency-"));
  const journalDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-race-journals-"));
  const locksDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-race-locks-"));
  const storage = new LocalNovelStorageProvider(storageDir);
  const options = { storage, idempotencyDir, journalDir, locksDir };
  t.after(() => {
    for (const dir of [storageDir, idempotencyDir, journalDir, locksDir]) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const command: PublishBookCommand = {
    requestId: "550e8400-e29b-41d4-a716-446655440021",
    mode: "create",
    bookId: "550e8400-e29b-41d4-a716-446655440022",
    book: {
      title: "Atomic Request",
      author: "Test Author",
      description: "Concurrent request",
      status: "ongoing",
      tags: ["test"]
    },
    chapters: [{ number: 1, title: "Chapter 1", content: ["Only once"] }]
  };
  const cover = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x01]);
  const settled = await Promise.allSettled([
    publishBookCommand(command, cover, options),
    publishBookCommand(command, cover, options)
  ]);

  const applied = settled.filter(
    (entry) => entry.status === "fulfilled" && entry.value.status === "applied"
  );
  assert.strictEqual(applied.length, 1);
  for (const entry of settled) {
    if (entry.status === "fulfilled") {
      assert.ok(entry.value.status === "applied" || entry.value.status === "duplicate");
    } else {
      assert.ok(
        entry.reason instanceof Error &&
        "code" in entry.reason &&
        entry.reason.code === "REQUEST_IN_PROGRESS"
      );
    }
  }

  const index = JSON.parse((await storage.read("index.json")) || "{}");
  assert.strictEqual(index.books.length, 1);
  assert.strictEqual(index.books[0].id, command.bookId);
});

function buildMultipartBody(
  boundary: string,
  parts: { name: string; filename?: string; contentType?: string; data: string | Buffer }[]
): Buffer {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\n`));
    let headers = `Content-Disposition: form-data; name="${part.name}"`;
    if (part.filename) {
      headers += `; filename="${part.filename}"`;
    }
    headers += `\r\n`;
    if (part.contentType) {
      headers += `Content-Type: ${part.contentType}\r\n`;
    }
    headers += `\r\n`;
    chunks.push(Buffer.from(headers));
    if (typeof part.data === "string") {
      chunks.push(Buffer.from(part.data, "utf-8"));
    } else {
      chunks.push(part.data);
    }
    chunks.push(Buffer.from("\r\n"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return Buffer.concat(chunks);
}

test("HTTP Server - Health and Authenticated publishing", async (t) => {
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-http-storage-"));
  const idempotencyDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-http-idempotency-"));
  const journalDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-http-journals-"));
  const locksDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-http-locks-"));
  const server = createPublisherServer({
    storage: new LocalNovelStorageProvider(storageDir),
    allowedOrigins: ["http://127.0.0.1:3005"],
    bridgeOptions: { idempotencyDir, journalDir, locksDir },
    verifyToken: async (token: string) => {
      if (token === "valid-admin-token") return { isAuthenticated: true, isAdmin: true, userId: "admin-123" };
      if (token === "valid-user-token") return { isAuthenticated: true, isAdmin: false, userId: "user-123" };
      return { isAuthenticated: false, isAdmin: false, error: "Invalid token" };
    }
  });
  // Start server on random port
  let port = 0;
  await new Promise<void>((resolve) => {
    server.listen(0, () => {
      const addr = server.address();
      port = typeof addr === "object" && addr ? addr.port : 3006;
      resolve();
    });
  });

  t.after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    for (const dir of [storageDir, idempotencyDir, journalDir, locksDir]) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });


  const forbiddenOriginRes = await fetch(`http://localhost:${port}/api/publisher/health`, {
    headers: { Origin: "http://evil.example" }
  });
  assert.strictEqual(forbiddenOriginRes.status, 403);
  const forbiddenOriginJson = await forbiddenOriginRes.json();
  assert.strictEqual(forbiddenOriginJson.error.code, "ORIGIN_FORBIDDEN");

  // 1. Health check returns 200 for an allowed browser origin
  const healthRes = await fetch(`http://localhost:${port}/api/publisher/health`, {
    headers: { Origin: "http://127.0.0.1:3005" }
  });
  assert.strictEqual(healthRes.status, 200);
  const healthJson = await healthRes.json();
  assert.strictEqual(healthRes.headers.get("access-control-allow-origin"), "http://127.0.0.1:3005");
  assert.strictEqual(healthJson.status, "ok");

  // 2. Publish request without auth header returns 401
  const noAuthRes = await fetch(`http://localhost:${port}/api/publisher/publish`, { method: "POST" });
  assert.strictEqual(noAuthRes.status, 401);
  const noAuthJson = await noAuthRes.json();
  assert.strictEqual(noAuthJson.error.code, "UNAUTHORIZED");

  // 3. Publish request with non-admin token returns 403
  const userAuthRes = await fetch(`http://localhost:${port}/api/publisher/publish`, {
    method: "POST",
    headers: { Authorization: "Bearer valid-user-token" }
  });
  assert.strictEqual(userAuthRes.status, 403);
  const userAuthJson = await userAuthRes.json();
  assert.strictEqual(userAuthJson.error.code, "FORBIDDEN");

  // 4. Publish request with valid admin token but invalid multipart format returns 400
  const invalidBodyRes = await fetch(`http://localhost:${port}/api/publisher/publish`, {
    method: "POST",
    headers: {
      Authorization: "Bearer valid-admin-token",
      "Content-Type": "application/json"
    }
  });
  assert.strictEqual(invalidBodyRes.status, 400);

  // 5. Valid publish command via HTTP multipart upload
  const boundary = "----WebKitFormBoundary7MA4YWxkTrZu0gW";
  const command: PublishBookCommand = {
    requestId: "550e8400-e29b-41d4-a716-446655440008",
    mode: "create",
    bookId: "550e8400-e29b-41d4-a716-446655440009",
    book: {
      title: "Chinh Phụ Ngâm",
      author: "Đặng Trần Côn",
      description: "Bản dịch của Đoàn Thị Điểm",
      status: "completed",
      tags: ["Song thất lục bát"]
    },
    chapters: [
      {
        number: 1,
        title: "Khúc ra trận",
        content: ["Thuở trời đất nổi cơn gió bụi", "Khách má hồng nhiều nỗi truân chuyên"]
      }
    ]
  };

  const coverBuffer = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x01]);
  const body = buildMultipartBody(boundary, [
    { name: "command", data: JSON.stringify(command), contentType: "application/json" },
    { name: "cover", filename: "cover.png", contentType: "image/png", data: coverBuffer }
  ]);

  const publishRes = await fetch(`http://localhost:${port}/api/publisher/publish`, {
    method: "POST",
    headers: {
      Authorization: "Bearer valid-admin-token",
      "Content-Type": `multipart/form-data; boundary="${boundary}"`
    },
    body
  });

  assert.strictEqual(publishRes.status, 200);
  const publishJson = await publishRes.json();
  assert.strictEqual(publishJson.success, true);
  assert.strictEqual(publishJson.result.slug, "chinh-phu-ngam");
  assert.strictEqual(publishJson.result.status, "applied");

});
