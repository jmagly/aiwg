// Pinned first adoption retains only unchanged legacy consent and survives every journal boundary.
import * as fs from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { nextAdoptionFixture } from '../../../fixtures/effects/authorization-trust-next-adoption.js';
import { confirmAdoptionKeys } from '../../../../src/effects/host-registry/adopt.js';
import * as nextAdoption from '../../../../src/effects/host-registry/adoption-next.js';
import { registryKeysCommand } from '../../../../src/cli/handlers/effect-registry.js';
import { signedRoot } from '../../../fixtures/effects/authorization-trust.js';
import { parseRegistryArgs } from '../../../../src/effects/host-registry/arguments.js';
import { commitOperation, objectDigest, operationOutput } from '../../../../src/effects/host-registry/operation.js';
import { hostGrantFailure } from '../../../../src/effects/host-registry/grant-policy.js';
import { resumeHostOperation } from '../../../../src/effects/host-registry/recovery.js';
import { readRegistry } from '../../../../src/effects/host-registry/store.mjs';
import { terminalOS } from '../../../../src/effects/host-registry/terminal.js';
import { bootstrapTrustRoot, canonicalJson, sha256 } from '../../../../src/security/artifact-trust.js';
import type { HostJournal, HostPlan } from '../../../../src/effects/host-registry/schema-types.js';
import { grantFixture } from '../../../fixtures/effects/build-grant-fixtures.js';
import { recordAuthorizationGrant } from '../../../../src/effects/authorization-store.js';
import { effectSession, openLedger } from '../../../../src/effects/host.js';
import type { AuthorizationGrantV2 } from '../../../../src/effects/authorization-grant.js';
let h: Awaited<ReturnType<typeof nextAdoptionFixture>>;
const consent = { confirm: vi.fn(async (_display: string, _expected: string) => {}) };
const authorization = (plan: HostPlan) => ({ method: 'terminal' as const, planDigest: objectDigest(plan), receiptEffectIds: [], at: new Date().toISOString() });
beforeEach(async () => { h = await nextAdoptionFixture(); vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg')); consent.confirm.mockClear(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); h.cleanup(); });

it.each(['added', 'scope', 'tiers', 'narrowed', 'reordered'] as const)('N+1 %s delegations stay unapproved; unchanged consent survives', async kind => {
  const id = kind === 'added' ? 'new-delegation' : 'operator-standard';
  if (kind === 'narrowed' || kind === 'reordered') {
    h.old.signed.delegations[0].authorizationScope!.resources = ['docs/guide', 'docs/reference'];
    const previous = signedRoot(h.old);
    fs.writeFileSync(h.rootPath, previous); fs.writeFileSync(h.statePath, canonicalJson(bootstrapTrustRoot(previous, sha256(previous)).state));
    h.args[h.args.indexOf('--expected-root-sha256') + 1] = sha256(previous);
    h.next.signed.delegations[0].authorizationScope!.resources = kind === 'reordered' ? ['docs/reference', 'docs/guide'] : ['docs/guide'];
  }
  if (kind === 'added') h.next.signed.delegations.push({ ...structuredClone(h.next.signed.delegations[0]), id, authorizationScope: { ...h.next.signed.delegations[0].authorizationScope!, resources: ['docs/\u202e'] } });
  if (kind === 'scope') h.next.signed.delegations[0].authorizationScope!.resources = ['docs/*'];
  if (kind === 'tiers') h.next.signed.delegations[0].authorizationScope!.tiers.push('administrative');
  h.save();
  const prepared = await h.prepare();
  const result = operationOutput(prepared, false);
  expect(result.earlierApprovalsPreserved).toBe(false);
  expect(result.reapprovalRequired).toHaveLength(1); expect(result.reapprovalRequired[0]).toMatchObject({ delegationId: id, reason: kind === 'added' ? 'delegation-added' : 'delegation-changed' });
  expect(JSON.stringify(result.reapprovalRequired)).not.toContain('\u202e');
  if (kind === 'added') expect(JSON.stringify(result.reapprovalRequired)).toContain('docs/\\\\u202e');
  await confirmAdoptionKeys(prepared, parseRegistryArgs(h.args), consent);
  const review = JSON.parse(consent.confirm.mock.calls[0][0]);
  expect(review.plan.reapprovalRequired).toEqual(result.reapprovalRequired);
  expect(review.message).toContain('Only unchanged delegations'); expect(review.message).not.toContain('Earlier approvals stay valid');
  const dryRun = operationOutput(prepared, true);
  for (const message of [review.message, dryRun.reasonDetail]) {
    expect(message).toContain(`Roles staying unapproved on this host: "${id}"`);
    expect(message).toContain('cannot be used for approvals until strict approval enrollment is available');
    expect(message).toContain('Any change to a delegation, including the order of its entries, counts as changed.');
    expect(message).not.toContain('require explicit reapproval');
  }
  await commitOperation(prepared, authorization(prepared.plan));
  const project = (await readRegistry()).registry.projects[0];
  const tuples = project.approvals.flatMap(tuple => tuple.delegationIds);
  expect(tuples).toContain('unchanged'); expect(tuples).not.toContain(id);
  const grant = { apiVersion: 'authorization-grant.aiwg.io/v2', signer: { principal: 'operator@example.test' }, tier: 'standard', delegationRef: id, createdAt: new Date().toISOString() } as AuthorizationGrantV2;
  expect(hostGrantFailure(project, grant, h.key.keyid, grant.createdAt)).toBe('host-approval-tuple-missing');
  grant.delegationRef = 'unchanged'; expect(hostGrantFailure(project, grant, h.key.keyid, grant.createdAt)).toBeNull();
  const real: AuthorizationGrantV2 = { ...grantFixture(), apiVersion: 'authorization-grant.aiwg.io/v2', tier: 'standard', grantId: 'next-adoption-grant',
    createdAt: grant.createdAt, expiresAt: new Date(Date.now() + 3600000).toISOString(), keyId: h.key.keyid,
    signer: { keyId: h.key.keyid, principal: 'operator@example.test' }, delegationRef: id,
    constraints: { ...grantFixture().constraints, conditions: [] }, scope: { categories: ['repo.read'], targets: ['repo:fixture'], resources: kind === 'added' ? ['docs/\u202e'] : ['docs/guide'], environments: ['local'], verbs: ['read'] } };
  await expect(recordAuthorizationGrant(openLedger(await effectSession(h.workspace, 'custom')), real)).rejects.toThrow('host-approval-tuple-missing');
});
it('terminal consent escapes delegation IDs as well as their review bodies', async () => {
  h.next.signed.delegations.push({ ...structuredClone(h.next.signed.delegations[0]), id: 'new-\u202e' }); h.save();
  const prepared = await h.prepare(); await confirmAdoptionKeys(prepared, parseRegistryArgs(h.args), consent);
  for (const [display] of consent.confirm.mock.calls) { expect(display).not.toContain('\u202e'); expect(display).toContain('\\u202e'); }
});
it('an unchanged N+1 preserves approvals and reports them truthfully', async () => {
  const prepared = await h.prepare();
  expect(operationOutput(prepared, false)).toMatchObject({ reapprovalRequired: [], earlierApprovalsPreserved: true });
  await confirmAdoptionKeys(prepared, parseRegistryArgs(h.args), consent);
  expect(JSON.parse(consent.confirm.mock.calls[0][0]).message).toContain('Earlier approvals stay valid');
  expect(prepared.project.approvals[0].delegationIds).toEqual(['operator-standard', 'unchanged']);
});
it('ADOPT_NEXT_PREDECESSOR_MISMATCH refuses an external predecessor when no live root exists', async () => {
  const external = join(h.home, 'previous.json'); fs.writeFileSync(external, h.previous, { mode: 0o600 });
  h.args[h.args.indexOf('--trust-root') + 1] = external; fs.unlinkSync(h.rootPath);
  await expect(h.prepare()).rejects.toThrow('ADOPT_NEXT_PREDECESSOR_MISMATCH');
  expect(fs.existsSync(join(h.home, '.config/aiwg/security/key-registry.json'))).toBe(false);
});
it.each(['missing', 'wrong'] as const)('N+1 requires a %s-pin refusal before consent or publication', async kind => {
  const index = h.args.indexOf('--expected-next-root-sha256');
  if (kind === 'missing') h.args.splice(index, 2); else h.args[index + 1] = '0'.repeat(64);
  await expect(h.prepare()).rejects.toThrow(kind === 'missing' ? 'Supply --expected-next-root-sha256' : 'ROOT_FINGERPRINT_MISMATCH');
  expect(fs.readFileSync(h.rootPath)).toEqual(h.previous);
});
it('prepare-time wrong pin refuses before transition validation or any terminal prompt', async () => {
  h.args[h.args.indexOf('--expected-next-root-sha256') + 1] = '0'.repeat(64);
  const transition = vi.spyOn(nextAdoption, 'adoptionNext');
  const result = await registryKeysCommand({ args: ['keys', 'adopt', ...h.args, '--json'], cwd: h.workspace } as never, {}, consent);
  expect(JSON.parse(result!.message!).reason).toBe('ROOT_FINGERPRINT_MISMATCH');
  expect(transition).not.toHaveBeenCalled();
  expect(consent.confirm).not.toHaveBeenCalled();
  expect(fs.readFileSync(h.rootPath)).toEqual(h.previous); expect(fs.readFileSync(h.statePath)).toEqual(h.state);
  expect(fs.existsSync(join(h.home, '.config/aiwg/security/key-registry.json'))).toBe(false);
});
it('nextRecheck refuses a pin mismatch after prepare before commit', async () => {
  const prepared = await h.prepare(); fs.appendFileSync(h.file, ' ');
  await expect(commitOperation(prepared, authorization(prepared.plan))).rejects.toThrow('ROOT_FINGERPRINT_MISMATCH');
  expect(fs.readFileSync(h.rootPath)).toEqual(h.previous); expect(fs.readFileSync(h.statePath)).toEqual(h.state);
  expect(fs.existsSync(join(h.home, '.config/aiwg/security/key-registry.json'))).toBe(false);
});

// Six paired/history publications plus all four journal/registry boundaries, in each recovery direction.
const points = ['prepared', ...Array.from({ length: 6 }, (_, i) => `publication-${i}`), 'registry', 'committed', 'cleared'];
it.each(points.flatMap(point => [false, true].map(restore => ({ point, restore }))))('SIGKILL at $point (restore=$restore) recovers with terminal consent', async ({ point, restore }) => {
  const prepared = await h.prepare();
  expect(prepared.files).toHaveLength(6);
  await confirmAdoptionKeys(prepared, parseRegistryArgs(h.args), consent);
  const security = join(h.home, '.config/aiwg/security'); fs.mkdirSync(security, { recursive: true, mode: 0o700 });
  const id = `tx-${prepared.plan.attemptId}`, directory = join(security, 'transactions', id);
  const journal: HostJournal = { schemaVersion: 'aiwg.host-key-transaction.v1', id, projectId: prepared.project.id, operation: 'adopt', phase: 'prepared',
    registryBefore: null, registryAfter: prepared.plan.registryAfter, revisionBefore: 0, revisionAfter: prepared.registry.revision,
    acceptedBefore: null, acceptedAfter: prepared.plan.acceptedAfter, plan: prepared.plan, authorization: authorization(prepared.plan), createdAt: prepared.plan.createdAt,
    files: prepared.files.map((file, i) => ({ path: file.path, beforeDigest: file.before ? `sha256:${sha256(file.before)}` : null, afterDigest: file.after ? `sha256:${sha256(file.after)}` : null,
      beforeCopy: file.before ? join(directory, `${i}-before`) : null, afterCopy: file.after ? join(directory, `${i}-after`) : null })) };
  const snapshotContents = Object.fromEntries(prepared.files.flatMap((file, i) => (['before', 'after'] as const).flatMap(side => file[side] ? [[join(directory, `${i}-${side}`), file[side]!.toString()]] : [])));
  // commitOperation normally creates these parents before entering the shared transaction owner.
  for (const file of prepared.files) fs.mkdirSync(join(file.path, '..'), { recursive: true, mode: 0o700 });
  const input = join(h.home, 'crash.json'); fs.writeFileSync(input, JSON.stringify({ registry: prepared.registry, journal, snapshotContents }), { mode: 0o600 });
  const child = spawnSync(process.execPath, [new URL('../../../fixtures/host-registry/transaction-crash.mjs', import.meta.url).pathname, h.home, input, point],
    { env: {}, cwd: h.home, timeout: 15000, encoding: 'utf8' });
  expect(child.stderr).toBe(''); expect(child.signal).toBe('SIGKILL');
  const args = parseRegistryArgs(['--retry', '--transaction-id', id, '--interactive', ...(restore ? ['--restore-previous'] : [])]);
  const before = fs.readFileSync(h.rootPath);
  vi.spyOn(terminalOS, 'open').mockImplementation(() => { throw new Error('no terminal'); });
  await expect(resumeHostOperation(args)).rejects.toThrow('FOREGROUND_TERMINAL_REQUIRED');
  expect(fs.readFileSync(h.rootPath)).toEqual(before);
  consent.confirm.mockClear();
  const committed = ['registry', 'committed', 'cleared'].includes(point);
  if (restore && committed) await expect(resumeHostOperation(args, consent)).rejects.toThrow('HOST_TRANSACTION_ROLLBACK_REFUSED');
  else {
    const result = await resumeHostOperation(args, consent);
    expect(result.reason).toBe(restore ? 'HOST_TRANSACTION_RESTORED' : 'HOST_TRANSACTION_COMPLETED');
    expect(fs.existsSync(join(security, 'transaction.json'))).toBe(false);
    for (const file of prepared.files) {
      const expected = restore ? file.before : file.after;
      if (expected) expect(fs.readFileSync(file.path)).toEqual(expected); else expect(fs.existsSync(file.path)).toBe(false);
    }
    if (restore) expect(fs.existsSync(join(security, 'key-registry.json'))).toBe(false);
    else expect((await readRegistry()).digest).toBe(prepared.plan.registryAfter);
  }
  expect(consent.confirm).toHaveBeenCalledTimes(1);
  expect(JSON.parse(consent.confirm.mock.calls[0][0]).plan).toEqual(prepared.plan);
});
