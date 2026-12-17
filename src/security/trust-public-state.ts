// Public state ceremonies stage outside every live control directory and archive exact overwritten bytes.
import { constants, openSync, closeSync, fsyncSync, realpathSync, statSync, lstatSync, writeFileSync, unlinkSync } from 'node:fs';
import { dirname, basename, join, resolve } from 'node:path';
import { canonicalJson, sha256, type ArtifactTrustState } from './artifact-trust.js';
import { readPublicFile } from './trust-public-io.js';
import { insideLiveControlDirectory } from './live-control-path.mjs';
import { runtime } from '../effects/host-registry/runtime.mjs';
import { randomUUID } from 'node:crypto';
export function publicStateTarget(file: string): string {
  if (file !== resolve(file)) throw new Error('Unsafe public output parent');
  const parent = realpathSync(dirname(file));
  if (insideLiveControlDirectory(parent)) throw new Error('Stage public state outside live trust and archive directories');
  return join(parent, basename(file));
}
function fsyncParent(file: string): void {
  const fd = openSync(dirname(file), constants.O_RDONLY | constants.O_DIRECTORY);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
// Public staging allows group writes and resolved aliases; ownership and unsafe other writes still refuse.
function checkedParent(parent: string) {
  const stat = runtime.fs.lstatSync(parent), uid = runtime.uid();
  const rootSticky = stat.uid === 0 && !!(stat.mode & 0o1000);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o002) && !(stat.mode & 0o1000)
    || uid !== undefined && stat.uid !== uid && !rootSticky) throw new Error('Unsafe public output parent');
  return stat;
}
function publishStateFile(target: string, bytes: Uint8Array) {
  const parent = dirname(target), before = checkedParent(parent);
  const recheck = () => {
    const after = checkedParent(parent);
    if (after.dev !== before.dev || after.ino !== before.ino) throw new Error('Public output parent changed');
  };
  const fd = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  let complete = false;
  try {
    writeFileSync(fd, bytes); fsyncSync(fd); recheck();
    const opened = runtime.fs.fstatSync(fd), named = lstatSync(target);
    if (!opened.isFile() || opened.nlink !== 1 || named.dev !== opened.dev || named.ino !== opened.ino) throw new Error('Public output changed');
    fsyncParent(target); complete = true;
    return opened as import('node:fs').Stats;
  } finally { closeSync(fd); if (!complete) unlinkSync(target); }
}
export function createPublicState(file: string, state: ArtifactTrustState): void {
  const target = publicStateTarget(file);
  publishStateFile(target, Buffer.from(canonicalJson(state) + '\n'));
}
export function updatePublicState(file: string, state: ArtifactTrustState, archive: string | undefined, preview: boolean) {
  const target = publicStateTarget(file), outputParent = dirname(target), originalParent = checkedParent(outputParent);
  const before = readPublicFile(target);
  const detail = { stateFile: target, beforeDigest: `sha256:${sha256(before)}`, afterDigest: `sha256:${sha256(Buffer.from(canonicalJson(state) + '\n'))}` };
  if (preview) return detail;
  if (!archive) throw new Error('Public trust update requires --archive-dir ABS; use --dry-run to preview the overwrite');
  const directory = publicStateTarget(join(archive, 'placeholder'));
  const parent = dirname(directory);
  if (!statSync(parent).isDirectory()) throw new Error('Archive directory must exist');
  const copy = join(parent, `${sha256(before)}-artifact-trust-state.json`);
  publishStateFile(copy, before);
  if (!readPublicFile(target).equals(before) || !readPublicFile(copy).equals(before)) throw new Error('PUBLIC_STATE_PREIMAGE_CHANGED');
  const bytes = Buffer.from(canonicalJson(state) + '\n');
  const temporary = join(outputParent, `.public-state-${randomUUID()}`);
  const written = publishStateFile(temporary, bytes);
  try {
    const parent = checkedParent(outputParent);
    if (parent.dev !== originalParent.dev || parent.ino !== originalParent.ino) throw new Error('Public output parent changed');
    if (!readPublicFile(target).equals(before)) throw new Error('PUBLIC_STATE_PREIMAGE_CHANGED');
    runtime.fs.renameSync(temporary, target);
    const afterParent = checkedParent(outputParent), named = lstatSync(target);
    if (afterParent.dev !== originalParent.dev || afterParent.ino !== originalParent.ino) throw new Error('Public output parent changed');
    if (named.dev !== written.dev || named.ino !== written.ino || !readPublicFile(target).equals(bytes)) throw new Error('Public output changed');
    fsyncParent(target);
  } finally { try { unlinkSync(temporary); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; } }
  return detail;
}
