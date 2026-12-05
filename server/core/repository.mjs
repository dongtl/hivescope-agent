import { EventEmitter } from 'node:events';
import { migrate } from './migrations.mjs';
import { fail, stream, validateCommit } from './contracts.mjs';
import { publicChanges } from './public.mjs';
const entityKinds = ['team', 'agent', 'task', 'request', 'artifact', 'artifactVersion', 'toolReceipt', 'scope', 'candidate', 'verification', 'control', 'message'];
const plural = kind => `${kind}s`;
function immutable(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) { for (const item of Object.values(value)) immutable(item); Object.freeze(value); }
  return value;
}
export class CoreStore extends EventEmitter {
  constructor(store) { super(); this.store = store; this.db = store.db; this.snapshots = new Map(); migrate(store); this.db.exec('CREATE INDEX IF NOT EXISTS core_entity_identity ON core_entities(kind,id)'); }
  scopeExecutionId(scopeId) {
    if(typeof scopeId!=='string')return null;
    const rows=this.db.prepare("SELECT streamId FROM core_entities WHERE kind='scope' AND id=? AND body IS NOT NULL LIMIT 2").all(scopeId);
    return rows.length===1&&rows[0].streamId.startsWith('execution:')?rows[0].streamId.slice('execution:'.length):null;
  }
  head(streamId) { return this.db.prepare('SELECT headSeq FROM core_streams WHERE streamId=?').get(streamId)?.headSeq || 0; }
  receipt(scopeId, commandId, requestDigest) {
    const row = this.db.prepare('SELECT requestDigest,body FROM core_commands WHERE scopeId=? AND commandId=?').get(scopeId, commandId);
    if (!row) return null;
    if (row.requestDigest !== requestDigest) fail('IDEMPOTENCY_CONFLICT');
    return JSON.parse(row.body);
  }
  commandRecord(scopeId, commandId) {
    const row = this.db.prepare('SELECT requestDigest,body FROM core_commands WHERE scopeId=? AND commandId=?').get(scopeId, commandId);
    return row ? { requestDigest: row.requestDigest, receipt: JSON.parse(row.body) } : null;
  }
  commit(c) {
    if(this.projects)c=this.projects.prepareCommit(c);
    validateCommit(c);
    const previous = this.receipt(c.scopeId, c.commandId, c.requestDigest);
    if (previous) return previous;
    if (this.store.dirty) fail('NESTED_COMMIT', 'Core commands require the outer transaction');
    const emitted = [];
    const receipt = this.store.batch(() => {
      for (const [s, head] of Object.entries(c.expected)) if (this.head(s) !== head) fail('VERSION_CONFLICT');
      const heads = { ...c.expected };
      const lastByStream = new Map(c.events.map((event, index) => [event.streamId,index]));
      for (const [index,e] of c.events.entries()) {
        const seq=++heads[e.streamId], at=e.timestamp??Date.now();
        const changes = index === lastByStream.get(e.streamId) && e.streamId.startsWith('execution:') ? publicChanges(c.changes.filter(change=>change.streamId===e.streamId)) : [];
        const event = { ...e, seq, eventId:e.streamId+':'+seq, at, timestamp:at, causationId:e.causationId??c.commandId, data:{...e.data,...(changes.length?{publicChanges:changes}:{})} };
        const serialized = JSON.stringify(event);
        this.db.prepare('INSERT INTO core_events VALUES(?,?,?)').run(e.streamId, event.seq, serialized);
        emitted.push(JSON.parse(serialized));
      }
      for (const change of c.changes) {
        const old = this.db.prepare('SELECT version FROM core_entities WHERE streamId=? AND kind=? AND id=?').get(change.streamId, change.kind, change.id);
        if ((old?.version || 0) + 1 !== change.version) fail('VERSION_CONFLICT');
        this.db.prepare('INSERT INTO core_entities VALUES(?,?,?,?,?) ON CONFLICT(streamId,kind,id) DO UPDATE SET version=excluded.version,body=excluded.body')
          .run(change.streamId, change.kind, change.id, change.version, change.body == null ? null : JSON.stringify(change.body));
      }
      for (const [s, seq] of Object.entries(heads)) this.db.prepare('INSERT INTO core_streams VALUES(?,?) ON CONFLICT(streamId) DO UPDATE SET headSeq=excluded.headSeq').run(s, seq);
      const value = { commandId: c.commandId, result: c.result ?? null, heads };
      const serialized = JSON.stringify(value);
      this.db.prepare('INSERT INTO core_commands VALUES(?,?,?,?)').run(c.scopeId, c.commandId, c.requestDigest, serialized);
      c.transaction?.();
      this.projects?.feed.index(emitted);
      return JSON.parse(serialized);
    });
    for (const [streamId, headSeq] of Object.entries(receipt.heads)) {
      const cached = this.snapshots.get(streamId); if (!cached) continue;
      const next = { ...cached, headSeq };
      for (const change of c.changes.filter(change => change.streamId === streamId)) {
        const body = change.body == null ? null : immutable({ ...JSON.parse(JSON.stringify(change.body)), version: change.version });
        if (change.kind === 'execution') next.execution = body;
        else if (entityKinds.includes(change.kind)) {
          const key = plural(change.kind), values = [...next[key]], index = values.findIndex(value => value.id === change.id);
          if (body === null) { if (index >= 0) values.splice(index, 1); }
          else if (index >= 0) values[index] = body; else values.push(body);
          next[key] = Object.freeze(values);
        }
      }
      this.snapshots.set(streamId, Object.freeze(next));
    }
    // The committed receipt must remain successful even if an observer fails.
    for (const e of emitted) for (const listener of this.rawListeners('event')) {
      try { listener.call(this, structuredClone(e)); }
      catch (error) { this.lastObserverError = error; }
    }
    return receipt;
  }
  entity(streamId, kind, id) {
    const row = this.db.prepare('SELECT version,body FROM core_entities WHERE streamId=? AND kind=? AND id=?').get(streamId, kind, id);
    return row?.body == null ? null : { ...JSON.parse(row.body), version: row.version };
  }
  entities(streamId, kind) {
    return this.db.prepare('SELECT version,body FROM core_entities WHERE streamId=? AND kind=? AND body IS NOT NULL ORDER BY rowid').all(streamId, kind)
      .map(row => ({ ...JSON.parse(row.body), version: row.version }));
  }
  list(kind) {
    return this.db.prepare('SELECT version,body FROM core_entities WHERE kind=? AND body IS NOT NULL ORDER BY rowid DESC').all(kind)
      .map(row => ({ ...JSON.parse(row.body), version: row.version }));
  }
  loadConversation(id) {
    const s = stream('conversation', id), conversation = this.entity(s, 'conversation', id);
    return conversation ? { conversation, messages: this.entities(s, 'message'), attachments: this.entities(s, 'attachment'), headSeq: this.head(s) } : null;
  }
  loadExecution(id) {
    const value = this.readExecution(id); return value ? structuredClone(value) : null;
  }
  readExecution(id) {
    const key = stream('execution', id), cached = this.snapshots.get(key); if (cached) return cached;
    const s = stream('execution', id), execution = this.entity(s, 'execution', id);
    if (!execution) return null;
    const snapshot = immutable({ execution, ...Object.fromEntries(entityKinds.map(k => [plural(k), this.entities(s, k)])), headSeq: this.head(s) });
    this.snapshots.set(key, snapshot); return snapshot;
  }
  listEvents({ streamId, after = 0, limit = 500 }) {
    return this.db.prepare('SELECT body FROM core_events WHERE streamId=? AND seq>? ORDER BY seq LIMIT ?').all(streamId, after, Math.min(5000, Math.max(1, limit))).map(r => JSON.parse(r.body));
  }
}
