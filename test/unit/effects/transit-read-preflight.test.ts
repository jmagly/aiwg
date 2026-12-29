// Stored registries must pass transit input isolation and the writer's full consumer scope.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nativeAdoption, nativeInput } from '../../fixtures/effects/native-adoption.js';
import { publicRegistrationFixture } from '../../fixtures/effects/public-registration.js';
import { transitHttpsFixture } from '../../fixtures/effects/transit-https.js';
import { enableTransitQualificationFixture } from '../../fixtures/effects/transit-qualification.js';
import { qualifyTransit } from '../../../tools/security/qualify-transit.mjs';
import { transitHandoff } from '../../../tools/security/transit/handoff.mjs';
import { objectDigest } from '../../../src/effects/host-registry/operation.js';
import { readRegistry } from '../../../src/effects/host-registry/store.mjs';
import { canonicalBytes } from '../../../src/effects/host-registry/json.mjs';
import { digest } from '../../../src/effects/host-registry/files.mjs';
import { directoryIdentity } from '../../../src/effects/host-registry/identity.mjs';
import { sourceRegistrationScope } from '../../../src/effects/host-registry/source-registration.js';
import { shellCommand } from '../../../src/effects/host-registry/arguments.js';
import { runtime } from '../../../src/effects/host-registry/runtime.mjs';
import { transitResourcesDigest } from '../../../src/effects/host-registry/transit-resources.js';
import { unqualifiedTransitMeasurementProvider } from '../../../src/effects/registered-transit.js';
import { TRANSIT_UNSAFE_ENV, type TransitProvider } from '../../../src/effects/transit-signer.js';
import { LinuxSecretServiceStore } from '../../../src/auth/credential-store.js';
import { effectSession, keyProvider } from '../../../src/effects/host.js';

vi.mock('../../../src/effects/host-registry/native-tool.js', () => ({
  nativeTool: () => ({ id: 'os-secret-tool', path: '/usr/bin/secret-tool', digest: `sha256:${'1'.repeat(64)}`,
    version: 'os-native-v2', ownerUid: 0, mode: 0o755, dependencies: [] }), assertNativeTool: vi.fn(),
}));

let h: Awaited<ReturnType<typeof publicRegistrationFixture>>, f: Awaited<ReturnType<typeof transitHttpsFixture>>;
let options: any, registryPath: string;
const confirm = async () => {};
beforeEach(async () => {
  vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src');
  h = await publicRegistrationFixture(home => { vi.stubEnv('HOME', home); vi.stubEnv('AIWG_CONFIG', join(home, '.config/aiwg')); });
  for (const name of TRANSIT_UNSAFE_ENV) vi.stubEnv(name, undefined);
  f = await transitHttpsFixture(); enableTransitQualificationFixture(f);
  const token = join(h.home, 'token'), caFile = join(h.home, 'ca.pem'), evidence = join(h.home, 'evidence');
  writeFileSync(token, 'synthetic-borrowed-token', { mode: 0o600 }); writeFileSync(caFile, f.ca, { mode: 0o600 });
  mkdirSync(evidence, { mode: 0o700 });
  expect((await h.register('credential-input', { id: 'token', kind: 'private-file', path: token })).exitCode).toBe(0);
  f.provider = { ...f.provider, caFile, auth: { method: 'token-file', inputRef: 'token', policyEvidence: { digest: `sha256:${'1'.repeat(64)}` } } };
  expect((await h.register('provider', f.provider)).exitCode).toBe(0);
  options = { workspace: h.workspace, 'provider-ref': f.provider.id, subsystem: 'job', 'evidence-dir': evidence, operator: 'fixture', interactive: true };
  registryPath = join(h.home, '.config/aiwg/security/key-registry.json');
});
afterEach(async () => { vi.restoreAllMocks(); await f?.close(); h?.cleanup(); vi.unstubAllEnvs(); });

it('keeps ordinary file signing usable with an unrelated stored credential collision', async () => {
  const view = await readRegistry();
  view.registry.credentialInputs.push({ id: 'unused', kind: 'private-file', path: h.routinePath });
  writeFileSync(registryPath, canonicalBytes(view.registry));
  const signer = await keyProvider(await effectSession(h.workspace, 'custom')).load();
  try { expect(await signer.sign(Buffer.from('ordinary file signing'))).toHaveLength(64); }
  finally { await signer.dispose(); }
  expect(f.operations).toEqual([]);
});

it.each(['qualification', 'measurement-provider', 'signing'].flatMap(lane => ['private-file', 'native-role', 'native-secret'].map(kind => [lane, kind])))
  ('%s rejects a hand-written %s input/key collision before opening it or sending requests', async (lane, kind) => {
  let nativeWorkspace = '';
  if (kind.startsWith('native')) {
    const native = await nativeAdoption(h), adopted = await native.adopt();
    expect(adopted.exitCode, JSON.stringify(adopted.body)).toBe(0); nativeWorkspace = native.workspace;
  }
  if (lane === 'signing') {
    await qualifyTransit(options, { interaction: { confirm } });
    writeFileSync(h.configPath, JSON.stringify({ effects: { tenant: 'local', project: 'fixture' } }));
    const enrolled = await h.run(['enroll', '--workspace', h.workspace, '--subsystem', 'job', '--routine-ref', f.provider.id,
      '--expected-registry-digest', (await readRegistry()).digest, '--interactive']);
    expect(enrolled.exitCode, JSON.stringify(enrolled.body)).toBe(0);
  }
  const view = await readRegistry(), provider = view.registry.providers.find(p => p.id === f.provider.id) as TransitProvider;
  // Bypass every registration writer: model a registry that already stores the collision.
  if (kind === 'private-file') view.registry.credentialInputs[0] = { id: 'token', kind: 'private-file', path: h.routinePath };
  else {
    view.registry.credentialInputs.push(nativeInput(), nativeInput('secret'));
    const key = view.registry.providers.find(p => p.id === 'native-key')!;
    if (key.kind === 'keychain' && kind === 'native-secret') key.account = nativeInput('secret').account;
    provider.auth = { method: 'approle', mount: 'approle', role: 'ledger', roleIdRef: 'role', secretIdRef: 'secret',
      maxTtlSeconds: 60, secretIdUseBudget: 12, policyEvidence: { digest: `sha256:${'1'.repeat(64)}` } };
    view.registry.jevRefusals.push({ kind: 'approle', origin: provider.origin, authMount: 'approle', role: 'ledger' });
  }
  if (lane === 'signing') {
    // Keep public qualification valid for the changed dependency closure, so only the read guard can refuse.
    const directory = join(h.home, '.config/aiwg/security/qualification');
    const record = JSON.parse(readFileSync(join(directory, provider.qualification!.digest.slice(7) + '.json'), 'utf8'));
    record.resourcesDigest = transitResourcesDigest(view.registry, provider);
    const { qualification: _qualification, ...configuration } = provider;
    record.providerConfigDigest = objectDigest(configuration);
    const bytes = canonicalBytes(record); provider.qualification = { digest: digest(bytes) };
    writeFileSync(join(directory, provider.qualification.digest.slice(7) + '.json'), bytes, { mode: 0o600 });
  }
  writeFileSync(registryPath, canonicalBytes(view.registry));
  const stored = await readRegistry(); // Shape/path validation accepts this stored registry.
  f.operations.length = 0;
  const exec = vi.spyOn(runtime, 'exec'), storeRead = vi.spyOn(LinuxSecretServiceStore.prototype, 'loadSecret');
  const open = vi.spyOn(runtime.fs, 'openSync'), read = vi.spyOn(runtime.fs, 'readFileSync'), consent = vi.fn(confirm);
  const evidenceBefore = readdirSync(options['evidence-dir']);
  if (lane === 'measurement-provider') expect(() => unqualifiedTransitMeasurementProvider(provider,
    { projectDir: h.workspace, env: process.env } as any, stored.digest, { caDigest: digest(f.ca) }))
    .toThrow('CREDENTIAL_INPUT_SIGNING_KEY_COLLISION');
  const run = async () => {
    if (lane === 'qualification') return qualifyTransit(options, { interaction: { confirm: consent } });
    const source = lane === 'signing' ? keyProvider(await effectSession(h.workspace, 'job'))
      : unqualifiedTransitMeasurementProvider(provider, { projectDir: h.workspace, env: process.env } as any, stored.digest, { caDigest: digest(f.ca) });
    const signer = await source.load();
    try { await signer.sign(Buffer.from('synthetic collision probe')); } finally { await signer.dispose(); }
  };
  await expect(run()).rejects.toThrow('CREDENTIAL_INPUT_SIGNING_KEY_COLLISION');
  expect(open.mock.calls.some(([path]) => String(path) === h.routinePath)).toBe(false);
  expect(read.mock.calls.some(([path]) => String(path) === h.routinePath)).toBe(false);
  expect(exec).not.toHaveBeenCalled();
  if (nativeWorkspace) await expect(keyProvider(await effectSession(nativeWorkspace, 'custom')).load())
    .rejects.toThrow('SIGNING_KEY_CREDENTIAL_INPUT_COLLISION');
  expect(exec).not.toHaveBeenCalled(); expect(storeRead).not.toHaveBeenCalled();
  expect(f.operations).toEqual([]); expect(consent).not.toHaveBeenCalled();
  expect(readdirSync(options['evidence-dir'])).toEqual(evidenceBefore);
});

async function approvalOnlySibling(policy: 'grant-required' | 'terminal-or-grant') {
  const view = await readRegistry(), first = view.registry.projects[0];
  first.routine.job = { providerRef: f.provider.id };
  first.dormantSubsystems = first.dormantSubsystems.filter(s => s !== 'job');
  first.formatFloors.push({ subsystem: 'job', minimumGrantVersion: 1, minimumBundleVersion: 1, v3RecordVersion: 1 });
  const sibling = structuredClone(first); sibling.id = 'approval-only'; sibling.project = 'approval-only'; sibling.adminPolicy = policy;
  sibling.routine = { custom: { providerRef: 'routine' } }; sibling.dormantSubsystems = ['job', 'review', 'delivery'];
  sibling.approvals = [{ principal: 'fixture-approval', tier: 'standard', providerRef: f.provider.id,
    publicSpkiDer: f.provider.publicSpkiDer, mode: 'legacy-bound', delegationIds: ['fixture-delegation'] }];
  const second = join(h.home, 'second'); mkdirSync(join(second, '.aiwg'), { recursive: true, mode: 0o700 });
  sibling.workspace = directoryIdentity(second); sibling.artifactRoot = directoryIdentity(join(second, '.aiwg'));
  view.registry.projects.push(sibling);
  return { view, first, sibling };
}
it('refuses a grant-required approval-only sibling of a terminal routine consumer before consent, requests or evidence', async () => {
  const { view } = await approvalOnlySibling('grant-required');
  writeFileSync(registryPath, canonicalBytes(view.registry));
  const before = await readRegistry(), consent = vi.fn(confirm);
  await expect(qualifyTransit(options, { interaction: { confirm: consent } })).rejects.toThrow('TRANSIT_MIXED_ADMIN_POLICIES');
  expect(consent).not.toHaveBeenCalled(); expect(f.operations).toEqual([]);
  expect(readdirSync(options['evidence-dir'])).toEqual([]); expect((await readRegistry()).digest).toBe(before.digest);
});
it('includes same-policy approval-only consumers in measured grant handoffs', async () => {
  const { view, first, sibling } = await approvalOnlySibling('grant-required'); first.adminPolicy = 'grant-required';
  writeFileSync(registryPath, canonicalBytes(view.registry));
  const result = await qualifyTransit(options, { interaction: { confirm } });
  expect(result.status).toBe('not-yet-registered');
  expect(result.registrationGrantCommands.map((r: any) => r.projectId).sort()).toEqual([first.id, sibling.id].sort());
  expect(result.registrationGrantCommands.find((r: any) => r.projectId === sibling.id)).toMatchObject({ workspace: sibling.workspace.path,
    arguments: { targets: [`repo:${sibling.project}`] } });
  expect(result.registrationCommand).toBe(`aiwg effect keys register --workspace ${h.workspace} --authorize "$PLAN"`);
});
it('keeps same-policy terminal approval-only consumers on the interactive handoff', async () => {
  const { view, first, sibling } = await approvalOnlySibling('terminal-or-grant');
  const scope = sourceRegistrationScope(view.registry, first.id, f.provider.id);
  expect(scope.affectedProjects.map(row => row.projectId).sort()).toEqual([first.id, sibling.id].sort());
  const result = transitHandoff(view.registry, scope, h.workspace, ['--workspace', h.workspace], shellCommand);
  expect(result.registrationGrantCommands).toEqual([]);
  expect(result.registrationCommand).toBe(`aiwg effect keys register --workspace ${h.workspace} --interactive`);
});

it('refuses an unresolved consumer with a stable handoff error', async () => {
  const { registry } = await readRegistry();
  const scope = { affectedProjects: [{ projectId: 'missing' }] };
  expect(() => transitHandoff(registry, scope, h.workspace, ['--workspace', h.workspace], shellCommand))
    .toThrow('TRANSIT_CONSUMER_MISSING');
});

it('keeps token-file transit and ordinary file signing usable with an unrelated stored native collision', async () => {
  const native = await nativeAdoption(h); expect((await native.adopt()).exitCode).toBe(0);
  const view = await readRegistry(); view.registry.credentialInputs.push(nativeInput());
  writeFileSync(registryPath, canonicalBytes(view.registry));
  const exec = vi.spyOn(runtime, 'exec');
  expect((await qualifyTransit(options, { interaction: { confirm } })).status).toBe('completed');
  const signer = await keyProvider(await effectSession(h.workspace, 'custom')).load();
  try { expect(await signer.sign(Buffer.from('file default stays usable'))).toHaveLength(64); }
  finally { await signer.dispose(); }
  expect(exec).not.toHaveBeenCalled();
});
