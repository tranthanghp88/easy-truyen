import assert from "node:assert/strict";
import test from "node:test";
import { checksum, transferManifest, validateTransfer, validateAttempt, type TransferPackage } from "../../supabase/functions/_shared/transfer";
import { validateReceivedNumbers } from "../../src/services/transferClient";

async function ranged(numbers: number[]): Promise<TransferPackage> {
  const chapters = await Promise.all(numbers.map(async number => {
    const content=[`Nội dung ${number}`];
    return {id:`chapter-${number}`,number,title:`Chương ${number}`,content,checksum:await checksum(content)};
  }));
  const pkg: TransferPackage={schemaVersion:"a01-a05/1",source:{application:"a01",bookId:"range-source",revision:"1",exportedAt:"2026-09-13T00:00:00Z",kind:"real"},book:{id:"range-source",slug:"range-source",title:"Range",author:"Test",description:"",status:"ongoing",tags:[]},chapters,manifestChecksum:""};
  pkg.manifestChecksum=await checksum(transferManifest(pkg)); return pkg;
}

test("partial validator accepts chapter 2001", async()=>assert.deepEqual((await validateTransfer(await ranged([2001]))).chapters.map(c=>c.number),[2001]));
test("partial validator accepts range 1991-2001", async()=>await validateTransfer(await ranged(Array.from({length:11},(_,i)=>1991+i))));
for (const [name,numbers] of [["gap",[2001,2003]],["reverse",[2,1]]] as const) {
  test(`partial validator rejects ${name}`,async()=>await assert.rejects(validateTransfer(await ranged([...numbers]))));
}
test("partial validator rejects duplicate number",async()=>{const p=await ranged([2,3]);p.chapters[1].number=2;p.manifestChecksum=await checksum(transferManifest(p));await assert.rejects(validateTransfer(p));});
test("partial validator rejects duplicate chapter ID",async()=>{const p=await ranged([15,16]);p.chapters[1].id=p.chapters[0].id;p.manifestChecksum=await checksum(transferManifest(p));await assert.rejects(validateTransfer(p));});
test("partial validator rejects bad checksum",async()=>{const p=await ranged([15]);p.chapters[0].content=["changed"];await assert.rejects(validateTransfer(p));});
test("new attempt must start at chapter 1 but update may start later",async()=>{const p=await ranged([2001]);await assert.rejects(validateAttempt({requestId:crypto.randomUUID(),expectedRevision:0,package:p}));await validateAttempt({requestId:crypto.randomUUID(),expectedRevision:1,package:p});});
test("received state uses manifest source numbers",async()=>{const p=await ranged([2001]);const attempt={requestId:crypto.randomUUID(),expectedRevision:1,package:p};assert.deepEqual(validateReceivedNumbers([2001],attempt),[2001]);assert.throws(()=>validateReceivedNumbers([1],attempt));});
