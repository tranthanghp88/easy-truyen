import fs from "node:fs/promises";
import path from "node:path";
import { checksum, transferManifest, validateTransfer, type TransferPackage } from "../supabase/functions/_shared/transfer";
// Deliberately requires a concrete selected source directory and an explicit source range.
// Reads only metadata and selected chapter records; never writes to a01.
const [source, output, slug, startText, endText] = process.argv.slice(2);
const start = Number(startText), end = Number(endText);
if (!source || !output || !slug || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) throw new Error("Usage: tsx scripts/export-a01-transfer.ts SOURCE OUTPUT SLUG START_ORDER END_ORDER");
const meta = JSON.parse(await fs.readFile(path.join(source,"metadata.json"),"utf8"));
const chapters = [];
for (const filename of await fs.readdir(path.join(source,"chapters"))) {
 if (!filename.endsWith(".json")) continue;
 const c = JSON.parse(await fs.readFile(path.join(source,"chapters",filename),"utf8"));
 if (c.order < start || c.order > end) continue;
 if (c.bookId !== meta.id) throw new Error(`Chapter ${c.order}: source book identity mismatch`);
 let content: string | null = null;
 // Same resolution precedence as a01 EffectiveContentResolver.resolveForExport.
 if (["CLEANED_VI","CLEANUP_REVIEW_REQUIRED","EXPORTED"].includes(c.status) && c.cleanedVietnameseText?.trim()) content=c.cleanedVietnameseText;
 else if (["REVIEWED","EXPORTED"].includes(c.status) && c.reviewedText?.trim()) content=c.reviewedText;
 else if (c.translatedText?.trim()) content=c.translatedText;
 else if (["AI_DONE","TRANSLATED"].includes(c.status) && c.processedContent?.trim()) content=c.processedContent;
 if (!content) throw new Error(`Chapter ${c.order}: no export-ready content; no source fallback permitted`);
 const paragraphs=[content]; // Preserve source text byte-for-byte, including whitespace and CRLF.
 chapters.push({id:c.id,number:c.order,title:c.title,content:paragraphs,checksum:await checksum(paragraphs)});
}
chapters.sort((a,b)=>a.number-b.number);
if(chapters.length!==end-start+1) throw new Error("Selected chapter range is incomplete");
if (!Number.isSafeInteger(meta.version) || meta.version<1) throw new Error("Missing authoritative source version");
const pkg: TransferPackage={schemaVersion:"a01-a05/1",source:{application:"a01",bookId:meta.id,revision:String(meta.version),exportedAt:new Date().toISOString(),kind:"real"},book:{id:meta.id,slug,title:meta.title,author:meta.author,description:"",status:"ongoing",tags:[]},chapters,manifestChecksum:""};
pkg.manifestChecksum=await checksum(transferManifest(pkg));await validateTransfer(pkg);
await fs.mkdir(path.dirname(path.resolve(output)),{recursive:true});
await fs.writeFile(output,JSON.stringify(pkg),{encoding:"utf8",flag:"wx"});
console.log(JSON.stringify({id:pkg.book.id,title:pkg.book.title,chapters:chapters.length,checksum:pkg.manifestChecksum,output}));
