// Registered plugin dispatch preserves host selector, policy and keyring checks.
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { installHostRegistryUnitAccount } from '../../helpers/host-registry-account.mjs';
import { processFixture } from './process-signer-helpers.js';
import { registeredKeyProvider, selectedProvider } from '../../../src/effects/host-registry/selection.js';
import { loadRegisteredOpaqueSigner } from '../../../src/effects/registered-native.js';
import { signVerifiedBytes } from '../../../src/effects/keys.js';
import { sha256Digest } from '../../../src/effects/identity.js';
import type { Session } from '../../../src/effects/host.js';
const state = vi.hoisted(() => ({ view: null as any, policyRefused: false }));
vi.mock('../../../src/security/trust-host-read.mjs', () => ({ readPublicHostContext: () => state.view }));
vi.mock('../../../src/effects/host-registry/renewal-signing.js', () => ({ currentRenewalAuthority: async () => false }));
vi.mock('../../../src/effects/host-registry/administrative.js', () => ({ acceptedPolicyLayers: async () => state.policyRefused ? [{ policy: { enabled: false } }] : [] }));
vi.mock('../../../src/effects/host-registry/history.js', () => ({ assertArchiveIntact: () => {} }));
vi.mock('../../../src/effects/host-registry/process-qualification.js', () => ({ registeredProcessTool: () => state.view.registry.tools[0] }));
vi.mock('../../../src/effects/host-registry/inventory.js', () => ({ adoptionArgv: async () => ({}), upgradeText: () => '', optionalPublic: () => null,
  publicRing: () => ({ key: { keyid: state.view.keyid, publicKey: state.view.registry.providers[0].publicSpkiDer } }),
}));
let fixture: ReturnType<typeof processFixture>, restore: () => void, session: Session;
beforeEach(() => {
  fixture = processFixture(); restore = installHostRegistryUnitAccount(fixture.directory, undefined, { allowTmpfs: true });
  const provider = fixture.record(); state.policyRefused = false;
  state.view = { digest: 'generation-1', keyid: sha256Digest(Buffer.from(provider.publicSpkiDer, 'base64')),
    registry: { providers: [provider], tools: [fixture.tool], credentialInputs: [] },
    project: { tenant: 'test', project: 'test', routine: { custom: { providerRef: provider.id } }, acceptedRoot: null } };
  session = { projectDir: fixture.directory, scope: { tenant: 'test', project: 'test', subsystem: 'custom' },
    config: { keyProvider: { type: 'registered', ref: provider.id } }, deps: {}, env: {}, account: 'test' };
});
afterEach(() => { restore(); fixture.cleanup(); });
it('dispatches plugins through the existing registered and opaque factories', async () => {
  for (const load of [() => registeredKeyProvider(session).load(), () => loadRegisteredOpaqueSigner(state.view.registry.providers[0], session)]) {
    const signer = await load();
    try { await signVerifiedBytes(signer, Buffer.from('registered bytes'), signer); }
    finally { await signer.dispose(); }
  }
});
it.each(['registry', 'policy'])('refuses %s drift before sign dispatch', async mode => {
  const signer = await registeredKeyProvider(session).load();
  if (mode === 'registry') state.view.digest = 'generation-2'; else state.policyRefused = true;
  try { await expect(signer.sign(Buffer.from('no dispatch'))).rejects.toThrow(/HOST_/); }
  finally { await signer.dispose(); }
  expect(existsSync(join(fixture.directory, 'dispatched'))).toBe(false);
});
it('refuses hardware in the routine lane and rejects project selector redirection', async () => {
  state.view.registry.providers[0].kind = 'hardware'; await expect(selectedProvider(session, true)).rejects.toThrow('HARDWARE_APPROVAL_LANE_REQUIRED');
  state.view.registry.providers[0].kind = 'plugin'; session.config.keyProvider = { type: 'registered', ref: 'other' };
  await expect(selectedProvider(session, true)).rejects.toThrow('HOST_SELECTOR_REBIND_REQUIRED');
});

it('rechecks host policy after the child signs and exits, before returning bytes', async () => {
  state.view.registry.providers[0] = fixture.record('delayed-sign');
  const signer = await registeredKeyProvider(session).load();
  const result = signer.sign(Buffer.from('policy drift'));
  const rejected = expect(result).rejects.toThrow('HOST_POLICY_REVIEW_REQUIRED');
  try {
    const deadline = Date.now() + 3000;
    while (!existsSync(join(fixture.directory, 'dispatched'))) {
      if (Date.now() >= deadline) throw new Error('fixture sign not dispatched');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    state.policyRefused = true;
    await rejected;
  } finally { await signer.dispose(); }
});

it('H1 routine selection itself refuses hardware before general provider support checks', async () => {
  state.view.registry.providers[0].kind = 'hardware';
  await expect(selectedProvider(session, true)).rejects.toThrow('HARDWARE_APPROVAL_LANE_REQUIRED');
  expect(existsSync(join(fixture.directory, 'leader.pid'))).toBe(false);
});
