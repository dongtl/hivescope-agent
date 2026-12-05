import { randomUUID } from 'node:crypto';
import { digest } from './contracts.mjs';

export function requestSatisfied(request) {
  if(request.external)return ['rejected','resolved'].includes(request.status);
  return ['rejected', 'resolved'].includes(request.status) || (request.status === 'accepted' && (request.requestKind !== 'share' || request.shareCompleted === true));
}
export function blockingRequests(snapshot, task) {
  return snapshot.requests.filter(r => r.sourceTaskId === task.id && r.blocking && !requestSatisfied(r));
}
export function collaborationInputDigest(snapshot, task) {
  const inputs = snapshot.requests.filter(r => r.sourceTaskId === task.id).map(({ id, rounds, status, response, evidenceRefs, shareCompleted, humanAnswer }) => ({ id, rounds, status, response, evidenceRefs, shareCompleted, humanAnswer }));
  return inputs.length ? digest(inputs) : null;
}
export function wakeRequestSource(snapshot, request) {
  const source = snapshot.tasks.find(t => t.id === request.sourceTaskId);
  if (!source || ['done', 'cancelled', 'conflict'].includes(source.status)) return;
  if (requestSatisfied(request)) {
    if ((source.collaborationDigest || null) === collaborationInputDigest(snapshot, source)) return;
    source.pendingCollaborationUpdate = true;
    if (['waiting_collaboration', 'waiting_human', 'awaiting_submission'].includes(source.status)) source.status = source.held ? 'paused' : 'ready';
  } else if (['blocked', 'escalated'].includes(request.status) && source.status !== 'running') {
    source.humanRequestId = request.id; source.status = source.held ? 'paused' : 'waiting_human'; source.reason = request.question || request.message;
  }
}
const liveTask = task => !['done', 'cancelled', 'conflict'].includes(task.status);
export function coordinationNeeded(snapshot) {
  return snapshot.requests.filter(r => !r.external && r.sourceTaskId && !requestSatisfied(r) && !['blocked', 'escalated'].includes(r.status) && !snapshot.tasks.some(t => t.coordinationRequestId === r.id && liveTask(t)));
}
export function createCoordinationWork(snapshot, emit, now) {
  for (const request of coordinationNeeded(snapshot)) {
    request.coordinationDispatches = (request.coordinationDispatches || 0) + 1;
    if (request.coordinationDispatches > 8) { request.status = 'escalated'; request.question = '协商多次仍未收敛，请明确需要哪项依据或调整。'; wakeRequestSource(snapshot, request); emit('collaboration.escalated', { requestId: request.id, question: request.question }); continue; }
    const teamId = request.awaitingTeamId || request.toTeamId, team = snapshot.teams.find(t => t.id === teamId);
    const goal = `Handle collaboration request ${request.id}. Register a versioned response using hive.request commandKind=collaboration.respond. If accepting a material share, explicitly share the accepted evidence using scope.share. Do not claim to have completed the source task.`;
    const task = { id: 'task_' + randomUUID(), title: '处理协作请求', goal, teamId, scopeId: team.scopeId, purpose: 'coordination', coordinationRequestId: request.id, coordinationRound: request.rounds, preferredAgentId: team.leadId, dependencyIds: [], inputs: [], acceptance: { kind: 'coordination', requestId: request.id }, capabilities: ['hive.request'], writeHints: [], taskVersion: 1, inputDigest: digest({ goal, inputs: [], requestId: request.id, round: request.rounds }), status: 'ready', ownerId: null, attemptId: null, leaseId: null, leaseExpiresAt: null, createdAt: now };
    snapshot.tasks.push(task); emit('collaboration.work_created', { requestId: request.id, taskId: task.id, teamId, leadId: team.leadId });
  }
}
export function settleCoordination(snapshot, task, emit, now) {
  const request = snapshot.requests.find(r => r.id === task.coordinationRequestId);
  const transitioned = request && (requestSatisfied(request) || ['blocked', 'escalated'].includes(request.status) || (request.status === 'counter' && (request.awaitingTeamId || request.toTeamId) !== task.teamId));
  if (transitioned) {
    task.status = 'done'; task.outputVerified = true; task.artifactRefs = []; task.finishedAt = now;
    task.completionReceipt = { requestId: request.id, requestVersion: request.version, status: request.status, rounds: request.rounds, verifiedBy: 'core-request-transition-v1' };
    emit('collaboration.work_completed', { taskId: task.id, receipt: task.completionReceipt });
  } else {
    task.noDeliveryTurns = (task.noDeliveryTurns || 0) + 1;
    task.status = task.noDeliveryTurns < 3 ? 'ready' : 'blocked';
    task.reason = '协作请求尚未得到可核对的回应或材料共享';
    if (task.status === 'blocked' && request) { request.status = 'escalated'; request.question = task.reason; emit('collaboration.escalated', { requestId: request.id, question: request.question }); }
  }
  if (request) wakeRequestSource(snapshot, request);
}
