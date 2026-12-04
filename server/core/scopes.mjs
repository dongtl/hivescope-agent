import { fail, required } from './contracts.mjs';
export const defaultTools = ['document.read','file.read', 'file.list', 'file.write','terminal.run', 'test.run', 'hive.delegate', 'hive.request', 'hive.submitCandidate'];
export function validateRefs(refs) {
  if (!Array.isArray(refs) || refs.length > 1000) fail('INVALID_COMMAND', 'Expected material references');
  for (const ref of refs) {
    if (!['attachment', 'artifact', 'candidate'].includes(ref?.kind) || !Number.isSafeInteger(ref.version) || ref.version < 1 || !/^[a-f0-9]{64}$/.test(ref.digest)) fail('INVALID_COMMAND', 'Invalid versioned material');
    required(ref.id, 'material id');
  }
  return refs;
}
export function sameRef(a, b) { return a.kind === b.kind && a.id === b.id && a.version === b.version && a.digest === b.digest; }
export function assertRefs(scope, refs) {
  validateRefs(refs);
  if (!scope || refs.some(ref => !scope.readRefs.some(r => sameRef(r, ref)))) fail('SCOPE_DENIED', 'Material version is outside the granted scope');
}
export function grant({ id, conversationId, executionId = null, teamId = null, parentScopeId = null, readRefs = [], writeRootRef = null, toolIds = defaultTools }) {
  validateRefs(readRefs);
  return { id, conversationId, executionId, teamId, parentScopeId, readRefs: structuredClone(readRefs), writeRootRef, toolIds: [...toolIds] };
}
export function shareRefs(snapshot, actorScope, payload, emit) {
  const request = snapshot.requests.find(r => r.id === payload.requestId);
  if (!request || request.status !== 'accepted') fail('REQUEST_NOT_ACCEPTED');
  const target = snapshot.scopes.find(s => s.id === payload.toScopeId);
  const endpoints = [request.fromTeamId, request.toTeamId];
  if (!target || target.id === actorScope.id || !endpoints.includes(target.teamId) || !endpoints.includes(actorScope.teamId)) fail('SCOPE_DENIED');
  assertRefs(actorScope, payload.refs);
  // Acceptance grants the requested evidence only, never arbitrary later material.
  if (payload.refs.some(ref => !request.evidenceRefs.some(r => sameRef(r, ref)))) fail('SCOPE_DENIED', 'Material was not part of the accepted request');
  for (const ref of payload.refs) if (!target.readRefs.some(r => sameRef(r, ref))) target.readRefs.push(structuredClone(ref));
  target.sharedRefs ??= [];
  for (const ref of payload.refs) if (!target.sharedRefs.some(r => sameRef(r, ref))) target.sharedRefs.push(structuredClone(ref));
  request.shareCompleted = request.evidenceRefs.every(ref => target.readRefs.some(r => sameRef(r, ref)));
  emit('scope.shared', { requestId: request.id, fromScopeId: actorScope.id, toScopeId: target.id, refs: payload.refs });
  return { scopeId: target.id, shared: payload.refs };
}
