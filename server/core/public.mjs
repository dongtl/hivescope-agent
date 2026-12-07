const fields = {
  execution: 'id conversationId locale goal mode status reason attentionTaskIds createdAt finishedAt version',
  team: 'id name description projectTeamId parentId leadId scopeId status createdAt version',
  agent: 'id name role observedNative nativeSessionId parentNativeSessionId parentAgentId nativeRootAgentId nativeStatus lastObservedAt projectMemberId teamId status taskId createdAt retiredAt retiredReason lostAt reason version',
  task: 'id teamId title goal status purpose chatMessageId provisionalInputs locale humanRequestId reason finishReason taskVersion ownerId preferredAgentId dependencyIds cancelledDependencyIds held outputVerified nativeStopConfirmed acceptance artifactRefs createdAt startedAt finishedAt version',
  request: 'id external projectRequestId requestVersion sourceTaskId fromTeamId toTeamId requestKind message status rounds blocking question evidenceRefs response createdAt version',
  artifact: 'id path version digest size taskId candidateId inputDigest verified status verificationId publishedAt workspaceDelta',
  artifactVersion: 'id path version artifactId artifactVersion digest size taskId candidateId inputDigest verified status verificationId publishedAt workspaceDelta',
  candidate: 'id status unverifiedReason digest files localChangeSet fence createdAt version',
  verification: 'id candidateId candidateDigest verifierId verifierVersion status result createdAt version',
  control: 'id action state target taskIds runningTaskIds createdAt version',
  message: 'id channel teamId sender text locale replyTo recipientIds materialRefs replyRequested replyHandled repliedRecipientIds replyCancelled createdAt version',
};
const select = (value, keys) => Object.fromEntries(keys.split(' ').filter(k => value?.[k] !== undefined).map(k => [k, value[k]]));
export function publicEntity(kind, body) {
  if (!body || !fields[kind]) return null;
  const value = select(body, fields[kind]);
  if(kind==='execution'&&body.discussion)value.discussion=select(body.discussion,'outcome round maxRounds');
  if (value.acceptance) value.acceptance = select(value.acceptance, 'verifierId kind description');
  if (value.fence) value.fence = select(value.fence, 'taskId taskVersion inputDigest');
  if (value.sender) value.sender = select(value.sender, 'kind id');
  if (value.response) value.response = typeof value.response==='string'?{message:value.response}:select(value.response, 'outcome message evidenceRefs');
  if (value.result) {
    const result = value.result, metrics = data => data && typeof data === 'object' ? Object.fromEntries(['count','sum'].filter(k=>Number.isFinite(data[k])).map(k=>[k,data[k]])) : undefined;
    value.result = select(result, 'passed exitCode accepted actorId');
    if(result.error)value.result.error=/^[A-Z][A-Z0-9_]{0,79}$/.test(result.error)?result.error:'VERIFICATION_FAILED';
    for(const key of ['expected','actual'])if(metrics(result[key]))value.result[key]=metrics(result[key]);
    if(typeof result.reason==='string'&&result.accepted!==undefined)value.result.reason=result.reason.slice(0,2000);
  }
  return JSON.parse(JSON.stringify(value));
}
export function publicChanges(changes) { return changes.filter(c => fields[c.kind]).map(c => ({ kind: c.kind, id: c.id, version: c.version, body: publicEntity(c.kind, c.body) })); }
export function publicEvent(event) {
  const data = select(event.data || {}, 'projectId projectTeamId projectConnectionId materialId factId grantVersion requestVersion executionId conversationId connectionId applyId manifestRef fileCount changes conversationId teamId parentId leadId agentId taskId taskIds directTaskIds affectedTaskIds messageId requestId controlId candidateId verificationId fromTeamId toTeamId fromScopeId toScopeId status state action target reason error finishReason confirmed restored outcome text refs files publicChanges');
  if (event.data?.activity) {
    const activity = event.data.activity;
    data.activity = { kind: activity.kind, at: activity.at, data: select(activity.data || {}, 'tool callId state outcome errorCode nativeType durationMs nativeSeq text childSessionId parentSessionId originSessionId name') };
  }
  const hidden = /^(?:session\.|conversation\.(?:session|checkpointed|master_configured)|tool\.receipt)/.test(event.kind);
  return { streamId: event.streamId, seq: event.seq, eventId: event.eventId || event.streamId + ':' + event.seq, at: event.at ?? event.timestamp, timestamp: event.timestamp, kind: hidden ? 'event.private' : event.kind, actor: event.actor ? select(event.actor, 'kind id') : null, causationId: event.causationId, data: hidden ? { ...(data.publicChanges ? { publicChanges: data.publicChanges } : {}) } : data };
}
