import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {clientIdentity} from '../conversations/persistence.mjs';
import {digest,fail} from '../core/contracts.mjs';
import {saveJournal} from './journal.mjs';
export async function acknowledgeCommand(service,conversationId,input){
 clientIdentity(input.clientId);if(input.reviewed!==true||!/^([a-f0-9]{64})\/([a-f0-9]{64})$/.test(input.logId))fail('INVALID_COMMAND');
 const file=join(service.local.terminal.root,input.logId+'.json'),m=JSON.parse(await readFile(file,'utf8'));if(m.conversationId!==conversationId)fail('SCOPE_DENIED');if(!['unknown','acknowledged'].includes(m.state)||m.result?.stopConfirmed!==true)fail('RECONCILE_REQUIRED','请先确认遗留进程已经停止');
 const block=digest({command:m.command,cwd:m.cwd||'workspace'}),error={code:'HUMAN_REVIEWED_UNKNOWN_EFFECTS',message:'执行结果已由操作者核对；未宣称命令成功，不自动重复执行。'};
 const result=service.persistence.mutate(conversationId,'local.command_reviewed',(s,emit)=>{for(const r of s.toolReceipts.filter(r=>r.receipt.callId===m.operationId&&['started','unknown'].includes(r.receipt.state))){r.receipt.state='failed';r.receipt.finishedAt=Date.now();r.receipt.resultSummary={error};r.receipt.reconciliationProof='human-reviewed-local-command';const message=s.messages.find(message=>message.attemptId===r.receipt.requestId);if(message){message.reviewedUnknownCommands=[...new Set([...(message.reviewedUnknownCommands||[]),block])];message.status='failed';message.error=error;}}emit('local.command_reviewed',{connectionId:m.connectionId,logId:input.logId});return {reviewed:true};},{commandId:input.clientId,actor:{kind:'human',id:'local-user',scopeId:'local-command-review:'+conversationId},requestDigest:digest({logId:input.logId,reviewed:true})}).result;
 for(const id of service.persistence.load(conversationId).conversation.executionIds){const s=service.runtime.read(id);if(!s.toolReceipts.some(r=>r.callId===m.operationId&&['started','unknown'].includes(r.state)))continue;service.runtime.update(id,{kind:'tool.human_reconciled'},(state,emit)=>{for(const r of state.toolReceipts.filter(r=>r.callId===m.operationId&&['started','unknown'].includes(r.state))){r.state='failed';r.finishedAt=Date.now();r.resultSummary={error};r.reconciliationProof='human-reviewed-local-command';}emit('tool.human_reconciled',{connectionId:m.connectionId,logId:input.logId});});}
 await saveJournal(file,{...m,state:'acknowledged',reviewedAt:Date.now(),result:{...m.result,humanReviewed:true}});return result;
}
