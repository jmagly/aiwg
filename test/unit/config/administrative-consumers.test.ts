// Exercise actual CLI boundaries, signed native capture, receipts and exact candidate digests.
import { readFile, readdir, rm, writeFile, mkdir, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { authorizationCli } from '../../../src/config/authorization-cli.js';
import { main } from '../../../src/config/cli.js';
import { readAiwgConfig, writeAiwgConfig } from '../../../src/config/aiwg-config.js';
import { hitlDigest } from '../../../src/policy/hitl.js';
import { requireAdministrativeAction } from '../../../src/policy/admin-action.js';
import { signedRoot, installAuthorizationRoot } from '../../fixtures/effects/authorization-trust.js';
import { adminConsumerFixture, nativeAdminApproval, writePolicyInput } from '../../helpers/admin-consumers.js';

const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
function output() { return vi.spyOn(console, 'log').mockImplementation(() => {}); }
const configFile = (project: string) => join(project, '.aiwg/aiwg.config');

describe('administrative meta-admin consumers', () => {
  it.each(['enable', 'revoke', 'profile'])('gates HITL %s on the old policy and links the matching grant', async operation => {
    const f = await adminConsumerFixture(roots);
    if (operation === 'profile') {
      // A standard profile is unrelated to the administrative permission being checked.
      f.config.authorization!.hitl!.profiles = { bounded: { categories: ['repo.read'], repos: ['example/repo'],
        environments: ['local'], resources: ['docs/**'], reversible: true, maxImpact: 'low',
        expiresAt: new Date(Date.now() + 600_000).toISOString() } };
      await writeAiwgConfig(f.project, f.config);
    }
    const file = await writePolicyInput(f.project, { ...f.config.authorization!.hitl!, maxAgeSeconds: 1000 });
    const args = operation === 'enable' ? ['enable', '--policy-file', file]
      : ['revoke', ...(operation === 'profile' ? ['--profile', 'bounded'] : [])];
    const before = await readFile(configFile(f.project), 'utf8');
    await expect(authorizationCli(args, f.project)).rejects.toThrow('administrative-grant-missing');
    expect(await readFile(configFile(f.project), 'utf8')).toBe(before);
    const log = output();
    await authorizationCli([...args, '--dry-run'], f.project);
    const review = JSON.parse(String(log.mock.calls.at(-1)![0]));
    expect(review.action.category).toBe('admin.policy.write');
    expect(review.inputDigest).toBe(hitlDigest(review.plan));
    const approval = await nativeAdminApproval(f.project, review.action);
    await authorizationCli([...args, '--grant', approval.grantId], f.project);
    const receiptDirectory = join(f.project, '.aiwg/effects/authorization');
    const receipts = await Promise.all((await readdir(receiptDirectory)).map(async name => JSON.parse(await readFile(join(receiptDirectory, name), 'utf8'))));
    expect(receipts).toContainEqual(expect.objectContaining({ tier: 'administrative',
      action: expect.objectContaining({ inputDigest: review.inputDigest }), authorizationGrant: expect.objectContaining({ grantId: approval.grantId }) }));
    const after = (await readAiwgConfig(f.project))!.authorization!.hitl!;
    if (operation === 'profile') expect(after.profiles).toEqual({});
    else expect(after.enabled).toBe(operation === 'enable');
  });

  it.each(['rules', 'authorization.hitl.maxAgeSeconds'])('gates direct config set %s, including --authorize and changed candidates', async key => {
    const f = await adminConsumerFixture(roots); const log = output();
    const args = ['set', '--project', '--target', f.project, key, key === 'rules' ? '{}' : '1000'];
    const before = await readFile(configFile(f.project), 'utf8');
    await expect(main(args)).rejects.toThrow('administrative-grant-missing');
    await main([...args, '--dry-run']);
    const review = JSON.parse(String(log.mock.calls.at(-1)![0]));
    const wrong = await nativeAdminApproval(f.project, { ...review.action, inputDigest: hitlDigest('wrong') });
    await expect(main([...args, '--grant', wrong.grantId])).rejects.toThrow('administrative-digest-mismatch');
    await expect(main([...args, '--authorize', hitlDigest('wrong')])).rejects.toThrow('administrative-digest-mismatch');
    expect(await readFile(configFile(f.project), 'utf8')).toBe(before);
    const approval = await nativeAdminApproval(f.project, review.action);
    await main([...args, '--authorize', review.inputDigest]);
    await expect(requireAdministrativeAction(f.project, review.action.category, review.inputDigest,
      review.action.resources, { grantId: approval.grantId })).rejects.toThrow('already-used');
    expect(await readFile(configFile(f.project), 'utf8')).not.toBe(before);
  });

  it('does not let whole authorization replacements erase the ceiling without a grant', async () => {
    const f = await adminConsumerFixture(roots);
    const authorization = { ...f.config.authorization! }; delete authorization.hitl;
    await expect(main(['set', '--project', '--target', f.project, 'authorization', JSON.stringify(authorization)]))
      .rejects.toThrow('administrative-grant-missing');
  });

  it('checks distinct reviewed config candidates under the existing writer lock', async () => {
    const f = await adminConsumerFixture(roots); const log = output();
    const commands = [1000, 2000].map(value => ['set', '--project', '--target', f.project, 'rules.inline_budget_tokens', String(value)]);
    const grants: string[] = [];
    for (const command of commands) {
      await main([...command, '--dry-run']);
      const review = JSON.parse(String(log.mock.calls.at(-1)![0]));
      grants.push((await nativeAdminApproval(f.project, review.action)).grantId);
    }
    const results = await Promise.allSettled(commands.map((command, index) => main([...command, '--grant', grants[index]])));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
    const refused = results.find(result => result.status === 'rejected') as PromiseRejectedResult;
    expect(String(refused.reason)).toMatch(/locked|administrative-digest-mismatch/);
    const rejectedIndex = results.findIndex(result => result.status === 'rejected');
    await expect(main([...commands[rejectedIndex], '--grant', grants[rejectedIndex]])).rejects.toThrow('administrative-digest-mismatch');
    expect([1000, 2000]).toContain((await readAiwgConfig(f.project))!.rules!.inline_budget_tokens);
  });

  it('binds every written compatibility copy and rejects a grant covering only the control copy', async () => {
    const f = await adminConsumerFixture(roots); const corpus = join(f.project, 'corpus'); await mkdir(corpus);
    vi.stubEnv('AIWG_ARTIFACTS_PATH', corpus); await writeAiwgConfig(f.project, f.config);
    await installAuthorizationRoot(f.project, f.root, f.ledger.now());
    const log = output(); const command = ['set', '--project', '--target', f.project, 'rules', '{}'];
    await main([...command, '--dry-run']);
    const review = JSON.parse(String(log.mock.calls.at(-1)![0]));
    expect(review.action.resources).toEqual(['.aiwg/aiwg.config', 'corpus/aiwg.config']);
    const short = await nativeAdminApproval(f.project, { ...review.action, resources: ['.aiwg/aiwg.config'] });
    await expect(main([...command, '--grant', short.grantId])).rejects.toThrow('descriptor-mismatch');
    const approved = await nativeAdminApproval(f.project, review.action);
    await main([...command, '--grant', approved.grantId]);
    expect(await readFile(join(corpus, 'aiwg.config'), 'utf8')).toBe(await readFile(configFile(f.project), 'utf8'));
  });

  it('refuses compatibility resources outside the project and previews an unavailable copy without creating it', async () => {
    const f = await adminConsumerFixture(roots); const log = output();
    vi.stubEnv('AIWG_ARTIFACTS_PATH', join(f.project, 'missing-corpus'));
    const command = ['set', '--project', '--target', f.project, 'rules', '{}'];
    await main([...command, '--dry-run']);
    expect(JSON.parse(String(log.mock.calls.at(-1)![0])).action.resources).toEqual(['.aiwg/aiwg.config']);
    const outside = await mkdtemp(join(tmpdir(), 'aiwg-admin-copy-')); roots.push(outside);
    vi.stubEnv('AIWG_ARTIFACTS_PATH', outside); await writeAiwgConfig(f.project, f.config);
    const before = await readFile(configFile(f.project), 'utf8');
    await expect(main(command)).rejects.toThrow('administrative-resource-outside-project');
    expect(await readFile(configFile(f.project), 'utf8')).toBe(before);
  });

  it('binds standard delegation changes to the verified next root and consumes once before replacement', async () => {
    const f = await adminConsumerFixture(roots); const log = output();
    const next = structuredClone(f.root); next.signed.version++;
    const child = structuredClone(next.signed.delegations[0]); child.id = 'child'; child.parent = 'operator-standard';
    child.authorizationScope!.tiers = ['standard']; next.signed.delegations.push(child);
    const file = join(f.project, 'next-root.json'); await writeFile(file, signedRoot(next));
    const args = ['delegate', '--next-root-file', file, '--delegation-ref', 'child'];
    const trustFile = join(f.project, '.aiwg/security/artifact-trust-root.json');
    const before = await readFile(trustFile, 'utf8');
    await expect(authorizationCli(args, f.project)).rejects.toThrow('administrative-grant-missing');
    expect(await readFile(trustFile, 'utf8')).toBe(before);
    await authorizationCli([...args, '--dry-run'], f.project);
    const review = JSON.parse(String(log.mock.calls.at(-1)![0]));
    const approval = await nativeAdminApproval(f.project, review.action);
    next.signed.delegations.at(-1)!.authorizationScope!.repos = ['other/*'];
    await writeFile(file, signedRoot(next));
    await expect(authorizationCli([...args, '--grant', approval.grantId], f.project)).rejects.toThrow('digest-mismatch');
    next.signed.delegations.at(-1)!.authorizationScope!.repos = ['*']; await writeFile(file, signedRoot(next));
    await authorizationCli([...args, '--grant', approval.grantId], f.project);
    expect(JSON.parse(await readFile(trustFile, 'utf8')).signed.version).toBe(2);
    await expect(requireAdministrativeAction(f.project, review.action.category, review.inputDigest,
      review.action.resources, { grantId: approval.grantId })).rejects.toThrow('already-used');
  });

  it('gates standard-delegation edits carried by a revoke-key candidate', async () => {
    const f = await adminConsumerFixture(roots); const log = output();
    const next = structuredClone(f.root); next.signed.version++;
    const child = structuredClone(next.signed.delegations[0]); child.id = 'child';
    child.authorizationScope!.tiers = ['standard']; next.signed.delegations.push(child);
    const keyId = (await f.ledger.signingKey()).keyid;
    const later = new Date(Date.now() + 86400_000).toISOString();
    next.signed.revocations.push({ schemaVersion: 'aiwg.effect.key-revocation.v1', keyId,
      identityId: 'operator@example.test', effectiveAt: later, compromisedFrom: later,
      reason: 'Synthetic scheduled retirement', scope: next.signed.root.scope });
    const file = join(f.project, 'next.json'); await writeFile(file, signedRoot(next));
    const args = ['revoke-key', '--next-root-file', file, '--key-id', keyId];
    const rootFile = join(f.project, '.aiwg/security/artifact-trust-root.json'); const before = await readFile(rootFile, 'utf8');
    await expect(authorizationCli(args, f.project)).rejects.toThrow('administrative-grant-missing');
    expect(await readFile(rootFile, 'utf8')).toBe(before);
    await authorizationCli([...args, '--dry-run'], f.project);
    const reviewed = JSON.parse(String(log.mock.calls.at(-1)![0]));
    const approved = await nativeAdminApproval(f.project, reviewed.action);
    await authorizationCli([...args, '--grant', approved.grantId], f.project);
    expect(JSON.parse(await readFile(rootFile, 'utf8')).signed.delegations).toContainEqual(expect.objectContaining({ id: 'child' }));
  });

  it('keeps the no-policy behavior for rule writes, enable/revoke and standard delegation', async () => {
    const f = await adminConsumerFixture(roots, false); output();
    const before = await readFile(configFile(f.project), 'utf8');
    await main(['set', '--project', '--target', f.project, 'rules', '{}', '--dry-run']);
    expect(await readFile(configFile(f.project), 'utf8')).toBe(before);
    await main(['set', '--project', '--target', f.project, 'rules', '{}']);
    await authorizationCli(['revoke'], f.project);
    const file = await writePolicyInput(f.project, { version: '1', enabled: true, reviewedAt: new Date().toISOString(),
      maxAgeSeconds: 1000, expiresAt: new Date(Date.now() + 600_000).toISOString(), profiles: {}, deny: [], requireReview: [] });
    await authorizationCli(['enable', '--policy-file', file], f.project);
    await authorizationCli(['revoke'], f.project);
    expect((await readAiwgConfig(f.project))!.authorization!.hitl!.enabled).toBe(false);
    const { installAuthorizationRoot } = await import('../../fixtures/effects/authorization-trust.js');
    await installAuthorizationRoot(f.project, f.root, f.ledger.now());
    const next = structuredClone(f.root); next.signed.version++;
    const child = structuredClone(next.signed.delegations[0]); child.id = 'child';
    child.authorizationScope!.tiers = ['standard']; next.signed.delegations.push(child);
    const candidate = join(f.project, 'next.json'); await writeFile(candidate, signedRoot(next));
    await authorizationCli(['delegate', '--next-root-file', candidate, '--delegation-ref', 'child'], f.project);
    expect(JSON.parse(await readFile(join(f.project, '.aiwg/security/artifact-trust-state.json'), 'utf8')).rootVersion).toBe(2);
  });

  it('keeps enforcing a disabled administrative policy and retains threshold refusals', async () => {
    const f = await adminConsumerFixture(roots); const log = output();
    f.config.authorization!.hitl!.tiers!.administrative!.threshold = 2;
    await writeAiwgConfig(f.project, f.config);
    const args = ['set', '--project', '--target', f.project, 'rules', '{}'];
    await main([...args, '--dry-run']);
    const review = JSON.parse(String(log.mock.calls.at(-1)![0]));
    const approval = await nativeAdminApproval(f.project, review.action);
    await expect(main([...args, '--grant', approval.grantId])).rejects.toThrow('threshold-not-met:1/2');
    f.config.authorization!.hitl!.enabled = false; await writeAiwgConfig(f.project, f.config);
    await expect(main(args)).rejects.toThrow('policy-revoked');
  });

  it.each([['--grant'], ['--authorize'], ['--grant', '--json'], ['--grant', 'a', '--grant', 'b'], ['--grant', 'a', '--authorize', 'b']])
    ('rejects incomplete or ambiguous authorization flags without prompting: %j', async (...flags) => {
      const f = await adminConsumerFixture(roots);
      await expect(main(['set', '--project', '--target', f.project, 'rules', '{}', ...flags])).rejects.toThrow(/requires one value|one authorization selector/);
    });
  it('rejects ambiguous policy authority selectors before any revocation', async () => {
    const f = await adminConsumerFixture(roots);
    await expect(authorizationCli(['revoke', '--grant', 'one', '--authorize', hitlDigest('candidate')], f.project))
      .rejects.toThrow('Supply one authorization selector');
    expect((await readAiwgConfig(f.project))!.authorization!.hitl!.enabled).toBe(true);
  });
  it.each([['--grant', 'authority'], ['--authorize', 'digest'], ['--dry-run']])
    ('rejects policy-only flags on a grant-ID revocation: %j', async (...flags) => {
      const f = await adminConsumerFixture(roots);
      await expect(authorizationCli(['revoke', 'target-grant', ...flags], f.project)).rejects.toThrow('Administrative policy flags apply to HITL/profile revoke');
    });
});
