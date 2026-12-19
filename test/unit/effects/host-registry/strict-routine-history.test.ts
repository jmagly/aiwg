// Damaged unrelated keyrings affect one-way enrollment, never registry reads or routine signing.
import { mkdirSync, writeFileSync, readFileSync, linkSync, symlinkSync, unlinkSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { strictEnrollmentFixture } from '../../../fixtures/effects/strict-enrollment.js';
import { validateRegistry } from '../../../../src/effects/host-registry/schema.mjs';
import { directoryIdentity } from '../../../../src/effects/host-registry/identity.mjs';
import { createGenesisKeyring } from '../../../../src/effects/keyring.js';
import { effectSession, openLedger } from '../../../../src/effects/host.js';
import { recordIntent } from '../../../../src/effects/ledger.js';
import { comment } from '../helpers.js';
const replacement = vi.hoisted(() => ({ path: '', inode: 0, swaps: 0 }));
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>();
  return { ...fs, readSync: (...args: Parameters<typeof fs.readSync>) => {
    const count = fs.readSync(...args);
    if (replacement.path && fs.fstatSync(args[0]).ino === replacement.inode) {
      const path = replacement.path; replacement.path = ''; replacement.swaps++;
      fs.writeFileSync(`${path}.replacement`, fs.readFileSync(path), { mode: 0o600 });
      fs.renameSync(`${path}.replacement`, path);
    }
    return count;
  } };
});
let h: Awaited<ReturnType<typeof strictEnrollmentFixture>>;
beforeEach(async () => { h = await strictEnrollmentFixture(); vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg')); });
afterEach(() => { replacement.path = ''; replacement.swaps = 0; vi.restoreAllMocks(); vi.unstubAllEnvs(); h.cleanup(); });
it.each(['corrupt JSON', 'missing publicKey', 'hardlink', 'dangling symlink', 'replaced during read', 'missing registered keyring'])('isolates %s in another project', async shape => {
  await h.enroll();
  const { readRegistry } = await import('../../../../src/effects/host-registry/store.mjs');
  const registry = (await readRegistry()).registry, other = structuredClone(registry.projects[0]);
  other.id = 'damaged-neighbour'; other.project = 'neighbour';
  const workspace = join(h.home, 'neighbour'), artifactRoot = join(workspace, '.aiwg');
  mkdirSync(join(artifactRoot, 'effects/custom'), { recursive: true, mode: 0o700 });
  other.workspace = directoryIdentity(workspace); other.artifactRoot = directoryIdentity(artifactRoot);
  other.approvals = []; other.retiredApprovals = []; other.approvalPolicy = 'legacy-bound';
  const path = join(artifactRoot, 'effects/custom/keyring.json');
  const ring = createGenesisKeyring({ ...h.ledger.scope, project: other.project }, h.routineKey, h.ledger.now());
  writeFileSync(path, JSON.stringify(ring), { mode: 0o600 });
  registry.projects.push(other);
  writeFileSync(h.registryFile, JSON.stringify(registry), { mode: 0o600 });
  if (shape === 'corrupt JSON') writeFileSync(path, '{broken');
  if (shape === 'missing publicKey') { delete (ring.keys[0] as any).publicKey; writeFileSync(path, JSON.stringify(ring)); }
  if (shape === 'hardlink') linkSync(path, `${path}.hardlink`);
  if (shape === 'dangling symlink') { unlinkSync(path); symlinkSync(`${path}.absent`, path); }
  if (shape === 'missing registered keyring') unlinkSync(path);
  if (shape === 'replaced during read') { replacement.path = path; replacement.inode = statSync(path).ino; }
  expect(() => validateRegistry(registry)).not.toThrow();
  await expect(readRegistry()).resolves.toMatchObject({ registry: { revision: registry.revision } });
  const ledger = openLedger(await effectSession(h.workspace, 'custom'));
  await expect(recordIntent(ledger, comment())).resolves.toHaveProperty('effectId');
  expect(replacement.swaps).toBe(0);
  await expect(h.prepare()).rejects.toThrow('ROUTINE_KEY_HISTORY_UNAVAILABLE: project damaged-neighbour');
  if (shape === 'replaced during read') expect(replacement.swaps).toBe(1);
});
it('commit repeats the cross-project keyring read and names a newly damaged project', async () => {
  const prepared = await h.prepare();
  writeFileSync(h.ledger.paths().keyring, '{broken');
  await expect(h.enroll(prepared)).rejects.toThrow('ROUTINE_KEY_HISTORY_UNAVAILABLE: project fixture');
  expect(readFileSync(h.registryFile, 'utf8')).toContain('legacy-bound');
});
