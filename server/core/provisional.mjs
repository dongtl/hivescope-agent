import {digest,fail} from './contracts.mjs';
import {sameRef,validateRefs} from './scopes.mjs';
export const candidateMaterials=c=>c.files.flatMap((file,index)=>file.workspaceDelta?[]:[{ref:{kind:'candidate',id:c.id+'-file-'+index,version:1,digest:file.digest},path:file.path,unverified:true,producerTaskId:c.fence.taskId}]);
export function grantCandidateDraft(snapshot,candidate){
 const task=snapshot.tasks.find(t=>t.id===candidate.fence.taskId),scope=snapshot.scopes.find(s=>s.id===task?.scopeId);if(!scope)return;
 for(const {ref} of candidateMaterials(candidate))if(!scope.readRefs.some(r=>sameRef(r,ref)))scope.readRefs.push(ref);
}
/** Bounded preview of explicitly granted unpublished drafts, never duplicate published outputs. */
export function scopeDrafts(snapshot,scope,limit=40){
 const refs=new Set(scope.readRefs.filter(ref=>ref.kind==='candidate').map(ref=>JSON.stringify([ref.id,ref.version,ref.digest]))),out=[];if(!refs.size)return out;
 for(let i=snapshot.candidates.length-1;i>=0&&out.length<limit;i--){const c=snapshot.candidates[i];if(c.status==='published')continue;for(const material of candidateMaterials(c)){if(refs.has(JSON.stringify([material.ref.id,material.ref.version,material.ref.digest]))&&candidateDraftReady(snapshot,material.ref))out.push(material);if(out.length===limit)break;}}
 return out.reverse();
}
export function candidateProducer(snapshot,ref){
 if(ref?.kind!=='candidate'||ref.version!==1)return null;
 const match=/^(.*)-file-(\d+)$/.exec(ref.id),candidate=match&&snapshot.candidates.find(c=>c.id===match[1]),file=candidate?.files[Number(match?.[2])];
 const producer=candidate&&snapshot.tasks.find(t=>t.id===candidate.fence.taskId);
 return candidate&&file&&producer?{candidate,file,producer}:null;
}
export function candidateDraftReady(snapshot,ref){
 const value=candidateProducer(snapshot,ref);if(!value)return false;const {candidate:c,file,producer:p}=value;
 if(file.digest!==ref.digest||file.workspaceDelta||p.nativeStopConfirmed!==true||p.contextRevoked||['running','queued','quiescing','unknown','cancelled','ready','waiting_dependencies'].includes(p.status)||['superseded','revoked'].includes(c.status))return false;
 if(['taskVersion','inputDigest','attemptId','ownerId','leaseId'].some(key=>c.fence[key]!==p[key]))return false;
 if(snapshot.toolReceipts.some(r=>r.requestId===p.attemptId&&['started','unknown'].includes(r.state)))return false;
 if(!snapshot.scopes.some(s=>s.id===p.scopeId))return false;
 const manifest={fence:c.fence,baseVersions:c.baseVersions,files:c.files,...(c.localChangeSet?{localChangeSet:c.localChangeSet}:{})};
 return digest(manifest)===c.digest;
}
export function validateProvisionalInputs(inputs,provisionalInputs){
 if(provisionalInputs===undefined)return;
 validateRefs(provisionalInputs);
 if(provisionalInputs.some(ref=>ref.kind!=='candidate'||!inputs.some(input=>sameRef(input,ref))))fail('INVALID_COMMAND','Provisional inputs must be exact candidate references in the task input set');
}
/** Draft trust is explicit and never sets verified or publication authority. */
export function provisionalInputReady(snapshot,task,ref){
 if(!task.provisionalInputs?.some(r=>sameRef(r,ref))||!task.inputs.some(r=>sameRef(r,ref))||task.contextRevoked)return false;
 if(!snapshot.scopes.find(s=>s.id===task.scopeId)?.readRefs.some(r=>sameRef(r,ref)))return false;
 const value=candidateProducer(snapshot,ref);return Boolean(value&&value.producer.id!==task.id&&candidateDraftReady(snapshot,ref));
}
export const verifiedDeliveryReady=task=>task?.status==='done'&&task.outputVerified!==false&&task.cleanupState!=='unknown';
export function draftDependenciesReady(snapshot,task){
 return task.dependencyIds.every(id=>snapshot.tasks.some(t=>t.id===id&&verifiedDeliveryReady(t))||task.provisionalInputs?.some(ref=>candidateProducer(snapshot,ref)?.producer.id===id&&provisionalInputReady(snapshot,task,ref)));
}
