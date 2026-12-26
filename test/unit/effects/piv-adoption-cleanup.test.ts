// Refused adoption cleanup preserves authority acquired concurrently through the host registry.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPublicKey } from 'node:crypto';
import { authoringFixture } from '../../fixtures/effects/authorization-trust-authoring.js';
import { testKey } from './helpers.js';
import { refusedAdoptionCleanup } from '../../../tools/security/piv/qualification-rollback.mjs';
let h: ReturnType<typeof authoringFixture>, ctx: any, paths: string[];
beforeEach(() => {
  h = authoringFixture(); vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src');
  const workspace = join(h.home, 'fresh-workspace'), keyDirectory = join(h.security, 'qualification-routines');
  mkdirSync(workspace, { mode: 0o700 }); mkdirSync(keyDirectory, { mode: 0o700 });
  paths = [join(workspace, '.aiwg'), join(workspace, '.git'), join(keyDirectory, 'new-routine.key'), join(h.staging, 'run-cleanup')];
  for (const path of [paths[0], paths[1], paths[3]]) mkdirSync(path, { mode: 0o700 });
  writeFileSync(paths[2], 'synthetic run-owned key bytes', { mode: 0o600 });
  writeFileSync(join(paths[0], 'aiwg.config'), '{}', { mode: 0o600 });
  ctx = { ownership: { routine: { id: 'new-routine', path: paths[2],
    publicKey: createPublicKey(testKey('cleanup')).export({ type: 'spki', format: 'der' }).toString('base64') } },
    report: { vectors: [{ name: 'bootstrap-ownership' }] } };
});
afterEach(() => { vi.unstubAllEnvs(); h?.cleanup(); });
it('F01 removes untouched unregistered bootstrap resources after refusal', async () => {
  await refusedAdoptionCleanup(ctx, null, paths)();
  expect(readdirSync(join(h.home, 'fresh-workspace'))).toEqual([]);
  expect(existsSync(paths[2])).toBe(false); expect(existsSync(paths[3])).toBe(false);
  expect(ctx.report.vectors).toEqual([]);
});
it.each(['id', 'path', 'publicKey'])('F01 preserves run-owned files when a concurrent registry source shares the routine %s', async identity => {
  const cleanup = refusedAdoptionCleanup(ctx, null, paths);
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
  const cleanup = refusedAdoptionCleanup(ctx, null, paths);
  writeFileSync(join(paths[0], 'concurrent-file'), 'preserve', { mode: 0o600 });
  await cleanup(); expect(paths.every(path => existsSync(path))).toBe(true);
});
