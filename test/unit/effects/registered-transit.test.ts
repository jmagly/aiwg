// Exercise the host provider factory with protected synthetic inputs and a real local TLS signer.
import { setTimeout as sleep } from 'node:timers/promises';
import { withRoleHookLock } from '../../../src/roles/tool-hook.js';
import { operationSignerProvider } from '../../../src/effects/key-source-operation.js';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installHostRegistryUnitAccount } from '../../helpers/host-registry-account.mjs';
import { transitHttpsFixture } from '../../fixtures/effects/transit-https.js';
import { registeredKeyProvider, selectedProvider } from '../../../src/effects/host-registry/selection.js';
import { signVerifiedBytes } from '../../../src/effects/keys.js';
import { TRANSIT_UNSAFE_ENV } from '../../../src/effects/transit-signer.js';
import { sha256Digest } from '../../../src/effects/identity.js';
import type { Session } from '../../../src/effects/host.js';
const state = vi.hoisted(() => ({ view: null as any, ca: Buffer.alloc(0), policyRefused: false }));
vi.mock('../../../src/security/trust-host-read.mjs', () => ({ readPublicHostContext: () => state.view }));
vi.mock('../../../src/effects/host-registry/renewal-signing.js', () => ({ currentRenewalAuthority: async () => false }));
vi.mock('../../../src/effects/host-registry/administrative.js', () => ({ acceptedPolicyLayers: async () => state.policyRefused ? [{ policy: { enabled: false } }] : [] }));
vi.mock('../../../src/effects/host-registry/history.js', () => ({ assertArchiveIntact: () => {} }));
// Qualification validation has its own protected-file suite; this suite isolates dispatch and drift.
vi.mock('../../../src/effects/host-registry/transit-qualification.js', () => ({
  registeredTransitCa: () => state.ca, assertTransitQualification: () => {},
}));
vi.mock('../../../src/effects/host-registry/inventory.js', () => ({ adoptionArgv: async () => ({}), upgradeText: () => '', optionalPublic: () => null,
  publicRing: () => ({ key: { keyid: state.view.keyid, publicKey: state.view.registry.providers[0].publicSpkiDer } }),
}));
let home: string, restore: () => void, session: Session, fixture: Awaited<ReturnType<typeof transitHttpsFixture>>;
beforeEach(async () => {
  for (const name of TRANSIT_UNSAFE_ENV) vi.stubEnv(name, undefined);
  fixture = await transitHttpsFixture();
  home = mkdtempSync(join(tmpdir(), 'registered-transit-')); restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  mkdirSync(join(home, '.config/aiwg/security'), { recursive: true, mode: 0o700 });
  const token = join(home, 'token'), ca = join(home, 'ca.pem');
  writeFileSync(token, 'synthetic-borrowed-token\n', { mode: 0o600 }); writeFileSync(ca, fixture.ca, { mode: 0o600 });
  fixture.provider.caFile = ca;
  fixture.provider.auth = { method: 'token-file', inputRef: 'token', policyEvidence: { digest: `sha256:${'1'.repeat(64)}` } };
  state.ca = fixture.ca;
  state.policyRefused = false;
  state.view = { digest: 'generation-1', keyid: sha256Digest(Buffer.from(fixture.provider.publicSpkiDer, 'base64')),
    registry: { providers: [fixture.provider], credentialInputs: [{ id: 'token', kind: 'private-file', path: token }], tools: [] },
    project: { tenant: 'test', project: 'test', routine: { custom: { providerRef: fixture.provider.id } }, acceptedRoot: null } };
  session = { projectDir: home, scope: { tenant: 'test', project: 'test', subsystem: 'custom' }, config: { keyProvider: { type: 'registered', ref: fixture.provider.id } },
    deps: {}, env: {}, account: 'test' };
});
afterEach(async () => { restore(); await fixture.close(); rmSync(home, { recursive: true, force: true }); vi.unstubAllEnvs(); });
it('dispatches a registered transit signer through the existing factory', async () => {
  const provider = registeredKeyProvider(session), handle = await provider.load();
  try { await provider.preflight(); await signVerifiedBytes(handle, Buffer.from('host factory'), handle); }
  finally { await handle.dispose(); }
  expect(fixture.operations).toEqual(['GET /v1/transit/keys/ledger', 'POST /v1/transit/sign/ledger']);
});
it('shares one registered transit load and seven signatures within the role channel deadline', async () => {
  fixture.state.intercept = async path => {
    await sleep(path.includes('/keys/') ? 1100 : 900);
    return false;
  };
  await withRoleHookLock(home, undefined, async () => {
    for (let i = 0; i < 7; i++) {
      const handle = await operationSignerProvider(registeredKeyProvider(session), home).load();
      await signVerifiedBytes(handle, Buffer.from(String(i)), handle);
      await handle.dispose();
    }
  });
  expect(fixture.operations).toEqual(['GET /v1/transit/keys/ledger', ...Array(7).fill('POST /v1/transit/sign/ledger')]);
});

it('refuses registry drift after an awaited metadata request', async () => {
  fixture.state.intercept = path => { if (path.includes('/keys/')) state.view.digest = 'generation-2'; return false; };
  await expect(registeredKeyProvider(session).load()).rejects.toMatchObject({ reason: 'transit-configuration' });
  expect(fixture.operations).toEqual(['GET /v1/transit/keys/ledger']);
});
it.each(['hardware'])('refuses %s routine binding before provider access', async kind => {
  state.view.registry.providers[0] = { ...fixture.provider, kind };
  await expect(registeredKeyProvider(session).load()).rejects.toThrow('HARDWARE_APPROVAL_LANE_REQUIRED');
  expect(fixture.operations).toEqual([]);
});
it('keeps proxy refusal ahead of metadata and protected token access', async () => {
  vi.stubEnv('ALL_PROXY', 'synthetic-proxy');
  await expect(selectedProvider(session, true)).rejects.toThrow('Unset ALL_PROXY for this command.');
  expect(fixture.operations).toEqual([]);
});
it('rechecks policy after an awaited sign before returning signature bytes', async () => {
  const handle = await registeredKeyProvider(session).load();
  fixture.state.intercept = path => { if (path.includes('/sign/')) state.policyRefused = true; return false; };
  try { await expect(handle.sign(Buffer.from('frozen policy'))).rejects.toMatchObject({ reason: 'HOST_POLICY_REVIEW_REQUIRED' }); }
  finally { await handle.dispose(); }
});
it('refuses changed provider configuration after an awaited metadata request', async () => {
  fixture.state.intercept = path => {
    if (path.includes('/keys/')) state.view.registry.providers = [{ ...fixture.provider, keyVersion: fixture.provider.keyVersion + 1 }];
    return false;
  };
  await expect(registeredKeyProvider(session).load()).rejects.toMatchObject({ reason: 'transit-configuration' });
  expect(fixture.operations).toEqual(['GET /v1/transit/keys/ledger']);
});
it('never reads a private-file input as an AppRole credential', async () => {
  const secret = join(home, 'secret'); writeFileSync(secret, 'synthetic-secret-id\n', { mode: 0o600 });
  fixture.provider.auth = { method: 'approle', mount: 'approle', role: 'transit-test', roleIdRef: 'token', secretIdRef: 'secret',
    maxTtlSeconds: 60, secretIdUseBudget: 1, policyEvidence: { digest: `sha256:${'1'.repeat(64)}` } } as any;
  state.view.registry.credentialInputs.push({ id: 'secret', kind: 'private-file', path: secret });
  await expect(registeredKeyProvider(session).load()).rejects.toMatchObject({ reason: 'transit-configuration' });
  expect(fixture.operations).toEqual([]);
});
it('never reads an AppRole input stored under another service', async () => {
  fixture.provider.auth = { method: 'approle', mount: 'approle', role: 'transit-test', roleIdRef: 'role', secretIdRef: 'secret',
    maxTtlSeconds: 60, secretIdUseBudget: 1, policyEvidence: { digest: `sha256:${'1'.repeat(64)}` } } as any;
  state.view.registry.credentialInputs = [
    { id: 'role', kind: 'native', service: 'aiwg.openbao', account: 'input/role', toolRef: 'tool' },
    { id: 'secret', kind: 'native', service: 'aiwg.openbao', account: 'input/secret', toolRef: 'tool' }];
  await expect(registeredKeyProvider(session).load()).rejects.toMatchObject({ reason: 'transit-configuration' });
  expect(fixture.operations).toEqual([]);
});
