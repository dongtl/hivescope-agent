import { fail } from '../core/contracts.mjs';
import {Readable} from 'node:stream';
import {CsvScanner} from '../files/records.mjs';
import {numericJsonValues} from '../files/json-values.mjs';
export function parseCsv(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') { if (quoted && text[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted; }
    else if (char === ',' && !quoted) { row.push(cell); cell = ''; }
    else if ((char === '\n' || char === '\r') && !quoted) { if (char === '\r' && text[i + 1] === '\n') i++; row.push(cell); if (row.some(v => v.length)) rows.push(row); row = []; cell = ''; }
    else cell += char;
  }
  if (quoted) fail('INVALID_CSV', 'Unterminated quoted field');
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  if (!rows.length || rows.some(row => row.length !== rows[0].length)) fail('INVALID_CSV', 'Inconsistent columns');
  rows[0][0] = rows[0][0].replace(/^\uFEFF/, ''); return rows;
}
export function createCsvVerifier({ id = 'csv-summary', version = '2', readSource,openSource }) {
  return { id, version, conversationSpec:{kind:'csv-summary',description:'Independently check data-row count and sum of one numeric CSV column.',example:{kind:'csv-summary',sourceAttachmentId:'uploaded-csv-id',column:'numeric column name',outputPath:'summary.json'}},
    contract:'acceptance={verifierId:"csv-summary",sourceRef:exact original CSV MaterialRef,column:"numeric column name",outputPath:"summary.json"}. The sourceRef must be a declared input. The output JSON must contain numeric count and sum. This checker validates those numerical fields, not the semantic completeness of accompanying prose.',
    supports: (candidate, acceptance) => Boolean(acceptance.sourceRef && acceptance.column && acceptance.outputPath),
    async verify({ acceptance, readFile,openFile,signal }) {
      let source;
      try {
        source=openSource?await openSource(acceptance.sourceRef,{signal}):Readable.from([await readSource(acceptance.sourceRef)]);
        const expected=await summarizeCsv(source,acceptance.column);
        const actual=await numericJsonValues(openFile?await openFile(acceptance.outputPath):Readable.from([await readFile(acceptance.outputPath)]),{signal});
        return {passed:actual.count===expected.count&&typeof actual.sum==='number'&&Math.abs(actual.sum-expected.sum)<1e-9,expected,actual};
      } catch(error){return {passed:false,error:error.code||'INVALID_SUMMARY'};}
      finally{source?.destroy?.();}
    },
  };
}
export async function summarizeCsv(input,column){
 let header=null,cells=[],cellBytes=0,headerBytes=0,selected=-1,count=0,sum=0;const buffer=Buffer.allocUnsafe(1024*1024),decoder=new TextDecoder('utf-8',{fatal:true});
 const scanner=new CsvScanner({onRawByte:()=>{if(!header&&++headerBytes>buffer.length)fail('INVALID_CSV','Raw header exceeds parsing budget');},onByte:(b,index)=>{if(!header||index===selected){if(cellBytes>=buffer.length)fail('INVALID_CSV','Selected numeric field or header exceeds parsing budget');buffer[cellBytes++]=b;}},onCell:index=>{if(!header){if(cells.length>=65536)fail('INVALID_CSV','Too many header columns');cells.push(decoder.decode(buffer.subarray(0,cellBytes)));}else if(index===selected)cells[0]=decoder.decode(buffer.subarray(0,cellBytes));cellBytes=0;},onRow:row=>{
  if(!row.nonempty){cells=[];headerBytes=0;return;}
  if(!header){header=cells;header[0]=header[0].replace(/^\uFEFF/,'');selected=header.indexOf(column);if(selected<0)fail('INVALID_CSV');}
  else{if(row.columns!==header.length||!cells[0]?.trim())fail('INVALID_CSV');const value=Number(cells[0]);if(!Number.isFinite(value)||!Number.isFinite(sum+value))fail('INVALID_CSV');count++;sum+=value;}
  cells=[];headerBytes=0;
 }});
 for await(const chunk of input)scanner.write(chunk);scanner.finish();if(!header)fail('INVALID_CSV');return {count,sum};
}
