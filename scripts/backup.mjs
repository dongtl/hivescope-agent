import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
mkdirSync(join(root, 'backups'), { recursive: true });
const target = join(
  root,
  'backups',
  'hive-' + (process.argv[2] || 'backup') + '-' + Date.now() + '.sqlite',
);
const db = new DatabaseSync(join(root, 'hive.sqlite'));
try {
  db.prepare('VACUUM INTO ?').run(target);
  console.log(JSON.stringify({ backup: target }));
} finally {
  db.close();
}
