import { existsSync, readFileSync, mkdirSync, writeFileSync, renameSync, openSync, closeSync, fsyncSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

const error = (code, message) => Object.assign(new Error(message), { code });
export class InputJournal {
  constructor(path) {
    this.path = path;
    mkdirSync(dirname(path), { recursive: true });
    try {
      const entries = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : [];
      if (!Array.isArray(entries) || entries.some((pair) => !Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || !pair[1] || typeof pair[1].digest !== 'string' || !['issued', 'completed', 'interrupted', 'unknown'].includes(pair[1].state)) || new Set(entries.map(([key]) => key)).size !== entries.length) throw Error('Invalid journal');
      this.values = new Map(entries);
    } catch { throw error('INPUT_JOURNAL_CORRUPT', 'Input receipts are unreadable; execution cannot be replayed safely'); }
  }
  get(id) { return structuredClone(this.values.get(id)); }
  set(id, value) {
    const next = new Map(this.values); next.set(id, structuredClone(value));
    const temp = this.path + '.' + randomUUID() + '.tmp';
    writeFileSync(temp, JSON.stringify([...next]), { flag: 'wx' });
    const file = openSync(temp, 'r+'); try { fsyncSync(file); } finally { closeSync(file); }
    renameSync(temp, this.path); this.values = next;
  }
  claim(id, input) {
    const digest = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const previous = this.values.get(id);
    if (previous) throw error(previous.digest === digest ? 'DUPLICATE_INPUT' : 'INPUT_ID_CONFLICT', 'This input ID was already admitted; inspect its receipt instead of replaying');
    this.set(id, { digest, state: 'issued', at: Date.now(), pendingEffects: [] });
  }
  finish(id, state, pendingEffects = []) { const previous = this.values.get(id); if (previous) this.set(id, { ...previous, state, pendingEffects, finishedAt: Date.now() }); }
}
