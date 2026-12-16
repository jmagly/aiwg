// Exercise unsafe inputs and concurrent edits while preparing an inert first-adopt appendix.
import * as fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installHostRegistryUnitAccount } from '../../helpers/host-registry-account.mjs';
import { prepareAdoptionRenewal } from '../../../src/config/adoption-renewal.js';
import * as inputs from '../../../src/config/adoption-renewal-inputs.js';
import * as layers from '../../../src/policy/hitl-config.js';
import * as store from '../../../src/effects/host-registry/store.mjs';
import * as artifacts from '../../../src/config/project-artifacts.js';
let root: string, workspace: string, file: string, restore: () => void;
const now = '2026-12-15T18:00:00.000Z';
const policy = () => ({ version: '1', enabled: true, reviewedAt: '2026-12-14T18:00:00.000Z', expiresAt: '2026-12-16T18:00:00.000Z', maxAgeSeconds: 2592000,
  profiles: {}, deny: [], requireReview: [], tiers: { administrative: { categories: ['admin.policy.write'], maxLifetimeSeconds: 3600, maxUses: 1, threshold: 1 } } });
function source() { return { target: workspace, reviewedAt: now, expiresAt: '2026-12-20T18:00:00.000Z', expectedPolicyDigest: inputs.renewalDigest(fs.readFileSync(file)) }; }
beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), 'renewal-edges-')); const home = join(root, 'home'); fs.mkdirSync(home);
  restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  workspace = join(root, 'project'); fs.mkdirSync(join(workspace, '.aiwg'), { recursive: true }); file = join(workspace, '.aiwg/aiwg.config');
  fs.writeFileSync(file, JSON.stringify({ authorization: { hitl: policy() } }), { mode: 0o600 });
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); restore(); fs.rmSync(root, { recursive: true, force: true }); });
it.each([0, 33])('requires one to 32 source groups (%i)', async count => {
  await expect(prepareAdoptionRenewal(Array.from({ length: count }, source))).rejects.toThrow('Supply 1–32');
});
it('requires a canonical absolute directory rather than a file or alias', () => {
  const alias = join(root, 'alias'); fs.symlinkSync(workspace, alias);
  for (const path of ['relative', workspace + '/.', alias, file]) expect(() => inputs.renewalDirectory(path)).toThrow('canonical absolute directory');
});
it('refuses symlink parents, non-directory parents, hardlinks and non-object JSON', () => {
  const alias = join(root, 'alias'); fs.symlinkSync(workspace, alias);
  expect(() => inputs.renewalFile(join(alias, '.aiwg/aiwg.config'))).toThrow('Unsafe renewal parent');
  expect(() => inputs.renewalFile(join(file, 'child/config'))).toThrow('Unsafe renewal parent');
  const link = join(root, 'hardlink'); fs.linkSync(file, link);
  expect(() => inputs.renewalFile(file)).toThrow('Unsafe renewal config'); fs.unlinkSync(link);
  for (const json of ['null', '[]', '42', '"text"']) { fs.writeFileSync(file, json); expect(() => inputs.renewalConfig(file)).toThrow('must be an object'); }
});
it('only treats ENOENT as an absent optional copy', () => {
  const alias = join(root, 'alias'); fs.symlinkSync(workspace, alias);
  expect(() => inputs.optionalRenewalFile(join(alias, 'missing'))).toThrow('Unsafe renewal copy path');
  expect(() => inputs.optionalRenewalFile(join(file, 'child'))).toThrow();
  expect(inputs.optionalRenewalFile(join(root, 'missing', 'copy'))).toBeNull();
});
it('requires policy migration from an external-only compatibility copy', async () => {
  const s = source(), copy = join(root, 'external'); fs.mkdirSync(copy); vi.stubEnv('AIWG_ARTIFACTS_PATH', copy);
  fs.copyFileSync(file, join(copy, 'aiwg.config')); fs.unlinkSync(file);
  await expect(prepareAdoptionRenewal([s])).rejects.toThrow('Migrate renewal policy to fixed control path');
});
it.each(['during-load', 'final-read', 'topology', 'routing', 'appeared', 'registry'])('refuses concurrent %s drift without publishing policy bytes', async kind => {
  const s = source(), before = fs.readFileSync(file);
  const originalRead = inputs.renewalFile, originalLayers = layers.loadHitlLayers;
  if (kind === 'during-load' || kind === 'final-read') {
    let reads = 0;
    vi.spyOn(inputs, 'renewalFile').mockImplementation(path => {
      const bytes = originalRead(path); if (path !== file) return bytes;
      reads++; return reads >= (kind === 'during-load' ? 2 : 5) ? Buffer.concat([bytes, Buffer.from(' ')]) : bytes;
    });
  }
  if (kind === 'topology') {
    let calls = 0; vi.spyOn(layers, 'loadHitlLayers').mockImplementation(async (...args) => {
      const result = await originalLayers(...args); if (++calls === 2) result.layers = []; return result;
    });
  }
  if (kind === 'routing') {
    const original = artifacts.projectAiwgPath; let calls = 0, reloaded = false;
    vi.spyOn(layers, 'loadHitlLayers').mockImplementation(async (...args) => {
      const result = await originalLayers(...args); reloaded = ++calls === 2; return result;
    });
    vi.spyOn(artifacts, 'projectAiwgPath').mockImplementation((...args) => reloaded && args[0] === workspace ? join(root, 'rerouted') : original(...args));
  }
  if (kind === 'appeared') {
    const copy = join(root, 'external'); fs.mkdirSync(copy); vi.stubEnv('AIWG_ARTIFACTS_PATH', copy);
    let calls = 0; vi.spyOn(inputs, 'optionalRenewalFile').mockImplementation(() => ++calls === 4 ? before : null);
  }
  if (kind === 'registry') vi.spyOn(store, 'readJevRegistry').mockResolvedValueOnce(null).mockResolvedValueOnce({ digest: 'changed' } as any);
  await expect(prepareAdoptionRenewal([s])).rejects.toThrow(kind === 'topology' ? 'topology changed' : kind === 'routing' ? 'routing changed' : kind === 'appeared' ? 'copy appeared' : kind === 'registry' ? 'host preimage changed' : 'preimage changed');
  expect(fs.readFileSync(file)).toEqual(before);
});
it('checks invalid governing policies even when they were not selected for renewal', async () => {
  const original = layers.loadHitlLayers;
  vi.spyOn(layers, 'loadHitlLayers').mockImplementation(async (...args) => {
    const result = await original(...args); result.layers.push({ source: join(root, 'invalid'), policy: { ...policy(), enabled: false } } as any); return result;
  });
  await expect(prepareAdoptionRenewal([source()])).rejects.toThrow('disabled or invalid policy');
});
it('requires a policy and rechecks a compatibility copy after loading the governing layers', async () => {
  const saved = fs.readFileSync(file); fs.writeFileSync(file, '{}');
  await expect(prepareAdoptionRenewal([source()])).rejects.toThrow('not a governing policy');
  fs.writeFileSync(file, saved);
  const copy = join(root, 'external'); fs.mkdirSync(copy); vi.stubEnv('AIWG_ARTIFACTS_PATH', copy);
  let reads = 0;
  vi.spyOn(inputs, 'optionalRenewalFile').mockImplementation(() => ++reads === 1 ? saved : Buffer.from('{}'));
  await expect(prepareAdoptionRenewal([source()])).rejects.toThrow('copy differs');
  expect(fs.readFileSync(file)).toEqual(saved);
});
