import { copyTreePreservingModes } from '../../helpers/copy-tree-preserving-modes.mjs';
import { main as configMain } from '../../../src/config/cli.js';
import { runtime } from '../../../src/effects/host-registry/runtime.mjs';
import { resumeHostOperation } from '../../../src/effects/host-registry/recovery.js';
import { renewPolicyReviewArgs } from '../../../src/config/policy-renewal-cli.js';
import { manualPolicyRepair } from '../../../src/effects/host-registry/remediation.js';
import { registryStatus } from '../../../src/effects/host-registry/status.js';
import { prepareTrustInstall, installAcceptedTrust } from '../../../src/security/trust-paired-installer.js';
import { recordHitlAuthorization } from '../../../src/policy/hitl-receipt.js';
import { consumeHitlAuthorization } from '../../../src/policy/hitl-consume.js';
import { lookupEffect } from '../../../src/effects/ledger.js';
import { verifyRootTransition } from '../../../src/security/artifact-trust.js';
import { preparePolicyRenewal } from '../../../src/config/host-policy-renewal.js';
import { operationOutput, objectDigest } from '../../../src/effects/host-registry/operation.js';
import { loadOperationProposal } from '../../../src/effects/host-registry/proposal.js';
import { authorizeOperation } from '../../../src/effects/host-registry/authorize.js';
import { parseRegistryArgs } from '../../../src/effects/host-registry/arguments.js';
import { prepareAuthorizationGrant, recordConfirmedAuthorizationGrant } from '../../../src/policy/authorization-capture.js';
import { hostAction, acceptedPolicyLayers } from '../../../src/effects/host-registry/administrative.js';
import { resolveHitlAuthorization } from '../../../src/policy/hitl.js';
// Shared policy writes require every enrolled consumer's old authority and one registry-last publication.
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installHostRegistryUnitAccount } from '../../helpers/host-registry-account.mjs';
import { authorizationRoot, signedRoot } from '../../fixtures/effects/authorization-trust.js';
import { grantFixture } from '../../fixtures/effects/build-grant-fixtures.js';
import { testKey } from '../effects/helpers.js';
import { LedgerSigningKey, staticKeyProvider } from '../../../src/effects/keys.js';
import { openEffectLedger, initLedgerKeyring } from '../../../src/effects/ledger.js';
import { recordAuthorizationGrant } from '../../../src/effects/authorization-store.js';
import { effectSession, openLedger } from '../../../src/effects/host.js';
import { bootstrapTrustRoot, canonicalJson, sha256 } from '../../../src/security/artifact-trust.js';
import { registryKeysCommand } from '../../../src/cli/handlers/effect-registry.js';
import { byteDigest } from '../../../src/effects/host-registry/inventory.js';
import { readRegistry } from '../../../src/effects/host-registry/store.mjs';
import { writeCapturedPolicyConfig } from '../../../src/config/host-policy-write.js';
import type { AuthorizationGrantV2 } from '../../../src/effects/authorization-grant.js';
import type { HostPlan } from '../../../src/effects/host-registry/schema-types.js';
let home: string, parent: string, restore: () => void;
const key = new LedgerSigningKey(testKey('a'));
function config(policy: unknown, effects?: object) { return { version: '1', ...(effects ? { effects } : {}), authorization: { version: '1', default_effect: 'deny', resources: {}, permissions: {}, roles: {}, assignments: [], hitl: policy } }; }
beforeEach(async () => {
  home = fs.mkdtempSync(join(tmpdir(), 'shared-policy-')); restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true }); vi.stubEnv('AIWG_CONFIG', join(home, '.config/aiwg'));
  parent = join(home, 'workspace'); fs.mkdirSync(join(parent, '.aiwg'), { recursive: true, mode: 0o700 });
  const now = Date.now(), policy = { version: '1', enabled: true, reviewedAt: new Date(now - 60000).toISOString(), expiresAt: new Date(now + 86400000).toISOString(), maxAgeSeconds: 2592000,
    profiles: {}, deny: [], requireReview: [], tiers: { administrative: { threshold: 1, maxUses: 1, maxLifetimeSeconds: 3600, categories: ['admin.policy.write', 'admin.delegation.write', 'admin.effect-keys.write'] } } };
  fs.writeFileSync(join(parent, '.aiwg/aiwg.config'), JSON.stringify({ ...config(policy), primaryOnly: 'preserve primary' }, null, 3), { mode: 0o600 });
  const copies = join(home, 'policy copies'); fs.mkdirSync(copies, { mode: 0o700 });
  fs.writeFileSync(join(parent, '.aiwg-location'), copies, { mode: 0o600 });
  fs.writeFileSync(join(copies, 'aiwg.config'), JSON.stringify({ copyOnly: 'preserve different copy', ...config(policy) }, null, 1), { mode: 0o600 });
  const path = join(home, 'key'); fs.writeFileSync(path, testKey('a').export({ type: 'pkcs8', format: 'der' }).toString('base64'), { mode: 0o600 });
  const root = signedRoot(authorizationRoot(['standard', 'administrative']));
  for (const project of ['a', 'b']) {
    const workspace = join(parent, project); fs.mkdirSync(join(workspace, '.aiwg/security'), { recursive: true, mode: 0o700 });
    const raw = Buffer.from(JSON.stringify(config(policy, { tenant: 'local', project, keyProvider: { type: 'file', path } })));
    fs.writeFileSync(join(workspace, '.aiwg/aiwg.config'), raw, { mode: 0o600 });
    const rootPath = join(workspace, '.aiwg/security/artifact-trust-root.json'), statePath = join(workspace, '.aiwg/security/artifact-trust-state.json');
    fs.writeFileSync(rootPath, root, { mode: 0o600 }); fs.writeFileSync(statePath, canonicalJson(bootstrapTrustRoot(root, sha256(root)).state), { mode: 0o600 });
    await initLedgerKeyring(openEffectLedger({ projectDir: workspace, scope: { tenant: 'local', project, subsystem: 'custom' }, writer: 'legacy', keyProvider: staticKeyProvider(testKey('a')) }));
    const view = project === 'a' ? null : await readRegistry();
    const result = await registryKeysCommand({ cwd: workspace, args: ['keys', 'adopt', '--workspace', workspace, '--tenant', 'local', '--project', project, '--expected-config-digest', byteDigest(raw), '--expected-registry-digest', view?.digest ?? 'absent',
      '--trust', 'existing', '--trust-root', rootPath, '--trust-state', statePath, '--expected-root-sha256', sha256(root), '--expected-root-version', '1', '--subsystem', 'review', '--dormant', '--subsystem', 'job', '--dormant', '--subsystem', 'delivery', '--dormant',
      '--subsystem', 'custom', '--id', `legacy-${project}`, '--kind', 'file', '--path', path, '--expected-keyid', key.keyid, '--interactive', '--format', 'json'] } as any, {}, { confirm: async () => {} });
    expect(result?.exitCode, result?.message).toBe(0);
  }
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); restore(); fs.rmSync(home, { recursive: true, force: true }); });
async function approve(plan: HostPlan, digest: string, only = ['a', 'b']) {
  const view = await readRegistry();
  for (const affected of plan.affectedProjects) {
    const project = view.registry.projects.find(project => project.id === affected.projectId)!;
    if (!only.includes(project.project)) continue;
    const now = new Date().toISOString();
    const grant: AuthorizationGrantV2 = { ...grantFixture(), apiVersion: 'authorization-grant.aiwg.io/v2', tier: 'administrative', grantId: `policy-${project.project}`, keyId: key.keyid,
      signer: { keyId: key.keyid, principal: 'operator@example.test' }, delegationRef: 'operator-standard', actionDigest: digest, createdAt: now, expiresAt: new Date(Date.now() + 120000).toISOString(),
      constraints: { ...grantFixture().constraints, conditions: [], maxUses: 1, maxImpact: 'medium' },
      scope: { categories: ['admin.policy.write'], targets: [`repo:${project.project}`, `workspace:${project.workspace.path}`, `workspace:${parent}`], environments: ['local'], verbs: ['write'], resources: affected.resources } };
    await recordAuthorizationGrant(openLedger(await effectSession(project.workspace.path, 'custom')), grant);
  }
}
describe('ordinary captured policy writer', () => {
  it('publishes and refreshes both consumers through the existing receipts after one shared preview', async () => {
    const file = join(parent, '.aiwg/aiwg.config'), before = fs.readFileSync(file), candidate = JSON.parse(before.toString()); candidate.authorization.hitl.tiers.administrative.maxUses = 2;
    const preview = (await writeCapturedPolicyConfig(parent, candidate, { dryRun: true }))!;
    expect(preview.review!.plan.affectedProjects).toHaveLength(2); expect(fs.readFileSync(file)).toEqual(before);
    await approve(preview.review!.plan, preview.planDigest!);
    const result = await writeCapturedPolicyConfig(parent, candidate, { digest: preview.planDigest! });
    expect(result?.exitCode, JSON.stringify(result)).toBe(0);
    const view = await readRegistry();
    for (const project of view.registry.projects) expect(project.ceilingPreimages.find(source => source.sourcePath === file)!.digest).toBe(byteDigest(fs.readFileSync(file)));
  });
  it('one missing consumer receipt aborts the whole policy and registry publication', async () => {
    const file = join(parent, '.aiwg/aiwg.config'), before = fs.readFileSync(file), candidate = JSON.parse(before.toString()); candidate.authorization.hitl.tiers.administrative.maxUses = 2;
    const preview = (await writeCapturedPolicyConfig(parent, candidate, { dryRun: true }))!, registry = (await readRegistry()).digest;
    await approve(preview.review!.plan, preview.planDigest!, ['a']);
    await expect(writeCapturedPolicyConfig(parent, candidate, { digest: preview.planDigest! })).rejects.toThrow('authorization');
    expect(fs.readFileSync(file)).toEqual(before); expect((await readRegistry()).digest).toBe(registry);
  });
  it('refuses disabling the last maintenance path before any policy or registry write', async () => {
    const file = join(parent, '.aiwg/aiwg.config'), before = fs.readFileSync(file), candidate = JSON.parse(before.toString()); candidate.authorization.hitl.enabled = false;
    await expect(writeCapturedPolicyConfig(parent, candidate, { dryRun: true })).rejects.toThrow('MAINTENANCE_PATH_REFUSED');
    expect(fs.readFileSync(file)).toEqual(before);
  });
});

function renewSources(only?: string[]) {
  const paths = only ?? [parent, join(parent, 'a'), join(parent, 'b')];
  return paths.map(target => ({ target, reviewedAt: new Date(Date.now() - 1000).toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString(),
    expectedPolicyDigest: byteDigest(fs.readFileSync(join(target, '.aiwg/aiwg.config'))) }));
}
async function prepareRenewal() {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 2 * 86400000);
  const prepared = await preparePolicyRenewal(renewSources()); operationOutput(prepared, true); return prepared;
}
async function approveRenewal(prepared: Awaited<ReturnType<typeof preparePolicyRenewal>>, seconds = 600) {
  for (const affected of prepared.plan.affectedProjects) {
    const project = prepared.view!.registry.projects.find(p => p.id === affected.projectId)!;
    const proposed = await prepareAuthorizationGrant(project.workspace.path, { tier: 'administrative', categories: ['admin.policy.write'], verbs: ['write'],
      targets: [`repo:${project.project}`], environments: ['local'], resources: affected.resources, maxImpact: 'medium', maxUses: 1,
      actionDigest: objectDigest(prepared.plan), delegationRef: 'operator-standard', expiresAt: new Date(Date.now() + seconds * 1000).toISOString() }, { id: 'operator', sessionId: 'synthetic' });
    expect(proposed.question.split('\n')[0]).toBe('Renew policy review');
    expect(proposed.question).toContain(prepared.plan.renewal!.sources[0].beforeExpiresAt);
    await recordConfirmedAuthorizationGrant(project.workspace.path, proposed.grant, 'confirmation', { action: 'accept', content: { confirm: 'confirm' } });
  }
}
describe('protected ordinary review renewal', () => {
  it('renews lapsed shared and sibling-private layers through native grants and consumed receipts', async () => {
    const prepared = await prepareRenewal(); await approveRenewal(prepared);
    const result = await authorizeOperation(await loadOperationProposal(objectDigest(prepared.plan)), parseRegistryArgs(['--authorize', objectDigest(prepared.plan)]));
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(fs.readFileSync(join(parent, '.aiwg/aiwg.config'), 'utf8')).primaryOnly).toBe('preserve primary');
    expect(JSON.parse(fs.readFileSync(join(home, 'policy copies/aiwg.config'), 'utf8')).copyOnly).toBe('preserve different copy');
    const view = await readRegistry();
    for (const project of view.registry.projects) for (const source of project.ceilingPreimages) expect(byteDigest(fs.readFileSync(source.sourcePath))).toBe(source.digest);
  });
  it('refuses omitted lapsed sibling-private sources before grant capture', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 2 * 86400000);
    await expect(preparePolicyRenewal(renewSources([parent]))).rejects.toThrow('OMITTED_LAPSED_SOURCE');
  });
  it('a forged descriptor or a caller waiver flag cannot waive policy expiry', async () => {
    const prepared = await prepareRenewal(), project = prepared.view!.registry.projects[0], layers = await acceptedPolicyLayers(project);
    const action = { ...hostAction(project, 'admin.policy.write', objectDigest(prepared.plan), prepared.plan.affectedProjects[0].resources), policyRenewal: structuredClone(prepared.plan.renewal!) };
    action.policyRenewal.sources[0].afterExpiresAt = '2028-01-01T00:00:00.000Z';
    expect(resolveHitlAuthorization(action, { layers, now: new Date().toISOString() }).reason).toBe('invalid-protected-renewal');
    delete (action as any).policyRenewal;
    expect(resolveHitlAuthorization(action, { layers, now: new Date().toISOString(), ignoreTime: true } as any).reason).toBe('policy-expired');
  });
  it('N3 allows an earlier review time throughout the bounded proposal lifetime', async () => {
    const prepared = await prepareRenewal(); await approveRenewal(prepared);
    vi.setSystemTime(Date.now() + 301000);
    await expect(loadOperationProposal(objectDigest(prepared.plan))).resolves.toBeDefined();
    vi.setSystemTime(Date.now() + 600000);
    await expect(loadOperationProposal(objectDigest(prepared.plan))).rejects.toThrow('PROPOSAL_EXPIRED');
  });
  it('rejects non-time candidate edits even if an attacker updates the plan digest', async () => {
    const prepared = await prepareRenewal(), file = prepared.files.find(f => f.path.endsWith('/a/.aiwg/aiwg.config'))!;
    const candidate = JSON.parse(file.after!.toString()); candidate.authorization.hitl.enabled = false; file.after = Buffer.from(JSON.stringify(candidate));
    await expect(prepared.recheck()).rejects.toThrow('NON_TIME_DIFF');
  });
});

describe('renewal receipts and old-authority maintenance', () => {
  it.each([90, 600])('pins signed receipt issuance and min(grants, issued+120s), grant lifetime %i', async seconds => {
    const prepared = await prepareRenewal(); await approveRenewal(prepared, seconds);
    const project = prepared.view!.registry.projects[0], affected = prepared.plan.affectedProjects.find(p => p.projectId === project.id)!;
    const ledger = openLedger(await effectSession(project.workspace.path, 'custom'));
    const action = { ...hostAction(project, 'admin.policy.write', objectDigest(prepared.plan), affected.resources), policyRenewal: prepared.plan.renewal! };
    const context = { now: new Date().toISOString(), layers: await acceptedPolicyLayers(project) };
    const recorded = await recordHitlAuthorization(ledger, action, context);
    const intent = (await lookupEffect(ledger, recorded.intent.effectId)).records.find(p => p.phase === 'intent')!;
    expect(JSON.parse(fs.readFileSync(recorded.file, 'utf8')).evaluatedAtDigest).toBe(objectDigest(intent.recordedAt));
    expect(Date.parse(recorded.resolution.expiresAt!)).toBe(Date.parse(intent.recordedAt) + Math.min(seconds, 120) * 1000);
    vi.setSystemTime(Date.now() + 1000);
    const consumed = await consumeHitlAuthorization(ledger, action, { ...context, now: new Date().toISOString() }, { effectId: recorded.intent.effectId, file: recorded.file });
    expect(consumed.decision).toBe('auto-authorized'); expect(consumed.expiresAt).toBe(recorded.resolution.expiresAt);
  });
  it('refuses renewal consumption exactly at its persisted receipt expiry', async () => {
    const prepared = await prepareRenewal(); await approveRenewal(prepared);
    const project = prepared.view!.registry.projects[0], affected = prepared.plan.affectedProjects[0];
    const ledger = openLedger(await effectSession(project.workspace.path, 'custom'));
    const action = { ...hostAction(project, 'admin.policy.write', objectDigest(prepared.plan), affected.resources), policyRenewal: prepared.plan.renewal! };
    const context = { now: new Date().toISOString(), layers: await acceptedPolicyLayers(project) };
    const recorded = await recordHitlAuthorization(ledger, action, context);
    vi.setSystemTime(Date.parse(recorded.resolution.expiresAt!));
    const consumed = await consumeHitlAuthorization(ledger, action, { ...context, now: new Date().toISOString() }, { effectId: recorded.intent.effectId, file: recorded.file });
    expect(consumed.decision).toBe('escalate'); expect(consumed.reason).toBe('approval-expired');
  });
  it.each(['repair-state', 'forward'])('uses native old-root grants for exact %s while ordinary signing refuses', async kind => {
    const workspace = join(parent, 'a'), rootPath = join(workspace, '.aiwg/security/artifact-trust-root.json'), statePath = join(workspace, '.aiwg/security/artifact-trust-state.json');
    const before = fs.readFileSync(rootPath), previous = JSON.parse(before.toString()), state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    let flags: string[];
    if (kind === 'forward') {
      const candidate = structuredClone(previous); candidate.signed.version++; candidate.signed.issuedAt = new Date(Date.now() - 1000).toISOString();
      const bytes = signedRoot(candidate), next = join(home, 'forward-root.json'); fs.writeFileSync(next, bytes, { mode: 0o600 });
      fs.writeFileSync(rootPath, bytes); fs.writeFileSync(statePath, canonicalJson(verifyRootTransition(before, bytes, state).state));
      flags = ['--next', next, '--accept-forward', '--expected-installed-root-sha256', sha256(bytes)];
    } else { fs.unlinkSync(statePath); flags = ['--repair-state', '--expected-root-sha256', sha256(before), '--expected-state-file-digest', 'absent']; }
    const prepared = await prepareTrustInstall({ operation: 'update', workspace, args: ['--workspace', workspace, ...flags] });
    operationOutput(prepared, true); const digest = objectDigest(prepared.plan);
    await expect(openLedger(await effectSession(workspace, 'custom')).signingKey()).rejects.toThrow();
    const proposed = await prepareAuthorizationGrant(workspace, { tier: 'administrative', categories: ['admin.delegation.write'], verbs: ['write'],
      targets: ['repo:a'], environments: ['local'], resources: prepared.plan.resources, maxImpact: 'medium', maxUses: 1, actionDigest: digest,
      delegationRef: 'operator-standard', expiresAt: new Date(Date.now() + 120000).toISOString() }, { id: 'operator', sessionId: 'synthetic' });
    await recordConfirmedAuthorizationGrant(workspace, proposed.grant, 'maintenance', { action: 'accept', content: { confirm: 'confirm' } });
    const result = await installAcceptedTrust({ operation: 'update', workspace, args: ['--workspace', workspace, '--authorize', digest] });
    expect(result.exitCode, JSON.stringify(result)).toBe(0);
    expect((await readRegistry()).registry.projects.find(p => p.project === 'a')!.acceptedRoot!.version).toBe(kind === 'forward' ? 2 : 1);
  });
});

describe('8.3 shared renewal, manual non-time repair and crash boundaries', () => {
  it('executes the fully flagged ordinary renewal vector through config set and its printed apply argv', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 2 * 86400000);
    const sources = renewSources(), log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await renewPolicyReviewArgs(['set', '--key', 'authorization.hitl', '--renew-policy-review', ...sources.flatMap(s => ['--target', s.target, '--reviewed-at', s.reviewedAt, '--expires-at', s.expiresAt, '--expected-policy-digest', s.expectedPolicyDigest]), '--dry-run']);
      const result = JSON.parse(log.mock.calls[0][0]), prepared = await loadOperationProposal(result.planDigest);
      await approveRenewal(prepared);
      await renewPolicyReviewArgs(result.remediationArgv.slice(2));
      expect(JSON.parse(log.mock.calls.at(-1)![0]).exitCode).toBe(0);
    } finally { log.mockRestore(); }
  });
  it('prints exact before/after arrays for missing categories while retaining non-time bounds', async () => {
    const view = await readRegistry(), layers = await acceptedPolicyLayers(view.registry.projects[0]);
    layers[0].policy!.tiers!.administrative!.categories = ['admin.policy.write'];
    const text = manualPolicyRepair(layers);
    expect(text).toContain('before ["admin.policy.write"]');
    expect(text).toContain('after ["admin.policy.write","admin.delegation.write","admin.effect-keys.write"]');
    expect(text).toContain('retain threshold/maxLifetimeSeconds/maxUses/deny/requireReview');
    expect(text).toContain('Captured consumers'); expect(text).toContain('No AIWG write has occurred');
    const uncaptured = manualPolicyRepair([{ ...layers[0], source: '/srv/fixture/.aiwg/aiwg.config' }]);
    expect(uncaptured).toContain('Edit /srv/fixture/.aiwg/aiwg.config, JSON pointer /authorization/hitl/tiers/administrative/categories');
    expect(uncaptured).toContain('before [\"admin.policy.write\"]'); expect(uncaptured).not.toContain('Captured consumers');
  });
  it('classifies lapsed policy and prints a working grouped renewal dry-run', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 2 * 86400000);
    const status = await registryStatus(join(parent, 'a'));
    expect(status).toMatchObject({ registryState: 'enrolled', status: 'expired', exitCode: 1, reason: 'HOST_POLICY_REVIEW_REQUIRED' });
    expect(status.remediationArgv).toContain('--renew-policy-review'); expect(status.remediationArgv).toContain('--expected-policy-digest');
  });
  it.each([0, 1, 2, 3, 4, 5, 6, 7])('recovers a crash after renewal publication %i with the original consumed receipts', async index => {
    const prepared = await prepareRenewal(); await approveRenewal(prepared);
    expect(prepared.files).toHaveLength(8);
    const previous = runtime.fs; let crashed = false;
    runtime.fs = { ...previous, renameSync(from: string, to: string) {
      const result = previous.renameSync(from, to);
      if (!crashed && to === prepared.files[index].path) { crashed = true; throw new Error('synthetic publication crash'); } return result;
    } };
    try { await expect(authorizeOperation(prepared, parseRegistryArgs(['--authorize', objectDigest(prepared.plan)]))).rejects.toThrow('synthetic publication crash'); }
    finally { runtime.fs = previous; }
    expect(crashed).toBe(true);
    const recovered = await resumeHostOperation(parseRegistryArgs(['--retry', '--transaction-id', `tx-${prepared.plan.attemptId}`, '--interactive']), { confirm: async () => {} });
    expect(recovered.exitCode).toBe(0);
    for (const file of prepared.files) expect(fs.readFileSync(file.path)).toEqual(file.after);
  });
  it('a crash after consumption before prepared journal requires a fresh attempt and fresh grants', async () => {
    const prepared = await prepareRenewal(); await approveRenewal(prepared);
    const previous = runtime.fs;
    runtime.fs = { ...previous, mkdirSync(path: string, ...args: any[]) { if (path.endsWith(`tx-${prepared.plan.attemptId}`)) throw new Error('crash before prepared'); return (previous.mkdirSync as any)(path, ...args); } };
    try { await expect(authorizeOperation(prepared, parseRegistryArgs(['--authorize', objectDigest(prepared.plan)]))).rejects.toThrow('crash before prepared'); }
    finally { runtime.fs = previous; }
    await expect(authorizeOperation(prepared, parseRegistryArgs(['--authorize', objectDigest(prepared.plan)]))).rejects.toThrow('authorization');
    const fresh = await preparePolicyRenewal(renewSources()); operationOutput(fresh, true);
    expect(fresh.plan.attemptId).not.toBe(prepared.plan.attemptId); expect(objectDigest(fresh.plan)).not.toBe(objectDigest(prepared.plan));
    await approveRenewal(fresh);
    expect((await authorizeOperation(fresh, parseRegistryArgs(['--authorize', objectDigest(fresh.plan)]))).exitCode).toBe(0);
  });
});

describe('public non-time repair candidate', () => {
  it('executes --key/--value-file through the all-consumer writer and the printed apply command', async () => {
    const policy = JSON.parse(fs.readFileSync(join(parent, '.aiwg/aiwg.config'), 'utf8')).authorization.hitl;
    policy.tiers.administrative.maxUses = 2;
    const file = join(home, 'reviewed-policy.json'); fs.writeFileSync(file, JSON.stringify(policy), { mode: 0o600 });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await configMain(['set', '--target', parent, '--key', 'authorization.hitl', '--value-file', file, '--dry-run']);
      const preview = JSON.parse(log.mock.calls[0][0]); await approve(preview.review.plan, preview.planDigest);
      await configMain(preview.remediationArgv.slice(2)); expect(JSON.parse(log.mock.calls.at(-1)![0]).exitCode).toBe(0);
    } finally { log.mockRestore(); }
  });
});

describe('forward acceptance stays within old authority', () => {
  it.each(['N+2', 'config-drift'])('refuses %s before acceptance or a pending journal', async fault => {
    const workspace = join(parent, 'a'), rootPath = join(workspace, '.aiwg/security/artifact-trust-root.json'), statePath = join(workspace, '.aiwg/security/artifact-trust-state.json');
    const candidate = JSON.parse(fs.readFileSync(rootPath, 'utf8')); candidate.signed.version = fault === 'N+2' ? 3 : 2; candidate.signed.issuedAt = new Date(Date.now() - 1000).toISOString();
    const bytes = signedRoot(candidate), file = join(home, 'forward-candidate.json'); fs.writeFileSync(file, bytes, { mode: 0o600 });
    fs.writeFileSync(rootPath, bytes); fs.writeFileSync(statePath, canonicalJson(bootstrapTrustRoot(bytes, sha256(bytes)).state));
    if (fault === 'config-drift') { const path = join(workspace, '.aiwg/aiwg.config'), config = JSON.parse(fs.readFileSync(path, 'utf8')); config.unrelatedDrift = true; fs.writeFileSync(path, JSON.stringify(config)); }
    const before = (await readRegistry()).digest;
    await expect(prepareTrustInstall({ operation: 'update', workspace, args: ['--workspace', workspace, '--next', file, '--accept-forward', '--expected-installed-root-sha256', sha256(bytes)] })).rejects.toThrow();
    expect((await readRegistry()).digest).toBe(before); expect(fs.existsSync(join(home, '.config/aiwg/security/transaction.json'))).toBe(false);
  });
  it('cannot use a state-repair context to capture a different administrative action', async () => {
    const workspace = join(parent, 'a'), rootPath = join(workspace, '.aiwg/security/artifact-trust-root.json'), statePath = join(workspace, '.aiwg/security/artifact-trust-state.json');
    const root = fs.readFileSync(rootPath); fs.unlinkSync(statePath);
    const prepared = await prepareTrustInstall({ operation: 'update', workspace, args: ['--workspace', workspace, '--repair-state', '--expected-root-sha256', sha256(root), '--expected-state-file-digest', 'absent'] });
    operationOutput(prepared, true);
    await expect(prepareAuthorizationGrant(workspace, { tier: 'administrative', categories: ['admin.policy.write'], verbs: ['write'], targets: ['repo:a'], environments: ['local'],
      resources: prepared.plan.resources, maxImpact: 'medium', actionDigest: objectDigest(prepared.plan), delegationRef: 'operator-standard', expiresAt: new Date(Date.now() + 120000).toISOString() }, { id: 'operator', sessionId: 'synthetic' })).rejects.toThrow('TRUST_MAINTENANCE_GRANT_SCOPE_REFUSED');
  });
});

describe('B4 explicit retirement uses surviving authority', () => {
  async function retirement(remove = true) {
    const view = await readRegistry(), project = view.registry.projects.find(p => p.project === 'b')!;
    if (remove) fs.rmSync(project.workspace.path, { recursive: true });
    const { prepareRetirement } = await import('../../../src/effects/host-registry/retirement.js');
    return prepareRetirement(parseRegistryArgs(['--project-id', project.id, '--expected-record-digest', objectDigest(project),
      '--expected-registry-digest', view.digest, '--reason', 'end dead authority']));
  }
  it.each([false, true])('retires through a same-root sibling ledger and preserves its receipts across recovery=%s', async crash => {
    const prepared = await retirement(), sibling = prepared.view!.registry.projects.find(p => p.project === 'a')!;
    expect(prepared.plan.projectId).not.toBe(sibling.id);
    expect(prepared.plan.retirementAuthorization).toEqual({ method: 'sibling-grant', projectId: sibling.id });
    operationOutput(prepared, true);
    const proposed = await prepareAuthorizationGrant(sibling.workspace.path, { tier: 'administrative', categories: ['admin.effect-keys.write'], verbs: ['write'],
      targets: ['repo:a'], environments: ['local'], resources: ['host:effect-key-registry'], maxImpact: 'medium', maxUses: 1,
      actionDigest: objectDigest(prepared.plan), delegationRef: 'operator-standard', expiresAt: new Date(Date.now() + 120000).toISOString() }, { id: 'operator', sessionId: 'synthetic' });
    await recordConfirmedAuthorizationGrant(sibling.workspace.path, proposed.grant, 'confirmation', { action: 'accept', content: { confirm: 'confirm' } });
    const loaded = await loadOperationProposal(objectDigest(prepared.plan));
    let result;
    if (crash) {
      const previous = runtime.fs;
      runtime.fs = { ...previous, renameSync(from: string, to: string) {
        if (to === join(home, '.config/aiwg/security/key-registry.json')) throw new Error('synthetic retirement crash');
        return previous.renameSync(from, to);
      } };
      try { await expect(authorizeOperation(loaded, parseRegistryArgs(['--authorize', objectDigest(prepared.plan)]))).rejects.toThrow('synthetic retirement crash'); }
      finally { runtime.fs = previous; }
      const journal = JSON.parse(fs.readFileSync(join(home, '.config/aiwg/security/transaction.json'), 'utf8'));
      expect(journal.authorization.method).toBe('administrative'); expect(journal.authorization.receiptEffectIds).toHaveLength(1);
      result = await resumeHostOperation(parseRegistryArgs(['--retry', '--transaction-id', journal.id, '--interactive']), { confirm: async () => {} });
    } else result = await authorizeOperation(loaded, parseRegistryArgs(['--authorize', objectDigest(prepared.plan)]));
    expect(result.exitCode).toBe(0); expect(result.retirementAuthorization).toEqual(prepared.plan.retirementAuthorization);
    const after = await readRegistry(); expect(after.registry.projects.map(p => p.id)).toEqual([sibling.id]);
    expect(after.registry.tombstones).toContainEqual(expect.objectContaining({ id: prepared.project.id, recordDigest: objectDigest(prepared.project) }));
  });
  it('refuses terminal consent in both owners when a sibling authority survives', async () => {
    const prepared = await retirement(), confirm = vi.fn(async () => {});
    const { terminalOperation } = await import('../../../src/effects/host-registry/operation.js');
    await expect(authorizeOperation(prepared, parseRegistryArgs(['--interactive']), { confirm })).rejects.toThrow('ADMINISTRATIVE_GRANT_REQUIRED');
    await expect(terminalOperation(prepared, { confirm })).rejects.toThrow('ADMINISTRATIVE_GRANT_REQUIRED');
    expect(confirm).not.toHaveBeenCalled(); expect((await readRegistry()).digest).toBe(prepared.view!.digest);
  });
  it.each(['no-sibling', 'expired-root'])('allows terminal-only retirement with %s and preserves the identity tombstone', async reason => {
    if (reason === 'expired-root') { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.parse('2029-01-01T00:00:00.000Z'));
    }
    else {
      const first = await retirement();
      const registry = first.view!.registry; registry.projects = registry.projects.filter(p => p.project === 'b'); registry.revision++;
      fs.writeFileSync(join(home, '.config/aiwg/security/key-registry.json'), canonicalJson(registry));
    }
    const prepared = await retirement(false);
    expect(prepared.plan.retirementAuthorization).toEqual({ method: 'terminal-only' });
    const before = (await readRegistry()).digest, confirm = vi.fn(async () => {});
    await expect(authorizeOperation(prepared, parseRegistryArgs([]), { confirm })).rejects.toThrow('FOREGROUND_TERMINAL_REQUIRED');
    expect((await readRegistry()).digest).toBe(before);
    const result = await authorizeOperation(prepared, parseRegistryArgs(['--interactive']), { confirm });
    expect(result.exitCode).toBe(0); expect(confirm).toHaveBeenCalledOnce();
    expect(result.retirementAuthorization).toEqual({ method: 'terminal-only' });
    expect((await readRegistry()).registry.tombstones.some(t => t.id === prepared.project.id)).toBe(true);
    expect(JSON.parse(fs.readFileSync(join(home, '.config/aiwg/security/retired', `${objectDigest(prepared.project).slice(7)}.json`), 'utf8'))).toEqual(prepared.project);
    if (reason === 'expired-root') {
      expect(fs.existsSync(join(parent, 'a'))).toBe(true);
      expect((await readRegistry()).registry.projects.map(p => p.project)).toContain('a');
      const { prepareAdoption } = await import('../../../src/effects/host-registry/adopt.js');
      const file = join(prepared.project.workspace.path, '.aiwg/aiwg.config'), config = JSON.parse(fs.readFileSync(file, 'utf8'));
      config.effects.project = 'reset'; fs.writeFileSync(file, JSON.stringify(config));
      await expect(prepareAdoption(parseRegistryArgs(['--workspace', prepared.project.workspace.path, '--tenant', 'local', '--project', 'reset',
        '--expected-registry-digest', (await readRegistry()).digest, '--expected-config-digest', byteDigest(fs.readFileSync(join(prepared.project.workspace.path, '.aiwg/aiwg.config'))), '--trust', 'none', '--subsystem', 'review', '--dormant', '--subsystem', 'job', '--dormant', '--subsystem', 'delivery', '--dormant',
        '--subsystem', 'custom', '--id', 'reset-key', '--kind', 'file', '--path', join(home, 'key'), '--expected-keyid', key.keyid]))).rejects.toThrow('PROJECT_RETIRED');
    }
  });
});

describe('N3 ordinary preparation separates review input from sampled time', () => {
  it('accepts N3 preparation skew while ordinary readiness still requires a current review', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 2 * 86400000);
    const reviewed = new Date(Date.now() + 300000).toISOString();
    const prepared = await preparePolicyRenewal(renewSources().map(s => ({ ...s, reviewedAt: reviewed })));
    expect(prepared.plan.renewal!.preparedAt).not.toBe(reviewed); operationOutput(prepared, true);
    await expect(prepared.recheck()).rejects.toThrow('POLICY_LAST_MAINTENANCE_PATH_REFUSED');
    vi.setSystemTime(Date.parse(reviewed)); await approveRenewal(prepared);
    expect((await authorizeOperation(prepared, parseRegistryArgs(['--authorize', objectDigest(prepared.plan)]))).exitCode).toBe(0);
  });
});

describe('final shared writer identity CAS', () => {
  it('refuses a byte-identical replacement workspace after receipt consumption and before publication', async () => {
    const prepared = await prepareRenewal(); await approveRenewal(prepared);
    const workspace = join(parent, 'a'), archived = join(home, 'old-workspace-a'), original = prepared.recheck;
    let replaced = false;
    prepared.recheck = async () => { await original(); if (!replaced) { fs.renameSync(workspace, archived); copyTreePreservingModes(archived, workspace); replaced = true; } };
    const before = (await readRegistry()).digest, source = fs.readFileSync(join(parent, '.aiwg/aiwg.config'));
    await expect(authorizeOperation(prepared, parseRegistryArgs(['--authorize', objectDigest(prepared.plan)]))).rejects.toThrow('HOST_PROJECT_IDENTITY_CHANGED');
    expect((await readRegistry()).digest).toBe(before); expect(fs.readFileSync(join(parent, '.aiwg/aiwg.config'))).toEqual(source);
    expect(fs.existsSync(join(home, '.config/aiwg/security/transaction.json'))).toBe(false);
  });
});
it('C1 project config reset previews through the captured source owner without invalidating it', async () => {
  const { readAiwgConfig } = await import('../../../src/config/aiwg-config.js');
  const view = await readRegistry(), before = fs.readFileSync(join(parent, '.aiwg/aiwg.config'));
  // The CLI reset requires an existing provider selection; the candidate is still gated as a captured source.
  const read = vi.spyOn(await import('../../../src/config/aiwg-config.js'), 'readAiwgConfig');
  const value = await readAiwgConfig(parent); read.mockResolvedValue({ ...value!, providers: ['codex'] } as any);
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  await configMain(['reset', 'parallelism', '--project', '--target', parent, '--dry-run']);
  expect(output.mock.calls.some(call => String(call[0]).includes('PLAN_PREPARED'))).toBe(true);
  expect(fs.readFileSync(join(parent, '.aiwg/aiwg.config'))).toEqual(before); expect((await readRegistry()).digest).toBe(view.digest);
  read.mockRestore(); output.mockRestore();
});
it('B6 administrative layer evaluation refuses changed live config and uses accepted snapshots', async () => {
  const { acceptedActionLayers } = await import('../../../src/policy/accepted-action-layers.js');
  const project = (await readRegistry()).registry.projects[0], before = await acceptedPolicyLayers(project);
  expect(await acceptedActionLayers(project.workspace.path, [])).toEqual(before);
  const file = join(project.workspace.path, '.aiwg/aiwg.config'); fs.appendFileSync(file, ' ');
  await expect(acceptedActionLayers(project.workspace.path, [])).rejects.toThrow('HOST_POLICY_PREIMAGE_CHANGED');
});
it('C4 renewal authorization refuses a different consumer ID despite a matching display name', async () => {
  const prepared = await prepareRenewal(); operationOutput(prepared, true);
  const project = prepared.view!.registry.projects[0], affected = prepared.plan.affectedProjects.find(p => p.projectId === project.id)!;
  const layers = await acceptedPolicyLayers(project);
  const action = { ...hostAction(project, 'admin.policy.write', objectDigest(prepared.plan), affected.resources), projectId: 'wrong-consumer-id', policyRenewal: prepared.plan.renewal! };
  const { protectedRenewal } = await import('../../../src/policy/renewal-authority.js');
  expect(() => protectedRenewal(action, layers, new Date().toISOString())).toThrow('RENEWAL_CONSUMER_MISMATCH');
});
it('C5 readiness refuses prospective approvals that need unsupported independent proof', async () => {
  const { administrativeReadiness } = await import('../../../src/effects/host-registry/administrative.js');
  const { readHostGrantContext } = await import('../../../src/effects/host-registry/grant-policy.js');
  const view = await readRegistry(), project = structuredClone(view.registry.projects[0]); project.approvalPolicy = 'strict-independent';
  const context = readHostGrantContext(project.workspace.path, new Date().toISOString());
  expect((await administrativeReadiness(project.workspace.path, context.root, project, view.registry)).every(path => !path.usable)).toBe(true);
});
it('C2 config delegation changes use the registry owner and preserve live authority during preview', async () => {
  const { updateAuthorizationTrust } = await import('../../../src/policy/authorization-trust-operations.js');
  const { readHostGrantContext } = await import('../../../src/effects/host-registry/grant-policy.js');
  const view = await readRegistry(), project = view.registry.projects[0], current = readHostGrantContext(project.workspace.path, new Date().toISOString()).root;
  const candidate = structuredClone(current); candidate.signed.version++;
  candidate.signed.delegations.find(d => d.id === 'operator-standard')!.expiresAt = new Date(Date.now() + 600000).toISOString();
  const next = join(home, 'next-root.json'); fs.writeFileSync(next, signedRoot(candidate));
  const rootPath = join(project.workspace.path, '.aiwg/security/artifact-trust-root.json'), before = fs.readFileSync(rootPath);
  const result = await updateAuthorizationTrust(project.workspace.path, 'delegate', next, 'operator-standard', { dryRun: true });
  expect(result).toMatchObject({ operation: 'update', status: 'draft' });
  expect((await readRegistry()).digest).toBe(view.digest); expect(fs.readFileSync(rootPath)).toEqual(before);
});
it('N4 every ordinary config writer refuses captured-byte publication without a policy preview', async () => {
  const { writeAiwgConfig } = await import('../../../src/config/aiwg-config.js');
  const path = join(parent, 'a/.aiwg/aiwg.config'), before = fs.readFileSync(path), candidate = JSON.parse(before.toString());
  candidate.providers = ['claude'];
  await expect(writeAiwgConfig(join(parent, 'a'), candidate)).rejects.toThrow('POLICY_PREVIEW_REQUIRED');
  expect(fs.readFileSync(path)).toEqual(before);
});
it('N4 explicit recapture shows byte diffs and requires all consumers under old snapshot authority', async () => {
  const path = join(parent, '.aiwg/aiwg.config'), before = fs.readFileSync(path), candidate = JSON.parse(before.toString());
  candidate.authorization.hitl.tiers.administrative.maxUses = 2; fs.writeFileSync(path, JSON.stringify(candidate));
  const workspace = join(parent, 'a'), run = (args: string[]) => registryKeysCommand({ cwd: workspace, args: ['keys', 'policy', 'recapture', ...args, '--json'] } as any);
  expect((await registryStatus(workspace)).remediationArgv).toEqual(['aiwg', 'effect', 'keys', 'policy', 'recapture']);
  const preview = await run(['--dry-run']), output = JSON.parse(preview!.message!);
  expect(preview!.exitCode, preview!.message).toBe(0); expect(output.reasonDetail).toContain('Byte diff'); expect(output.reasonDetail).toContain(byteDigest(before));
  expect(output.review.plan.affectedProjects).toHaveLength(2);
  expect((await run(['--interactive']))!.message).toContain('ADMINISTRATIVE_GRANT_REQUIRED');
  for (const [index, affected] of output.review.plan.affectedProjects.entries()) {
    const project = (await readRegistry()).registry.projects.find(p => p.id === affected.projectId)!;
    const proposal = await prepareAuthorizationGrant(project.workspace.path, { tier: 'administrative', categories: ['admin.policy.write'], verbs: ['write'], targets: [`repo:${project.project}`], environments: ['local'], resources: affected.resources,
      maxImpact: 'medium', maxUses: 1, actionDigest: output.planDigest, delegationRef: 'operator-standard', expiresAt: new Date(Date.now() + 120000).toISOString() }, { id: 'operator', sessionId: 'synthetic' });
    await recordConfirmedAuthorizationGrant(project.workspace.path, proposal.grant, `recapture-${index}`, { action: 'accept', content: { confirm: 'confirm' } });
    if (!index) expect((await run(['--authorize', output.planDigest]))!.exitCode).not.toBe(0);
  }
  // A missing-consumer attempt consumed the first receipt; prepare a fresh, fully approved attempt.
  const fresh = JSON.parse((await run(['--dry-run']))!.message!);
  for (const affected of fresh.review.plan.affectedProjects) {
    const project = (await readRegistry()).registry.projects.find(p => p.id === affected.projectId)!;
    const proposal = await prepareAuthorizationGrant(project.workspace.path, { tier: 'administrative', categories: ['admin.policy.write'], verbs: ['write'], targets: [`repo:${project.project}`], environments: ['local'], resources: affected.resources,
      maxImpact: 'medium', maxUses: 1, actionDigest: fresh.planDigest, delegationRef: 'operator-standard', expiresAt: new Date(Date.now() + 120000).toISOString() }, { id: 'operator', sessionId: 'synthetic' });
    await recordConfirmedAuthorizationGrant(project.workspace.path, proposal.grant, 'recapture-fresh', { action: 'accept', content: { confirm: 'confirm' } });
  }
  const result = await run(['--authorize', fresh.planDigest]); expect(result!.exitCode, result!.message).toBe(0);
  expect(fs.readFileSync(path)).toEqual(Buffer.from(JSON.stringify(candidate)));
  for (const project of (await readRegistry()).registry.projects) expect(project.ceilingPreimages.find(s => s.sourcePath === path)!.digest).toBe(byteDigest(fs.readFileSync(path)));
});
it('N4 recapture refuses other owners and removing the last maintenance path', async () => {
  const { preparePolicyRecapture } = await import('../../../src/effects/host-registry/policy-recapture.js');
  const path = join(parent, '.aiwg/aiwg.config'), before = fs.readFileSync(path), candidate = JSON.parse(before.toString());
  candidate.effects = { tenant: 'replacement' }; fs.writeFileSync(path, JSON.stringify(candidate));
  await expect(preparePolicyRecapture(parseRegistryArgs(['--workspace', join(parent, 'a')]))).rejects.toThrow('RECAPTURE_OTHER_OWNER_CHANGED');
  delete candidate.effects; candidate.authorization.hitl.enabled = false; fs.writeFileSync(path, JSON.stringify(candidate));
  await expect(preparePolicyRecapture(parseRegistryArgs(['--workspace', join(parent, 'a')]))).rejects.toThrow('MAINTENANCE_PATH_REFUSED');
});
it('N4 a recapture preview refuses subsequent live byte drift', async () => {
  const { preparePolicyRecapture } = await import('../../../src/effects/host-registry/policy-recapture.js');
  const path = join(parent, '.aiwg/aiwg.config'); fs.appendFileSync(path, '\n');
  const prepared = await preparePolicyRecapture(parseRegistryArgs(['--workspace', join(parent, 'a')])); operationOutput(prepared, true);
  fs.appendFileSync(path, ' '); await expect(loadOperationProposal(objectDigest(prepared.plan))).rejects.toThrow('RECAPTURE_PREIMAGE_CHANGED');
});
