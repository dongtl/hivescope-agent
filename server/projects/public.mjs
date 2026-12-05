const pick=(value,keys)=>Object.fromEntries(keys.split(' ').filter(k=>value?.[k]!==undefined).map(k=>[k,value[k]]));
export const publicMaterial=m=>pick(m,'id name path size digest format conversationId executionId sourceRef audience status grantVersion sharedAt revokedAt projectRequestId');
export const publicFact=f=>pick(f,'id text status factVersion conversationId evidenceRefs supersedesFactId createdAt confirmedAt invalidatedAt withdrawnAt');
export const publicConnection=c=>pick(c,'id name status grantVersion mode allowCommands autoApply manifestRef createdAt');
export function publicProjectOverview(state,{teams,conversations,works,feedSeq,pending}){
 return {project:pick(state.project,'id title isDefault status locale version createdAt updatedAt'),headSeq:state.headSeq,feedSeq,conversations,works,materials:state.materials.map(publicMaterial),facts:state.facts.map(publicFact),connections:state.connections.map(publicConnection),requests:state.requests.map(r=>pick(r,'id projectId from to requestKind message evidenceRefs blocking status requestVersion rounds awaitingSide createdAt response grants helperTaskId completionReceipt humanAnswer')),pending,teams:teams.map(t=>({...pick(t,'id name description status createdAt version runningCount queuedCount unknownCount'),members:t.members.map(m=>pick(m,'id projectTeamId name role createdAt version')),activities:t.activities}))};
}
