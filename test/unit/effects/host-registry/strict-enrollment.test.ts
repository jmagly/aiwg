// Real enrollment exercises exact frozen plans, writer refusal, and one-way strict host transactions.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { strictEnrollmentFixture } from '../../../fixtures/effects/strict-enrollment.js';
import { authorizationRoot, signedRoot } from '../../../fixtures/effects/authorization-trust.js';
import { bootstrapTrustRoot, sha256 } from '../../../../src/security/artifact-trust.js';
import { grantFixture } from '../../../fixtures/effects/build-grant-fixtures.js';
import { parseRegistryArgs } from '../../../../src/effects/host-registry/arguments.js';
import { prepareEnrollment } from '../../../../src/effects/host-registry/enrollment.js';
import { operationOutput, objectDigest, commitOperation, sealOperation } from '../../../../src/effects/host-registry/operation.js';
import { loadOperationProposal } from '../../../../src/effects/host-registry/proposal.js';
import { resumeHostOperation } from '../../../../src/effects/host-registry/recovery.js';
import { registryKeysCommand } from '../../../../src/cli/handlers/effect-registry.js';
import { readRegistry } from '../../../../src/effects/host-registry/store.mjs';
import { runtime } from '../../../../src/effects/host-registry/runtime.mjs';
import { digest } from '../../../../src/effects/host-registry/files.mjs';
import { recordIntent, openEffectLedger } from '../../../../src/effects/ledger.js';
import { staticKeyProvider } from '../../../../src/effects/keys.js';
import { recordAuthorizationGrant, readAuthorizationGrants } from '../../../../src/effects/authorization-store.js';
import { effectSession, openLedger } from '../../../../src/effects/host.js';
import { testKey } from '../helpers.js';
import type { AuthorizationGrantV2 } from '../../../../src/effects/authorization-grant.js';
import { fillStrictEnrollmentArgs } from '../../../../src/effects/host-registry/enrollment-prompts.js';
import { terminalOS } from '../../../../src/effects/host-registry/terminal.js';
import { AUTHORIZATION_USE_KIND } from '../../../../src/policy/hitl-durable.js';
import { categoryResources } from '../../../../src/effects/host-registry/administrative.js';
import { prepareAuthorizationGrant, recordConfirmedAuthorizationGrant } from '../../../../src/policy/authorization-capture.js';
let h: Awaited<ReturnType<typeof strictEnrollmentFixture>>;
const consent = { confirm: async () => {} };
beforeEach(async () => { h = await strictEnrollmentFixture(); vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg')); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); h.cleanup(); });
const authorize = (plan: any) => ({ method: 'terminal' as const, planDigest: objectDigest(plan), receiptEffectIds: [], at: new Date().toISOString() });

it('activates the distinct registered software approval tuple and all one-way floors before issuance', async () => {
  const prepared = await h.prepare(), output = operationOutput(prepared, true);
  expect(output.reapprovalRequired).toEqual([]);
  expect(output.planDigest).toBe(objectDigest(prepared.plan));
  expect(output.reasonDetail).toContain('one-way');
  expect(prepared.plan.strictActivation).toMatchObject({ writers: ['cli'], tuple: { principal: 'operator@example.test', mode: 'independent' } });
  expect((await readRegistry()).registry.projects[0].approvalPolicy).toBe('legacy-bound');
  await h.enroll(prepared);
  const project = (await readRegistry()).registry.projects[0];
  expect(project.approvalPolicy).toBe('strict-independent');
  expect(project.formatFloors).toHaveLength(4);
  expect(project.formatFloors.every(floor => floor.minimumGrantVersion === 3 && floor.v3RecordVersion === 2 && floor.minimumBundleVersion === 2)).toBe(true);
  expect((await readAuthorizationGrants(openLedger(await effectSession(h.workspace, 'custom')))).grants).toEqual([]);
});
it('refuses a routine-key alias before any approval source access', async () => {
  h.registry.providers[1].publicSpkiDer = h.routineKey.publicKey; h.save();
  await expect(h.prepare()).rejects.toThrow('DISTINCT_APPROVAL_KEY_REQUIRED');
});
it('refuses a routine-key alias from another active subsystem', async () => {
  h.registry.projects[0].routine.review = { providerRef: 'approval' };
  h.registry.projects[0].dormantSubsystems = ['job', 'delivery']; h.save();
  await expect(h.prepare()).rejects.toThrow('DISTINCT_APPROVAL_KEY_REQUIRED');
});
it('refuses an attacker live root and state even while old protected accepted snapshots remain intact', async () => {
  const attacker = signedRoot(authorizationRoot(['standard'], 'attacker'));
  writeFileSync(join(h.workspace, '.aiwg/security/artifact-trust-root.json'), attacker);
  writeFileSync(join(h.workspace, '.aiwg/security/artifact-trust-state.json'), JSON.stringify(bootstrapTrustRoot(attacker, sha256(attacker)).state));
  await expect(h.prepare()).rejects.toThrow('STRICT_ACCEPTED_LIVE_PAIR_MISMATCH');
  expect((await readRegistry()).registry.projects[0].approvalPolicy).toBe('legacy-bound');
});
it('accepts a signed forward root and its strict tuple in the same registry-last transaction', async () => {
  const next = structuredClone(h.root); next.signed.version++;
  next.signed.issuedAt = new Date(Date.now() - 1000).toISOString();
  const bytes = signedRoot(next), path = h.file('next.json'); writeFileSync(path, bytes, { mode: 0o600 });
  const args = await h.args(['--next-root', path, '--expected-next-root-sha256', sha256(bytes), '--expected-installed-root-sha256', h.registry.projects[0].acceptedRoot!.rootSha256]);
  const prepared = await prepareEnrollment(parseRegistryArgs(args));
  expect(prepared.files.filter(file => file.path.endsWith('/artifact-trust-root.json') || file.path.endsWith('/artifact-trust-state.json'))).toHaveLength(2);
  expect(prepared.plan.categories).toEqual(['admin.effect-keys.write', 'admin.delegation.write']);
  expect(categoryResources('admin.effect-keys.write', prepared.plan.resources)).toEqual(['host:effect-key-registry']);
  expect(categoryResources('admin.delegation.write', prepared.plan.resources)).toEqual(['.aiwg/security/artifact-trust-root.json', '.aiwg/security/artifact-trust-state.json']);
  await h.enroll(prepared);
  const project = (await readRegistry()).registry.projects[0];
  expect(project.acceptedRoot).toEqual({ rootSha256: sha256(bytes), version: 2 });
  expect(project.approvalPolicy).toBe('strict-independent');
});
it('requires strict activation for an approval ref and requires all writer upgrades', async () => {
  const args = await h.args();
  await expect(prepareEnrollment(parseRegistryArgs(args.filter(arg => arg !== '--enable-strict')))).rejects.toThrow('STRICT_ACTIVATION_AND_WRITER_UPGRADE_REQUIRED');
  await expect(prepareEnrollment(parseRegistryArgs(args.filter(arg => arg !== '--all-writers-upgraded')))).rejects.toThrow('STRICT_ACTIVATION_AND_WRITER_UPGRADE_REQUIRED');
});
it.each(['principal', 'tier', 'approval-ref', 'delegation'])('headless enrollment names its missing --%s flag', async flag => {
  const args = await h.args(), index = args.indexOf(`--${flag}`); args.splice(index, 2);
  await expect(prepareEnrollment(parseRegistryArgs(args))).rejects.toThrow(`Supply --${flag}`);
});
it('rejects positional values and exclusive authorization alternatives', () => {
  expect(() => parseRegistryArgs(['operator', '--enable-strict'])).toThrow('Unexpected registry operand');
  expect(() => parseRegistryArgs(['--interactive', '--grant', 'one'])).toThrow('Supply one authorization selector');
  expect(() => parseRegistryArgs(['--grant', 'one', '--authorize', `sha256:${'a'.repeat(64)}`])).toThrow('Supply one authorization selector');
});
it('prompts only for missing public values under explicit interactive strict enrollment', async () => {
  const args = parseRegistryArgs(['--enable-strict', '--all-writers-upgraded', '--interactive', '--principal', 'supplied']);
  const answers = [h.workspace, 'standard', 'approval', (await readRegistry()).digest, 'operator-standard other'];
  const prompt = vi.fn(async () => answers.shift()!);
  await fillStrictEnrollmentArgs(args, { prompt });
  expect(prompt).toHaveBeenCalledTimes(5);
  expect(args.flags.get('principal')).toBe('supplied'); expect(args.delegations).toEqual(['operator-standard', 'other']);
  await fillStrictEnrollmentArgs(args, { prompt }); expect(prompt).toHaveBeenCalledTimes(5);
});
it('never prompts in headless enrollment and keeps a missing flag actionable without a TTY', async () => {
  const prompt = vi.fn(async () => 'unused');
  await fillStrictEnrollmentArgs(parseRegistryArgs(['--enable-strict']), { prompt }); expect(prompt).not.toHaveBeenCalled();
  vi.spyOn(terminalOS, 'open').mockImplementation(() => { throw new Error('no tty'); });
  await expect(fillStrictEnrollmentArgs(parseRegistryArgs(['--enable-strict', '--interactive']))).rejects.toThrow('Supply --workspace');
});
it.each([['principal', 'wrong'], ['tier', 'administrative'], ['delegation', 'wrong']])('rejects a wrong --%s binding', async (flag, value) => {
  const args = await h.args(); args[args.indexOf(`--${flag}`) + 1] = value;
  await expect(prepareEnrollment(parseRegistryArgs(args))).rejects.toThrow(flag === 'principal' ? 'APPROVAL_PRINCIPAL_KEY_MISMATCH' : 'APPROVAL_DELEGATION_MISMATCH');
});
it('refuses an unknown existing writer from complete verified history', async () => {
  const ledger = openEffectLedger({ projectDir: h.workspace, scope: h.ledger.scope, writer: 'unknown-old-writer', keyProvider: staticKeyProvider(testKey('a')) });
  await recordIntent(ledger, { kind: 'x.fixture.test', target: 'x-test:one', context: {}, payloadDigest: `sha256:${'a'.repeat(64)}` });
  await expect(h.prepare()).rejects.toThrow('STRICT_WRITER_INVENTORY_UNKNOWN');
});
it('rechecks a frozen authorization snapshot when a new eligible legacy grant arrives', async () => {
  const prepared = await h.prepare(); operationOutput(prepared, true);
  await recordAuthorizationGrant(h.ledger, { ...grantFixture(), grantId: 'new-legacy', createdAt: new Date(Date.now() - 1000).toISOString(), expiresAt: 'until-revoked',
    constraints: { ...grantFixture().constraints, conditions: [] }, scope: { categories: ['repo.read'], targets: ['repo:effects-project', `workspace:${h.workspace}`], resources: ['docs/guide'], environments: ['local'], verbs: ['read'] } });
  await expect(loadOperationProposal(objectDigest(prepared.plan))).rejects.toThrow(/STRICT_REAPPROVAL_SNAPSHOT_CHANGED|PROPOSAL_INPUT_CHANGED/);
});
it('permits fully verified audit append without changing the eligible authorization snapshot', async () => {
  const prepared = await h.prepare(); operationOutput(prepared, true);
  await recordIntent(h.ledger, { kind: 'x.fixture.test', target: 'x-test:audit', context: {}, payloadDigest: `sha256:${'b'.repeat(64)}` });
  await expect(loadOperationProposal(objectDigest(prepared.plan))).resolves.toBeDefined();
});
it('executes the exact protected --authorize plan, rejects mutable candidates, and refuses a wrong digest', async () => {
  const prepared = await h.prepare(), output = operationOutput(prepared, true);
  expect(output.proposal?.digest).toBe(digest(readFileSync(output.proposal!.operatorPath)));
  const run = (args: string[]) => registryKeysCommand({ cwd: h.workspace, args: ['keys', 'enroll', '--workspace', h.workspace, ...args, '--json'] } as any, {}, consent);
  expect((await run(['--authorize', `sha256:${'0'.repeat(64)}`]))?.exitCode).not.toBe(0);
  const mutable = await run(['--authorize', objectDigest(prepared.plan), '--principal', 'wrong']);
  expect(mutable?.message).toContain('not allowed');
  const loaded = await loadOperationProposal(objectDigest(prepared.plan)); await h.enroll(loaded);
  expect((await readRegistry()).registry.projects[0].approvalPolicy).toBe('strict-independent');
});
it('refuses re-enrollment without strict after activation', async () => {
  await h.enroll();
  await expect(prepareEnrollment(parseRegistryArgs(['--workspace', h.workspace, '--subsystem', 'custom', '--routine-ref', 'routine', '--expected-registry-digest', (await readRegistry()).digest]))).rejects.toThrow('STRICT_REENROLLMENT_REQUIRES_ENABLE_STRICT');
});
it('refuses a damaged history instead of approximating an empty reapproval list', async () => {
  await recordIntent(h.ledger, { kind: 'x.fixture.test', target: 'x-test:one', context: {}, payloadDigest: `sha256:${'a'.repeat(64)}` });
  const path = join(h.ledger.paths().segments, 'cli.jsonl'); writeFileSync(path, readFileSync(path, 'utf8') + '{torn');
  await expect(h.prepare()).rejects.toThrow('STRICT_APPROVAL_HISTORY_UNAVAILABLE');
});
it.each(['before-registry', 'after-registry'])('journal recovery at %s keeps issuance blocked until exact completion', async point => {
  const prepared = await h.prepare(), original = runtime.fs;
  let failed = false;
  runtime.fs = { ...original, renameSync(from: string, to: string) {
    if (!failed && (point === 'before-registry' && to === h.registryFile || point === 'after-registry' && to === join(h.security, 'transaction.json') && readFileSync(from, 'utf8').includes('"phase":"committed"'))) {
      failed = true; throw new Error('synthetic strict crash');
    }
    return original.renameSync(from, to);
  } };
  try { await expect(h.enroll(prepared)).rejects.toThrow('synthetic strict crash'); } finally { runtime.fs = original; }
  await expect(readRegistry()).rejects.toMatchObject({ code: 'HOST_TRANSACTION_PENDING' });
  expect(existsSync(join(h.ledger.paths().segments, 'cli.jsonl'))).toBe(false);
  await resumeHostOperation(parseRegistryArgs(['--workspace', h.workspace, '--retry', '--transaction-id', `tx-${prepared.plan.attemptId}`, '--interactive']), consent);
  expect((await readRegistry()).registry.projects[0].approvalPolicy).toBe('strict-independent');
});
it('the transaction owner rejects lowering strict policy or floors', async () => {
  await h.enroll();
  const prepared = await h.prepare(); prepared.project.approvalPolicy = 'legacy-bound'; prepared.project.formatFloors[0].minimumGrantVersion = 1;
  sealOperation(prepared); prepared.recheck = async () => {}; prepared.beforeCommit = undefined;
  await expect(commitOperation(prepared, authorize(prepared.plan))).rejects.toMatchObject({ code: 'REGISTRY_FLOOR_DOWNGRADE' });
});
it('prints exact sorted eligible legacy reapprovals, binds them into the plan, and rejects list tampering', async () => {
  h.cleanup();
  const root = authorizationRoot(['standard'], 'approval');
  root.signed.identities.push({ id: 'legacy', independenceGroup: 'legacy', kind: 'public-key', algorithm: 'ed25519', publicKey: h.routineKey.publicKey });
  root.signed.delegations.push({ ...structuredClone(root.signed.delegations[0]), id: 'legacy-standard', keyIds: ['legacy'] });
  h = await strictEnrollmentFixture(root); vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg'));
  h.registry.projects[0].approvals = [{ principal: 'legacy', tier: 'standard', providerRef: 'routine', publicSpkiDer: h.routineKey.publicKey, delegationIds: ['legacy-standard'], mode: 'legacy-bound' }]; h.save();
  for (const id of ['z-last', 'a-first', 'consumed', 'conditional']) {
    const grant: AuthorizationGrantV2 = { ...grantFixture(), apiVersion: 'authorization-grant.aiwg.io/v2', grantId: id, tier: 'standard', keyId: h.routineKey.keyid,
      signer: { keyId: h.routineKey.keyid, principal: 'legacy' }, delegationRef: 'legacy-standard', createdAt: new Date(Date.now() - 1000).toISOString(), expiresAt: 'until-revoked',
      constraints: { ...grantFixture().constraints, maxUses: id === 'consumed' ? 1 : 5, conditions: id === 'conditional' ? ['Manual condition'] : [] },
      scope: { categories: ['repo.read'], targets: ['repo:effects-project', `workspace:${h.workspace}`], resources: ['docs/guide'], environments: ['local'], verbs: ['read'] } };
    const receipt = await recordAuthorizationGrant(h.ledger, grant);
    if (id === 'consumed') await recordIntent(h.ledger, { kind: AUTHORIZATION_USE_KIND, target: 'x-authorization-use:consumed', context: { grantEffectId: receipt.effectId }, payloadDigest: `sha256:${'c'.repeat(64)}` });
  }
  const prepared = await h.prepare(), rows = prepared.plan.reapprovalRequired;
  expect(rows.map(row => 'grantId' in row ? row.grantId : '')).toEqual(['a-first', 'z-last']);
  expect(rows.every(row => 'writer' in row && row.writer === 'cli' && row.reason === 'legacy-format')).toBe(true);
  await h.enroll(prepared);
  const activated = (await readRegistry()).registry.projects[0];
  expect(activated.approvals.every(tuple => tuple.mode === 'independent')).toBe(true);
  expect(activated.retiredApprovals.some(tuple => tuple.principal === 'legacy')).toBe(true);
  const before = objectDigest(prepared.plan); prepared.plan.reapprovalRequired = [];
  expect(objectDigest(prepared.plan)).not.toBe(before);
  await expect(prepared.recheck()).rejects.toThrow('STRICT_REAPPROVAL_SNAPSHOT_CHANGED');
});
it.each([false, true])('consumes native old-authority approvals and applies strict activation headlessly (next root=%s)', async nextRoot => {
  h.cleanup();
  const root = authorizationRoot(['standard', 'administrative'], 'approval');
  root.signed.identities.push({ id: 'legacy', independenceGroup: 'legacy', kind: 'public-key', algorithm: 'ed25519', publicKey: h.routineKey.publicKey });
  root.signed.delegations.push({ ...structuredClone(root.signed.delegations[0]), id: 'legacy-admin', keyIds: ['legacy'] });
  h = await strictEnrollmentFixture(root); vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg'));
  const configPath = join(h.workspace, '.aiwg/aiwg.config'), config = JSON.parse(readFileSync(configPath, 'utf8'));
  const now = Date.now();
  config.authorization = { version: '1', default_effect: 'deny', resources: {}, permissions: {}, roles: {}, assignments: [], hitl: {
    version: '1', enabled: true, reviewedAt: new Date(now - 1000).toISOString(), expiresAt: new Date(now + 86400000).toISOString(), maxAgeSeconds: 2592000,
    profiles: {}, deny: [], requireReview: [], tiers: { administrative: { threshold: 1, maxUses: 1, maxLifetimeSeconds: 3600,
      categories: ['admin.policy.write', 'admin.delegation.write', 'admin.effect-keys.write'] } } } };
  const bytes = Buffer.from(JSON.stringify(config)), configDigest = digest(bytes);
  writeFileSync(configPath, bytes);
  const { mkdirSync } = await import('node:fs'); mkdirSync(join(h.security, 'policies'), { mode: 0o700 });
  writeFileSync(join(h.security, 'policies', `${configDigest.slice(7)}.json`), bytes, { mode: 0o600 });
  Object.assign(h.registry.projects[0], { adminPolicy: 'grant-required', ceilingPreimages: [{ sourceId: 'policy', sourcePath: configPath, digest: configDigest }],
    approvals: [{ principal: 'legacy', tier: 'administrative', providerRef: 'routine', publicSpkiDer: h.routineKey.publicKey, delegationIds: ['legacy-admin'], mode: 'legacy-bound' }] });
  h.save();
  const args = await h.args(); args[args.indexOf('--tier') + 1] = 'administrative';
  if (nextRoot) {
    const next = structuredClone(root); next.signed.version++;
    next.signed.issuedAt = new Date(Date.now() - 1000).toISOString();
    const bytes = signedRoot(next), path = h.file('strict-next.json'); writeFileSync(path, bytes, { mode: 0o600 });
    args.push('--next-root', path, '--expected-next-root-sha256', sha256(bytes), '--expected-installed-root-sha256', h.registry.projects[0].acceptedRoot!.rootSha256);
  }
  const prepared = await prepareEnrollment(parseRegistryArgs(args)), preview = operationOutput(prepared, true), planDigest = preview.planDigest!;
  for (const category of prepared.plan.categories) {
  const proposal = { tier: 'administrative' as const, actionDigest: planDigest, principal: 'legacy', delegationRef: 'legacy-admin',
    categories: [category], targets: ['repo:effects-project'], environments: ['local'], resources: categoryResources(category, prepared.plan.resources), verbs: ['write'],
    maxImpact: 'medium' as const, maxUses: 1, expiresAt: new Date(Date.now() + 120000).toISOString() };
  const capture = await prepareAuthorizationGrant(h.workspace, proposal, { id: 'human', sessionId: 'native-admin' });
  await recordConfirmedAuthorizationGrant(h.workspace, capture.grant, 'native-admin', { action: 'accept', content: { confirm: 'confirm' } });
  // Additional one-use approvals for the same plan are exhausted by its shared action use,
  // including secondary threshold approvals that never receive a primary effect-specific use.
  const secondary = await prepareAuthorizationGrant(h.workspace, proposal, { id: 'human', sessionId: 'native-secondary' });
  await recordConfirmedAuthorizationGrant(h.workspace, secondary.grant, 'native-secondary', { action: 'accept', content: { confirm: 'confirm' } });
  }
  const unconsumed = await loadOperationProposal(planDigest);
  await expect(h.enroll(unconsumed)).rejects.toThrow('STRICT_OPERATION_GRANT_NOT_CONSUMED');
  expect(existsSync(join(h.security, 'transaction.json'))).toBe(false);
  const result = await registryKeysCommand({ cwd: h.workspace, args: ['keys', 'enroll', '--workspace', h.workspace, '--authorize', planDigest, '--json'] } as any);
  expect(result?.exitCode, result?.message).toBe(0);
  expect((await readRegistry()).registry.projects[0].approvalPolicy).toBe('strict-independent');
  expect(JSON.parse(result!.message!).reapprovalRequired).toEqual([]);
});
