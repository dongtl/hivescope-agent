import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync, openSync, fsyncSync, closeSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

/** Small local probe store. The runtime core supplies the SQLite implementation later. */
export class FileReceipts {
  constructor(path) {
    this.path = path;
    mkdirSync(dirname(path), { recursive: true });
    try {
      const entries = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : [];
      if (!Array.isArray(entries) || entries.some((entry) => !Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || !entry[1] || typeof entry[1].callId !== 'string' || typeof entry[1].digest !== 'string' || !['started', 'succeeded', 'failed', 'unknown'].includes(entry[1].state)) || new Set(entries.map(([key]) => key)).size !== entries.length) throw Error('Invalid receipt entries');
      this.values = new Map(entries);
    }
    catch { throw Object.assign(new Error('Tool receipt store is unreadable; refusing to replay effects'), { code: 'RECEIPT_STORE_CORRUPT' }); }
  }
  get(key) { const entry = this.values.get(key); return entry === undefined ? undefined : structuredClone(entry); }
  set(key, value) {
    const next = new Map(this.values); next.set(key, structuredClone(value));
    const temp = this.path + '.' + randomUUID() + '.tmp';
    writeFileSync(temp, JSON.stringify([...next]), { flag: 'wx' });
    const descriptor = openSync(temp, 'r+');
    try { fsyncSync(descriptor); } finally { closeSync(descriptor); }
    renameSync(temp, this.path);
    this.values = next;
  }
  entries() { return [...this.values.entries()].map(([key, value]) => [key, structuredClone(value)]); }
}
