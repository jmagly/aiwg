// Public state ceremonies stage outside every live control directory and archive exact overwritten bytes.
import { constants, openSync, closeSync, writeFileSync, fsyncSync, realpathSync, statSync, renameSync, unlinkSync } from 'node:fs';
import { dirname, basename, join, resolve } from 'node:path';
import { canonicalJson, sha256, type ArtifactTrustState } from './artifact-trust.js';
import { readPublicFile } from './trust-public-io.js';
import { insideLiveControlDirectory } from './live-control-path.mjs';
import { randomUUID } from 'node:crypto';
import { publishPublicFile } from './trust-public-io.js';
export function publicStateTarget(file: string): string {
  const parent = realpathSync(dirname(resolve(file)));
  if (insideLiveControlDirectory(parent)) throw new Error('Stage public state outside live trust and archive directories');
  return join(parent, basename(file));
}
function fsyncParent(file: string): void {
  const fd = openSync(dirname(file), constants.O_RDONLY | constants.O_DIRECTORY);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
export function createPublicState(file: string, state: ArtifactTrustState): void {
  const target = publicStateTarget(file);
  const fd = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { writeFileSync(fd, canonicalJson(state) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
  fsyncParent(target);
}
export function updatePublicState(file: string, state: ArtifactTrustState, archive: string | undefined, preview: boolean) {
  const target = publicStateTarget(file), before = readPublicFile(target);
  const detail = { stateFile: target, beforeDigest: `sha256:${sha256(before)}`, afterDigest: `sha256:${sha256(Buffer.from(canonicalJson(state) + '\n'))}` };
  if (preview) return detail;
  if (!archive) throw new Error('Public trust update requires --archive-dir ABS; use --dry-run to preview the overwrite');
  const directory = publicStateTarget(join(archive, 'placeholder'));
  const parent = dirname(directory);
  if (!statSync(parent).isDirectory()) throw new Error('Archive directory must exist');
  const copy = join(parent, `${sha256(before)}-artifact-trust-state.json`);
  const fd = openSync(copy, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { writeFileSync(fd, before); fsyncSync(fd); } finally { closeSync(fd); }
  fsyncParent(copy);
  if (!readPublicFile(target).equals(before) || !readPublicFile(copy).equals(before)) throw new Error('PUBLIC_STATE_PREIMAGE_CHANGED');
  const temporary = join(dirname(target), `.public-state-${randomUUID()}`);
  publishPublicFile(temporary, Buffer.from(canonicalJson(state) + '\n'));
  try {
    if (publicStateTarget(file) !== target || !readPublicFile(target).equals(before)) throw new Error('PUBLIC_STATE_PREIMAGE_CHANGED');
    renameSync(temporary, target);
    fsyncParent(target);
  } finally { try { unlinkSync(temporary); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; } }
  return detail;
}
