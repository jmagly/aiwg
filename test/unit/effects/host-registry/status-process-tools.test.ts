// Status validates every registered plugin closure without launching the helper.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
import { processFixture } from '../process-signer-helpers.js';
import { registryStatus } from '../../../../src/effects/host-registry/status.js';
const state = vi.hoisted(() => ({ view: null as any }));
vi.mock('../../../../src/security/trust-host-read.mjs', () => ({ readPublicHostContext: () => state.view, publicWorkerChannel: () => false }));
vi.mock('../../../../src/effects/host-registry/public-view.js', () => ({ readDiagnosticRegistry: () => null }));
vi.mock('../../../../src/effects/host-registry/native-tool.js', () => ({ assertNativeTool: () => { throw new Error('NATIVE_TOOL_CLOSURE_CHANGED'); } }));
vi.mock('../../../../src/effects/host-registry/selection.js', () => ({ selectedProvider: async () => null }));
vi.mock('../../../../src/effects/host-registry/rebind-remediation.js', () => ({ rebindArgv: async () => null }));
vi.mock('../../../../src/effects/host-registry/administrative.js', () => ({ acceptedPolicyLayers: async () => [], administrativeReadiness: async () => [] }));
vi.mock('../../../../src/effects/host.js', () => ({ effectSession: async () => ({}) }));
let fixture: ReturnType<typeof processFixture>, restore: () => void;
beforeEach(() => {
  fixture = processFixture(); restore = installHostRegistryUnitAccount(fixture.directory, undefined, { allowTmpfs: true });
  mkdirSync(join(fixture.directory, '.config/aiwg/security'), { recursive: true, mode: 0o700 });
  state.view = { project: { id: 'fixture', routine: {}, acceptedRoot: null },
    registry: { credentialInputs: [], tools: [fixture.tool], providers: [fixture.record()] } };
});
afterEach(() => { restore(); fixture.cleanup(); });
it.each([false, true])('checks even an unselected plugin tool read-only (changed=%s)', async changed => {
  if (changed) writeFileSync(fixture.fixture, readFileSync(fixture.fixture, 'utf8') + '\n// drift\n');
  const before = readFileSync(fixture.fixture);
  const result = await registryStatus(fixture.directory);
  expect(result.reason).toBe(changed ? 'PROCESS_SIGNER_TOOL_DIGEST_CHANGED' : 'HOST_PROJECT_ENROLLED_NO_ROOT');
  expect(result.exitCode).toBe(changed ? 5 : 2);
  expect(readFileSync(fixture.fixture)).toEqual(before);
  expect(existsSync(join(fixture.directory, 'leader.pid'))).toBe(false);
});

it('retains native tool checks for shared-keychain tools', async () => {
  state.view.registry.providers.push({ ...fixture.record(), kind: 'keychain' });
  expect((await registryStatus(fixture.directory)).reason).toBe('NATIVE_TOOL_CLOSURE_CHANGED');
});

it('checks hardware executable and module closures without opening a device or terminal', async () => {
  state.view.registry.providers = [{ ...fixture.record(), kind: 'hardware', moduleRef: fixture.tool.id }];
  expect((await registryStatus(fixture.directory)).reason).toBe('HOST_PROJECT_ENROLLED_NO_ROOT');
  expect(existsSync(join(fixture.directory, 'leader.pid'))).toBe(false);
});

it.each(['onepassword', 'bitwarden', 'tpm-credential'])('does not apply the native keychain closure gate to %s tools', async kind => {
  state.view.registry.providers = [{ ...fixture.record(), kind }];
  expect((await registryStatus(fixture.directory)).reason).toBe('HOST_PROJECT_ENROLLED_NO_ROOT');
  expect(existsSync(join(fixture.directory, 'leader.pid'))).toBe(false);
});

it('an unreferenced abandoned tool does not break status for an unrelated project', async () => {
  state.view.registry.providers = [];
  writeFileSync(fixture.fixture, 'changed abandoned tool', { mode: 0o600 });
  expect((await registryStatus(fixture.directory)).reason).toBe('HOST_PROJECT_ENROLLED_NO_ROOT');
});

it('retains checks for a native credential input referencing a tool', async () => {
  state.view.registry.providers = [];
  state.view.registry.credentialInputs = [{ kind: 'native', toolRef: fixture.tool.id }];
  expect((await registryStatus(fixture.directory)).reason).toBe('NATIVE_TOOL_CLOSURE_CHANGED');
});
