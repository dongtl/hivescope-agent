import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {conversationApp} from './helpers/conversation-app.mjs';
import {pdfFixture} from './helpers/pdf-fixture.mjs';
import {PdfDocuments} from '../server/documents/pdf.mjs';
test('real PDF attachment can be read by physical page with original page labels and outline',async t=>{
 let outline,pages;const f=await conversationApp(t,{respond:async({value,invoke})=>{const path=value.sources[0].path;outline=await invoke('document.read',{path,view:'outline'},'outline');pages=await invoke('document.read',{path,page:2,length:10},'page');return 'second page';}}),id=(await f.create()).conversation.id,bytes=pdfFixture();const a=await f.service.uploadAttachment(id,{clientId:'real-pdf',name:'中文 book.pdf',stream:Readable.from([bytes])});assert.equal(a.parseStatus,'ready');assert.equal(a.format,'pdf');assert.equal(a.document.pageCount,3);
 await f.service.sendMessage(id,{clientId:'read-the-pdf',text:'read',attachmentIds:[a.id]});await f.service.whenIdle(id);assert.equal(outline.state,'succeeded',JSON.stringify(outline));assert.equal(outline.resultSummary.outline[0].page,2);assert.equal(pages.state,'succeeded',JSON.stringify(pages));assert.equal(pages.resultSummary.pages[0].page,2);assert.equal(pages.resultSummary.pages[0].label,'ii');assert.equal(pages.resultSummary.pages[0].text,'Second pag');assert.equal(pages.resultSummary.pages[0].nextOffset,10);
 const docs=f.service.attachments.blobs.documents,rest=await docs.read(a.digest,{page:2,offset:10,length:100});assert.match(rest.pages[0].text,/e marker/);assert.equal((await docs.read(a.digest,{page:3})).pages[0].status,'needs_ocr');assert.deepEqual(await f.service.attachments.readOriginal(id,a.id),bytes);
 await assert.rejects(docs.read(a.digest,{page:0}),{code:'INVALID_DOCUMENT_RANGE'});await assert.rejects(docs.read(a.digest,{limit:9}),{code:'INVALID_DOCUMENT_RANGE'});
});
test('corrupt and encrypted PDFs preserve originals and provide actual parse errors',async t=>{
 const f=await conversationApp(t),id=(await f.create()).conversation.id;
 for(const [clientId,bytes,code] of [['invalid-pdf',Buffer.from('%PDF invalid'),'INVALID_PDF'],['locked-pdf',pdfFixture({encrypted:true}),'PDF_PASSWORD_REQUIRED']]){const a=await f.service.uploadAttachment(id,{clientId,name:clientId+'.pdf',stream:Readable.from([bytes])});assert.equal(a.parseStatus,'failed');assert.equal(a.parseError,code);assert.deepEqual(await f.service.attachments.readOriginal(id,a.id),bytes);}
});
test('document tool cannot read another conversation attachment or path supplied inside a document',async t=>{
 let denied;const f=await conversationApp(t,{respond:async({invoke})=>{denied=await invoke('document.read',{path:'C:/private.pdf'},'foreign');return 'no';}}),id=(await f.create()).conversation.id;await f.service.sendMessage(id,{clientId:'deny-pdf-path',text:'discuss'});await f.service.whenIdle(id);assert.equal(denied.state,'failed');assert.equal(denied.resultSummary.error.code,'SCOPE_DENIED');
});
test('rich PDF outlines remain readable with bounded continuation and synthetic page labels are not printed labels',async t=>{
 const f=await conversationApp(t),id=(await f.create()).conversation.id,source=pdfFixture({richOutline:true,labels:false}),a=await f.service.uploadAttachment(id,{clientId:'rich-outline-pdf',name:'rich.pdf',stream:Readable.from([source])});assert.equal(a.parseStatus,'ready');const docs=f.service.attachments.blobs.documents,metadata=await docs.inspect(a.digest);assert.ok(Buffer.byteLength(JSON.stringify(metadata))<4096);let offset=0,total=0;do{const page=await docs.read(a.digest,{view:'outline',offset});assert.ok(Buffer.byteLength(JSON.stringify(page))<=65536);assert.ok(page.outline.length>0);total+=page.outline.length;offset=page.nextOffset;}while(offset!==null);assert.equal(total,1201);assert.equal((await docs.read(a.digest,{page:2})).pages[0].label,null);
});
