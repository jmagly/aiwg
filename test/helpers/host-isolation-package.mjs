// Project built runtime files and locked production dependencies into a fresh sandbox package.
import { cp, mkdir, readFile, lstat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

export async function projectHostIsolationPackage(root, destination) {
  await mkdir(destination, { recursive: true });
  const copy = async (source, target, built = false) => cp(source, target, {
    recursive: true, dereference: false,
    filter: async path => {
      const parts = relative(source, path).split(sep);
      if (parts.some(part => ['.git', '.npmrc', '.ssh', '.gnupg', '.aws', '.netrc', 'node_modules'].includes(part)) ||
          /(?:^|\/)\.(?:config\/gh|docker\/config\.json)(?:\/|$)/.test(parts.join('/'))) return false;
      const stat = await lstat(path);
      if (stat.isSymbolicLink()) throw new Error('HOST_PACKAGE_SYMLINK_REFUSED');
      return stat.isDirectory() || (stat.isFile() && (!built || /\.(?:m?js|json)$/.test(path)));
    },
  });
  for (const file of ['package.json', 'bin/aiwg.mjs',
    'agentic/code/providers/model-catalog.v1.json', 'agentic/code/providers/model-capabilities.v1.json',
    'agentic/code/providers/capability-matrix.yaml']) {
    const target = join(destination, file);
    await mkdir(join(target, '..'), { recursive: true });
    await copy(join(root, file), target);
  }
  await copy(join(root, 'dist/src'), join(destination, 'dist/src'), true);
  await copy(join(root, 'schemas'), join(destination, 'schemas'), true);
  // The lock marks the transitive runtime closure, including nested/optional dependencies.
  // Copy each package separately so hoisted dev dependencies and .bin never enter the root.
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path.startsWith('node_modules/') || entry.dev) continue;
    if (entry.link || path.split('/').some(part => part === '..' || part === '.')) throw new Error('HOST_PACKAGE_LOCK_PATH_REFUSED');
    try { await lstat(join(root, path)); } catch (error) {
      if (error.code === 'ENOENT' && entry.optional) continue;
      throw error;
    }
    const target = join(destination, path);
    await mkdir(join(target, '..'), { recursive: true });
    await copy(join(root, path), target);
  }
}
