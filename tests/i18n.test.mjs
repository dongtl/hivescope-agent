import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import ts from 'typescript';
import {normalizeLocale,translate,messages} from '../shared/i18n.mjs';
import {legacyEventText} from '../shared/legacy-event-text.mjs';

test('supported browser locales normalize with a predictable English fallback',()=>{
 for(const value of ['en','en-US','en-GB','fr','',undefined])assert.equal(normalizeLocale(value),'en');
 for(const value of ['zh','zh-CN','zh-Hans','zh-SG','ZH-cn'])assert.equal(normalizeLocale(value),'zh-CN');
});
test('historical event descriptions translate only recognized app templates and preserve original values',()=>{
 const event={kind:'run.created',message:'蜂巢已接收目标，分配 4 个同时在线名额'};
 assert.equal(legacyEventText(event,'en'),'Goal received; allocated 4 online slots');assert.equal(legacyEventText(event,'zh-CN'),event.message);
 const task={kind:'task.created',message:'用户自定义名称，等待前置交付'};assert.equal(legacyEventText(task,'en'),'用户自定义名称: awaiting prerequisite delivery');
 assert.equal(legacyEventText({...event,kind:'chat.message'},'en'),event.message);assert.equal(legacyEventText({kind:'task.question',message:'原始问题'},'en'),'原始问题');assert.equal(legacyEventText({kind:'unrecognized',message:'原始内容'},'en'),'原始内容');
});

test('every explicit UI message exists and untranslated Chinese does not escape into product source',async()=>{
 const files=[];async function scan(dir){for(const entry of await readdir(dir,{withFileTypes:true})){const path=join(dir,entry.name);if(entry.isDirectory())await scan(path);else if(/\.tsx?$/.test(entry.name))files.push(path);}}await scan('web');
 let count=0;const missing=[];
 for(const path of files){const text=await readFile(path,'utf8'),source=ts.createSourceFile(path,text,99,true,path.endsWith('tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS);function visit(node){
  if(ts.isCallExpression(node)&&node.expression.getText(source)==='tr'&&ts.isStringLiteral(node.arguments[0])){count++;if(!Object.hasOwn(messages,node.arguments[0].text))missing.push(path+': '+node.arguments[0].text);}
  if(!path.endsWith('i18n.tsx')&&(ts.isStringLiteralLike(node)||ts.isJsxText(node))&&/[\u4e00-\u9fff]/.test(node.text))missing.push(path+': untranslated '+node.text);
  if(!path.endsWith('i18n.tsx')&&ts.isJsxText(node)&&/[A-Za-z]{3}/.test(node.text)&&node.text.trim()!=='HiveScope Agent')missing.push(path+': fixed English outside catalog '+node.text.trim());
  ts.forEachChild(node,visit);
 }visit(source);}
 assert.deepEqual(missing,[]);assert.ok(count>1000,'all current and historical views are audited');
});
test('UI translations interpolate original user values without translating them',()=>{
 assert.equal(translate('New chat',[],'zh-CN'),'新对话');
 assert.equal(translate('New chat',[],'en'),'New chat');
 const original='新对话 / user-created task';
 assert.equal(translate('Open work {0}',[original],'en'),'Open work '+original);
 assert.equal(translate('Open work {0}',[original],'zh-CN'),'打开工作 '+original);
 assert.equal(translate('literal user text 新对话',[],'en'),'literal user text 新对话');
 assert.equal(original,'新对话 / user-created task');
 assert.equal(translate('Version {0}',[3],'zh-CN'),'第 3 版');
 assert.equal(translate('Total {0} · Page {1}',[101,2],'en'),'Total 101 · Page 2');
 assert.equal(translate('PDF page {0}',[4],'zh-CN'),'PDF 第 4 页');
});
test('all messages have nonempty Chinese text and the same interpolation placeholders',()=>{
 assert.ok(Object.keys(messages).length>500,'all product views need a real catalog');
 const placeholders=text=>[...text.matchAll(/\{(\d+)\}/g)].map(m=>m[1]).sort();
 for(const [key,value] of Object.entries(messages)){
  assert.equal(typeof value,'string',key);assert.ok(value.trim(),key);
  assert.deepEqual(placeholders(value),placeholders(key),key);
 }
});
