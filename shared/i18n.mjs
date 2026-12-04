import {messages} from './messages.mjs';
import {systemMessages} from './system-messages.mjs';
export {messages};

export function normalizeLocale(value){
 return typeof value==='string'&&/^zh(?:-|$)/i.test(value)?'zh-CN':'en';
}

export function translate(key,values=[],locale='en'){
 const text=normalizeLocale(locale)==='zh-CN'?(messages[key]??key):key;
 return text.replace(/\{(\d+)\}/g,(token,index)=>Number(index)<values.length?String(values[Number(index)]):token);
}

// Call only for typed application/system fields, never user text, model prose or files.
export function localizeSystemText(text,locale='en'){
 if(typeof text!=='string'||!text)return text??'';
 if(Object.hasOwn(messages,text))return translate(text,[],locale);
 const key=chineseKeys.get(text);if(key)return translate(key,[],locale);
 if(Object.hasOwn(systemMessages,text))return normalizeLocale(locale)==='en'?systemMessages[text]:text;
 const original=systemEnglishKeys.get(text);if(original)return normalizeLocale(locale)==='zh-CN'?original:text;
 for(const pattern of parameterized){
  const match=pattern.regex.exec(text);if(match){const values=[];pattern.order.forEach((index,i)=>{values[index]=match[i+1];});return translate(pattern.key,values,locale);}
 }
 return text;
}

const escape=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const chineseKeys=new Map(Object.entries(messages).map(([key,value])=>[value,key]));
const systemEnglishKeys=new Map(Object.entries(systemMessages).map(([key,value])=>[value,key]));
const parameterized=[];
for(const [key,chinese] of Object.entries(messages)){
 if(!/\{\d+\}/.test(key))continue;
 for(const source of [key,chinese]){
  const order=[];let cursor=0,regex='^';
  for(const token of source.matchAll(/\{(\d+)\}/g)){regex+=escape(source.slice(cursor,token.index))+'([\\s\\S]*?)';order.push(Number(token[1]));cursor=token.index+token[0].length;}
  regex+=escape(source.slice(cursor))+'$';parameterized.push({key,order,regex:new RegExp(regex)});
 }
}
