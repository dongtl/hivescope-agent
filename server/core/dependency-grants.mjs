import {sameRef} from './scopes.mjs';
import {descendant} from './organization.mjs';
/** An explicit sibling DAG edge authorizes only verified outputs returned to its common coordinator. */
export function reconcileDependencyGrants(snapshot,emit){
 const consumers=snapshot.tasks.filter(t=>t.parentTaskId&&t.dependencyIds.length&&!t.contextRevoked&&!['cancelled','conflict'].includes(t.status));if(!consumers.length)return;
 const tasks=new Map(snapshot.tasks.map(t=>[t.id,t])),scopes=new Map(snapshot.scopes.map(s=>[s.id,s]));
 for(const consumer of consumers){
  if(!consumer.parentTaskId||consumer.contextRevoked||['cancelled','conflict'].includes(consumer.status))continue;
  const parent=tasks.get(consumer.parentTaskId),target=scopes.get(consumer.scopeId),owner=scopes.get(parent?.scopeId);if(!parent||!target||!owner||!descendant(snapshot.teams,consumer.teamId,parent.teamId))continue;
  for(const id of consumer.dependencyIds){const producer=tasks.get(id);if(!producer||producer.parentTaskId!==parent.id||producer.status!=='done'||producer.outputVerified!==true||producer.contextRevoked||!descendant(snapshot.teams,producer.teamId,parent.teamId))continue;
   const refs=(producer.artifactRefs||[]).map(({kind,id,version,digest})=>({kind,id,version,digest})).filter(ref=>ref.kind==='artifact'&&owner.readRefs.some(r=>sameRef(r,ref))&&!target.readRefs.some(r=>sameRef(r,ref))&&snapshot.artifactVersions.some(v=>v.artifactId===ref.id&&v.artifactVersion===ref.version&&v.digest===ref.digest&&v.verified===true&&v.taskId===producer.id&&v.inputDigest===producer.inputDigest));
   if(!refs.length)continue;for(const ref of refs)target.readRefs.push(structuredClone(ref));
   emit('scope.dependency_inputs',{taskId:consumer.id,sourceTaskId:producer.id,fromScopeId:owner.id,toScopeId:target.id,refs});
  }
 }
}