// T04: source records use frozen proposals, ordinary authorization and registry-last publication.
import { chmodSync, mkdtempSync, mkdirSync, realpathSync, statSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir, release } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
import { testKey } from '../helpers.js';
import { LedgerSigningKey, staticKeyProvider } from '../../../../src/effects/keys.js';
import { openEffectLedger, initLedgerKeyring } from '../../../../src/effects/ledger.js';
import { registryKeysCommand } from '../../../../src/cli/handlers/effect-registry.js';
import { readRegistry } from '../../../../src/effects/host-registry/store.mjs';
import { digest, accountPaths } from '../../../../src/effects/host-registry/files.mjs';
import { objectDigest, terminalOperation, sealOperation } from '../../../../src/effects/host-registry/operation.js';
import { loadOperationProposal } from '../../../../src/effects/host-registry/proposal.js';
import { validateSourceRegistration, sourceRegistrationScope, prepareSourceRegistration } from '../../../../src/effects/host-registry/source-registration.js';
import { manager } from '../../../fixtures/effects/key-source-inputs.js';
import { prepareRoleHookSettings, readRoleHookSettings } from '../../../../src/roles/launch.js';
import { sourceResourcesDigest } from '../../../../src/effects/host-registry/source-resources.js';
import { SOURCE_OUTCOMES, assertSourceQualification } from '../../../../src/effects/host-registry/source-qualification.js';
import { validateFileTargets } from '../../../../src/effects/host-registry/transaction-files.mjs';
import { parseRegistryArgs } from '../../../../src/effects/host-registry/arguments.js';
import * as proposalRecheck from '../../../../src/effects/host-registry/proposal-recheck.js';
import { validateShape } from '../../../../src/effects/host-registry/schema.mjs';
import { prepareRegisteredRecord } from '../../../../src/effects/host-registry/registration-routing.js';
let home: string, workspace: string, restore: () => void;
const consent = { confirm: async () => {} };
const ctx = (args: string[]) => ({ args: ['keys', ...args, '--json'], cwd: workspace } as any);
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'source-register-')); restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  workspace = join(home, 'workspace'); mkdirSync(join(workspace, '.aiwg'), { recursive: true, mode: 0o700 });
  vi.stubEnv('AIWG_CONFIG', join(home, '.config/aiwg'));
  const keyPath = join(home, 'key'); writeFileSync(keyPath, testKey('a').export({ type: 'pkcs8', format: 'der' }).toString('base64'), { mode: 0o600 });
  const config = Buffer.from(JSON.stringify({ effects: { tenant: 'local', project: 'fixture', keyProvider: { type: 'file', path: keyPath } } }));
  writeFileSync(join(workspace, '.aiwg/aiwg.config'), config, { mode: 0o600 });
  await initLedgerKeyring(openEffectLedger({ projectDir: workspace, scope: { tenant: 'local', project: 'fixture', subsystem: 'custom' }, writer: 'legacy', keyProvider: staticKeyProvider(testKey('a')) }));
  const result = await registryKeysCommand(ctx(['adopt', '--workspace', workspace, '--tenant', 'local', '--project', 'fixture',
    '--expected-config-digest', digest(config), '--expected-registry-digest', 'absent', '--trust', 'none',
    '--subsystem', 'review', '--dormant', '--subsystem', 'job', '--dormant', '--subsystem', 'delivery', '--dormant',
    '--subsystem', 'custom', '--id', 'legacy', '--kind', 'file', '--path', keyPath, '--expected-keyid', new LedgerSigningKey(testKey('a')).keyid, '--interactive']), {}, consent);
  expect(result?.exitCode, result?.message).toBe(0);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); restore(); rmSync(home, { recursive: true, force: true }); });
async function stage(kind: string, record: unknown, suffix = kind) {
  const file = join(home, suffix + '.json'); writeFileSync(file, JSON.stringify(record), { mode: 0o600 });
  const view = await readRegistry();
  const result = await registryKeysCommand(ctx(['register', '--workspace', workspace, '--record-kind', kind, '--record-file', file,
    '--expected-registry-digest', view.digest, '--dry-run']), {}, consent);
  return { result, view, file, body: JSON.parse(result!.message!) };
}
async function registerPrerequisites() {
  const tool = await stage('tool', helperTool());
  expect(tool.result?.exitCode, tool.result?.message).toBe(0);
  expect((await registryKeysCommand(ctx(['register', '--workspace', workspace, '--authorize', tool.body.planDigest, '--interactive']), {}, consent))?.exitCode).not.toBe(0);
  expect((await registryKeysCommand(ctx(['register', '--workspace', workspace, '--authorize', tool.body.planDigest]), {}, consent))?.exitCode).toBe(2);
  // Terminal-only host policy selects the exact persisted proposal, then confirms its digest.
  const prepared = await loadOperationProposal(tool.body.planDigest);
  const { terminalOperation } = await import('../../../../src/effects/host-registry/operation.js');
  await terminalOperation(prepared, consent);
  const input = await stage('credential-input', { id: 'op-token', kind: 'native', service: 'aiwg.effect-signing.inputs', account: 'input/op-token', toolRef: 'op' });
  expect(input.result?.exitCode, input.result?.message).toBe(0);
  await terminalOperation(await loadOperationProposal(input.body.planDigest), consent);
}
it('registers a source descriptor without loading it or changing an existing binding or approval policy', async () => {
  await registerPrerequisites();
  const before = await readRegistry(), staged = await stage('provider', manager('onepassword'));
  expect(staged.result?.exitCode, staged.result?.message).toBe(0);
  const result = await registryKeysCommand(ctx(['register', '--workspace', workspace, '--record-kind', 'provider', '--record-file', staged.file,
    '--expected-registry-digest', before.digest, '--interactive']), {}, consent);
  expect(result?.exitCode, result?.message).toBe(0);
  const after = await readRegistry(); expect(after.registry.providers.at(-1)?.kind).toBe('onepassword');
  expect(after.registry.projects).toEqual(before.registry.projects); expect(after.registry.revision).toBe(before.registry.revision + 1);
  const enrollment = await registryKeysCommand(ctx(['enroll', '--workspace', workspace, '--subsystem', 'job', '--routine-ref', 'source-test',
    '--expected-registry-digest', after.digest, '--dry-run']), {}, consent);
  expect(JSON.parse(enrollment!.message!).reason).toBe('SOURCE_QUALIFICATION_REQUIRED');
  expect((await readRegistry()).digest).toBe(after.digest);
});
it.each(['file', 'mixed', 'replacement', 'scope', 'stale-input', 'false-requalification'])('refuses %s tampering of the frozen registration', async mode => {
  const staged = await stage('tool', helperTool());
  expect(staged.result?.exitCode, staged.result?.message).toBe(0);
  const prepared = await loadOperationProposal(staged.body.planDigest);
  if (mode === 'file') prepared.files.push({ path: join(home, 'unexpected'), before: null, after: Buffer.from('unexpected') });
  if (mode === 'mixed') prepared.registry.projects[0].adminPolicy = 'grant-required';
  if (mode === 'replacement') prepared.registry.tools = [{ ...prepared.registry.tools[0], id: 'changed' }];
  if (mode === 'scope') prepared.plan.categories = ['admin.policy.write'];
  if (mode === 'false-requalification') prepared.plan.transitQualification = { action: 'requalification', providerId: 'op', previousDigest: null, bindings: [] };
  if (mode === 'stale-input') {
    writeFileSync(staged.file, JSON.stringify({ changed: true }));
    await expect(loadOperationProposal(staged.body.planDigest)).rejects.toThrow('PROPOSAL_INPUT_CHANGED');
  } else expect(() => validateSourceRegistration(prepared)).toThrow();
  expect((await readRegistry()).digest).toBe(staged.view.digest);
});
it('retains repeated IDs as a schema/semantic refusal rather than replacing records', async () => {
  await registerPrerequisites();
  const view = await readRegistry(), staged = await stage('tool', view.registry.tools[0], 'duplicate');
  expect(staged.result?.exitCode).not.toBe(0); expect((await readRegistry()).digest).toBe(view.digest);
});
it('requires every existing consumer when attaching qualification to a shared provider', async () => {
  const { registry } = await readRegistry(), current = registry.projects[0];
  const sibling = structuredClone(current); sibling.id = 'sibling'; sibling.routine.custom = { providerRef: 'shared' };
  const unrelated = structuredClone(current); unrelated.id = 'unrelated';
  registry.projects.push(sibling, unrelated);
  expect(sourceRegistrationScope(registry, current.id, 'shared').affectedProjects.map(row => row.projectId).sort()).toEqual([current.id, sibling.id].sort());
  expect(sourceRegistrationScope(registry, current.id).affectedProjects.map(row => row.projectId)).toEqual([current.id]);
});
it.each(['register', 'other-operation', 'replacement', 'wrong-digest'])('qualification publication target is immutable and digest-bound: %s', mode => {
  const hash = `sha256:${'1'.repeat(64)}`, paths = accountPaths();
  const journal: any = { operation: mode === 'other-operation' ? 'enroll' : 'register', files: [{
    path: join(paths.security, 'qualification', hash.slice(7) + '.json'), beforeDigest: mode === 'replacement' ? hash : null,
    afterDigest: mode === 'wrong-digest' ? `sha256:${'2'.repeat(64)}` : hash,
  }] };
  if (mode === 'register') expect(() => validateFileTargets(paths, journal)).not.toThrow();
  else expect(() => validateFileTargets(paths, journal)).toThrow('HOST_TRANSACTION_TARGET_INVALID');
});
it('publishes kind-specific public qualification through the normal transaction without enabling fabricated evidence', async () => {
  await registerPrerequisites();
  const staged = await stage('provider', manager('onepassword'));
  await terminalOperation(await loadOperationProposal(staged.body.planDigest), consent);
  const view = await readRegistry(), provider = view.registry.providers.find(row => row.id === 'source-test')!;
  const { qualification: _, ...configuration } = provider;
  const record = { schemaVersion: 'aiwg.host-key-qualification.v1', kind: 'onepassword', providerId: provider.id,
    providerConfigDigest: objectDigest(configuration), resourcesDigest: sourceResourcesDigest(view.registry), runtimeVersion: process.version,
    kernelVersion: release(), productVersion: 'synthetic-shape-only', productMode: 'service-account', uid: process.getuid!(), ipcScope: 'synthetic-only',
    toolClosureDigest: objectDigest(view.registry.tools), budgetMs: 8000, measuredMaxMs: 100, readMaxMs: 50, cleanupMaxMs: 50,
    outcomes: SOURCE_OUTCOMES.map(id => ({ id, status: 'passed', durationMs: 1, evidenceDigest: `sha256:${'1'.repeat(64)}` })), acceptedAt: new Date().toISOString() };
  const qualification = await stage('qualification', record);
  expect(qualification.result?.exitCode, qualification.result?.message).toBe(0);
  await terminalOperation(await loadOperationProposal(qualification.body.planDigest), consent);
  const after = await readRegistry(), registered = after.registry.providers.find(row => row.id === provider.id)!;
  expect(registered.qualification).not.toBeNull();
  expect(() => assertSourceQualification(registered, after.registry)).toThrow('qualification-required');
  expect(after.registry.projects).toEqual(view.registry.projects);
  const stored = readFileSync(join(accountPaths().security, 'qualification', registered.qualification!.digest.slice(7) + '.json'), 'utf8');
  expect(JSON.parse(stored)).toEqual(record); expect(stored.endsWith('\n')).toBe(true);
});
it('binds real host generation and the authority manifest into settings and refuses subsequent registry drift', async () => {
  const context: any = { provider: 'claude', cwd: workspace, finalPath: join(workspace, 'final.json'), briefPath: join(workspace, 'brief.md'),
    briefDigest: `sha256:${'1'.repeat(64)}`, accessRole: { name: 'fixture', digest: `sha256:${'2'.repeat(64)}`, bundleDigest: `sha256:${'3'.repeat(64)}` },
    permissions: { sandbox: 'read-only', network: 'deny' } };
  const path = await prepareRoleHookSettings(context), invocation = { ...context, argv: ['claude', '--settings', path] };
  const originalSettings = readFileSync(path, 'utf8');
  const bound = await readRoleHookSettings(invocation), view = await readRegistry();
  expect(bound.hostRegistryGeneration).toBe(view.digest); expect(bound.authorityManifestDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
  view.registry.revision++;
  writeFileSync(accountPaths().registry, JSON.stringify(view.registry) + '\n', { mode: 0o600 });
  await expect(readRoleHookSettings(invocation)).rejects.toThrow('HOST_REGISTRY_CHANGED');
  expect(readFileSync(path, 'utf8')).toBe(originalSettings);
});

function nativeRecord(encoding: 'legacy-auto' | 'pkcs8-base64' = 'pkcs8-base64') {
  return { id: 'new-native', kind: 'keychain', service: 'effects.aiwg.io', account: 'ledger/new', toolRef: 'op', encoding,
    access: 'read-only', publicSpkiDer: new LedgerSigningKey(testKey('a')).publicKey, interaction: 'none', qualification: null, escrowLocations: [] };
}
it.each(['dry-run', 'interactive'])('L1 refuses fresh legacy-auto keychain registration at %s', async mode => {
  await registerPrerequisites();
  const view = await readRegistry(), file = join(home, 'new-native.json');
  writeFileSync(file, JSON.stringify(nativeRecord('legacy-auto')), { mode: 0o600 });
  const result = await registryKeysCommand(ctx(['register', '--workspace', workspace, '--record-kind', 'provider', '--record-file', file,
    '--expected-registry-digest', view.digest, '--' + mode]), {}, consent);
  expect(result?.exitCode).not.toBe(0);
  expect(result?.message).toContain('LEGACY_AUTO_ADOPT_ONLY');
  expect((await readRegistry()).digest).toBe(view.digest);
});
it('L1 refuses a frozen commit changed to legacy-auto; new keychains require qualification', async () => {
  await registerPrerequisites();
  const staged = await stage('provider', nativeRecord()); expect(staged.result?.exitCode, staged.result?.message).toBe(0);
  const prepared = await loadOperationProposal(staged.body.planDigest);
  const provider = prepared.registry.providers.at(-1)!;
  if (provider.kind !== 'keychain') throw new Error();
  provider.encoding = 'legacy-auto'; sealOperation(prepared);
  await expect(terminalOperation(prepared, consent)).rejects.toThrow('LEGACY_AUTO_ADOPT_ONLY');
  expect((await readRegistry()).digest).toBe(staged.view.digest);
  provider.encoding = 'pkcs8-base64'; sealOperation(prepared);
  await terminalOperation(prepared, consent);
  expect(() => assertSourceQualification(provider, prepared.registry)).toThrow('qualification-required');
});
it('G1 rejects inline qualification during preparation independently of the commit recheck', async () => {
  await registerPrerequisites();
  const record = { ...manager('onepassword'), qualification: { digest: `sha256:${'1'.repeat(64)}` } };
  const file = join(home, 'inline-qualification.json'); writeFileSync(file, JSON.stringify(record), { mode: 0o600 });
  const view = await readRegistry();
  vi.spyOn(proposalRecheck, 'recheckLoadedOperation').mockResolvedValue(undefined);
  await expect(prepareSourceRegistration(parseRegistryArgs(['--workspace', workspace, '--record-kind', 'provider', '--record-file', file,
    '--expected-registry-digest', view.digest]))).rejects.toThrow('REGISTER_QUALIFICATION_SEPARATELY');
  expect((await readRegistry()).digest).toBe(view.digest);
});
it('G3 independently rejects inline qualification on a previously valid frozen commit', async () => {
  await registerPrerequisites();
  const staged = await stage('provider', manager('onepassword'));
  const prepared = await loadOperationProposal(staged.body.planDigest);
  prepared.registry.providers.at(-1)!.qualification = { digest: `sha256:${'1'.repeat(64)}` }; sealOperation(prepared);
  expect(() => validateSourceRegistration(prepared)).toThrow('REGISTER_QUALIFICATION_SEPARATELY');
  await expect(terminalOperation(prepared, consent)).rejects.toThrow('REGISTER_QUALIFICATION_SEPARATELY');
  expect((await readRegistry()).digest).toBe(staged.view.digest);
});
it('G2 registers a KV provider with KV, AppRole and escrow guards at validation and commit', async () => {
  await registerPrerequisites();
  for (const id of ['role-id', 'secret-id']) {
    const input = await stage('credential-input', { id, kind: 'native', service: 'aiwg.effect-signing.inputs', account: 'input/' + id, toolRef: 'op' });
    await terminalOperation(await loadOperationProposal(input.body.planDigest), consent);
  }
  const record = { ...manager('onepassword'), kind: 'vault-kv-v2', origin: 'https://bao.example', caFile: join(home, 'ca.pem'),
    mount: 'signing', path: 'ledger/key', field: 'private', kvVersion: 7,
    auth: { method: 'approle', mount: 'approle', role: 'signer', roleIdRef: 'role-id', secretIdRef: 'secret-id', maxTtlSeconds: 60, secretIdUseBudget: 10, policyEvidence: { digest: `sha256:${'1'.repeat(64)}` } },
    escrowLocations: [{ origin: 'https://escrow.example', mount: 'backups', path: 'ledger/key' }] };
  for (const name of ['toolRef', 'configDir', 'accountId', 'vaultId', 'itemId', 'fieldId', 'session', 'dedicatedSigningVault']) delete (record as any)[name];
  const staged = await stage('provider', record); expect(staged.result?.exitCode, staged.result?.message).toBe(0);
  const prepared = await loadOperationProposal(staged.body.planDigest);
  expect(() => validateSourceRegistration(prepared)).not.toThrow();
  await terminalOperation(prepared, consent);
  expect((await readRegistry()).registry.jevRefusals).toEqual(expect.arrayContaining([
    { kind: 'kv-path', origin: record.origin, mount: record.mount, path: record.path },
    { kind: 'approle', origin: record.origin, authMount: record.auth.mount, role: record.auth.role },
    { kind: 'kv-path', ...record.escrowLocations[0] },
  ]));
});
it.each(['itemId', 'userId'])('L4 schema rejects Bitwarden %s names rather than passing a bw search', field => {
  const provider = manager('bitwarden');
  expect(() => validateShape('provider', provider)).not.toThrow();
  (provider as any)[field] = 'a-key-name';
  expect(() => validateShape('provider', provider)).toThrow('REGISTRY_SCHEMA_INVALID');
});

it('L1 rejects legacy-auto during preparation independently of the commit guard', async () => {
  await registerPrerequisites();
  const file = join(home, 'legacy-inline.json'); writeFileSync(file, JSON.stringify(nativeRecord('legacy-auto')), { mode: 0o600 });
  const view = await readRegistry();
  vi.spyOn(proposalRecheck, 'recheckLoadedOperation').mockResolvedValue(undefined);
  await expect(prepareSourceRegistration(parseRegistryArgs(['--workspace', workspace, '--record-kind', 'provider', '--record-file', file,
    '--expected-registry-digest', view.digest]))).rejects.toThrow('LEGACY_AUTO_ADOPT_ONLY');
  expect((await readRegistry()).digest).toBe(view.digest);
});

function helperTool() {
  const path = realpathSync(process.execPath), stat = statSync(path);
  return { id: 'op', path, digest: digest(readFileSync(path)), version: 'fixture', ownerUid: stat.uid, mode: stat.mode & 0o7777, dependencies: [] };
}
function refusedProvider(kind: string) {
  const fixture = JSON.parse(readFileSync('test/fixtures/host-registry/schema/valid-strict-transit.json', 'utf8'));
  return { ...fixture.providers.find((p: any) => p.kind === kind), id: 'refused', ...(kind === 'unknown' ? { kind } : {}) };
}
it.each(['plugin', 'unknown'].flatMap(kind => ['dry-run', 'interactive'].map(mode => ({ kind, mode })) ))(
  'N1 routing refuses $kind registration at $mode', async ({ kind, mode }) => {
    const view = await readRegistry(), file = join(home, 'refused.json');
    writeFileSync(file, JSON.stringify(refusedProvider(kind)), { mode: 0o600 });
    const result = await registryKeysCommand(ctx(['register', '--workspace', workspace, '--record-kind', 'provider', '--record-file', file,
      '--expected-registry-digest', view.digest, '--' + mode]), {}, consent);
    expect(result?.exitCode).not.toBe(0);
    expect(result?.message).toContain(kind === 'unknown' ? 'REGISTRY_SCHEMA_INVALID' : 'SOURCE_REGISTRATION_KIND_UNSUPPORTED');
    expect((await readRegistry()).digest).toBe(view.digest);
  });
it.each(['plugin'])('N1 preparation independently refuses %s', async kind => {
  const view = await readRegistry(), file = join(home, 'prepare-refused.json');
  writeFileSync(file, JSON.stringify(refusedProvider(kind)), { mode: 0o600 });
  vi.spyOn(proposalRecheck, 'recheckLoadedOperation').mockResolvedValue(undefined);
  await expect(prepareSourceRegistration(parseRegistryArgs(['--workspace', workspace, '--record-kind', 'provider', '--record-file', file,
    '--expected-registry-digest', view.digest]))).rejects.toThrow('SOURCE_REGISTRATION_KIND_UNSUPPORTED');
});
it.each(['plugin'])('N1 frozen commit independently refuses %s', async kind => {
  const staged = await stage('tool', helperTool()), prepared = await loadOperationProposal(staged.body.planDigest);
  prepared.registry.tools = prepared.view!.registry.tools;
  prepared.registry.providers.push(refusedProvider(kind)); sealOperation(prepared);
  expect(() => validateSourceRegistration(prepared)).toThrow('SOURCE_REGISTRATION_KIND_UNSUPPORTED');
  await expect(terminalOperation(prepared, consent)).rejects.toThrow('SOURCE_REGISTRATION_KIND_UNSUPPORTED');
  expect((await readRegistry()).digest).toBe(staged.view.digest);
});
it.each(['group-writable', 'non-ELF', 'shebang', 'dependency'].flatMap(fault => ['dry-run', 'interactive'].map(mode => ({ fault, mode })) ))(
  'N2 registration refuses $fault plugin/helper closure at $mode', async ({ fault, mode }) => {
    const path = join(home, 'plugin-helper'), dependency = join(home, 'helper.data');
    writeFileSync(path, fault === 'non-ELF' ? 'exec /bin/true\n' : fault === 'shebang' ? '#!/bin/sh\n' : Buffer.from([0x7f, 0x45, 0x4c, 0x46]), { mode: 0o700 });
    writeFileSync(dependency, 'fixture', { mode: 0o600 });
    if (fault === 'group-writable') chmodSync(path, 0o720);
    const record = { ...helperTool(), path, ownerUid: statSync(path).uid, mode: statSync(path).mode & 0o7777, digest: digest(readFileSync(path)),
      dependencies: [{ path: dependency, digest: digest(Buffer.from(fault === 'dependency' ? 'old' : 'fixture')) }] };
    const view = await readRegistry(), file = join(home, 'unsafe-tool.json'); writeFileSync(file, JSON.stringify(record), { mode: 0o600 });
    const result = await registryKeysCommand(ctx(['register', '--workspace', workspace, '--record-kind', 'tool', '--record-file', file,
      '--expected-registry-digest', view.digest, '--' + mode]), {}, consent);
    expect(result?.exitCode).not.toBe(0); expect(result?.message).toContain('PROCESS_SIGNER_TOOL_');
    expect((await readRegistry()).digest).toBe(view.digest);
  });
it('N2 frozen tool commits recheck their closure independently of preparation', async () => {
  const path = join(home, 'helper'), bytes = Buffer.from([0x7f, 0x45, 0x4c, 0x46]); writeFileSync(path, bytes, { mode: 0o700 });
  const record = { ...helperTool(), path, digest: digest(bytes), ownerUid: statSync(path).uid, mode: 0o700 };
  const staged = await stage('tool', record), prepared = await loadOperationProposal(staged.body.planDigest);
  chmodSync(path, 0o720);
  await expect(terminalOperation(prepared, consent)).rejects.toThrow('PROCESS_SIGNER_TOOL_UNSAFE');
  expect((await readRegistry()).digest).toBe(staged.view.digest);
});
it('N2 routes and prepares exactly one acquired byte snapshot and hashes those exact bytes', async () => {
  const view = await readRegistry(), file = join(home, 'swapped-tool.json');
  const record = helperTool(), bytes = Buffer.from('  ' + JSON.stringify(record, null, 2) + '\n');
  writeFileSync(file, bytes, { mode: 0o600 });
  const reader = vi.fn(() => {
    const snapshot = readFileSync(file);
    writeFileSync(file, JSON.stringify({ kind: 'hardware', private: 'swapped' }));
    return snapshot;
  });
  const recheck = vi.spyOn(proposalRecheck, 'recheckLoadedOperation').mockResolvedValue(undefined);
  const prepared = await prepareRegisteredRecord(parseRegistryArgs(['--workspace', workspace, '--record-kind', 'tool', '--record-file', file,
    '--expected-registry-digest', view.digest]), reader);
  expect(reader).toHaveBeenCalledOnce(); expect(prepared.registry.tools.at(-1)).toEqual(record);
  expect(prepared.plan.inputPreimages).toContainEqual({ path: file, digest: digest(bytes) });
  expect(digest(bytes)).not.toBe(digest(Buffer.from(JSON.stringify(record))));
  recheck.mockRestore();
  await expect(prepared.recheck()).rejects.toThrow('PROPOSAL_INPUT_CHANGED');
  expect((await readRegistry()).digest).toBe(view.digest);
});
