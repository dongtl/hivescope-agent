import { digest, fail } from '../core/contracts.mjs';
export class CoreToolReceipts {
  constructor(runtime) { this.runtime = runtime; }
  locate(key) {
    const [scopeId, activationId, callId] = JSON.parse(key);
    const executionId = this.runtime.repository.scopeExecutionId(scopeId);
    if (!executionId || !activationId || !callId) fail('SCOPE_DENIED');
    return { executionId, id: digest(key), scopeId, activationId, callId };
  }
  async get(key) {
    const loc = this.locate(key); return this.runtime.repository.entity('execution:' + loc.executionId, 'toolReceipt', loc.id) || undefined;
  }
  async set(key, value) {
    const loc = this.locate(key);
    if (value.scopeId !== loc.scopeId || value.activationId !== loc.activationId || value.callId !== loc.callId) fail('SCOPE_DENIED');
    this.runtime.update(loc.executionId, { kind: 'tool.receipt' }, (s, emit) => {
      const old = s.toolReceipts.find(r => r.id === loc.id), receipt = { ...structuredClone(value), id: loc.id, receiptKey: key };
      if (old) Object.assign(old, receipt); else s.toolReceipts.push(receipt);
      emit('tool.receipt', { receiptId: loc.id, activationId: loc.activationId, requestId: value.requestId, callId: loc.callId, state: value.state, tool: value.tool });
    });
  }
  async entries() { return this.runtime.repository.list('toolReceipt').map(r => [r.receiptKey, r]); }
}
