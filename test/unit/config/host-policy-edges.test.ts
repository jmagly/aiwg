// Refusal and exact-proposal behavior of the all-consumer policy owner.
import * as fs from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { capturedPolicyFixture, approveCapturedPolicy, approveCapturedRenewal } from '../../helpers/captured-policy-fixture.js';
import { writeCapturedPolicyConfig } from '../../../src/config/host-policy-write.js';
import { preparePolicyRenewal } from '../../../src/config/host-policy-renewal.js';
import { policyValueFileArgs } from '../../../src/config/policy-value-file.js';
import { renewPolicyReviewArgs } from '../../../src/config/policy-renewal-cli.js';
import { dispatchAdminConfigArgs, authorizeConfigWrite } from '../../../src/config/administrative-config.js';
import { writeAiwgConfig } from '../../../src/config/aiwg-config.js';
import * as inventory from '../../../src/effects/host-registry/inventory.js';
import * as store from '../../../src/effects/host-registry/store.mjs';
import * as grant from '../../../src/effects/host-registry/grant-policy.js';
import * as admin from '../../../src/effects/host-registry/administrative.js';
import { accountPaths } from '../../../src/effects/host-registry/files.mjs';
let f: Awaited<ReturnType<typeof capturedPolicyFixture>>, file: string, before: Buffer, registry: string;
let candidate: any;
beforeEach(async () => {
  f = await capturedPolicyFixture(); file = join(f.parent, '.aiwg/aiwg.config'); before = fs.readFileSync(file);
  candidate = JSON.parse(before.toString()); candidate.authorization.hitl.tiers.administrative.maxUses = 2;
  registry = (await store.readRegistry()).digest;
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllEnvs(); f?.restore(); if (f) fs.rmSync(f.home, { recursive: true, force: true }); });
function unchanged() { expect(fs.readFileSync(file)).toEqual(before); expect(inventory.byteDigest(fs.readFileSync(accountPaths().registry))).toBe(registry); }
function sources() { return [f.parent, join(f.parent, 'a'), join(f.parent, 'b')].map(target => ({ target, reviewedAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 2 * 86400000).toISOString(), expectedPolicyDigest: inventory.byteDigest(fs.readFileSync(join(target, '.aiwg/aiwg.config'))) })); }
function valueArgs(extra: string[] = []) { return ['set', '--key', 'authorization.hitl', ...extra]; }
function renewalArgs(extra: string[] = []) { return ['set', '--key', 'authorization.hitl', '--renew-policy-review', ...extra]; }
function group() { return sources().flatMap(s => ['--target', s.target, '--reviewed-at', s.reviewedAt, '--expires-at', s.expiresAt, '--expected-policy-digest', s.expectedPolicyDigest]); }
it.each(['rules', 'effects.tenant', '__proto__.x', 'authorization..hitl', 'constructor.x'])('refuses owner widening or unsafe key %s', async key => {
  await expect(writeCapturedPolicyConfig(f.parent, candidate, { dryRun: true }, key)).rejects.toThrow(key.startsWith('rules') || key.startsWith('effects') ? 'MIXED_AUTHORIZATION_REQUIRED' : 'INVALID_CAPTURED_CONFIG_KEY'); unchanged();
});
it('requires the rule/key owner for mixed whole-config changes', async () => {
  candidate.rules = {};
  await expect(writeCapturedPolicyConfig(f.parent, candidate, { dryRun: true }, '*')).rejects.toThrow('MIXED_AUTHORIZATION_REQUIRED'); unchanged();
});
it('requires a preview and exact protected attempt rather than a standalone grant', async () => {
  await expect(writeCapturedPolicyConfig(f.parent, candidate, { grantId: 'unused' })).rejects.toThrow('EXACT_PROTECTED_POLICY_PLAN_REQUIRED');
  await expect(writeCapturedPolicyConfig(f.parent, candidate, {})).rejects.toThrow('POLICY_PREVIEW_REQUIRED'); unchanged();
});
it.each(['delete', 'nested', 'whole'])('previews a %s selection without dropping copy-specific values', async kind => {
  let key = '*';
  if (kind === 'delete') { key = 'primaryOnly'; delete candidate.primaryOnly; }
  if (kind === 'nested') { key = 'new.setting.value'; candidate.new = { setting: { value: 42 } }; }
  const result = await writeCapturedPolicyConfig(f.parent, candidate, { dryRun: true }, key);
  expect(result?.exitCode).toBe(0);
  const plan = result!.review!.plan;
  expect(plan.operation).toBe('policy-write'); expect(plan.affectedProjects).toHaveLength(2);
  unchanged();
});
it('does not intercept an uncaptured target', async () => {
  expect(await writeCapturedPolicyConfig(f.home, candidate, { dryRun: true })).toBeNull(); unchanged();
});
it('prints the captured administrative preview and leaves config bytes untouched', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  expect(await authorizeConfigWrite(f.parent, 'authorization.hitl', candidate, { options: { dryRun: true } })).toBe(true);
  expect(JSON.parse(log.mock.calls[0][0]).review.plan.operation).toBe('policy-write'); unchanged();
});
it('the common config writer refuses a captured write with no approved preview', async () => {
  await expect(writeAiwgConfig(f.parent, candidate)).rejects.toThrow('POLICY_PREVIEW_REQUIRED'); unchanged();
});
it('rejects a changed candidate while allowing exact frozen preview selection', async () => {
  const preview = (await writeCapturedPolicyConfig(f.parent, candidate, { dryRun: true }))!;
  expect((await writeCapturedPolicyConfig(f.parent, candidate, { digest: preview.planDigest!, dryRun: true }))?.planDigest).toBe(preview.planDigest);
  candidate.authorization.hitl.tiers.administrative.maxUses = 3;
  await expect(writeCapturedPolicyConfig(f.parent, candidate, { digest: preview.planDigest!, dryRun: true })).rejects.toThrow('CANDIDATE_DIFFERS'); unchanged();
});
it.each(['missing', 'registry', 'topology'])('refuses a concurrent %s change before policy publication', async kind => {
  if (kind === 'missing') {
    const original = inventory.optionalPublic; vi.spyOn(inventory, 'optionalPublic').mockImplementation(path => path === file ? null : original(path));
  }
  if (kind === 'registry') { const original = grant.readHostGrantContext; vi.spyOn(grant, 'readHostGrantContext').mockImplementation((...args) => ({ ...original(...args), digest: 'changed' })); }
  if (kind === 'topology') { const original = admin.acceptedPolicyLayers; vi.spyOn(admin, 'acceptedPolicyLayers').mockImplementation(async (...args) => (await original(...args)).slice(1)); }
  await expect(writeCapturedPolicyConfig(f.parent, candidate, { dryRun: true })).rejects.toThrow(kind === 'missing' ? 'SOURCE_MISSING' : kind === 'registry' ? 'REGISTRY_PREIMAGE_CHANGED' : 'TOPOLOGY_CHANGED'); unchanged();
});
it.each(['policy', 'root', 'snapshot', 'maintenance'])('rechecks old %s authority before applying a frozen write', async kind => {
  // Exercise the in-memory prepare callback via the seal boundary, before storing the proposal.
  const operation = await import('../../../src/effects/host-registry/operation.js');
  let prepared: any;
  const seal = operation.sealOperation; vi.spyOn(operation, 'sealOperation').mockImplementation(value => { prepared = value; return seal(value); });
  await writeCapturedPolicyConfig(f.parent, candidate, { dryRun: true });
  if (kind === 'policy') { const original = admin.acceptedPolicyLayers; vi.spyOn(admin, 'acceptedPolicyLayers').mockImplementation(async (...args) => (await original(...args)).slice(1)); }
  if (kind === 'root') for (const p of prepared.view.registry.projects) p.acceptedRoot = null;
  if (kind === 'snapshot') { const original = inventory.optionalPublic; vi.spyOn(inventory, 'optionalPublic').mockImplementation(path => path.includes('/roots/') ? null : original(path)); }
  if (kind === 'maintenance') vi.spyOn(admin, 'administrativeReadiness').mockResolvedValue([{ usable: false }] as any);
  await expect(prepared.recheck()).rejects.toThrow(kind === 'policy' ? 'SOURCE_PREIMAGE_CHANGED' : kind === 'root' ? 'OLD_AUTHORITY_MISSING' : kind === 'snapshot' ? 'OLD_ROOT_SNAPSHOT_MISSING' : 'LAST_MAINTENANCE_PATH_REFUSED'); unchanged();
});
it.each(['empty', 'digest', 'missing-policy', 'duplicate', 'copy-policy', 'copy-missing'])('refuses invalid ordinary renewal: %s', async kind => {
  const rows = sources();
  if (kind === 'digest') rows[0].expectedPolicyDigest = `sha256:${'0'.repeat(64)}`;
  if (kind === 'missing-policy') {
    const original = inventory.optionalPublic; vi.spyOn(inventory, 'optionalPublic').mockImplementation(path => path === file ? Buffer.from('{}') : original(path));
    rows[0].expectedPolicyDigest = inventory.byteDigest(Buffer.from('{}'));
    const originalStore = store.readJevRegistry; vi.spyOn(store, 'readJevRegistry').mockImplementation(async () => {
      const view = await originalStore(); for (const p of view.registry.projects) for (const s of p.ceilingPreimages) if (s.sourcePath === file) s.digest = rows[0].expectedPolicyDigest; return view;
    });
  }
  if (kind === 'copy-policy') fs.writeFileSync(join(f.home, 'policy copies/aiwg.config'), JSON.stringify(candidate));
  if (kind === 'copy-missing') {
    const original = inventory.optionalPublic; let calls = 0;
    vi.spyOn(inventory, 'optionalPublic').mockImplementation(path => path === join(f.home, 'policy copies/aiwg.config') && ++calls > 1 ? null : original(path));
  }
  const expected: Record<string, string> = { empty: 'SOURCE_REQUIRED', digest: 'ACCEPTED_PREIMAGE_CHANGED', 'missing-policy': 'POLICY_MISSING', duplicate: 'DUPLICATE_SOURCE', 'copy-policy': 'COPY_POLICY_DIFFERS', 'copy-missing': 'COPY_MISSING' };
  await expect(preparePolicyRenewal(kind === 'empty' ? [] : kind === 'duplicate' ? [...rows, rows[0]] : rows)).rejects.toThrow(expected[kind]); unchanged();
});
it('requires an enrolled host before ordinary renewal', async () => {
  vi.spyOn(store, 'readJevRegistry').mockResolvedValue(null);
  await expect(preparePolicyRenewal(sources())).rejects.toThrow('HOST_POLICY_NOT_ENROLLED');
  expect(await writeCapturedPolicyConfig(f.parent, candidate, {})).toBeNull(); expect(fs.readFileSync(file)).toEqual(before);
});
const malformedRenewal: [string[], string][] = [
  [['--wat'], 'Unknown renewal flag'], [['--dry-run', '--dry-run'], 'Duplicate renewal flag'],
  [['--target'], 'Missing renewal flag'], [['--target', '--dry-run'], 'Missing renewal flag'],
  [['--target', 'bad\npath'], 'Missing renewal flag'], [['--key', 'wrong'], 'Duplicate or misplaced renewal flag'],
  [['--reviewed-at', 'date'], 'Duplicate or misplaced renewal flag'],
  [['--target', '/tmp', '--target', '/tmp'], 'Each renewal target needs'],
  [['--target', 'relative', '--reviewed-at', 'x', '--expires-at', 'y', '--expected-policy-digest', 'z'], 'Each renewal target needs'],
];
it.each(malformedRenewal)('rejects malformed renewal grammar %j', async (extra, error) => {
  await expect(renewPolicyReviewArgs(renewalArgs(extra))).rejects.toThrow(error); unchanged();
});
const malformedValue: [string[], string][] = [
  [['--wat'], 'Unknown or duplicate'], [['--dry-run', '--dry-run'], 'Unknown or duplicate'],
  [['--target'], 'Missing policy value-file flag'], [['--target', '--dry-run'], 'Missing policy value-file flag'],
  [['--target', 'bad\npath'], 'Missing policy value-file flag'], [['--key', 'wrong'], 'Unknown or duplicate'],
  [['--target', 'relative', '--value-file', '/tmp/value'], 'Expected --target ABS'],
];
it.each(malformedValue)('rejects malformed value-file grammar %j', async (extra, error) => {
  await expect(policyValueFileArgs(valueArgs(extra))).rejects.toThrow(error); unchanged();
});
it('requires explicit policy keys and the renewal operation flag', async () => {
  await expect(renewPolicyReviewArgs(['set', '--key', 'authorization.hitl'])).rejects.toThrow('Expected --key authorization.hitl --renew-policy-review');
  await expect(renewPolicyReviewArgs(['set', '--renew-policy-review'])).rejects.toThrow('Expected --key authorization.hitl --renew-policy-review');
  await expect(policyValueFileArgs(['set'])).rejects.toThrow('Expected --key authorization.hitl'); unchanged();
});
it.each(['invalid', 'uncaptured', 'valid', 'not-enrolled'])('validates and previews %s value-file input', async kind => {
  const value = join(f.home, 'policy.json'); fs.writeFileSync(value, JSON.stringify(kind === 'invalid' ? {} : candidate.authorization.hitl));
  const target = kind === 'uncaptured' || kind === 'not-enrolled' ? f.home : f.parent;
  if (target === f.home) { fs.mkdirSync(join(target, '.aiwg')); fs.writeFileSync(join(target, '.aiwg/aiwg.config'), JSON.stringify(kind === 'uncaptured' ? {} : candidate)); }
  const args = valueArgs(['--target', target, '--value-file', value, '--dry-run']);
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  if (kind === 'valid') { await policyValueFileArgs(args); expect(JSON.parse(log.mock.calls[0][0]).review.plan.operation).toBe('policy-write'); }
  else await expect(policyValueFileArgs(args)).rejects.toThrow(kind === 'invalid' ? 'INVALID_POLICY_VALUE' : 'EXISTING_CAPTURED_POLICY_REQUIRED'); unchanged();
});
it('selects a protected value-file preview by digest and refuses a renewal proposal for that owner', async () => {
  const preview = (await writeCapturedPolicyConfig(f.parent, candidate, { dryRun: true }))!;
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  await policyValueFileArgs(valueArgs(['--authorize', preview.planDigest!, '--dry-run']));
  expect(JSON.parse(log.mock.calls[0][0]).planDigest).toBe(preview.planDigest);
  await expect(renewPolicyReviewArgs(renewalArgs(['--authorize', preview.planDigest!, '--dry-run']))).rejects.toThrow('PROPOSAL_OPERATION_MISMATCH'); unchanged();
});
it('requires a renewal preview, binds supplied groups and selects the exact stored proposal', async () => {
  const args = group();
  await expect(renewPolicyReviewArgs(renewalArgs(args))).rejects.toThrow('RENEWAL_PREVIEW_REQUIRED');
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  expect(await dispatchAdminConfigArgs(renewalArgs([...args, '--dry-run']), async () => { throw new Error('unexpected ordinary dispatch'); })).toBe(true);
  const preview = JSON.parse(log.mock.calls[0][0]); expect(preview.review.plan.operation).toBe('policy-renew');
  await renewPolicyReviewArgs(renewalArgs([...args, '--authorize', preview.planDigest, '--dry-run']));
  const changed = [...args]; changed[changed.indexOf('--expires-at') + 1] = '2029-01-01T00:00:00.000Z';
  await expect(renewPolicyReviewArgs(renewalArgs([...changed, '--authorize', preview.planDigest, '--dry-run']))).rejects.toThrow('RENEWAL_FROZEN_INPUT_MISMATCH');
  await expect(policyValueFileArgs(valueArgs(['--authorize', preview.planDigest, '--dry-run']))).rejects.toThrow('PROPOSAL_OPERATION_MISMATCH'); unchanged();
});

it('applies an exact value-file proposal after both consumers approve', async () => {
  const value = join(f.home, 'value.json'); fs.writeFileSync(value, JSON.stringify(candidate.authorization.hitl));
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  await policyValueFileArgs(valueArgs(['--target', f.parent, '--value-file', value, '--dry-run']));
  const preview = JSON.parse(log.mock.calls[0][0]); await approveCapturedPolicy(f.parent, preview.review.plan, preview.planDigest);
  await policyValueFileArgs(valueArgs(['--authorize', preview.planDigest]));
  expect(JSON.parse(log.mock.calls.at(-1)![0]).exitCode).toBe(0);
  expect(JSON.parse(fs.readFileSync(file, 'utf8')).authorization.hitl.tiers.administrative.maxUses).toBe(2);
});
it('applies a frozen renewal after approvals, without requiring source groups again', async () => {
  const args = group(), log = vi.spyOn(console, 'log').mockImplementation(() => {});
  await renewPolicyReviewArgs(renewalArgs([...args, '--dry-run'])); const preview = JSON.parse(log.mock.calls[0][0]);
  const { loadOperationProposal } = await import('../../../src/effects/host-registry/proposal.js');
  await approveCapturedRenewal(await loadOperationProposal(preview.planDigest));
  await renewPolicyReviewArgs(renewalArgs(['--authorize', preview.planDigest]));
  expect(JSON.parse(log.mock.calls.at(-1)![0]).exitCode).toBe(0);
  expect(Date.parse(JSON.parse(fs.readFileSync(file, 'utf8')).authorization.hitl.expiresAt)).toBeGreaterThan(Date.parse(JSON.parse(before.toString()).authorization.hitl.expiresAt));
});
it('renews a private current layer while retaining the consumer\'s unchanged shared preimages', async () => {
  const prepared = await preparePolicyRenewal([sources()[1]]);
  expect(prepared.plan.affectedProjects).toHaveLength(1);
  const project = prepared.registry.projects.find(p => p.project === 'a')!;
  expect(project.ceilingPreimages.find(s => s.sourcePath === file)!.digest).toBe(inventory.byteDigest(before));
  await expect(prepared.recheck()).resolves.toBeUndefined(); unchanged();
});
