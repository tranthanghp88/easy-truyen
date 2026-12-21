import assert from "node:assert/strict";
import test from "node:test";
import { deleteBook, deleteChapter, PublisherClientError } from "../../src/services/publisherClient";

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
test("deleteChapter sends only the selected chapter with revision guard", async () => {
  const originalFetch=globalThis.fetch;
  const requestId="71000000-0000-4000-8000-000000000002";
  globalThis.fetch=async(input,init)=>{
    const body=JSON.parse(String(init?.body));
    assert.equal(String(input),"/api/publisher/delete-chapter");
    assert.equal(init?.method,"POST");
    assert.equal((init?.headers as Record<string,string>).Authorization,"Bearer admin-token");
    assert.deepEqual(body,{requestId,bookId:"book-1",chapterNumber:2,expectedRevision:7});
    return new Response(JSON.stringify({result:{requestId,bookId:"book-1",chapterNumber:2,revision:8,status:"deleted"}}),{status:200,headers:{"Content-Type":"application/json"}});
  };
  try {
    const result=await deleteChapter("book-1",2,7,"admin-token",requestId);
    assert.equal(result.status,"deleted");
    assert.equal(result.revision,8);
  } finally { globalThis.fetch=originalFetch; }
});

test("deleteChapter accepts an idempotent already-deleted result and rejects conflicts", async () => {
  const originalFetch=globalThis.fetch;
  const requestId="71000000-0000-4000-8000-000000000003";
  globalThis.fetch=async()=>new Response(JSON.stringify({result:{requestId,bookId:"book-1",chapterNumber:3,revision:8,status:"already_deleted"}}),{status:200,headers:{"Content-Type":"application/json"}});
  try { assert.equal((await deleteChapter("book-1",3,8,"admin-token",requestId)).status,"already_deleted"); } finally { globalThis.fetch=originalFetch; }

  globalThis.fetch=async()=>new Response(JSON.stringify({result:{requestId,bookId:"book-1",chapterNumber:3,revision:9,status:"conflict"}}),{status:200,headers:{"Content-Type":"application/json"}});
  try { await assert.rejects(deleteChapter("book-1",3,8,"admin-token",requestId),(error:unknown)=>error instanceof PublisherClientError&&error.code==="CONFLICT"); } finally { globalThis.fetch=originalFetch; }
});
