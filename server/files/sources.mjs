import {loadRecordIndex,recordFormat} from './records.mjs';
import {fail} from '../core/contracts.mjs';
export function materialReader(blobs,materials){
 const byPath=new Map(materials.map(m=>[m.path,m]));
 return {
  async readDocument({path,...options}){const m=byPath.get(path);if(!m||!(/\.pdf$/i.test(m.name)||m.format==='pdf'))return undefined;return blobs.documents.read(m.digest,options);},
  async readVirtualFile({path,offset,length,view,cursor=0,limit=32,signal}){
   const m=byPath.get(path);if(!m)return undefined;
   if(/\.pdf$/i.test(m.name)||m.format==='pdf'){const info=await blobs.documents.inspect(m.digest,{signal});return {format:'pdf',pageCount:info.pageCount,tool:'document.read',instruction:'Use document.read with view=outline or physical page number; raw PDF is preserved.'};}
   if(view==='partitions'){const index=await loadRecordIndex(blobs,m.digest,recordFormat(m.name),{signal});return {path,size:index.size,format:index.format,safe:index.safe,error:index.error,headerRange:index.headerRange,totalRecords:index.totalRecords,targetBytes:index.targetBytes,ranges:index.ranges.slice(cursor,cursor+limit),nextCursor:cursor+limit<index.ranges.length?cursor+limit:null,totalPartitions:index.ranges.length};}
   return blobs.readTextRange(m.digest,{offset,length,signal});
  },
  async openVirtualFile(path,{signal}={}){const m=byPath.get(path);if(!m)return undefined;const {size}=await blobs.verify(m.digest,{signal});return {size,open:options=>blobs.openStream(m.digest,{...options,signal:signal&&options?.signal?AbortSignal.any([signal,options.signal]):options?.signal||signal})};},
 };
}
export const fileInstructions=' PDF sources use document.read({path,view: "outline"}) or document.read({path,page:1,offset:0,length:32768,limit:1}). Page numbers are physical, one-based; printed labels are separate. Cite source file and physical page for summaries. Continue from nextOffset/nextPage. needs_ocr is not understood text: report it honestly and request an OCR-capable tool; do not claim upload guarantees readable text. Files are shared read-only by version, never copied into each worker workspace. Large inputs: file.read {path,view:"partitions",cursor:0,limit:32} returns bounded pages of record-safe byte ranges, including CSV headerRange. Read normal text with offset/length (max64KiB). file.write supports either content (max512KiB per call) OR sourceParts:[{path,offset?,length?}] (max64), concatenated atomically into candidate/. Use headerRange plus data range for a CSV subset. Copy arbitrary bytes using sourceParts without sending them through the model. Unsafe CSV indexes must not be treated as record-safe; inspect/fix with explicit evidence. These are generic material operations, not automatic semantic task partitioning.';
