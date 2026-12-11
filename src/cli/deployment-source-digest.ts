// Content identity for the runtime that interprets a deployment intent. Never writes caches.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { frameworkSourceDigest } from '../artifacts/framework-source-digest.js';

export function contentTreeDigest(root: string, entries: string[]): string {
  const hash = createHash('sha256');
  const visit = (file: string, logical: string, ancestors: Set<string>): void => {
    let stat;
    try { stat = fs.lstatSync(file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      hash.update(JSON.stringify([logical, 'missing'])); return;
    }
    const real = fs.realpathSync(file);
    if (ancestors.has(real)) throw new Error('deployment-source-symlink-cycle');
    if (stat.isSymbolicLink()) {
      hash.update(JSON.stringify([logical, 'link', fs.readlinkSync(file)]));
      visit(real, logical, ancestors); return;
    }
    hash.update(JSON.stringify([logical, stat.isDirectory() ? 'directory' : 'file', stat.mode & 0o777]));
    if (stat.isDirectory()) {
      const next = new Set(ancestors).add(real);
      for (const name of fs.readdirSync(file).sort()) {
        if (['node_modules', '.git', '.index', '.worker'].includes(name)) continue;
        visit(path.join(file, name), `${logical}/${name}`, next);
      }
    } else if (stat.isFile()) {
      const bytes = fs.readFileSync(file);
      // Frame every input as JSON plus a fixed-size content checksum: raw
      // concatenation must not let file bytes impersonate another tree entry.
      hash.update(JSON.stringify([bytes.length, createHash('sha256').update(bytes).digest('hex')]));
    } else throw new Error(`Unsupported deployment input: ${logical}`);
  };
  for (const entry of [...new Set(entries)].sort()) visit(path.resolve(root, entry), entry, new Set());
  return `sha256:${hash.digest('hex')}`;
}

export function deploymentSourceDigest(root: string): string {
  // Reuse the corpus identity with caching disabled; bind executable code and
  // non-corpus inputs too, since a CLI/runtime edit can change the same intent.
  const corpus = frameworkSourceDigest(root, false);
  const runtime = contentTreeDigest(root, ['package.json', 'agentic', 'bin', 'src', 'dist/src', 'tools',
    'schemas', 'templates', 'prebuilt', 'setup.aiwg.yaml']);
  return `sha256:${createHash('sha256').update(JSON.stringify({ corpus, runtime })).digest('hex')}`;
}
