// An evidence-export failure must occur before any qualification reference reaches the public writer.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const state = vi.hoisted(() => ({ home: '', fail: false, events: [] as string[], authorize: vi.fn() }));
vi.mock('../../../tools/security/piv/qualification-evidence.mjs', async original => ({ ...await original<any>(),
  saveEvidence: (directory: string) => { state.events.push(directory.endsWith('/export') ? 'export' : 'host-stage');
    if (state.fail && directory.endsWith('/export')) throw new Error('EXPORT_FAILED'); return { digest: 'sha256:' + '1'.repeat(64), path: 'public.json' }; },
}));
vi.mock('../../../tools/security/piv/qualification-api.mjs', async original => ({ ...await original<any>(), impl: async (name: string) => ({
  'effects/host-registry/files.mjs': { accountPaths: () => ({ security: join(state.home, 'security'), account: { uid: process.getuid() } }) },
  'effects/host-registry/store.mjs': { readJevRegistry: async () => ({ digest: 'sha256:x', registry: {} }) },
  'effects/host-registry/operation.js': { objectDigest: () => 'sha256:x' },
  'effects/host-registry/transit-qualification.js': { transitResourcesDigest: () => 'sha256:x' },
  'effects/host-registry/hardware-qualification.js': { hardwareResourcesDigest: () => 'sha256:x', registeredHardwareTools: () => ({}), HARDWARE_QUALIFICATION_OUTCOMES: ['a'] },
  'effects/host-registry/schema.mjs': { validateShape() {} },
  'effects/host-registry/hardware-qualification-policy.js': { hardwareCaseSatisfied: () => true },
  'effects/host-registry/hardware-bootstrap.js': { hardwareCandidateExpiresAt: () => Date.now() + 60_000 },
  'effects/host-registry/registration-routing.js': { prepareRegisteredRecord: async () => { state.events.push('prepare'); return { view: { registry: { providers: [] } }, registry: { providers: [] }, recheck: vi.fn() }; } },
  'effects/host-registry/arguments.js': { parseRegistryArgs: (args: any) => args },
  'effects/host-registry/authorize.js': { authorizeOperation: state.authorize },
} as any)[name] }));
import { recordQualification } from '../../../tools/security/piv/qualification-record.mjs';
beforeEach(() => { state.home = mkdtempSync(join(tmpdir(), 'piv-export-')); state.fail = false; state.events = []; state.authorize.mockReset().mockImplementation(async () => { state.events.push('authorize'); }); });
afterEach(() => { rmSync(state.home, { recursive: true, force: true }); });
const ctx = () => ({ options: { workspace: state.home, 'evidence-dir': join(state.home, 'export') }, staging: state.home,
  dependencies: { account() {} }, confirm: vi.fn(), measuredMaxMs: 10, provider: { id: 'same-provider', qualification: null },
  report: { phases: [{ id: 'a', status: 'passed' }], unmetCriteria: [], environment: { kernel: 'fixture' } } });
it('export failure leaves qualification inactive and never calls registration', async () => {
  state.fail = true;
  await expect(recordQualification(ctx())).rejects.toThrow('EXPORT_FAILED');
  expect(state.authorize).not.toHaveBeenCalled(); expect(state.events).toEqual(['export']);
});
it('finishes export and host staging before authorized activation', async () => {
  await recordQualification(ctx());
  expect(state.events.indexOf('export')).toBeLessThan(state.events.indexOf('authorize'));
  expect(state.events).toEqual(['export', 'host-stage', 'host-stage', 'prepare', 'authorize']);
});
