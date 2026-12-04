import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
export function migrate(store) {
  const exists = store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='core_schema'").get();
  if (exists) {
    const version = store.db.prepare('SELECT version FROM core_schema').get()?.version;
    if (version !== 1) throw Error(`Unsupported core schema ${version}`);
    return;
  }
  const folder = join(dirname(store.file), 'backups');
  mkdirSync(folder, { recursive: true });
  const backup = join(folder, `before-core-${Date.now()}-${randomUUID()}.sqlite`);
  store.db.exec(`VACUUM INTO '${backup.replaceAll("'", "''")}'`);
  store.batch(() => store.db.exec(`
    CREATE TABLE core_schema(version INTEGER NOT NULL);
    INSERT INTO core_schema VALUES(1);
    CREATE TABLE core_streams(streamId TEXT PRIMARY KEY, headSeq INTEGER NOT NULL);
    CREATE TABLE core_entities(streamId TEXT NOT NULL,kind TEXT NOT NULL,id TEXT NOT NULL,version INTEGER NOT NULL,body TEXT,PRIMARY KEY(streamId,kind,id));
    CREATE TABLE core_events(streamId TEXT NOT NULL,seq INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(streamId,seq));
    CREATE TABLE core_commands(scopeId TEXT NOT NULL,commandId TEXT NOT NULL,requestDigest TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(scopeId,commandId));
  `));
}
