// Refused adoption cleanup preserves authority acquired concurrently through the host registry.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readdirSync, writeFileSync, readFileSync, unlinkSync, symlinkSync, truncateSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { createPublicKey } from 'node:crypto';
import { authoringFixture } from '../../fixtures/effects/authorization-trust-authoring.js';
import { testKey } from './helpers.js';
import { creationManifest, creationSnapshot, MAX_CREATION_BYTES } from '../../../tools/security/piv/qualification-creation.mjs';
import { directoryIdentity } from '../../../src/effects/host-registry/identity.mjs';
import { refusedAdoptionCleanup } from '../../../tools/security/piv/qualification-rollback.mjs';
let h: ReturnType<typeof authoringFixture>, ctx: any, paths: string[], manifest: any;
beforeEach(() => {
  h = authoringFixture(); vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src');
  const workspace = join(h.home, 'fresh-workspace'), keyDirectory = join(h.security, 'qualification-routines');
  mkdirSync(workspace, { mode: 0o700 }); mkdirSync(keyDirectory, { mode: 0o700 });
  paths = [join(workspace, '.aiwg'), join(workspace, '.git'), join(keyDirectory, 'new-routine.key'), join(h.staging, 'run-cleanup')];
  mkdirSync(paths[3], { mode: 0o700 });
  ctx = { options: { workspace }, staging: paths[3], bootstrapProjectId: 'bootstrap-project', ownership: { workspace: directoryIdentity(workspace), routine: { id: 'new-routine', path: paths[2],
    publicKey: createPublicKey(testKey('cleanup')).export({ type: 'spki', format: 'der' }).toString('base64') } },
    report: { vectors: [{ name: 'bootstrap-ownership' }] } };
  manifest = creationManifest(ctx); manifest.record(ctx.staging);
  manifest.file(join(ctx.staging, 'workspace.json'), '{}');
  for (const path of [paths[0], paths[1]]) manifest.directory(path);
  manifest.file(paths[2], 'synthetic run-owned key bytes');
  manifest.file(join(paths[0], 'aiwg.config'), '{}');
});
afterEach(() => { vi.unstubAllEnvs(); h?.cleanup(); });
it('F01 removes untouched unregistered bootstrap resources after refusal', async () => {
  await refusedAdoptionCleanup(ctx, null, manifest)();
  expect(readdirSync(join(h.home, 'fresh-workspace'))).toEqual([]);
  expect(existsSync(paths[2])).toBe(false); expect(existsSync(paths[3])).toBe(false);
  expect(ctx.report.vectors).toEqual([]);
});
it.each(['id', 'path', 'publicKey'])('F01 preserves run-owned files when a concurrent registry source shares the routine %s', async identity => {
  const cleanup = refusedAdoptionCleanup(ctx, null, manifest);
  const provider = { ...h.registry.providers[0], id: 'concurrent-alias' };
  if (identity === 'id') provider.id = ctx.ownership.routine.id;
  if (identity === 'path') Object.assign(provider, { path: paths[2] });
  if (identity === 'publicKey') provider.publicSpkiDer = ctx.ownership.routine.publicKey;
  h.registry.providers.push(provider); h.save();
  await cleanup();
  expect(paths.every(path => existsSync(path))).toBe(true);
  expect(ctx.report.vectors).toEqual([{ name: 'bootstrap-ownership' }]);
});
it('F01 preserves changed workspace bytes and the recovery record', async () => {
  const cleanup = refusedAdoptionCleanup(ctx, null, manifest);
  writeFileSync(join(paths[0], 'concurrent-file'), 'preserve', { mode: 0o600 });
  await cleanup(); expect(paths.every(path => existsSync(path))).toBe(true);
  expect(readFileSync(join(paths[0], 'concurrent-file'), 'utf8')).toBe('preserve');
  expect(existsSync(join(ctx.staging, 'workspace.json'))).toBe(true);
  expect(JSON.parse(readFileSync(join(ctx.staging, 'cleanup.json'), 'utf8')).kept).toContainEqual({ path: paths[0], reason: 'unrecorded directory contents' });
});

it.each(['workspace', 'physical-alias', 'project-id', 'approval', 'routine', 'artifact-root'])('R03 preserves every creation for concurrent project ownership via %s', async reference => {
  const project = structuredClone(h.registry.projects[0]);
  if (reference === 'workspace') project.workspace = directoryIdentity(ctx.options.workspace);
  if (reference === 'physical-alias') project.workspace = { ...directoryIdentity(ctx.options.workspace), path: join(h.home, 'alias') };
  if (reference === 'project-id') project.id = ctx.bootstrapProjectId;
  if (reference === 'approval') project.approvals.push({ principal: 'operator', tier: 'standard', providerRef: ctx.ownership.routine.id,
    publicSpkiDer: ctx.ownership.routine.publicKey, mode: 'independent', delegationIds: ['synthetic-delegation'] } as any);
  if (reference === 'routine') Object.values(project.routine)[0]!.providerRef = ctx.ownership.routine.id;
  if (reference === 'artifact-root') project.artifactRoot.path = paths[0];
  if (reference === 'approval' || reference === 'routine') h.registry.providers.push({ ...h.registry.providers[0],
    id: ctx.ownership.routine.id, path: paths[2], publicSpkiDer: ctx.ownership.routine.publicKey } as any);
  h.registry.projects = [project]; h.save();
  await refusedAdoptionCleanup(ctx, null, manifest)();
  expect(paths.every(path => existsSync(path))).toBe(true);
  const record = JSON.parse(readFileSync(join(ctx.staging, 'cleanup.json'), 'utf8'));
  expect(record.kept).toHaveLength(manifest.entries.length + 1); expect(record.recovery).toContain('retire');
});
it('R02 never claims or deletes pre-existing files and an existing empty routine directory', async () => {
  const existing = join(ctx.options.workspace, 'existing-file'); writeFileSync(existing, 'other run', { mode: 0o600 });
  expect(manifest.file(existing, 'replacement')).toBe(false);
  expect(manifest.directory(join(h.security, 'qualification-routines'))).toBe(false);
  await refusedAdoptionCleanup(ctx, null, manifest)();
  expect(readFileSync(existing, 'utf8')).toBe('other run');
  expect(readdirSync(join(h.security, 'qualification-routines'))).toEqual([]);
});
it('R02 keeps a file changed after its exclusive creation and lists recovery steps', async () => {
  const cleanup = refusedAdoptionCleanup(ctx, null, manifest);
  writeFileSync(paths[2], 'changed by another run', { mode: 0o600 });
  await cleanup();
  expect(readFileSync(paths[2], 'utf8')).toBe('changed by another run');
  const record = JSON.parse(readFileSync(join(ctx.staging, 'cleanup.json'), 'utf8'));
  expect(record.kept).toContainEqual({ path: paths[2], reason: 'changed, missing or unsafe' });
  expect(record.recovery).toContain('reviewed public writers');
});
it.each(['missing', 'symlink', 'oversize'])('D3-3 preserves the original refusal with a %s resource', async fault => {
  const cleanup = refusedAdoptionCleanup(ctx, null, manifest);
  if (fault === 'oversize') truncateSync(paths[2], MAX_CREATION_BYTES + 1);
  else { unlinkSync(paths[2]); if (fault === 'symlink') symlinkSync(join(paths[0], 'aiwg.config'), paths[2]); }
  expect(creationSnapshot(paths[2])).toBeNull();
  await expect(cleanup()).resolves.toBeUndefined();
  expect(JSON.parse(readFileSync(join(ctx.staging, 'cleanup.json'), 'utf8')).kept).toContainEqual({ path: paths[2], reason: 'changed, missing or unsafe' });
});

it('R02 preserves replacement inodes even when their bytes match the creation record', async () => {
  const replacement = join(ctx.options.workspace, 'replacement.key');
  writeFileSync(replacement, readFileSync(paths[2]), { mode: 0o600 }); renameSync(replacement, paths[2]);
  await refusedAdoptionCleanup(ctx, null, manifest)();
  expect(readFileSync(paths[2], 'utf8')).toBe('synthetic run-owned key bytes');
  expect(JSON.parse(readFileSync(join(ctx.staging, 'cleanup.json'), 'utf8')).kept).toContainEqual({ path: paths[2], reason: 'changed, missing or unsafe' });
});
it('D3-3 refuses cleanup through a replaced directory symlink even for the original child inode', async () => {
  const moved = join(ctx.options.workspace, 'moved-aiwg'); renameSync(paths[0], moved); symlinkSync(moved, paths[0]);
  await refusedAdoptionCleanup(ctx, null, manifest)();
  expect(readFileSync(join(moved, 'aiwg.config'), 'utf8')).toBe('{}');
  const record = JSON.parse(readFileSync(join(ctx.staging, 'cleanup.json'), 'utf8'));
  expect(record.kept).toContainEqual({ path: join(paths[0], 'aiwg.config'), reason: 'ancestor changed' });
});

it('R02 a resumed refusal cleans only this attempt while preserving the earlier ownership record', async () => {
  const staging = join(h.staging, 'run-resumed'); mkdirSync(staging, { mode: 0o700 });
  const resumed = { ...ctx, staging }, own = creationManifest(resumed); own.record(staging);
  await refusedAdoptionCleanup(resumed, ctx.ownership, own)();
  expect(paths.every(path => existsSync(path))).toBe(true);
  expect(existsSync(staging)).toBe(false);
  expect(ctx.report.vectors).toEqual([{ name: 'bootstrap-ownership' }]);
});
it('D4-04 validates the manifest log before removing any resource in its group', async () => {
  writeFileSync(manifest.logPath, 'changed manifest', { mode: 0o600 });
  const snapshots = manifest.entries.map((entry: any) => creationSnapshot(entry.path));
  await refusedAdoptionCleanup(ctx, null, manifest)();
  expect(manifest.entries.map((entry: any) => creationSnapshot(entry.path))).toEqual(snapshots);
  const record = JSON.parse(readFileSync(join(ctx.staging, 'cleanup.json'), 'utf8'));
  expect(record.removed).toEqual([]);
  expect(record.kept).toContainEqual({ path: manifest.logPath, reason: 'manifest changed' });
});
