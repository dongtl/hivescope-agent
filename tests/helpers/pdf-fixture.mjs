import {spawnSync} from 'node:child_process';
import {harnessPython} from '../../server/harness.mjs';
export function pdfFixture({encrypted=false,richOutline=false,labels=true}={}){
 const source=`import sys,json,io
from pypdf import PdfWriter
from pypdf.generic import DictionaryObject,NameObject,DecodedStreamObject
w=PdfWriter()
for text in ['First page marker','Second page marker','']:
 p=w.add_blank_page(width=300,height=300)
 font=DictionaryObject({NameObject('/Type'):NameObject('/Font'),NameObject('/Subtype'):NameObject('/Type1'),NameObject('/BaseFont'):NameObject('/Helvetica')})
 p[NameObject('/Resources')]=DictionaryObject({NameObject('/Font'):DictionaryObject({NameObject('/F1'):w._add_object(font)})})
 stream=DecodedStreamObject();stream.set_data(('BT /F1 12 Tf 30 250 Td ('+text+') Tj ET').encode())
 p[NameObject('/Contents')]=w._add_object(stream)
config=json.loads(sys.argv[1])
w.add_outline_item(title='Chapter Two',page_number=1)
if config['richOutline']:
 for n in range(1200):w.add_outline_item(title='Section '+str(n)+' '+('x'*980),page_number=1)
if config['labels']:w.set_page_label(0,2,style='/r')
if json.loads(sys.argv[1])['encrypted']:w.encrypt('fixture-password')
buffer=io.BytesIO();w.write(buffer);sys.stdout.buffer.write(buffer.getvalue())
`;
 const result=spawnSync(harnessPython(),['-c',source,JSON.stringify({encrypted,richOutline,labels})],{windowsHide:true,maxBuffer:8*1024**2});if(result.status!==0)throw Error(result.stderr.toString());return result.stdout;
}
