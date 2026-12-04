import {normalizeLocale,localizeSystemText} from '../shared/i18n.mjs';
import {fail} from './core/contracts.mjs';

export function optionalLocale(value){
 if(value===undefined)return undefined;
 if(!['en','zh-CN'].includes(value))fail('INVALID_LOCALE','语言设置无效');
 return value;
}
export function requestLocale(req){
 const header=req?.headers?.['accept-language'];
 const first=header&&String(header).split(',')[0].split(';')[0].trim();
 return first&&first!=='*'?normalizeLocale(first):'zh-CN';
}
export function localizedErrorResponse(req,status,data){
 if(status<400||typeof data?.error!=='string')return data;
 return {...data,error:localizeSystemText(data.error,requestLocale(req))};
}
export function replyLanguageHint(value,fallback='zh-CN'){
 const language=(value??fallback)==='en'?'English':'Simplified Chinese';
 return ` Default response language: ${language}. An explicit user language request takes precedence. Preserve quoted source text, code, file paths and identifiers; do not translate them implicitly.`;
}
