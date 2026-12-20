// Public registration, frozen proposal/recovery and strict activation use real writers with a fake PIV child.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { closeSync, copyFileSync, chmodSync, existsSync, openSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { strictEnrollmentFixture } from '../../../fixtures/effects/strict-enrollment.js';
import { syntheticHardwareQualification } from '../../../fixtures/effects/hardware-qualification.js';
import { testKey } from '../helpers.js';
import { processFixture, fileDigest } from '../process-signer-helpers.js';
import { prepareRegistration, recheckRegistration } from '../../../../src/effects/host-registry/registration.js';
import { prepareEnrollment } from '../../../../src/effects/host-registry/enrollment.js';
import { parseRegistryArgs } from '../../../../src/effects/host-registry/arguments.js';
import { commitOperation, objectDigest, operationOutput } from '../../../../src/effects/host-registry/operation.js';
import { loadOperationProposal } from '../../../../src/effects/host-registry/proposal.js';
import { recheckRecoveryCandidates } from '../../../../src/effects/host-registry/recovery-validation.js';
import { readRegistry } from '../../../../src/effects/host-registry/store.mjs';
import { registeredHardwareTools } from '../../../../src/effects/host-registry/hardware-qualification.js';
import { registryKeysCommand } from '../../../../src/cli/handlers/effect-registry.js';
import { prepareAuthorizationGrant, recordConfirmedAuthorizationGrant } from '../../../../src/policy/authorization-capture.js';
import { readAuthorizationGrants } from '../../../../src/effects/authorization-store.js';
import { effectSession, openLedger } from '../../../../src/effects/host.js';
import { prepareRegisteredRecord } from '../../../../src/effects/host-registry/registration-routing.js';
import { digest } from '../../../../src/effects/host-registry/files.mjs';
import * as proposalRecheck from '../../../../src/effects/host-registry/proposal-recheck.js';
const state = vi.hoisted(() => ({ args: [] as string[] }));
vi.mock('../../../../src/effects/hardware-terminal.js', () => ({ hardwareHelperArgs: () => state.args,
  openHardwareTerminal: () => { const fd = openSync('/dev/null', 'r+'); return { fd, pgid: 1, check() {}, watchExit() {}, close() { closeSync(fd); } }; } }));
vi.mock('../../../../src/effects/host-registry/hardware-release.js', () => ({ assertHardwareRelease() {} }));
let h: Awaited<ReturnType<typeof strictEnrollmentFixture>>, f: ReturnType<typeof processFixture>, provider: any, path: string;
beforeEach(async () => {
  h = await strictEnrollmentFixture(); f = processFixture();
  vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg'));
  writeFileSync(join(f.directory, 'child-private.pem'), testKey('approval').export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  const helper = join(dirname(f.fixture), 'piv-signer.mjs'); copyFileSync('test/fixtures/effects/piv-signer.mjs', helper); chmodSync(helper, 0o600);
  f.tool.dependencies.push({ path: helper, digest: fileDigest(helper) }); state.args = [helper, 'good', f.directory];
  h.registry.providers = h.registry.providers.filter(p => p.id !== 'approval'); h.registry.tools = [f.tool]; h.save();
  provider = { id: 'approval', kind: 'hardware', toolRef: f.tool.id, moduleRef: f.tool.id, serial: '12345678', slot: '9c', protocol: 'aiwg-signer.v1',
    maxMessageBytes: 1024, pinPolicy: 'always', touchPolicy: 'always', interaction: 'required', publicSpkiDer: h.approvalKey.publicKey,
    qualification: null, escrowLocations: [] };
  const candidate = structuredClone(h.registry); candidate.providers.push(provider);
  syntheticHardwareQualification(h.security, candidate, provider);
  path = h.file('hardware-public.json'); writeFileSync(path, JSON.stringify(provider), { mode: 0o600 });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); f.cleanup(); h.cleanup(); });
const authorization = (plan: any) => ({ method: 'terminal' as const, planDigest: objectDigest(plan), receiptEffectIds: [], at: new Date().toISOString() });
async function args(extra: string[] = []) {
  return ['--workspace', h.workspace, '--record-kind', 'provider', '--record-file', path, '--expected-registry-digest', (await readRegistry()).digest, ...extra];
}
it('registers using public describe with zero signs, reloads the proposal, then activates and signs through fake PIV', async () => {
  const prepared = await prepareRegistration(parseRegistryArgs(await args()));
  const output = operationOutput(prepared, true); expect(output.proposal).toBeDefined();
  expect(existsSync(join(f.directory, 'leader.pid'))).toBe(false);
  const loaded = await loadOperationProposal(objectDigest(prepared.plan));
  await commitOperation(loaded, authorization(loaded.plan));
  expect(existsSync(join(f.directory, 'leader.pid'))).toBe(true);
  expect(existsSync(join(f.directory, 'dispatched'))).toBe(false);
  await h.enroll();
  const view = await readRegistry(), selected = view.registry.providers.find(p => p.id === 'approval')!;
  expect(view.registry.projects[0].approvalPolicy).toBe('strict-independent');
  expect(() => registeredHardwareTools(selected as any, view.registry)).not.toThrow();
  const { grant } = await prepareAuthorizationGrant(h.workspace, { categories: ['repo.read'], targets: ['repo:effects-project'],
    environments: ['local'], resources: ['docs/guide'], verbs: ['read'], maxImpact: 'low', tier: 'standard', principal: 'operator@example.test',
    delegationRef: 'operator-standard', expiresAt: new Date(Date.now() + 60000).toISOString() }, { id: 'synthetic-person', sessionId: 'synthetic-native-session' });
  expect(existsSync(join(f.directory, 'dispatched'))).toBe(false);
  await recordConfirmedAuthorizationGrant(h.workspace, grant, 'synthetic-native-event', { action: 'accept', content: { confirm: 'confirm' } });
  const grants = await readAuthorizationGrants(openLedger(await effectSession(h.workspace, 'custom')));
  expect(grants.grants).toHaveLength(1); expect(grants.grants[0].grant.apiVersion).toBe('authorization-grant.aiwg.io/v3');
  expect(existsSync(join(f.directory, 'dispatched'))).toBe(true);
// Spawns describe, registration and signing helpers: about 8 s idle, 14 s on one core, past 30 s on a loaded CI shard (#5079).
}, 120_000);
it('exposes the public CLI writer through the existing terminal authorization transaction', async () => {
  const result = await registryKeysCommand({ cwd: h.workspace, args: ['keys', 'register', ...await args(['--interactive', '--json'])] } as any, {}, { confirm: async () => {} });
  expect(result?.exitCode, result?.message).toBe(0); expect((await readRegistry()).registry.providers).toContainEqual(provider);
});
it.each(['unqualified', 'private-field', 'pin-policy', 'routine-group', 'custom-group', 'wrong-key', 'changed-closure', 'duplicate', 'tombstone'])(
  'refuses %s before signing or saving any provider', async mode => {
    let extra: string[] = [];
    if (mode === 'unqualified') provider.qualification = null;
    if (mode === 'private-field') provider.pin = 'SECRET_CANARY';
    if (mode === 'pin-policy') provider.pinPolicy = 'once';
    if (mode === 'routine-group' || mode === 'custom-group') extra = ['--subsystem', mode === 'custom-group' ? 'custom' : 'review'];
    if (mode === 'changed-closure') h.registry.tools[0].version = 'changed';
    if (mode === 'duplicate') h.registry.providers.push(provider);
    if (mode === 'tombstone') h.registry.tombstones.push({ kind: 'provider', id: provider.id, retirement: null, recordDigest: objectDigest(provider), retiredAt: new Date().toISOString() });
    if (mode === 'wrong-key') state.args[1] = 'wrong-key';
    h.save(); writeFileSync(path, JSON.stringify(provider), { mode: 0o600 });
    const before = (await readRegistry()).digest;
    if (mode === 'wrong-key') await expect((async () => { const prepared = await prepareRegistration(parseRegistryArgs(await args(extra)));
      await commitOperation(prepared, authorization(prepared.plan)); })()).rejects.toBeDefined();
    else await expect(prepareRegistration(parseRegistryArgs(await args(extra)))).rejects.toBeDefined();
    expect((await readRegistry()).digest).toBe(before); expect(existsSync(join(f.directory, 'dispatched'))).toBe(false);
  });
it('recovers only the same public registration and rejects mixed mutations', async () => {
  const p = await prepareRegistration(parseRegistryArgs(await args()));
  const journal = { plan: p.plan, operation: 'register', projectId: p.project.id, files: [], registryBefore: p.view!.digest } as any;
  await expect(recheckRecoveryCandidates(journal, p.view!.registry, p.registry)).resolves.toBeUndefined();
  p.registry.projects[0].project = 'different';
  await expect(recheckRegistration(p)).rejects.toThrow('MIXED_REGISTRATION_REFUSED');
  await expect(recheckRecoveryCandidates(journal, p.view!.registry, p.registry)).rejects.toThrow('MIXED_REGISTRATION_REFUSED');
});
it('refuses hardware routine enrollment before launch', async () => {
  const prepared = await prepareRegistration(parseRegistryArgs(await args())); await commitOperation(prepared, authorization(prepared.plan));
  await expect(prepareEnrollment(parseRegistryArgs(['--workspace', h.workspace, '--subsystem', 'custom', '--routine-ref', 'approval',
    '--expected-registry-digest', (await readRegistry()).digest]))).rejects.toThrow('HARDWARE_APPROVAL_LANE_REQUIRED');
  expect(existsSync(join(f.directory, 'dispatched'))).toBe(false);
});

it('refuses accepted-root drift after a public registration preview before device access', async () => {
  const prepared = await prepareRegistration(parseRegistryArgs(await args()));
  writeFileSync(join(h.workspace, '.aiwg/security/artifact-trust-root.json'), '{}', { mode: 0o600 });
  await expect(commitOperation(prepared, authorization(prepared.plan))).rejects.toBeDefined();
  expect(existsSync(join(f.directory, 'leader.pid'))).toBe(false);
});
it('registers one pinned public tool without invoking it and refuses unsafe closure bytes', async () => {
  h.registry.tools = []; h.save(); writeFileSync(path, JSON.stringify(f.tool), { mode: 0o600 });
  const input = await args(); input[input.indexOf('--record-kind') + 1] = 'tool';
  const prepared = await prepareRegistration(parseRegistryArgs(input));
  await commitOperation(prepared, authorization(prepared.plan));
  expect((await readRegistry()).registry.tools).toEqual([f.tool]);
  expect(existsSync(join(f.directory, 'leader.pid'))).toBe(false);
  const tool = { ...f.tool, id: 'unsafe', digest: `sha256:${'f'.repeat(64)}` };
  writeFileSync(path, JSON.stringify(tool), { mode: 0o600 });
  const next = await args(); next[next.indexOf('--record-kind') + 1] = 'tool';
  await expect(prepareRegistration(parseRegistryArgs(next))).rejects.toThrow('DIGEST_CHANGED');
});
it('N2 hardware preparation uses and hashes the single routed byte snapshot', async () => {
  const bytes = Buffer.from(' ' + JSON.stringify(provider, null, 2) + '\n');
  const reader = vi.fn(() => { writeFileSync(path, '{}'); return bytes; });
  const recheck = vi.spyOn(proposalRecheck, 'recheckLoadedOperation').mockResolvedValue(undefined);
  const prepared = await prepareRegisteredRecord(parseRegistryArgs(await args()), reader);
  expect(reader).toHaveBeenCalledOnce(); expect(prepared.registry.providers.at(-1)).toEqual(provider);
  expect(prepared.plan.inputPreimages).toContainEqual({ path, digest: digest(bytes) });
  recheck.mockRestore();
  await expect(prepared.recheck()).rejects.toThrow('PROPOSAL_INPUT_CHANGED');
});
