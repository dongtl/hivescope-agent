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
 return {...data,error:localizeSystemText(permissionErrors[data.code]||data.error,requestLocale(req))};
}
export function replyLanguageHint(value,fallback='zh-CN'){
 const language=(value??fallback)==='en'?'English':'Simplified Chinese';
 return ` Default response language: ${language}. An explicit user language request takes precedence. Preserve quoted source text, code, file paths and identifiers; do not translate them implicitly.`;
}

const permissionErrors={
 INVALID_PERMISSION:'Choose an available Harness permission preset.',
 PERMISSION_CONFLICT:'Permissions changed in another window. Refresh and retry.',
 PERMISSION_CHANGE_PENDING:'Wait for the permission change to be confirmed.',
 PERMISSIONS_NOT_CONNECTED:'The adapter has not connected the official permission interface.',
 PERMISSION_NOT_CONFIRMED:'Harness did not confirm the requested permission preset.',
 PERMISSION_CHANGE_INTERRUPTED:'The server restarted before confirming the permission change. Select a preset again.',
 APPROVAL_NOT_FOUND:'This approval does not belong to the current conversation.',
 APPROVAL_RESOLVED:'This request has already ended.',
 APPROVAL_STALE:'This request expired or its permission revision changed.',
 APPROVAL_UNAVAILABLE:'The original native request is no longer online.',
 INVALID_APPROVAL:'Choose allow once, reject, or cancel for this tool request.',
 INVALID_QUESTION_ANSWER:'Answer every original question using its options or your own text.',
 NATIVE_EFFECTS_NOT_FOUND:'No matching unconfirmed native operation remains.',
 EVIDENCE_REQUIRED:'Verify each actual result and provide evidence from files or logs.'
};
