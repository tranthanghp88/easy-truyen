import assert from "node:assert/strict";
import test from "node:test";
import { deleteBook, PublisherClientError } from "../../src/services/publisherClient";

test("deleteBook sends authenticated revision-guarded request and verifies identity", async () => {
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async(input,init)=>{const body=JSON.parse(String(init?.body));assert.equal(String(input),"/api/publisher/delete");assert.equal(init?.method,"POST");assert.equal((init?.headers as Record<string,string>).Authorization,"Bearer admin-token");assert.equal(body.bookId,"book-1");assert.equal(body.expectedRevision,7);return new Response(JSON.stringify({result:{requestId:body.requestId,bookId:"book-1",slug:"book-one",revision:7,status:"deleted"}}),{status:200,headers:{"Content-Type":"application/json"}});};
  try { assert.equal((await deleteBook("book-1",7,"admin-token")).status,"deleted"); } finally { globalThis.fetch=originalFetch; }
});

test("deleteBook rejects a conflict result", async () => {
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async(_input,init)=>{const body=JSON.parse(String(init?.body));return new Response(JSON.stringify({result:{requestId:body.requestId,bookId:"book-1",slug:"book-one",revision:8,status:"conflict"}}),{status:200,headers:{"Content-Type":"application/json"}});};
  try { await assert.rejects(deleteBook("book-1",7,"admin-token"),(error:unknown)=>error instanceof PublisherClientError&&error.code==="CONFLICT"); } finally { globalThis.fetch=originalFetch; }
});
