import assert from "node:assert/strict";
import test from "node:test";
import { checksum, transferManifest, validateTransfer, validateAttempt, type TransferPackage } from "../../supabase/functions/_shared/transfer";
async function fixture(): Promise<TransferPackage> {
 const content = ["  Tiếng Việt 🐉\r\nKhông đổi Unicode  "];
 const p: TransferPackage = {schemaVersion:"a01-a05/1",source:{application:"a01",bookId:"source-real-id",revision:"87",exportedAt:"2026-09-11T00:00:00Z",kind:"real"},book:{id:"source-real-id",slug:"synthetic-validation",title:"Synthetic",author:"Test",description:"",status:"ongoing",tags:[]},chapters:[{id:"original-chapter-id",number:1,title:"Synthetic chapter",content,checksum:await checksum(content)}],manifestChecksum:""};
 p.manifestChecksum=await checksum(transferManifest(p));return p;
}
test("transfer preserves exact source IDs and Unicode through JSON round trip",async()=>{const p=await fixture();assert.deepEqual(await validateTransfer(JSON.parse(JSON.stringify(p))),p);});
test("manifest can be validated before receiving content",async()=>{const p=await fixture();await validateTransfer({...transferManifest(p),manifestChecksum:p.manifestChecksum},true);});
const cases: [string,(p: TransferPackage)=>void][] = [
 ["unknown version",p=>{(p as any).schemaVersion="future";}],
 ["sample provenance",p=>{(p.source as any).kind="sample";}],
 ["content tampering",p=>{p.chapters[0].content[0]+="x";}],
 ["missing chapter",p=>{p.chapters=[];}],
 ["duplicate chapter ID",p=>{p.chapters.push({...p.chapters[0],number:2});}],
 ["duplicate chapter order",p=>{p.chapters.push({...p.chapters[0],id:"another"});}],
 ["reordered source",p=>{p.chapters[0].number=2;}],
 ["manifest tampering",p=>{p.book.title="changed";}],
 ["credentials field",p=>{(p as any).token="never-export";}],
 ["invalid slug",p=>{p.book.slug="../secret";}],
 ["rewritten book ID",p=>{p.book.id="another";}],
 ["oversized chapter",p=>{p.chapters[0].content=["x".repeat(1024*1024+1)];}]
];
for(const [name,change] of cases) test(`rejects ${name}`,async()=>{const p=await fixture();change(p);await assert.rejects(validateTransfer(p));});
test("attempt rejects missing request identity and revision",async()=>{const p=await fixture();await assert.rejects(validateAttempt({requestId:"x",expectedRevision:0,package:p}));await assert.rejects(validateAttempt({requestId:crypto.randomUUID(),expectedRevision:-1,package:p}));});
test("checksum includes order and source revision; canonical keys are stable",async()=>{const p=await fixture();assert.equal(await checksum({b:2,a:1}),await checksum({a:1,b:2}));const before=p.manifestChecksum;p.source.revision="88";assert.notEqual(await checksum(transferManifest(p)),before);});
