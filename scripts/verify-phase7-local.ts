import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { checksum, transferManifest, type TransferPackage } from '../supabase/functions/_shared/transfer';
const cfg=JSON.parse(await fs.readFile('output/phase7/local-status.private.json','utf8'));
const url=cfg.API_URL; if(!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('LOCAL ONLY');
const admin=createClient(url,cfg.SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
const endpoint=`${url}/functions/v1/novels`;
const uid=crypto.randomUUID();const bookId=`phase7-${uid}`;const manualBook=crypto.randomUUID();const requests:string[]=[];const users:string[]=[];const passed:string[]=[];
async function account(role?:string){const email=`phase7-${crypto.randomUUID()}@example.test`;const password=crypto.randomUUID();const {data,error}=await admin.auth.admin.createUser({email,password,email_confirm:true,app_metadata:role?{role}:{}});if(error)throw error;users.push(data.user.id);const client=createClient(url,cfg.ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false}});const sign=await client.auth.signInWithPassword({email,password});if(sign.error)throw sign.error;return sign.data.session!.access_token;}
async function post(body:unknown,token:string){const res=await fetch(`${endpoint}/transfer`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify(body)});return {status:res.status,body:await res.json()};}
function rid(){const id=crypto.randomUUID();requests.push(id);return id;}
async function packageOf(count:number){const chapters=[];for(let n=1;n<=count;n++){const content=[`Synthetic ${n} — Unicode 🐉`];chapters.push({id:`${bookId}-chapter-${n}`,number:n,title:`Chapter ${n}`,content,checksum:await checksum(content)});}const p:TransferPackage={schemaVersion:'a01-a05/1',source:{application:'a01',bookId,revision:'1',exportedAt:'2026-09-11T00:00:00Z',kind:'real'},book:{id:bookId,slug:bookId,title:'Synthetic local verification',author:'Test',description:'',status:'ongoing',tags:[]},chapters,manifestChecksum:''};p.manifestChecksum=await checksum(transferManifest(p));return p;}
async function begin(p:TransferPackage,id:string,revision:number,token:string){return post({action:'begin',requestId:id,expectedRevision:revision,header:{...transferManifest(p),manifestChecksum:p.manifestChecksum}},token);}
async function stage(p:TransferPackage,id:string,revision:number,token:string){assert.equal((await begin(p,id,revision,token)).status,200);for(const chapter of p.chapters)assert.equal((await post({action:'chapter',requestId:id,chapter},token)).status,200);}
async function manual(command:unknown,token:string,cover=true){const form=new FormData();form.append('command',JSON.stringify(command));if(cover)form.append('cover',new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64')],{type:'image/png'}),'cover.png');const res=await fetch(`${endpoint}/publish`,{method:'POST',headers:{Authorization:`Bearer ${token}`},body:form});return {status:res.status,body:await res.json()};}
try{
 const token=await account('admin'),nonadmin=await account();const p=await packageOf(2);const id=rid();
 assert.equal((await begin(p,id,0,nonadmin)).status,403);assert.equal((await admin.from('publish_sessions').select('*').eq('request_id',id)).data?.length,0);passed.push('non-admin no writes');
 const bad=structuredClone(p);bad.book.title='tampered';assert.equal((await begin(bad,id,0,token)).status,400);assert.equal((await admin.from('publish_sessions').select('*').eq('request_id',id)).data?.length,0);passed.push('invalid manifest no writes');
 assert.equal((await begin(p,id,0,token)).status,200);
 assert.equal((await post({action:'chapter',requestId:id,chapter:p.chapters[0]},token)).status,200);
 assert.equal((await post({action:'commit',requestId:id},token)).status,400);passed.push('incomplete session cannot publish');
 assert.deepEqual((await begin(p,id,0,token)).body.result.received,[1]);passed.push('interrupted upload resumes');
 const changed=structuredClone(p.chapters[0]);changed.content=['changed'];assert.equal((await post({action:'chapter',requestId:id,chapter:changed},token)).status,400);passed.push('tampered chunk rejected');
 await post({action:'chapter',requestId:id,chapter:p.chapters[1]},token);
 const commit=await post({action:'commit',requestId:id},token);assert.equal(commit.status,200,JSON.stringify(commit.body));assert.equal(commit.body.result.revision,1);
 assert.deepEqual((await post({action:'commit',requestId:id},token)).body,commit.body);assert.equal((await admin.from('published_chapters').select('chapter_id').eq('book_id',bookId)).data?.length,2);passed.push('commit and exact replay atomic');
 assert.equal((await begin(p,id,1,token)).status,400);passed.push('changed request identity rejected');
 const update=rid();await stage(await packageOf(1),update,1,token);assert.equal((await post({action:'commit',requestId:update},token)).body.result.revision,2);assert.equal((await admin.from('published_chapters').select('chapter_id').eq('book_id',bookId)).data?.length,2);passed.push('update retains omitted chapters');
 const stale=rid();await stage(p,stale,1,token);assert.equal((await post({action:'commit',requestId:stale},token)).body.result.status,'conflict');passed.push('stale update cannot overwrite');
 const manifest=await (await fetch(`${endpoint}/${bookId}/manifest.json`)).json();assert.equal(manifest.revision,2);assert.equal(manifest.book.totalChapters,2);assert.equal('source_metadata' in manifest.book,false);assert.equal('cover_path' in manifest.book,false);passed.push('public manifest exposes published fields only');
 const m={requestId:rid(),mode:'create',bookId:manualBook,book:{title:`Local cover ${uid}`,author:'Test',description:'',status:'ongoing',tags:[]},chapters:[{number:1,title:'One',content:['Synthetic cover test']}]};
 const first=await manual(m,token);assert.equal(first.status,200,JSON.stringify(first.body));assert.equal(first.body.result.status,'applied');const firstObjects=(await admin.storage.from('novel-covers').list(m.requestId)).data!;assert.equal(firstObjects.length,1);
 assert.deepEqual((await manual(m,token)).body,first.body);assert.equal((await admin.storage.from('novel-covers').list(m.requestId)).data?.length,1);passed.push('cover replay creates no objects');
 assert.equal((await manual({...m,book:{...m.book,title:'Changed'}},token)).status,409);passed.push('multipart changed replay rejected');
 const replacement={...m,requestId:rid(),mode:'update',expectedRevision:1,existingBookSlug:first.body.result.slug};assert.equal((await manual(replacement,token)).body.result.revision,2);assert.equal((await admin.storage.from('novel-covers').list(m.requestId)).data?.length,0);passed.push('superseded cover removed after commit');
 const conflict={...replacement,requestId:rid()};const failed=await manual(conflict,token);assert.equal(failed.body.result.status,'conflict',JSON.stringify(failed.body));assert.equal((await admin.storage.from('novel-covers').list(conflict.requestId)).data?.length,0);assert.equal((await admin.storage.from('novel-covers').list(replacement.requestId)).data?.length,1);passed.push('conflict removes new cover retains current');
 console.log(JSON.stringify({passed:passed.length,checks:passed}));
}finally{
 // Exact IDs created by this LOCAL-only run; no broad deletes or wipes.
 for(const request of requests){const objects=(await admin.storage.from('novel-covers').list(request)).data||[];if(objects.length)await admin.storage.from('novel-covers').remove(objects.map(o=>`${request}/${o.name}`));}
 for(const table of ['publish_session_chapters','publish_sessions','publish_requests','publisher_cover_objects']){const {error}=await admin.from(table).delete().in('request_id',requests);if(error)console.error(`Cleanup failed: ${table}`);}
 await admin.from('published_books').delete().in('id',[bookId,manualBook]);for(const user of users)await admin.auth.admin.deleteUser(user);
}
