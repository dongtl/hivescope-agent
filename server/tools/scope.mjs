import { realpath, lstat, stat } from 'node:fs/promises';
import { resolve, relative, dirname, isAbsolute, win32 } from 'node:path';

export const scopeError = (code, message) => Object.assign(new Error(message), { code });
const inside = (root, path) => {
  const rel = relative(root, path);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../'));
};

/** Directory identity remains distinct on Windows case-sensitive NTFS layouts. */
export async function hasRootAncestor(root, actualPath, readStat = stat) {
  try {
    const owner = await readStat(root, { bigint: true });
    if (typeof owner.ino !== 'bigint' || owner.ino === 0n) return false;
    let current = actualPath;
    while (true) {
      const info = await readStat(current, { bigint: true });
      if (info.dev === owner.dev && info.ino === owner.ino) return true;
      const parent = dirname(current);
      if (parent === current) return false;
      current = parent;
    }
  } catch { return false; }
}

/** Resolve a namespaced path against trusted, already resolved material grants. */
export async function resolveScopedPath(grant, relativePath, access) {
  if (!['read', 'write'].includes(access)) throw scopeError('OUT_OF_SCOPE', 'Unsupported access');
  if (typeof relativePath !== 'string' || !relativePath || relativePath.length > 4096 || /[\x00-\x1f:]/.test(relativePath) || isAbsolute(relativePath) || win32.isAbsolute(relativePath)) throw scopeError('OUT_OF_SCOPE', 'A relative material path is required');
  const parts = relativePath.replaceAll('\\', '/').split('/');
  if (parts.some((part) => !part || part === '..' || part === '.')) throw scopeError('OUT_OF_SCOPE', 'Path traversal is not allowed');
  const namespace = parts.shift();
  if (access === 'write' && namespace !== 'candidate' && !grant.writeRoots?.[namespace]) throw scopeError('READ_ONLY', 'Source material is read only');
  const configuredRoot = access === 'write' ? (namespace === 'candidate' ? grant.writeRoot : grant.writeRoots?.[namespace]) : (namespace === 'candidate' ? grant.writeRoot : grant.readRoots?.[namespace]);
  if (typeof configuredRoot !== 'string' || !isAbsolute(configuredRoot)) throw scopeError('OUT_OF_SCOPE', 'Material is outside the grant');
  const root = await realpath(configuredRoot);
  const target = resolve(root, ...parts);
  if (!inside(root, target)) throw scopeError('OUT_OF_SCOPE', 'Path leaves its material root');
  let ancestor = target;
  while (true) {
    try {
      const actual = await realpath(ancestor);
      if (!inside(root, actual) || !await hasRootAncestor(root, actual)) throw scopeError('OUT_OF_SCOPE', 'Link leaves its material root');
      return ancestor === target ? actual : target;
    } catch (error) {
      if (error.code !== 'ENOENT' || access === 'read') throw error;
      // An existing but unresolved link is not a safe missing directory.
      const entry = await lstat(ancestor).catch((cause) => { if (cause.code === 'ENOENT') return null; throw cause; });
      if (entry) throw scopeError('OUT_OF_SCOPE', 'Cannot resolve an existing path component');
      const parent = dirname(ancestor);
      if (parent === ancestor || !inside(root, parent)) throw scopeError('OUT_OF_SCOPE', 'No permitted existing ancestor');
      ancestor = parent;
    }
  }
}
