export class CapacityGate {
  constructor(limit, maximum = 128) {
    if (!Number.isInteger(limit) || limit < 1 || limit > maximum) throw Error(`Resource limit must be 1..${maximum}`);
    this.limit = limit; this.active = new Map(); this.queue = []; this.closed = false;
  }
  acquire(key, { signal, runId } = {}) {
    return new Promise((resolve, reject) => {
      if (this.closed || signal?.aborted) return reject(new DOMException('Resource admission cancelled', 'AbortError'));
      if (this.active.has(key) || this.queue.some(item => item.key === key)) return reject(Error('Duplicate resource key'));
      const item = { key, signal, runId, resolve, reject, queuedAt: Date.now() };
      item.cancel = () => {
        const index = this.queue.indexOf(item);
        if (index >= 0) { this.queue.splice(index, 1); signal?.removeEventListener('abort', item.cancel); reject(new DOMException('Resource admission cancelled', 'AbortError')); }
      };
      signal?.addEventListener('abort', item.cancel, { once: true }); this.queue.push(item); this.drain();
    });
  }
  drain() {
    while (!this.closed && this.active.size < this.limit && this.queue.length) {
      const item = this.queue.shift(); item.signal?.removeEventListener('abort', item.cancel); this.active.set(item.key, item);
      let released = false;
      item.resolve({ waitMs: Date.now() - item.queuedAt, release: () => { if (released) return; released = true; this.active.delete(item.key); this.drain(); } });
    }
  }
  counts(runId) { return { active: [...this.active.values()].filter(x => runId === undefined || x.runId === runId).length, queued: this.queue.filter(x => runId === undefined || x.runId === runId).length, limit: this.limit }; }
  close() { this.closed = true; for (const item of this.queue.splice(0)) { item.signal?.removeEventListener('abort', item.cancel); item.reject(new DOMException('Resource gate closed', 'AbortError')); } }
}
export function createResourceGates({ models, toolLimit = 4, processLimit = 16 }) {
  const tools = new CapacityGate(toolLimit), processes = new CapacityGate(processLimit);
  return { models, tools, processes, close() { tools.close(); processes.close(); } };
}
export function gateToolHost(host, gate) {
  const inFlight = new Map();
  return { describe: context => host.describe(context), pending: context => host.pending(context), async invoke(call) {
    const key = JSON.stringify([call.scopeId, call.activationId, call.callId]);
    if (inFlight.has(key)) return inFlight.get(key).then(() => host.invoke(call));
    const promise = (async () => {
      const permit = await gate.acquire(key, { signal: call.signal });
      try { return await host.invoke(call); } finally { permit.release(); }
    })();
    inFlight.set(key, promise);
    try { return await promise; } finally { inFlight.delete(key); }
  } };
}
