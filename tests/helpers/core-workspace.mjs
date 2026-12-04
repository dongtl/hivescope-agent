import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
export function coreWorkspace(t, close = () => {}) {
  const root = fileURLToPath(new URL('../../data/', import.meta.url));
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'test-core-'));
  t.after(() => {
    close();
    if (dirname(dir) === dirname(join(root, 'placeholder')) && dir.startsWith(join(root, 'test-core-')))
      rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  });
  return dir;
}
