// T01/T02/T04/T06/T13: public host selection refuses unqualified sources before credentials or helpers.
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installHostRegistryUnitAccount, refusedLedgerKeyEnvironment } from '../../helpers/host-registry-account.mjs';
import { manager, base } from '../../fixtures/effects/key-source-inputs.js';
import { registeredKeyProvider, selectedProvider } from '../../../src/effects/host-registry/selection.js';
import { runtime } from '../../../src/effects/host-registry/runtime.mjs';
import { TRANSIT_UNSAFE_ENV } from '../../../src/effects/transit-signer.js';
import { emptyRegistry } from '../../../src/effects/host-registry/operation.js';
import { sourceResultReason, sourceFailure } from '../../../src/effects/key-source-errors.js';
import type { HostProvider } from '../../../src/effects/host-registry/schema-types.js';
import type { Session } from '../../../src/effects/host.js';
import * as host from '../../../src/effects/host.js';
import { prepareRoleHookSettings } from '../../../src/roles/launch.js';
import { registeredKeySource, assertSourceTool } from '../../../src/effects/registered-key-sources.js';
const state = vi.hoisted(() => ({ view: null as any }));
vi.mock('../../../src/security/trust-host-read.mjs', () => ({ readPublicHostContext: () => state.view }));
vi.mock('../../../src/effects/host-registry/renewal-signing.js', () => ({ currentRenewalAuthority: async () => false }));
vi.mock('../../../src/effects/host-registry/administrative.js', () => ({ acceptedPolicyLayers: async () => [] }));
vi.mock('../../../src/effects/host-registry/history.js', () => ({ assertArchiveIntact: () => {} }));
let home: string, restore: () => void, session: Session;
beforeEach(() => {
  for (const name of TRANSIT_UNSAFE_ENV) vi.stubEnv(name, undefined);
  home = mkdtempSync(join(tmpdir(), 'registered-source-')); restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  state.view = { digest: 'generation-1', registry: emptyRegistry(), project: { tenant: 'test', project: 'test', routine: { custom: { providerRef: base.id } }, acceptedRoot: null } };
  session = { projectDir: home, scope: { tenant: 'test', project: 'test', subsystem: 'custom' }, config: { keyProvider: { type: 'registered', ref: base.id } }, deps: {}, env: {}, account: 'test' };
});
afterEach(() => { vi.restoreAllMocks(); restore(); rmSync(home, { recursive: true, force: true }); vi.unstubAllEnvs(); });
it.each(['vault-kv-v2', 'tpm-credential', 'onepassword', 'bitwarden'] as const)('refuses %s even with a fabricated qualification digest', async kind => {
  const provider = { ...manager('onepassword'), kind, qualification: { digest: `sha256:${'1'.repeat(64)}` } } as HostProvider;
  state.view.registry.providers = [provider];
  const helper = vi.spyOn(runtime, 'exec');
  await expect(registeredKeyProvider(session).load()).rejects.toMatchObject({ reason: 'source-qualification-required', exitCode: 2 });
  expect(helper).not.toHaveBeenCalled();
});
it.each([{ CI: 'true' }, { CI: '1' }, { NODE_ENV: 'test' }, { VITEST: 'true' }].flatMap(marker => ['', 'synthetic-legacy-canary'].map(value => ({ marker, value }))))('test markers do not grant a source bypass: %j', async ({ marker, value }) => {
  state.view.registry.providers = [manager('onepassword')]; session.env = refusedLedgerKeyEnvironment(value, marker);
  const helper = vi.spyOn(runtime, 'exec');
  await expect(selectedProvider(session, true)).rejects.toMatchObject({ code: 'UNSAFE_SIGNING_ENVIRONMENT' });
  expect(helper).not.toHaveBeenCalled();
});
it('selector edits refuse before source dispatch', async () => {
  state.view.registry.providers = [manager('onepassword')]; session.config.keyProvider = { type: 'registered', ref: 'redirected' };
  await expect(selectedProvider(session, true)).rejects.toMatchObject({ reason: 'HOST_SELECTOR_REBIND_REQUIRED' });
});
it('TPM ignores ordinary proxy/CA selectors and reaches the qualification refusal before private IO', async () => {
  const provider = { ...manager('onepassword'), kind: 'tpm-credential' } as any;
  state.view.registry.providers = [provider]; session.env = { HTTPS_PROXY: 'https://proxy.example', NODE_EXTRA_CA_CERTS: '/ignored/ca' };
  await expect(registeredKeySource(provider, session, state.view.digest, true).load()).rejects.toMatchObject({ reason: 'source-qualification-required' });
});
it('the shared output reason stays fixed and locator-free', () => {
  expect(sourceResultReason(sourceFailure('qualification-required'))).toBe('SOURCE_QUALIFICATION_REQUIRED');
  expect(sourceResultReason(new Error('secret-canary'))).toBeUndefined();
});
it('refuses unqualified sources before creating role settings for any worker provider', async () => {
  state.view.registry.providers = [manager('onepassword')];
  vi.spyOn(host, 'effectSession').mockResolvedValue(session);
  const helper = vi.spyOn(runtime, 'exec');
  for (const provider of ['claude', 'codex', 'muse']) await expect(prepareRoleHookSettings({ provider, cwd: home } as any))
    .rejects.toMatchObject({ reason: 'source-qualification-required' });
  expect(helper).not.toHaveBeenCalled();
});

it.each([0o020, 0o002])('N2 refuses a root-owned writable tool ancestor: %s', writable => {
  const original = runtime.fs;
  const bytes = Buffer.from('synthetic tool');
  const tool: any = { path: '/fixed/tool', digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`, dependencies: [] };
  runtime.fs = { ...original, lstatSync: (path: string) => ({ uid: 0, mode: 0o755 | (path === '/fixed' ? writable : 0), isSymbolicLink: () => false }),
    statSync: () => ({ isFile: () => true, size: bytes.length, ino: 1, dev: 1, mtimeMs: 1, ctimeMs: 1 }), readFileSync: () => bytes };
  try { expect(() => assertSourceTool(tool)).toThrow('tool-changed'); }
  finally { runtime.fs = original; }
});
