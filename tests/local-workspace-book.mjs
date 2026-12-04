import assert from 'node:assert/strict';
import {mkdir,writeFile,stat} from 'node:fs/promises';
import {resolve,basename,join} from 'node:path';
import {conversationApp} from './helpers/conversation-app.mjs';
import {hashLocalFile} from '../server/local/activation.mjs';
if(!process.argv[2])throw Error('Pass an explicitly authorized PDF absolute path');
const path=resolve(process.argv[2]),cleanup=[],started=Date.now(),report={mode:'real local file and framework tools; fixed main adapter; no remote model',source:basename(path),size:(await stat(path)).size,tools:[],pages:[]};
const f=await conversationApp({after:fn=>cleanup.push(fn)},{respond:async({invoke})=>{
 const opened=await invoke('local.open',{path},'open-real-local-book');assert.equal(opened.state,'succeeded',JSON.stringify(opened.resultSummary));const {attachment,source}=opened.resultSummary;assert.equal(attachment.parseStatus,'ready',JSON.stringify(attachment));report.tools.push('local.open');report.digest=attachment.digest;report.pageCount=attachment.document.pageCount;
 const outline=await invoke('document.read',{path:source.path,view:'outline'},'real-book-outline');assert.equal(outline.state,'succeeded');report.tools.push('document.read:outline');report.outlineEntriesFirstPage=outline.resultSummary.outline.length;report.outlineContinuation=outline.resultSummary.nextOffset;assert.ok(Buffer.byteLength(JSON.stringify(outline.resultSummary))<=65536);
 const selected=[...new Set([1,2,Math.min(8,report.pageCount),Math.min(20,report.pageCount),...(outline.resultSummary.outline.slice(0,2).map(o=>o.page)),Math.ceil(report.pageCount/2)])];
 for(const page of selected){const r=await invoke('document.read',{path:source.path,page,length:12000},'real-book-page-'+page);assert.equal(r.state,'succeeded',JSON.stringify(r.resultSummary));assert.ok(Buffer.byteLength(JSON.stringify(r.resultSummary))<=65536);const p=r.resultSummary.pages[0];report.pages.push({physicalPage:p.page,label:p.label,status:p.status,characters:p.text.length,chineseCharacters:(p.text.match(/[\u3400-\u9fff]/g)||[]).length,hasMore:p.hasMore});}
 return 'actual local book tool acceptance completed';
}});
try{const id=(await f.create()).conversation.id;await f.service.sendMessage(id,{clientId:'actual-local-book',text:`读取 "${path}"，按目录和物理页码分析。`,attachmentIds:[]});await f.service.whenIdle(id);const s=f.service.snapshot(id);assert.equal(s.messages[0].status,'completed',JSON.stringify(s.messages[0].error));report.originalUnchanged=(await hashLocalFile(path,{blobs:f.service.attachments.blobs})).digest===report.digest;assert.equal(report.originalUnchanged,true);report.passed=true;report.durationMs=Date.now()-started;await mkdir('data/qa/local-workspace',{recursive:true});await writeFile('data/qa/local-workspace/actual-book-report.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}finally{for(const fn of cleanup.reverse())await fn();}
