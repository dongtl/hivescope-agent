import {open,readFile,rename,unlink} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {digest,fail} from '../core/contracts.mjs';

// Bytes, rather than decoded strings, keep offsets exact even across UTF-8/chunk boundaries.
export class CsvScanner{
 constructor({delimiter=44,onByte=()=>{},onRawByte=()=>{},onCell=()=>{},onRow=()=>{},maxColumns=65536}={}){Object.assign(this,{delimiter,onByte,onRawByte,onCell,onRow,maxColumns,position:0,quoted:false,quotePending:false,afterQuote:false,fieldStarted:false,bomCandidate:true,cr:false,columns:1,nonempty:false,rowStart:0,cell:0});}
 byte(b){this.nonempty=true;this.onByte(b,this.cell);}
 endCell(){if(this.cell>=this.maxColumns)fail('INVALID_CSV','Too many columns');this.onCell(this.cell);this.cell++;this.fieldStarted=false;this.afterQuote=false;}
 endRow(end){this.endCell();this.onRow({offset:this.rowStart,length:end-this.rowStart,columns:this.columns,nonempty:this.nonempty});this.rowStart=end;this.columns=1;this.cell=0;this.nonempty=false;}
 write(bytes){for(const b of bytes){const pos=this.position++;
  if(this.cr){this.cr=false;if(b===10){this.onRawByte(b);this.endRow(pos+1);continue;}this.endRow(pos);}
  this.onRawByte(b);
  if(this.bomCandidate&&pos<3){if(b===[239,187,191][pos]){this.byte(b);continue;}if(pos>0)this.fieldStarted=true;this.bomCandidate=false;}
  if(this.quotePending){this.quotePending=false;if(b===34){this.byte(34);continue;}this.quoted=false;this.afterQuote=true;}
  if(this.afterQuote&&b!==this.delimiter&&b!==10&&b!==13)fail('INVALID_CSV','Unexpected bytes after a quoted field');
  if(b===34){if(this.quoted)this.quotePending=true;else{if(this.fieldStarted)fail('INVALID_CSV','Quote inside an unquoted field');this.quoted=true;this.fieldStarted=true;}continue;}
  if(!this.quoted&&b===this.delimiter){if(this.columns>=this.maxColumns)fail('INVALID_CSV','Too many columns');this.endCell();this.columns++;continue;}
  if(!this.quoted&&b===13){this.cr=true;continue;}
  if(!this.quoted&&b===10){this.endRow(pos+1);continue;}
  this.fieldStarted=true;this.byte(b);
 }}
 finish(){if(this.quotePending){this.quotePending=false;this.quoted=false;}if(this.quoted)fail('INVALID_CSV','Unterminated quoted field');if(this.cr){this.cr=false;this.endRow(this.position);}else if(this.rowStart<this.position)this.endRow(this.position);}
}
export class RecordIndexer{
 constructor(format='lines',{targetBytes=8*1024**2,maxRanges=65536}={}){if(!['csv','tsv','lines'].includes(format)||!Number.isSafeInteger(targetBytes)||targetBytes<1||!Number.isSafeInteger(maxRanges)||maxRanges<2)fail('INVALID_RECORD_INDEX');Object.assign(this,{format,targetBytes,maxRanges,ranges:[],headerRange:null,totalRecords:0,size:0,pendingStart:0,pendingRecords:0,columns:null,error:null,lineStart:0});if(format!=='lines')this.csv=new CsvScanner({delimiter:format==='tsv'?9:44,onRow:row=>this.row(row)});}
 row(row){if(!row.nonempty)return;if(this.columns===null&&this.format!=='lines'){this.columns=row.columns;this.headerRange={offset:0,length:row.offset+row.length};this.pendingStart=this.headerRange.length;return;}if(this.format!=='lines'&&row.columns!==this.columns)this.error='INVALID_CSV';this.totalRecords++;this.pendingRecords++;if(row.offset+row.length-this.pendingStart>=this.targetBytes)this.flush(row.offset+row.length);}
 flush(end){if(end<=this.pendingStart)return;this.ranges.push({offset:this.pendingStart,length:end-this.pendingStart,records:this.pendingRecords});this.pendingStart=end;this.pendingRecords=0;if(this.ranges.length>this.maxRanges){const merged=[];for(let i=0;i<this.ranges.length;i+=2){const a=this.ranges[i],b=this.ranges[i+1];merged.push(b?{offset:a.offset,length:a.length+b.length,records:a.records+b.records}:a);}this.ranges=merged;this.targetBytes*=2;}}
 write(chunk){if(this.finished)fail('INVALID_RECORD_INDEX');if(!this.error)try{if(this.csv)this.csv.write(chunk);else for(let i=0;i<chunk.length;i++)if(chunk[i]===10){const end=this.size+i+1;this.row({offset:this.lineStart,length:end-this.lineStart,nonempty:true});this.lineStart=end;}}catch(error){this.error=error.code||'INVALID_RECORD_INDEX';}this.size+=chunk.length;}
 finish(){if(this.finished)return this.finished;try{if(this.csv){if(!this.error)this.csv.finish();if(this.columns===null)this.error='INVALID_CSV';}else if(this.lineStart<this.size)this.row({offset:this.lineStart,length:this.size-this.lineStart,nonempty:true});}catch(error){this.error=error.code||'INVALID_RECORD_INDEX';}if(this.pendingRecords)this.flush(this.size);else if(this.ranges.length)this.ranges.at(-1).length=this.size-this.ranges.at(-1).offset;else if(this.size>this.pendingStart)this.flush(this.size);return this.finished={version:2,format:this.format,safe:!this.error,error:this.error,size:this.size,targetBytes:this.targetBytes,headerRange:this.headerRange,totalRecords:this.totalRecords,ranges:this.ranges};}
}
export const recordFormat=name=>/\.csv$/i.test(name)?'csv':/\.tsv$/i.test(name)?'tsv':'lines';
export async function saveRecordIndex(blobs,hash,index){const body={...index,digest:hash},value={body,checksum:digest(body)},path=blobs.path(hash)+'.'+index.format+'.index.json',temp=path+'.'+randomUUID()+'.tmp';let handle;try{handle=await open(temp,'wx');await handle.writeFile(JSON.stringify(value));await handle.sync();await handle.close();handle=null;await rename(temp,path);}finally{await handle?.close();await unlink(temp).catch(e=>{if(e.code!=='ENOENT')throw e;});}}
export async function loadRecordIndex(blobs,hash,format,{signal}={}){
 const {size}=await blobs.verify(hash,{signal}),path=blobs.path(hash)+'.'+format+'.index.json';let index;
 try{const handle=await open(path,'r');let saved;try{if((await handle.stat()).size>16*1024**2)fail('INVALID_RECORD_INDEX');saved=JSON.parse(await handle.readFile('utf8'));}finally{await handle.close();}if(saved.checksum!==digest(saved.body))fail('INVALID_RECORD_INDEX');index=saved.body;
  if(index.version===1)fail('RECORD_INDEX_REBUILD');if(index.version!==2||index.digest!==hash||index.size!==size||index.format!==format||!Array.isArray(index.ranges)||index.ranges.length>65536)fail('INVALID_RECORD_INDEX');let cursor=index.headerRange?.length||0;for(const r of index.ranges){if(r.offset!==cursor||!Number.isSafeInteger(r.length)||r.length<0)fail('INVALID_RECORD_INDEX');cursor+=r.length;}if(cursor!==size)fail('INVALID_RECORD_INDEX');
 }catch(error){if(!['ENOENT','RECORD_INDEX_REBUILD'].includes(error.code))throw error;const parser=new RecordIndexer(format,{targetBytes:blobs.policy.policy.partitionBytes});for await(const chunk of await blobs.openStream(hash,{signal}))parser.write(chunk);index=parser.finish();await saveRecordIndex(blobs,hash,index);}
 return index;
}
