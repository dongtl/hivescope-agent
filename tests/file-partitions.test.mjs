import {test} from 'node:test';
import assert from 'node:assert/strict';
import {RecordIndexer} from '../server/files/records.mjs';
import {conversationApp} from './helpers/conversation-app.mjs';
import {Readable} from 'node:stream';
import {readdir} from 'node:fs/promises';
import {join} from 'node:path';
test('CSV partitions preserve BOM, CRLF, escaped quotes and multiline records across every byte boundary',()=>{
 const bytes=Buffer.from('\uFEFFname,amount\r\n"a\r\nb",1\r\n"q""z",2\r\nc,3\r\n\r\n');const indexer=new RecordIndexer('csv',{targetBytes:5,maxRanges:4});for(const b of bytes)indexer.write(Buffer.from([b]));const index=indexer.finish();assert.equal(index.safe,true);assert.equal(index.totalRecords,3);assert.ok(index.ranges.length<=4);assert.equal(index.headerRange.offset,0);
 let cursor=index.headerRange.length;for(const r of index.ranges){assert.equal(r.offset,cursor);cursor+=r.length;}assert.equal(cursor,bytes.length);
 for(const r of index.ranges){const part=bytes.subarray(r.offset,r.offset+r.length).toString();assert.ok(!part.startsWith('b"'));}assert.deepEqual(Buffer.concat([bytes.subarray(0,index.headerRange.length),...index.ranges.map(r=>bytes.subarray(r.offset,r.offset+r.length))]),bytes);
});
test('inconsistent/unterminated CSV is not advertised safe; long records are never cut to match target',()=>{
 for(const text of ['a,b\nx\n','a,b\n"broken,2']){const p=new RecordIndexer('csv');p.write(Buffer.from(text));assert.equal(p.finish().safe,false);}
 const p=new RecordIndexer('lines',{targetBytes:8,maxRanges:4});p.write(Buffer.from('a'.repeat(100)+'\n'+'b\n'.repeat(100)));const index=p.finish();assert.equal(index.safe,true);assert.equal(index.ranges[0].length>=101,true);assert.ok(index.ranges.length<=4);
});
test('balanced misplaced quotes are unsafe but upload still retains the UTF8 original',async t=>{
 for(const text of ['name,amount\na"x",1\n','name,amount\n"a"oops,1\n','\uFEFF"name",amount\r\n"a"oops,1\r\n']){const p=new RecordIndexer('csv');for(const b of Buffer.from(text))p.write(Buffer.from([b]));assert.equal(p.finish().safe,false);}
 const f=await conversationApp(t),id=(await f.create()).conversation.id,bytes=Buffer.from('name,amount\na"x",1\n');const file=await f.service.uploadAttachment(id,{clientId:'invalid-csv',name:'bad.csv',stream:Readable.from([bytes])});assert.equal(file.parseStatus,'ready');assert.deepEqual(await f.service.attachments.readOriginal(id,file.id),bytes);
});
test('main assistant reads uploaded blobs virtually and can page record metadata without per-turn copies',async t=>{
 let materials,partition,read;
 const f=await conversationApp(t,{respond:async({value,invoke})=>{materials=value.sources;const path=value.sources[0].path;partition=await invoke('file.read',{path,view:'partitions',limit:1});read=await invoke('file.read',{path,length:12},'read-segment');return 'read';}}),id=(await f.create()).conversation.id;
 const a=await f.service.uploadAttachment(id,{clientId:'indexed-source',name:'data.csv',stream:Readable.from(['name,amount\na,1\nb,2\n'])});await f.service.sendMessage(id,{clientId:'read-index',text:'了解文件',attachmentIds:[a.id]});await f.service.whenIdle(id);
 assert.equal(partition.state,'succeeded',JSON.stringify(partition));assert.equal(partition.resultSummary.totalRecords,2);assert.equal(read.state,'succeeded');assert.ok(materials[0].size>0);
 const folders=await readdir(join(f.dataDir,'conversations/workspaces'),{withFileTypes:true});for(const folder of folders)if(folder.isDirectory())assert.deepEqual(await readdir(join(f.dataDir,'conversations/workspaces',folder.name,'source')),['index.json']);
});
