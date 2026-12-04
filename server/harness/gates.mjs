export const requiredGateIds = ['native_multiturn_files', 'independent_verifier', 'scoped_delegation', 'inflight_interrupt', 'native_restore', 'stale_commit'];

export function makeCapabilityReport({ configuration, gates }) {
  const ids = new Set(gates.map((gate) => gate.id));
  const passed = configuration.mode === 'live' && gates.length === requiredGateIds.length && ids.size === requiredGateIds.length && requiredGateIds.every((id) => gates.some((gate) => gate.id === id && gate.status === 'pass' && Array.isArray(gate.evidenceRefs) && gate.evidenceRefs.length > 0 && gate.evidenceRefs.every((ref) => typeof ref === 'string' && ref.length > 0)));
  return { configuration, gates, passed };
}

export function assertInterruptionEvidence({ stopped, before, after, requestId }) {
  const issued = before.filter((row) => row.requestId === requestId && row.tool === 'test.run' && row.state === 'started');
  const unknown = issued.filter((row) => after.some((saved) => saved.callId === row.callId && saved.requestId === row.requestId && saved.scopeId === row.scopeId && saved.activationId === row.activationId && saved.state === 'unknown'));
  if (stopped.state !== 'interrupted' || !Array.isArray(stopped.pendingEffects) || unknown.length === 0 || unknown.some((row) => !stopped.pendingEffects.includes(row.callId)) || stopped.pendingEffects.some((id) => !unknown.some((row) => row.callId === id))) throw Object.assign(new Error('Stopped work must retain the matching durable unknown effects'), { code: 'INTERRUPTION_EVIDENCE_MISSING' });
  return { unresolvedEffectsRemainExplicit: true, unknownCallIds: unknown.map((row) => row.callId) };
}
