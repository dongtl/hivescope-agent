import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';

export class Store {
  constructor(file) {
    this.file = file;
    // Hold an OS-released SQLite lock for the coordinator's lifetime.
    this.owner = new DatabaseSync(join(dirname(file), 'coordinator.sqlite'));
    try {
      this.owner.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE;');
    } catch (error) {
      this.owner.close();
      if (error.errcode === 5) throw Error('已有蜂巢服务在使用该数据目录');
      throw error;
    }
    try {
      this.db = new DatabaseSync(file);
      this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, updated INTEGER NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events(run TEXT NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(run, seq));
      CREATE TABLE IF NOT EXISTS run_inputs(run TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS run_entities(run TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(run,kind,id));
      CREATE INDEX IF NOT EXISTS chat_by_channel ON events(run,json_extract(body,'$.data.channel'),seq) WHERE json_extract(body,'$.kind')='chat.message';
      CREATE UNIQUE INDEX IF NOT EXISTS chat_by_client ON events(run,json_extract(body,'$.data.clientId')) WHERE json_extract(body,'$.data.clientId') IS NOT NULL;
    `);
      this.stats = {
        events: 0,
        snapshots: 0,
        commits: 0,
        entityWrites: 0,
        snapshotBytes: 0,
      };
      this.normalized = new Set();
      this.upsert = this.db.prepare(
        'INSERT INTO runs VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated,body=excluded.body',
      );
      this.insert = this.db.prepare('INSERT INTO events VALUES(?,?,?)');
      this.inputUpsert = this.db.prepare(
        'INSERT INTO run_inputs VALUES(?,?) ON CONFLICT(run) DO UPDATE SET body=excluded.body',
      );
      this.entityUpsert = this.db.prepare(
        'INSERT INTO run_entities VALUES(?,?,?,?,?) ON CONFLICT(run,kind,id) DO UPDATE SET position=excluded.position,body=excluded.body',
      );
      this.entityRead = this.db.prepare(
        'SELECT kind,body FROM run_entities WHERE run=? ORDER BY kind,position',
      );
      this.inputRead = this.db.prepare(
        'SELECT body FROM run_inputs WHERE run=?',
      );
    } catch (error) {
      this.db?.close();
      this.owner.close();
      throw error;
    }
  }
  batch(work) {
    this.db.exec('BEGIN IMMEDIATE');
    this.dirty = new Map();
    this.counts = {
      events: 0,
      snapshots: 0,
      entityWrites: 0,
      snapshotBytes: 0,
    };
    try {
      const value = work();
      for (const changes of this.dirty.values()) this.writeRun(changes);
      this.db.exec('COMMIT');
      for (const id of this.dirty.keys()) this.normalized.add(id);
      for (const [key, value] of Object.entries(this.counts))
        this.stats[key] += value;
      this.stats.commits++;
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    } finally {
      this.dirty = null;
      this.counts = null;
    }
  }
  writeRun(changes) {
    const run = changes.run;
    const full = changes.all || !this.normalized.has(run.id);
    const { tasks, teams, bees, requests, input, ...header } = run;
    if (full) {
      const body = JSON.stringify(input ?? null);
      this.inputUpsert.run(run.id, body);
      this.counts.snapshotBytes += Buffer.byteLength(body);
    }
    for (const kind of ['tasks', 'teams', 'bees', 'requests']) {
      const ids = changes[kind];
      if (!full && !ids.size) continue;
      const rows = run[kind] || [];
      for (let position = 0; position < rows.length; position++) {
        const value = rows[position];
        if (!full && !ids.has(value.id)) continue;
        const body = JSON.stringify(value);
        this.entityUpsert.run(run.id, kind, value.id, position, body);
        this.counts.entityWrites++;
        this.counts.snapshotBytes += Buffer.byteLength(body);
      }
    }
    const body = JSON.stringify({
      version: 3,
      hasRequests: requests !== undefined,
      run: header,
      hasInput: input !== undefined,
    });
    this.upsert.run(run.id, run.updatedAt, body);
    this.counts.snapshots++;
    this.counts.snapshotBytes += Buffer.byteLength(body);
  }
  persist(run, event) {
    if (!this.dirty) return this.batch(() => this.persist(run, event));
    let changes = this.dirty.get(run.id);
    if (!changes) {
      changes = {
        run,
        all: !this.normalized.has(run.id),
        tasks: new Set(),
        teams: new Set(),
        bees: new Set(),
        requests: new Set(),
      };
      this.dirty.set(run.id, changes);
    }
    if (event.kind.startsWith('run.')) changes.all = true;
    for (const [kind, key] of [
      ['tasks', 'taskId'],
      ['teams', 'teamId'],
      ['bees', 'beeId'],
      ['requests', 'requestId'],
    ])
      if (typeof event[key] === 'string') changes[kind].add(event[key]);
    if (typeof event.data?.predecessor === 'string')
      changes.bees.add(event.data.predecessor);
    if (typeof event.data?.previousTeamId === 'string')
      changes.teams.add(event.data.previousTeamId);
    this.insert.run(run.id, event.seq, JSON.stringify(event));
    this.counts.events++;
  }
  all() {
    return this.db
      .prepare('SELECT body FROM runs ORDER BY updated DESC')
      .all()
      .map((row) => {
        const stored = JSON.parse(row.body);
        if (![2, 3].includes(stored.version) || !stored.run) return stored;
        const run = {
          ...stored.run,
          tasks: [],
          teams: [],
          bees: [],
          ...(stored.hasRequests ? { requests: [] } : {}),
        };
        for (const entity of this.entityRead.all(run.id))
          (run[entity.kind] ??= []).push(JSON.parse(entity.body));
        if (stored.hasInput) {
          const input = this.inputRead.get(run.id);
          if (!input) throw Error('运行输入缺失 ' + run.id);
          run.input = JSON.parse(input.body);
        }
        this.normalized.add(run.id);
        return run;
      });
  }
  events(id, after = 0, limit = 500) {
    return this.db
      .prepare(
        'SELECT body FROM events WHERE run=? AND seq>? ORDER BY seq LIMIT ?',
      )
      .all(id, after, limit)
      .map((r) => JSON.parse(r.body));
  }
  chatContext(run, channel, before = Number.MAX_SAFE_INTEGER, limit = 24) {
    return this.db
      .prepare(
        "SELECT body FROM events WHERE run=? AND seq<=? AND json_extract(body,'$.kind')='chat.message' AND json_extract(body,'$.data.channel') IN ('all',?) ORDER BY seq DESC LIMIT ?",
      )
      .all(run, before, channel, limit)
      .reverse()
      .map((row) => JSON.parse(row.body));
  }
  guidance(run, channel, task, before = Number.MAX_SAFE_INTEGER) {
    return this.db
      .prepare(
        "SELECT body FROM events WHERE run=? AND seq<=? AND json_extract(body,'$.kind')='chat.message' AND json_extract(body,'$.data.purpose')='guidance' AND json_extract(body,'$.data.channel') IN ('all',?) AND (json_extract(body,'$.taskId') IS NULL OR json_extract(body,'$.taskId')=?) ORDER BY seq DESC LIMIT 12",
      )
      .all(run, before, channel, task)
      .reverse()
      .map((row) => JSON.parse(row.body));
  }
  chatRequest(run, clientId) {
    const row = this.db
      .prepare(
        "SELECT body FROM events WHERE run=? AND json_extract(body,'$.data.clientId')=?",
      )
      .get(run, clientId);
    return row ? JSON.parse(row.body) : null;
  }
  unanswered() {
    return this.db
      .prepare(
        "SELECT a.body FROM events a WHERE json_extract(a.body,'$.data.awaitReply')=1 AND NOT EXISTS (SELECT 1 FROM events b WHERE b.run=a.run AND json_extract(b.body,'$.data.replyTo')=a.seq) ORDER BY a.run,a.seq",
      )
      .all()
      .map((r) => JSON.parse(r.body));
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
    this.owner.close();
  }
}
