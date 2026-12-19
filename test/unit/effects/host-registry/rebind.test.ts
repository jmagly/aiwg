// Synthetic account tests cover ordinary rebind, shared selectors and unchanged old authorization.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
import { copyTreePreservingModes } from '../../../helpers/copy-tree-preserving-modes.mjs';
import { testKey } from '../helpers.js';
import { authorizationRoot, signedRoot } from '../../../fixtures/effects/authorization-trust.js';
import { LedgerSigningKey, staticKeyProvider } from '../../../../src/effects/keys.js';
import { openEffectLedger, initLedgerKeyring, recordIntent } from '../../../../src/effects/ledger.js';
import { bootstrapTrustRoot, canonicalJson, sha256 } from '../../../../src/security/artifact-trust.js';
import { effectSession, keyProvider, openLedger } from '../../../../src/effects/host.js';
import { registryKeysCommand } from '../../../../src/cli/handlers/effect-registry.js';
import { readRegistry, readJevRegistry } from '../../../../src/effects/host-registry/store.mjs';
import { parseRegistryArgs } from '../../../../src/effects/host-registry/arguments.js';
import { prepareRebind } from '../../../../src/effects/host-registry/rebind.js';
import { operationOutput, objectDigest, commitOperation } from '../../../../src/effects/host-registry/operation.js';
import { loadOperationProposal } from '../../../../src/effects/host-registry/proposal.js';
import { authorizeOperation } from '../../../../src/effects/host-registry/authorize.js';
import { prepareAuthorizationGrant, recordConfirmedAuthorizationGrant } from '../../../../src/policy/authorization-capture.js';
import { registryStatus } from '../../../../src/effects/host-registry/status.js';
import { linuxVolume } from '../../../../src/effects/host-registry/identity.mjs';
import { runtime } from '../../../../src/effects/host-registry/runtime.mjs';
import { categoryResources } from '../../../../src/effects/host-registry/administrative.js';
import { requireAdministrativeAction } from '../../../../src/policy/admin-action.js';
import { resumeHostOperation } from '../../../../src/effects/host-registry/recovery.js';
import { readAllSegments } from '../../../../src/effects/reader.js';
import { canonicalBytes } from '../../../../src/effects/host-registry/json.mjs';
import type { HostJournal } from '../../../../src/effects/host-registry/schema-types.js';
import type { PreparedOperation } from '../../../../src/effects/host-registry/operation.js';
let home: string, workspace: string, restore: () => void;
const key = new LedgerSigningKey(testKey('a')), consent = { confirm: async () => {} };
beforeEach(() => {
  home = fs.mkdtempSync(join(tmpdir(), 'rebind-')); restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  vi.stubEnv('AIWG_CONFIG', join(home, '.config/aiwg')); workspace = join(home, 'project');
});
afterEach(() => { vi.unstubAllEnvs(); restore(); fs.rmSync(home, { recursive: true, force: true }); });
const context = (args: string[]) => ({ args: ['keys', ...args, '--format', 'json'], cwd: workspace } as any);
async function setup(withPolicy = false, external = false, namespace = 'fixture') {
  fs.mkdirSync(join(workspace, '.aiwg/security'), { recursive: true, mode: 0o700 });
  const path = join(home, 'key'); fs.writeFileSync(path, testKey('a').export({ type: 'pkcs8', format: 'der' }).toString('base64'), { mode: 0o600 });
  const now = Date.now(), config = { effects: { tenant: 'local', project: namespace, keyProvider: { type: 'file', path } },
    ...(withPolicy ? { authorization: { version: '1', default_effect: 'deny', resources: {}, permissions: {}, roles: {}, assignments: [], hitl: {
      version: '1', enabled: true, reviewedAt: new Date(now - 60000).toISOString(), expiresAt: new Date(now + 86400000).toISOString(), maxAgeSeconds: 2592000,
      profiles: {}, deny: [], requireReview: [], tiers: { administrative: { threshold: 1, maxUses: 1, maxLifetimeSeconds: 3600,
        categories: ['admin.policy.write', 'admin.delegation.write', 'admin.effect-keys.write'] } } } } } : {}) };
  const raw = Buffer.from(JSON.stringify(config)); fs.writeFileSync(join(workspace, '.aiwg/aiwg.config'), raw, { mode: 0o600 });
  const args = ['adopt', '--workspace', workspace, '--tenant', 'local', '--project', namespace, '--expected-config-digest', 'sha256:' + sha256(raw), '--expected-registry-digest', (await readJevRegistry())?.digest ?? 'absent'];
  if (withPolicy) {
    const root = signedRoot(authorizationRoot(['standard', 'administrative']));
    const rootPath = join(workspace, '.aiwg/security/artifact-trust-root.json'), statePath = join(workspace, '.aiwg/security/artifact-trust-state.json');
    fs.writeFileSync(rootPath, root, { mode: 0o600 }); fs.writeFileSync(statePath, canonicalJson(bootstrapTrustRoot(root, sha256(root)).state), { mode: 0o600 });
    args.push('--trust', 'existing', '--trust-root', rootPath, '--trust-state', statePath, '--expected-root-sha256', sha256(root), '--expected-root-version', '1');
  } else args.push('--trust', 'none');
  if (external) {
    const payloads = join(home, 'payloads'); copyTreePreservingModes(join(workspace, '.aiwg'), payloads);
    fs.writeFileSync(join(workspace, '.aiwg-location'), payloads, { mode: 0o600 });
    const copy = JSON.parse(raw.toString()); copy.copyOnly = 'preserve'; fs.writeFileSync(join(payloads, 'aiwg.config'), JSON.stringify(copy), { mode: 0o600 });
  }
  for (const subsystem of ['review', 'job', 'delivery', 'custom'] as const) {
    args.push('--subsystem', subsystem);
    if (subsystem === 'job' || subsystem === 'delivery') { args.push('--dormant'); continue; }
    await initLedgerKeyring(openEffectLedger({ projectDir: workspace, scope: { tenant: 'local', project: namespace, subsystem }, writer: 'legacy', keyProvider: staticKeyProvider(testKey('a')) }));
    args.push('--id', 'key-' + namespace + '-' + subsystem, '--kind', 'file', '--path', path, '--expected-keyid', key.keyid);
  }
  const adopted = await registryKeysCommand(context([...args, '--interactive']), {}, consent); expect(adopted?.exitCode, adopted?.message).toBe(0);
}
async function prepare(target = workspace, extra: string[] = []) {
  const view = await readRegistry(), old = view.registry.projects[0];
  return prepareRebind(parseRegistryArgs(['--workspace', target, '--project-id', old.id, '--expected-record-digest', objectDigest(old),
    '--expected-registry-digest', view.digest, '--subsystem', 'custom', '--routine-ref', old.routine.custom!.providerRef, ...extra]));
}
async function approve(prepared: PreparedOperation) {
  const digest = objectDigest(prepared.plan), grants: string[] = [];
  for (const affected of prepared.plan.affectedProjects) {
    const project = prepared.registry.projects.find(p => p.id === affected.projectId)!;
    for (const category of affected.categories) {
      const proposal = { categories: [category], targets: ['repo:' + project.project], environments: ['local'], verbs: ['write'], resources: categoryResources(category, affected.resources),
        maxImpact: 'medium' as const, maxUses: 1, expiresAt: new Date(Date.now() + 120000).toISOString(), tier: 'administrative' as const, actionDigest: digest, delegationRef: 'operator-standard' };
      const captured = await prepareAuthorizationGrant(project.workspace.path, proposal, { id: 'operator@example.test', sessionId: 'fixture' });
      await recordConfirmedAuthorizationGrant(project.workspace.path, captured.grant, 'fixture', { action: 'accept', content: { confirm: 'confirm' } });
      grants.push(captured.grant.grantId);
    }
  }
  return grants;
}
async function sign(target: string) {
  return recordIntent(openLedger(await effectSession(target, 'custom')), { kind: 'x.fixture.test', target: 'x-test:rebound', payloadDigest: 'sha256:' + 'a'.repeat(64), context: {} });
}
describe('ordinary locator and identity rebind', () => {
  it('T03 CAS rejects the wrong registry and record pins without publication', async () => {
    await setup(); const prepared = await prepare(); operationOutput(prepared, true);
    const view = await readRegistry(), before = fs.readFileSync(join(workspace, '.aiwg/aiwg.config'));
    await expect(prepare(workspace, ['--expected-registry-digest', 'sha256:' + '0'.repeat(64)])).rejects.toThrow('Duplicate');
    const args = ['--workspace', workspace, '--project-id', prepared.project.id, '--expected-record-digest', objectDigest(prepared.project),
      '--expected-registry-digest', 'sha256:' + '0'.repeat(64), '--subsystem', 'custom', '--routine-ref', prepared.project.routine.custom!.providerRef];
    await expect(prepareRebind(parseRegistryArgs(args))).rejects.toThrow('REGISTRY_CAS_CONFLICT');
    args[args.indexOf('--expected-registry-digest') + 1] = view.digest; args[args.indexOf('--expected-record-digest') + 1] = 'sha256:' + '0'.repeat(64);
    await expect(prepareRebind(parseRegistryArgs(args))).rejects.toThrow('REBIND_RECORD_CAS_CONFLICT');
    expect(fs.readFileSync(join(workspace, '.aiwg/aiwg.config'))).toEqual(before); expect((await readRegistry()).digest).toBe(view.digest);
  });
  it('atomically updates a shared keyProvider, both subsystems and their source path without changing keys', async () => {
    await setup(); const path = join(home, 'moved-key'); fs.copyFileSync(join(home, 'key'), path); fs.chmodSync(path, 0o600);
    const prepared = await prepare(workspace, ['--key-path', path]), preview = operationOutput(prepared, true);
    expect(preview.review!.project.routine.review).toEqual(preview.review!.project.routine.custom);
    const result = await authorizeOperation(await loadOperationProposal(preview.planDigest!), parseRegistryArgs(['--interactive']), consent);
    expect(result.exitCode).toBe(0); const view = await readRegistry();
    expect(view.registry.providers.find(p => p.id === prepared.project.routine.custom!.providerRef)).toMatchObject({ path });
    expect(JSON.parse(fs.readFileSync(join(workspace, '.aiwg/aiwg.config'), 'utf8')).effects.keyProvider).toEqual({ type: 'registered', ref: prepared.project.routine.custom!.providerRef });
    expect((await keyProvider(await effectSession(workspace, 'review')).load()).keyid).toBe(key.keyid); await sign(workspace);
  });
  it.each(['copy', 'move', 'gitdir', 'artifact-root'])('%s cannot inherit registration; explicit rebind then signs and an unrebound copy refuses', async mode => {
    await setup(); let target = workspace;
    if (mode === 'copy' || mode === 'move') {
      target = join(home, 'target');
      if (mode === 'copy') copyTreePreservingModes(workspace, target); else fs.renameSync(workspace, target);
    } else if (mode === 'gitdir') {
      fs.mkdirSync(join(home, 'gitdir')); fs.writeFileSync(join(workspace, '.git'), 'gitdir: ' + join(home, 'gitdir') + '\n', { mode: 0o600 });
    } else {
      const root = join(home, 'payloads'); copyTreePreservingModes(join(workspace, '.aiwg'), root);
      fs.writeFileSync(join(workspace, '.aiwg-location'), root, { mode: 0o600 });
    }
    await expect(sign(target)).rejects.toThrow(/REBIND|IDENTITY|ARTIFACT_ROOT/);
    const status = await registryStatus(target); expect(status.remediationArgv.slice(0, 4)).toEqual(['aiwg', 'effect', 'keys', 'rebind']);
    const prepared = await prepare(target); operationOutput(prepared, true);
    await authorizeOperation(prepared, parseRegistryArgs(['--interactive']), consent); await sign(target);
    const copy = join(home, 'unrebound'); copyTreePreservingModes(target, copy);
    await expect(sign(copy)).rejects.toThrow('REBIND');
  });

  it('closes a provider locator change over every live project and refuses a changed sibling identity', async () => {
    await setup(); const first = workspace, original = (await readRegistry()).registry.projects[0];
    workspace = join(home, 'second'); await setup(false, false, 'second');
    const provider = original.routine.custom!.providerRef;
    const enrolled = await registryKeysCommand(context(['enroll', '--workspace', workspace, '--subsystem', 'custom', '--routine-ref', provider,
      '--expected-registry-digest', (await readRegistry()).digest, '--interactive']), {}, consent);
    expect(enrolled?.exitCode, enrolled?.message).toBe(0);
    const path = join(home, 'moved-key'); fs.copyFileSync(join(home, 'key'), path); fs.chmodSync(path, 0o600);
    const prepared = await prepare(first, ['--key-path', path]); operationOutput(prepared, true);
    expect(prepared.plan.affectedProjects).toHaveLength(2);
    fs.renameSync(workspace, join(home, 'saved-second')); copyTreePreservingModes(join(home, 'saved-second'), workspace);
    await expect(commitOperation(prepared, { method: 'terminal', planDigest: objectDigest(prepared.plan), receiptEffectIds: [], at: new Date().toISOString() })).rejects.toThrow('IDENTITY_CHANGED');
  });
  it('rechecks the previous and candidate identities under final locks', async () => {
    await setup(); const prepared = await prepare(); operationOutput(prepared, true);
    fs.renameSync(workspace, join(home, 'old')); copyTreePreservingModes(join(home, 'old'), workspace);
    await expect(commitOperation(prepared, { method: 'terminal', planDigest: objectDigest(prepared.plan), receiptEffectIds: [], at: new Date().toISOString() })).rejects.toThrow('IDENTITY_CHANGED');
  });

  it('rechecks candidate identity after taking the registry lock and before creating a journal', async () => {
    await setup(); const prepared = await prepare(), view = await readRegistry(), previous = runtime.fs;
    let changed = false;
    runtime.fs = { ...previous, openSync(path: string, flags: any, mode: any) {
      const fd = previous.openSync(path, flags, mode);
      if (!changed && path === join(home, '.config/aiwg/security/key-registry.lock')) {
        changed = true; fs.renameSync(workspace, join(home, 'previous')); copyTreePreservingModes(join(home, 'previous'), workspace);
      }
      return fd;
    } };
    try { await expect(commitOperation(prepared, { method: 'terminal', planDigest: objectDigest(prepared.plan), receiptEffectIds: [], at: new Date().toISOString() })).rejects.toThrow('IDENTITY_CHANGED'); }
    finally { runtime.fs = previous; }
    expect(changed).toBe(true); expect((await readRegistry()).digest).toBe(view.digest);
    expect(fs.existsSync(join(home, '.config/aiwg/security/transaction.json'))).toBe(false);
  });
  it('uses every consumer old key authority and refreshes captured full-config snapshots in one transaction', async () => {
    await setup(true); const prepared = await prepare(), preview = operationOutput(prepared, true);
    expect(prepared.plan.categories.sort()).toEqual(['admin.effect-keys.write', 'admin.policy.write']);
    await approve(prepared);
    const result = await authorizeOperation(await loadOperationProposal(preview.planDigest!), parseRegistryArgs(['--authorize', preview.planDigest!]));
    expect(result.exitCode).toBe(0); await sign(workspace);
    const view = await readRegistry(), raw = fs.readFileSync(join(workspace, '.aiwg/aiwg.config'));
    expect(view.registry.projects[0].ceilingPreimages[0].digest).toBe('sha256:' + sha256(raw));
  });

  it.each(['copy', 'move'])('authorizes a %s through its old root and policy using the shared --grant selector', async mode => {
    await setup(true); const target = join(home, 'target');
    if (mode === 'copy') copyTreePreservingModes(workspace, target); else fs.renameSync(workspace, target);
    const prepared = await prepare(target); operationOutput(prepared, true); const grants = await approve(prepared);
    const result = await registryKeysCommand(context(['rebind', '--workspace', target, '--grant', grants[0]]));
    expect(result?.exitCode, result?.message).toBe(0); await sign(target);
  });

  it('refuses a policy edit hidden inside a selector rebind before any publication', async () => {
    await setup(true); const configPath = join(workspace, '.aiwg/aiwg.config'), before = (await readRegistry()).digest;
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8')); config.authorization.hitl.tiers.administrative.threshold = 2;
    fs.writeFileSync(configPath, JSON.stringify(config));
    await expect(prepare()).rejects.toThrow('REBIND_POLICY_PREIMAGE_CHANGED');
    expect((await readRegistry()).digest).toBe(before);
  });
  it('grant-required cannot be bypassed by the terminal and a missing grant refuses all publications', async () => {
    await setup(true); const prepared = await prepare(), preview = operationOutput(prepared, true), before = (await readRegistry()).digest;
    await expect(authorizeOperation(prepared, parseRegistryArgs(['--interactive']), consent)).rejects.toThrow('ADMINISTRATIVE_GRANT_REQUIRED');
    await expect(authorizeOperation(prepared, parseRegistryArgs(['--authorize', preview.planDigest!]))).rejects.toThrow('authorization');
    expect((await readRegistry()).digest).toBe(before);
  });
});

describe('T03 rebind filesystem profiles', () => {
  it.each([
    ['tmpfs', 'FS_TMPFS_UNSUPPORTED'], ['btrfs', 'FS_BTRFS_SUBVOLUME_UNSUPPORTED'], ['overlay', 'FS_OVERLAY_UNSUPPORTED'],
    ['nfs', 'FS_NETWORK_UNSUPPORTED'], ['nfs4', 'FS_NETWORK_UNSUPPORTED'], ['cifs', 'FS_NETWORK_UNSUPPORTED'],
    ['smb3', 'FS_NETWORK_UNSUPPORTED'], ['hfsplus', 'FS_PROFILE_UNSUPPORTED'],
  ])('refuses %s before any live publication', async (kind, code) => {
    await setup(); const previousFs = runtime.fs, previousVolume = runtime.volume, previousContext = runtime.accountContext;
    const view = await readRegistry(), st = fs.statSync(workspace, { bigint: true });
    const major = ((st.dev >> 8n) & 0xfffn) | ((st.dev >> 32n) & 0xfffff000n);
    const minor = (st.dev & 0xffn) | ((st.dev >> 12n) & 0xffffff00n);
    runtime.volume = (path, opened) => path === workspace ? linuxVolume(path, opened, { ...previousContext, allowTmpfs: false }) : previousVolume!(path, opened); runtime.accountContext = { ...previousContext, allowTmpfs: false };
    runtime.fs = { ...previousFs, readFileSync(path: string, ...args: any[]) {
      if (path === '/proc/self/mountinfo') return '1 0 ' + major + ':' + minor + ' / ' + workspace + ' rw - ' + kind + ' /dev/fixture rw\n';
      return previousFs.readFileSync(path, ...args);
    } };
    try { await expect(prepare()).rejects.toThrow(code); }
    finally { runtime.fs = previousFs; runtime.volume = previousVolume; runtime.accountContext = previousContext; }
    expect((await readRegistry()).digest).toBe(view.digest);
  });
});

describe('rebind journal crash boundaries', () => {
  // Each boundary spawns a real CLI child and SIGKILLs it: about 5 s idle, past 30 s on a loaded CI shard (#5072).
  it.each(['prepared', 'publication-0', 'publication-1', 'publication-2', 'publication-3', 'registry', 'committed', 'cleared'])('SIGKILL at %s resumes the same attempt without consuming another receipt', async point => {
    await setup(true, true); const prepared = await prepare(); operationOutput(prepared, true); await approve(prepared);
    const digest = objectDigest(prepared.plan), receipts: string[] = [];
    for (const affected of prepared.plan.affectedProjects) for (const category of affected.categories) {
      const checked = await requireAdministrativeAction(workspace, category, digest, categoryResources(category, affected.resources), { digest });
      expect(checked.receipt).toBeDefined(); receipts.push(checked.receipt!.effectId);
      await expect(requireAdministrativeAction(workspace, category, digest, categoryResources(category, affected.resources), { digest })).rejects.toThrow('digest-already-used');
    }
    const id = 'tx-' + prepared.plan.attemptId, directory = join(home, '.config/aiwg/security/transactions', id);
    const journal: HostJournal = { schemaVersion: 'aiwg.host-key-transaction.v1', id, projectId: prepared.project.id, operation: 'rebind', phase: 'prepared',
      registryBefore: prepared.plan.registryBefore, registryAfter: prepared.plan.registryAfter, revisionBefore: prepared.view!.registry.revision, revisionAfter: prepared.registry.revision,
      acceptedBefore: prepared.plan.acceptedBefore, acceptedAfter: prepared.plan.acceptedAfter, plan: prepared.plan,
      authorization: { method: 'administrative', planDigest: digest, receiptEffectIds: receipts, at: new Date().toISOString() }, createdAt: prepared.plan.createdAt,
      files: prepared.files.map((file, i) => ({ path: file.path, beforeDigest: file.before ? 'sha256:' + sha256(file.before) : null, afterDigest: file.after ? 'sha256:' + sha256(file.after) : null,
        beforeCopy: file.before ? join(directory, i + '-before') : null, afterCopy: file.after ? join(directory, i + '-after') : null })) };
    const snapshotContents = Object.fromEntries(prepared.files.flatMap((file, i) => (['before', 'after'] as const).flatMap(side => file[side] ? [[join(directory, i + '-' + side), file[side]!.toString()]] : [])));
    const input = join(home, 'crash-input.json'); fs.writeFileSync(input, JSON.stringify({ registry: prepared.registry, journal, snapshotContents }), { mode: 0o600 });
    const { spawnSync } = await import('node:child_process');
    const child = spawnSync(process.execPath, [new URL('../../../fixtures/host-registry/transaction-crash.mjs', import.meta.url).pathname, home, input, point],
      { env: {}, cwd: home, encoding: 'utf8', timeout: 15000 });
    expect(child.stderr).toBe(''); expect(child.signal).toBe('SIGKILL');
    const records = async () => (await readAllSegments(openLedger(await effectSession(workspace, 'custom')).paths())).flatMap(s => s.lines.map(l => l.decoded?.line.recordHash));
    const before = await records();
    const result = await resumeHostOperation(parseRegistryArgs(['--retry', '--transaction-id', id, '--interactive']), consent);
    expect(result.attemptId).toBe(prepared.plan.attemptId); expect(result.planDigest).toBe(digest);
    expect(await records()).toEqual(before); expect((await readRegistry()).digest).toBe(prepared.plan.registryAfter);
    for (const file of prepared.files) expect(fs.readFileSync(file.path)).toEqual(file.after);
    expect(fs.existsSync(join(home, '.config/aiwg/security/transaction.json'))).toBe(false);
    await sign(workspace);
  }, 120_000);
});
