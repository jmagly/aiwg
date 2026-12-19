// Exclusive digest-named public evidence, with protected account-directory checks.
import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, lstatSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { refuse } from './qualification-input.mjs';
export const hash = data => `sha256:${createHash('sha256').update(data).digest('hex')}`;
export function protectedDirectory(path, uid) {
  if (realpathSync(path) !== path) refuse('PIV_DIRECTORY_UNSAFE');
  for (let part = path; ; part = dirname(part)) {
    const st = lstatSync(part);
    if (st.isSymbolicLink() || !st.isDirectory() || ![0, uid].includes(st.uid) || st.mode & 0o022) refuse('PIV_DIRECTORY_UNSAFE');
    if (part === path && (st.uid !== uid || (st.mode & 0o7777) !== 0o700)) refuse('PIV_DIRECTORY_UNSAFE');
    if (dirname(part) === part) break;
  }
}
export function saveEvidence(directory, value) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value, null, 2) + '\n');
  const digest = hash(bytes), path = join(directory, `${digest.slice(7)}.json`);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  try { writeFileSync(path, bytes, { mode: 0o600, flag: 'wx' }); }
  catch (error) { if (error.code !== 'EEXIST' || lstatSync(path).isSymbolicLink() || (lstatSync(path).mode & 0o7777) !== 0o600 || !readFileSync(path).equals(bytes)) throw error; }
  return { path, digest };
}
export function sourceDigest() {
  const directory = new URL('./', import.meta.url);
  return hash(readdirSync(directory).filter(f => /\.(mjs|py)$/.test(f)).sort().map(f => `${f}\n${hash(readFileSync(new URL(f, directory)))}`).join('\n'));
}
