import {publishablePath} from './policy.mjs';

const text=(buffer,start,end)=>buffer.subarray(start,end).toString('utf8').replace(/\0.*$/s,'');
const octal=value=>{if(!/^[0-7]*$/.test(value.trim()))throw Error('Unsupported tar number');return parseInt(value.trim()||'0',8);};
function pax(bytes){
 const out={};let cursor=0;
 while(cursor<bytes.length){
  const space=bytes.indexOf(32,cursor),length=Number(bytes.subarray(cursor,space).toString());
  if(space<cursor||!Number.isSafeInteger(length)||length<=space-cursor+1||cursor+length>bytes.length)throw Error('Invalid PAX record');
  const line=bytes.subarray(space+1,cursor+length-1).toString('utf8'),equal=line.indexOf('=');
  if(equal<1)throw Error('Invalid PAX key');out[line.slice(0,equal)]=line.slice(equal+1);cursor+=length;
 }
 return out;
}
export function readSourceTar(buffer){
 if(buffer.length>80*1024*1024)throw Error('Source archive exceeds 80 MiB budget');
 const files=[],seen=new Set();let cursor=0,attributes={};
 while(cursor+512<=buffer.length){
  const header=buffer.subarray(cursor,cursor+512);if(header.every(b=>b===0))break;
  const checksum=octal(text(header,148,156));let sum=0;for(let i=0;i<512;i++)sum+=(i>=148&&i<156)?32:header[i];
  if(sum!==checksum)throw Error('Invalid tar checksum');
  const size=octal(text(header,124,136)),type=text(header,156,157)||'0',start=cursor+512;
  if(!Number.isSafeInteger(size)||start+size>buffer.length)throw Error('Truncated tar entry');
  const bytes=buffer.subarray(start,start+size);cursor=start+Math.ceil(size/512)*512;
  if(type==='g'){pax(bytes);continue;}
  if(type==='x'){attributes=pax(bytes);continue;}
  let path=attributes.path||[text(header,345,500),text(header,0,100)].filter(Boolean).join('/');attributes={};
  if(type==='5')path=path.replace(/\/$/,'');
  if(path.startsWith('/')||path.includes('\\')||/^[a-z]:/i.test(path)||path.split('/').some(p=>!p||p==='.'||p==='..'))throw Error('Unsafe archive path');
  if(!['0','5'].includes(type))throw Error('Archive links or unsupported entry type are forbidden');
  if(!publishablePath(path,{directory:type==='5'}))throw Error('Private or excluded archive path: '+path);
  if(seen.has(path))throw Error('Duplicate archive path: '+path);seen.add(path);
  if(type==='0')files.push({path,bytes});
 }
 return files;
}
