import {artifactPath} from '../artifacts/store.mjs';
import {fail} from '../core/contracts.mjs';
import {validateRefs,sameRef} from '../core/scopes.mjs';
export function normalizeBuiltinAcceptance(service,conversationId,id,value,inputs,resolveInput){
 if(id==='human')return {verifierId:'human',description:typeof value.description==='string'?value.description.slice(0,2000):'人工审阅成果'};
 if(id==='draft')return {kind:'draft',...(typeof value.description==='string'?{description:value.description.slice(0,2000)}:{})};
 if(id==='workspace-tests'&&(value.kind==='project-tests'||value.workspaceRef||value.workspaceAttachmentId)){
  const ref=resolveInput(value.workspaceRef||value.workspaceAttachmentId);
  if(!service.local.index.has(ref.id)||!Array.isArray(value.testPaths)||!value.testPaths.length||value.testPaths.length>100)fail('SCOPE_DENIED','项目测试必须固定到本次工作的项目快照');
  const testPaths=value.testPaths.map(artifactPath);service.local.projectTests(conversationId,ref,testPaths);return {verifierId:'workspace-tests',workspaceRef:ref,testPaths,description:value.description||'通过项目快照中的原始测试'};
 }
 if(id==='workspace-tests'){
  const attachments=service.persistence.load(conversationId).attachments;if(value.testRefs)validateRefs(value.testRefs);
  const ids=value.testAttachmentIds||value.testRefs?.map(ref=>ref.id)||[...new Set(inputs.filter(ref=>ref.kind==='attachment'&&/(?:test|spec|check)[^.]*\.(?:cjs|mjs|js)$/i.test(attachments.find(a=>a.id===ref.id)?.name||'')).map(ref=>ref.id))],testRefs=service.attachments.resolve(conversationId,ids);
  if(!testRefs.length||testRefs.some(ref=>!inputs.some(input=>sameRef(input,ref)))||value.testRefs?.some(ref=>!testRefs.some(test=>sameRef(test,ref))))fail('SCOPE_DENIED','验收测试必须是本次工作的输入资料');
  if(value.supportRefs)validateRefs(value.supportRefs);const supportIds=value.supportAttachmentIds||value.supportRefs?.map(ref=>ref.id)||[],supportRefs=service.attachments.resolve(conversationId,supportIds);
  if(supportRefs.some(ref=>!inputs.some(input=>sameRef(input,ref)))||value.supportRefs?.some(ref=>!supportRefs.some(source=>sameRef(source,ref))))fail('SCOPE_DENIED','Checker support files must be declared immutable inputs');
  return {verifierId:'workspace-tests',description:value.description||'通过上传时的原始测试',testRefs,...(supportRefs.length?{supportRefs}:{})};
 }
 if(id==='csv-summary'){
  const sourceRef=resolveInput(value.sourceRef||value.sourceAttachmentId);if(sourceRef.kind!=='attachment'||typeof value.column!=='string')fail('SCOPE_DENIED','统计来源必须是本次工作的输入资料');
  if(value.sourceRef&&value.sourceAttachmentId&&value.sourceRef.id!==value.sourceAttachmentId)fail('ACCEPTANCE_CONFLICT','The acceptance contract names different sources');
  return {verifierId:'csv-summary',sourceRef,column:value.column,outputPath:artifactPath(value.outputPath||'summary.json'),description:value.description||'核验行数与指定列合计'};
 }
 fail('UNKNOWN_VERIFIER');
}
