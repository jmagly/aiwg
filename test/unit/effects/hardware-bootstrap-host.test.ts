// Isolate the titan hostname guard: all other disposable-account and path checks pass.
import { afterEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ host: 'titan' }));
vi.mock('node:os', () => ({ hostname: () => state.host, userInfo: () => ({ username: 'aiwg-piv-fixture', uid: 1234, homedir: '/var/lib/aiwg-piv-fixture' }) }));
vi.mock('../../../src/effects/host-registry/files.mjs', () => ({
  accountPaths: () => ({ account: { homedir: '/var/lib/aiwg-piv-fixture' }, security: '/fixture/security' }), checkedAncestors() {},
}));
import { withHardwareCandidate } from '../../../src/effects/host-registry/hardware-bootstrap.js';
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
it.each(['titan', 'titan.example', 'noodle'])('H14 candidate hostname %s', async host => {
  state.host = host; vi.stubEnv('HOME', '/var/lib/aiwg-piv-fixture');
  vi.spyOn(process, 'getuid').mockReturnValue(1234); vi.spyOn(process, 'geteuid').mockReturnValue(1234);
  const provider = { id: 'piv', kind: 'hardware', qualification: null } as any;
  const registry = { tools: [], credentialInputs: [], tombstones: [], jevRefusals: [], providers: [provider], projects: [{ workspace: { path: '/var/lib/aiwg-piv-fixture/work' }, artifactRoot: { path: '/var/lib/aiwg-piv-fixture/work/.aiwg' } }] } as any;
  const result = withHardwareCandidate(registry, provider, async () => 'candidate');
  if (host.startsWith('titan')) await expect(result).resolves.toBe('candidate');
  else await expect(result).rejects.toThrow('HARDWARE_BOOTSTRAP_FIXTURE_REQUIRED');
});
