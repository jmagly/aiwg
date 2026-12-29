// Public CLI journeys and refusal paths for transit routine signing and independent file approvals.
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { chmodSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { release } from 'node:os';
import { join } from 'node:path';
import { publicRegistrationFixture } from '../../../fixtures/effects/public-registration.js';
import { transitHttpsFixture } from '../../../fixtures/effects/transit-https.js';
import { readRegistry } from '../../../../src/effects/host-registry/store.mjs';
import { objectDigest, sealOperation, terminalOperation } from '../../../../src/effects/host-registry/operation.js';
import { loadOperationProposal } from '../../../../src/effects/host-registry/proposal.js';
import { registeredTransitCa, transitResourcesDigest, TRANSIT_QUALIFICATION_OUTCOMES } from '../../../../src/effects/host-registry/transit-qualification.js';
import { digest } from '../../../../src/effects/host-registry/files.mjs';
import { TRANSIT_UNSAFE_ENV, type TransitProvider } from '../../../../src/effects/transit-signer.js';
import { effectSession, keyProvider } from '../../../../src/effects/host.js';
import { signVerifiedBytes } from '../../../../src/effects/keys.js';
import { writerInventoryOS } from '../../../../src/effects/host-registry/writer-inventory.js';
let h: Awaited<ReturnType<typeof publicRegistrationFixture>>;
let server: Awaited<ReturnType<typeof transitHttpsFixture>> | undefined;
beforeEach(async () => {
  h = await publicRegistrationFixture(home => { vi.stubEnv('HOME', home); vi.stubEnv('AIWG_CONFIG', join(home, '.config/aiwg')); });
  for (const name of TRANSIT_UNSAFE_ENV) vi.stubEnv(name, undefined);
  vi.spyOn(writerInventoryOS, 'pids').mockReturnValue([]);
});
afterEach(async () => { await server?.close(); server = undefined; vi.restoreAllMocks(); vi.unstubAllEnvs(); h?.cleanup(); });
const enrollArgs = () => ['enroll', '--workspace', h.workspace, '--principal', 'operator@example.test', '--tier', 'standard',
  '--approval-ref', 'approval', '--delegation', 'operator-standard', '--enable-strict', '--all-writers-upgraded'];
async function enroll(extra: string[] = []) {
  return h.run([...enrollArgs(), '--expected-registry-digest', (await readRegistry()).digest, ...extra]);
}
it('a new setup publicly adopts, registers a separate file key, and enables strict approvals without hardware', async () => {
  const registered = await h.register('provider', h.approval()); expect(registered.exitCode, JSON.stringify(registered.body)).toBe(0);
  expect((await readRegistry()).registry.projects[0].approvalPolicy).toBe('legacy-bound');
  const preview = await enroll(['--dry-run']); expect(preview.exitCode, JSON.stringify(preview.body)).toBe(0);
  const result = await enroll(['--interactive']); expect(result.exitCode, JSON.stringify(result.body)).toBe(0);
  const project = (await readRegistry()).registry.projects[0];
  expect(project.approvalPolicy).toBe('strict-independent');
  expect(project.approvals).toContainEqual(expect.objectContaining({ providerRef: 'approval', mode: 'independent' }));
  expect(project.formatFloors.every(f => f.minimumGrantVersion === 3)).toBe(true);
});
it.each(['path', 'fingerprint', 'id'])('refuses registration reusing routine %s', async fault => {
  const provider = h.approval(), before = await readRegistry();
  if (fault === 'path') provider.path = h.routinePath;
  if (fault === 'fingerprint') provider.publicSpkiDer = h.routineKey.publicKey;
  if (fault === 'id') provider.id = 'routine';
  for (const mode of ['--dry-run', '--interactive']) {
    const result = await h.register('provider', provider, mode); expect(result.exitCode).not.toBe(0);
    expect(result.body.reason).toBe('DISTINCT_APPROVAL_KEY_REQUIRED');
    expect((await readRegistry()).digest).toBe(before.digest);
  }
});
it.each(['missing', 'permissions', 'wrong-key'])('refuses %s file key on commit, including a persisted registration plan', async fault => {
  const staged = await h.register('provider', h.approval(), '--dry-run'); expect(staged.exitCode).toBe(0);
  const prepared = await loadOperationProposal(staged.body.planDigest), before = await readRegistry();
  if (fault === 'missing') unlinkSync(h.approvalPath);
  if (fault === 'permissions') chmodSync(h.approvalPath, 0o644);
  if (fault === 'wrong-key') writeFileSync(h.approvalPath, readFileSync(h.routinePath));
  await expect(terminalOperation(prepared, { confirm: async () => {} })).rejects.toThrow(fault === 'missing' ? 'ENOENT' : fault === 'permissions' ? 'REGISTRY_FILE_UNSAFE' : 'HOST_PROVIDER_KEY_MISMATCH');
  expect((await readRegistry()).digest).toBe(before.digest);
});
it('rechecks file separation independently on a frozen registration', async () => {
  const staged = await h.register('provider', h.approval(), '--dry-run');
  const prepared = await loadOperationProposal(staged.body.planDigest);
  (prepared.registry.providers.at(-1)! as any).path = h.routinePath; sealOperation(prepared);
  await expect(terminalOperation(prepared, { confirm: async () => {} })).rejects.toThrow('DISTINCT_APPROVAL_KEY_REQUIRED');
});
it.each(['path', 'fingerprint', 'id', 'missing', 'permissions'])('strict enrollment refuses approval %s after registration', async fault => {
  expect((await h.register('provider', h.approval())).exitCode).toBe(0);
  if (fault === 'missing') unlinkSync(h.approvalPath);
  if (fault === 'permissions') chmodSync(h.approvalPath, 0o644);
  const before = await readRegistry();
  if (fault === 'id') {
    const args = enrollArgs(); args[args.indexOf('--approval-ref') + 1] = 'routine';
    expect((await h.run([...args, '--expected-registry-digest', before.digest, '--dry-run'])).body.reason).toBe('DISTINCT_APPROVAL_KEY_REQUIRED');
  } else if (fault === 'path' || fault === 'fingerprint') {
    // Descriptor tampering is refused by the shared strict enrollment owner, before private IO.
    const provider = before.registry.providers.find(p => p.id === 'approval')!;
    if (fault === 'path' && provider.kind === 'file') provider.path = h.routinePath;
    if (fault === 'fingerprint') provider.publicSpkiDer = h.routineKey.publicKey;
    writeFileSync(join(h.home, '.config/aiwg/security/key-registry.json'), JSON.stringify(before.registry));
    expect((await enroll(['--dry-run'])).body.reason).toBe('DISTINCT_APPROVAL_KEY_REQUIRED');
  } else {
    const result = await enroll(['--interactive']); expect(result.exitCode).not.toBe(0);
    expect((await readRegistry()).digest).toBe(before.digest);
  }
});
async function transit() {
  server = await transitHttpsFixture();
  const provider: TransitProvider = { ...server.provider, caFile: join(h.home, 'ca.pem'),
    auth: { method: 'token-file', inputRef: 'transit-token', policyEvidence: { digest: `sha256:${'1'.repeat(64)}` } } };
  writeFileSync(provider.caFile, server.ca, { mode: 0o600 });
  const token = join(h.home, 'transit-token'); writeFileSync(token, 'synthetic-borrowed-token', { mode: 0o600 });
  expect((await h.register('credential-input', { id: 'transit-token', kind: 'private-file', path: token })).exitCode).toBe(0);
  const result = await h.register('provider', provider); expect(result.exitCode, JSON.stringify(result.body)).toBe(0);
  // The adopted custom selector is retained in host metadata; absent config permits another subsystem's source.
  writeFileSync(h.configPath, JSON.stringify({ effects: { tenant: 'local', project: 'fixture' } }));
  return provider;
}
async function qualify(provider: TransitProvider, fault = '') {
  const { registry } = await readRegistry(), project = registry.projects[0];
  if (fault !== 'unbound') {
    project.routine.job = { providerRef: provider.id }; project.dormantSubsystems = project.dormantSubsystems.filter(s => s !== 'job');
    project.formatFloors.push({ subsystem: 'job', minimumGrantVersion: 1, minimumBundleVersion: 1, v3RecordVersion: 1 });
  }
  const { qualification: _, ...configuration } = provider;
  const record = { schemaVersion: 'aiwg.host-key-qualification.v1', kind: 'transit', providerId: provider.id,
    providerConfigDigest: objectDigest(configuration), resourcesDigest: transitResourcesDigest(registry, provider), caDigest: digest(server!.ca),
    runtimeVersion: process.version, kernelVersion: release(), clientVersion: 'node-https-v1', serverVersion: 'OpenBao v2.5.0',
    budgetMs: 8000, measuredMaxMs: 100, acceptedAt: new Date(Date.now() - 1000).toISOString(),
    outcomes: TRANSIT_QUALIFICATION_OUTCOMES.map(id => ({ id, status: 'passed', durationMs: 1, evidenceDigest: digest(server!.ca) })) };
  if (fault === 'outcome') record.outcomes[0].status = 'failed';
  if (fault === 'resources') record.resourcesDigest = `sha256:${'0'.repeat(64)}`;
  if (fault === 'kind') record.kind = 'keychain';
  return h.register('qualification', record);
}
async function enrollTransit(mode = '--interactive') {
  return h.run(['enroll', '--workspace', h.workspace, '--subsystem', 'job', '--routine-ref', 'transit-test',
    '--expected-registry-digest', (await readRegistry()).digest, mode]);
}
it('registers and enrolls qualified transit, initializes and signs with the existing server-only signer', async () => {
  const provider = await transit(); expect(server!.operations).toEqual([]);
  const qualified = await qualify(provider); expect(qualified.exitCode, JSON.stringify(qualified.body)).toBe(0);
  const enrolled = await enrollTransit(); expect(enrolled.exitCode, JSON.stringify(enrolled.body)).toBe(0);
  const view = await readRegistry(), accepted = view.registry.providers.find(p => p.id === provider.id) as TransitProvider;
  expect(() => registeredTransitCa(accepted, view.registry)).not.toThrow();
  const initialized = await h.run(['init', '--workspace', h.workspace, '--subsystem', 'job', '--expected-registry-digest', view.digest, '--interactive']);
  expect(initialized.exitCode, JSON.stringify(initialized.body)).toBe(0);
  const signer = await keyProvider(await effectSession(h.workspace, 'job')).load();
  try { await signVerifiedBytes(signer, Buffer.from('public transit enrollment'), signer); } finally { await signer.dispose(); }
  expect(server!.operations).toContain('POST /v1/transit/sign/ledger');
  expect(server!.operations.every(op => /\/(?:keys|sign)\/ledger$/.test(op))).toBe(true);
  expect((await readRegistry()).registry.providers.find(p => p.id === provider.id)).not.toHaveProperty('privateKey');
});
it('refuses missing transit qualification before contacting the server', async () => {
  await transit(); const before = await readRegistry();
  for (const mode of ['--dry-run', '--interactive']) expect((await enrollTransit(mode)).body.reason).toBe('TRANSIT_QUALIFICATION_REQUIRED');
  expect((await readRegistry()).digest).toBe(before.digest); expect(server!.operations).toEqual([]);
});
it.each(['outcome', 'resources', 'kind'])('refuses transit qualification with wrong %s', async fault => {
  const provider = await transit(), before = await readRegistry(), result = await qualify(provider, fault);
  expect(result.exitCode).not.toBe(0); expect((await readRegistry()).digest).toBe(before.digest); expect(server!.operations).toEqual([]);
});
it.each(['evidence', 'ca'])('refuses changed transit %s on enrollment and frozen commit', async fault => {
  const provider = await transit(); expect((await qualify(provider)).exitCode).toBe(0);
  const preview = await enrollTransit('--dry-run'); expect(preview.exitCode).toBe(0);
  const prepared = await loadOperationProposal(preview.body.planDigest), before = await readRegistry();
  const accepted = before.registry.providers.find(p => p.id === provider.id)!;
  const path = fault === 'ca' ? provider.caFile : join(h.home, '.config/aiwg/security/qualification', accepted.qualification!.digest.slice(7) + '.json');
  writeFileSync(path, 'changed');
  expect((await enrollTransit('--dry-run')).body.reason).toBe('TRANSIT_QUALIFICATION_CHANGED');
  await expect(terminalOperation(prepared, { confirm: async () => {} })).rejects.toThrow('TRANSIT_QUALIFICATION_CHANGED');
  expect((await readRegistry()).digest).toBe(before.digest); expect(server!.operations).toEqual([]);
});

it('refuses a duplicate approval provider ID without replacing its record', async () => {
  expect((await h.register('provider', h.approval())).exitCode).toBe(0);
  const before = await readRegistry(), result = await h.register('provider', h.approval());
  expect(result.body.reason).toBe('SOURCE_REGISTRATION_ID_EXISTS'); expect((await readRegistry()).digest).toBe(before.digest);
});
it('refuses transit as a strict approval source even though routine registration accepts it', async () => {
  await transit(); const args = enrollArgs(), before = await readRegistry(); args[args.indexOf('--approval-ref') + 1] = 'transit-test';
  const result = await h.run([...args, '--expected-registry-digest', before.digest, '--dry-run']);
  expect(result.body.reason).toBe('APPROVAL_SOURCE_UNSUPPORTED'); expect(server!.operations).toEqual([]);
});
it.each(['missing-evidence', 'evidence-permissions', 'missing-ca', 'ca-permissions', 'missing-token', 'token-permissions'])(
  'refuses %s without committing a routine binding', async fault => {
    const provider = await transit(); expect((await qualify(provider)).exitCode).toBe(0);
    const before = await readRegistry(), accepted = before.registry.providers.find(p => p.id === provider.id)!;
    const path = fault.includes('evidence') ? join(h.home, '.config/aiwg/security/qualification', accepted.qualification!.digest.slice(7) + '.json')
      : fault.includes('ca') ? provider.caFile : join(h.home, 'transit-token');
    if (fault.startsWith('missing')) unlinkSync(path); else chmodSync(path, 0o644);
    const result = await enrollTransit(); expect(result.exitCode).not.toBe(0);
    if (fault === 'missing-evidence') expect(result.body.reason).toBe('TRANSIT_QUALIFICATION_REQUIRED');
    expect((await readRegistry()).digest).toBe(before.digest); expect(server!.operations).toEqual([]);
  });
it('refuses a transit metadata key mismatch before committing enrollment', async () => {
  const provider = await transit(); expect((await qualify(provider)).exitCode).toBe(0);
  server!.state.metadata.keys['1'].public_key = Buffer.from(h.routineKey.publicKey, 'base64').subarray(-32).toString('base64');
  const before = await readRegistry(), result = await enrollTransit();
  expect(result.exitCode).not.toBe(0); expect((await readRegistry()).digest).toBe(before.digest);
  expect(server!.operations).toEqual(['GET /v1/transit/keys/ledger']);
});
it.each(['unrelated-provider', 'file-approval', 'sibling-file-enrollment', 'strict-approvals'])(
  'keeps enrolled transit valid after %s', async change => {
    vi.spyOn(writerInventoryOS, 'pids').mockReturnValue([]);
    const provider = await transit(); expect((await qualify(provider)).exitCode).toBe(0);
    expect((await enrollTransit()).exitCode).toBe(0);
    const initialized = await h.run(['init', '--workspace', h.workspace, '--subsystem', 'job',
      '--expected-registry-digest', (await readRegistry()).digest, '--interactive']);
    expect(initialized.exitCode, JSON.stringify(initialized.body)).toBe(0);
    if (change === 'unrelated-provider') {
      const result = await h.register('provider', { ...provider, id: 'unrelated-transit', key: 'other-ledger' });
      expect(result.exitCode, JSON.stringify(result.body)).toBe(0);
    } else if (change === 'file-approval' || change === 'strict-approvals') {
      const approval = await h.register('provider', h.approval()); expect(approval.exitCode, JSON.stringify(approval.body)).toBe(0);
      if (change === 'strict-approvals') {
        const result = await enroll(['--interactive']); expect(result.exitCode, JSON.stringify(result.body)).toBe(0);
      }
    } else {
      const result = await h.run(['enroll', '--workspace', h.workspace, '--subsystem', 'review', '--routine-ref', 'routine',
        '--expected-registry-digest', (await readRegistry()).digest, '--interactive']);
      expect(result.exitCode, JSON.stringify(result.body)).toBe(0);
    }
    const view = await readRegistry(), accepted = view.registry.providers.find(p => p.id === provider.id) as TransitProvider;
    expect(() => registeredTransitCa(accepted, view.registry)).not.toThrow();
  });
it('stale transit does not block sibling file-key enrollment', async () => {
  const provider = await transit(); expect((await qualify(provider)).exitCode).toBe(0); expect((await enrollTransit()).exitCode).toBe(0);
  writeFileSync(provider.caFile, 'stale CA'); const operations = [...server!.operations];
  const result = await h.run(['enroll', '--workspace', h.workspace, '--subsystem', 'review', '--routine-ref', 'routine',
    '--expected-registry-digest', (await readRegistry()).digest, '--interactive']);
  expect(result.exitCode, JSON.stringify(result.body)).toBe(0); expect(server!.operations).toEqual(operations);
});

it('refuses current-unbound imports, then accepts prospective evidence and enrolls without a dead end', async () => {
  const provider = await transit(), before = await readRegistry();
  const refused = await qualify(provider, 'unbound');
  expect(refused.body.reason).toBe('TRANSIT_PROSPECTIVE_BINDING_REQUIRED');
  expect((await readRegistry()).digest).toBe(before.digest); expect(server!.operations).toEqual([]);
  expect((await qualify(provider)).exitCode).toBe(0);
  const enrolled = await enrollTransit(); expect(enrolled.exitCode, JSON.stringify(enrolled.body)).toBe(0);
  const after = await readRegistry();
  expect(() => registeredTransitCa(after.registry.providers.find(p => p.id === provider.id) as TransitProvider, after.registry)).not.toThrow();
});
