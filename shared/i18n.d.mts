export type Locale='en'|'zh-CN';
export const messages:Record<string,string>;
export function normalizeLocale(value:unknown):Locale;
export function translate(key:string,values?:readonly unknown[],locale?:string):string;
export function localizeSystemText(text:string|undefined|null,locale?:string):string;
