import {isAbsolute,normalize,win32} from 'node:path';
import {digest,fail} from '../core/contracts.mjs';
export function localPath(value){
 if(typeof value!=='string'||!value.trim()||/[\x00-\x1f]/.test(value)||!isAbsolute(value)&&!win32.isAbsolute(value))fail('INVALID_LOCAL_PATH','请选择或填写本机绝对路径');
 return process.platform==='win32'?win32.normalize(value.trim()):normalize(value.trim());
}
export function humanPathGrants(text){
 const values=[],paths=new Set(),standalone=[];let clean=text.replace(/```[\s\S]*?(?:```|$)/g,'').split('\n').filter(line=>!/^\s*>/.test(line)).join('\n');
 const token=value=>{try{const n=values.push(localPath(value))-1;return '\u0001'+n+'\u0002';}catch{return '';}};
 clean=clean.replace(/["`]((?:[a-z]:[\\/]|\/)[^"`\r\n]+)["`]/gi,(_,value)=>token(value)).split('\n').map(line=>/^\s*(?:[a-z]:[\\/]|\/)/i.test(line)?token(line.trim()):line).join('\n');
 const positive=/^\s*(?:(?:请帮我|帮我|请你|请|我想让你|我需要你)\s*)?(?:读取|打开|查看|分析|总结|处理|使用|read\b|open\b|inspect\b|summarize\b)/i,negative=/(?:不要|请勿|别(?:去|再)?|禁止|不能|不允许|不(?:要)?打开|do\s+not|don't|never)/i,example=/(?:例如|比如|示例|假设|example\s*:|e\.g\.)/i;
 for(const clause of clean.split(/[\n，。；！？;,!?]|\.\s+/)){const indices=[...clause.matchAll(/\u0001(\d+)\u0002/g)].map(m=>Number(m[1]));if(negative.test(clause)||example.test(clause)){standalone.length=0;continue;}if(positive.test(clause)){for(const n of indices)paths.add(values[n]);if(!indices.length&&/(?:这个|该|这些|以上|上述|this|these)/i.test(clause))for(const n of standalone)paths.add(values[n]);standalone.length=0;}else if(/^\s*(?:\u0001\d+\u0002\s*)+$/.test(clause))standalone.push(...indices);else if(clause.trim())standalone.length=0;}
 return [...paths].map(path=>({id:'path_'+digest(path),path,mode:'read'}));
}
