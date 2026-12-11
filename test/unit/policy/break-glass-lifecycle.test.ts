import { rm, readFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { breakGlassFixture } from '../../helpers/break-glass.js';
import { requireAdministrativeAction } from '../../../src/policy/admin-action.js';
import { authorizeAdminPlan } from '../../../src/policy/admin-plan.js';
import { checkHitlAuthorization } from '../../../src/policy/hitl-check.js';
import { authorizationHealth, revokeAuthorizationGrant } from '../../../src/policy/authorization-operations.js';
import { recordBreakGlassReview } from '../../../src/policy/break-glass-review.js';
import { authorizationCli } from '../../../src/config/authorization-cli.js';
import { readAllSegments } from '../../../src/effects/reader.js';
import { hitlDigest } from '../../../src/policy/hitl.js';
import { checkAuthorizationHealth } from '../../../tools/cli/authorization-health.mjs';
import { installAuthorizationRoot } from '../../fixtures/effects/authorization-trust.js';

const roots: string[] = [];
let send: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-10T19:00:00Z'));
  vi.stubEnv('AIWG_BREAK_GLASS_TEST_SECRET', 'synthetic-webhook-secret');
  send = vi.fn().mockResolvedValue(new Response(null, { status: 204 })); vi.stubGlobal('fetch', send);
});
afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const use = (f: Awaited<ReturnType<typeof breakGlassFixture>>, grantId: string) => requireAdministrativeAction(f.project,
  f.action.category, f.action.inputDigest!, f.action.resources, { grantId });

describe('break-glass lifecycle through existing admin consumers', () => {
  it('names break-glass in a missing-grant refusal and a generic policy-expired refusal', async () => {
    const f = await breakGlassFixture(roots);
    await expect(requireAdministrativeAction(f.project, f.action.category, f.action.inputDigest!, f.action.resources))
      .rejects.toThrow('Request a matching break-glass grant');
    const issued = await f.issue();
    vi.setSystemTime(new Date(Date.now() + 86401_000));
    await expect(use(f, issued.grantId)).rejects.toThrow('Request a matching break-glass grant');
  });
  it('authorizes policy-blocked admin actions and emits a linked receipt and notification per use', async () => {
    const f = await breakGlassFixture(roots);
    f.proposal.actionDigest = f.action.inputDigest = hitlDigest({ repair: true });
    const issued = await f.issue();
    const first = await use(f, issued.grantId);
    expect(first).toMatchObject({ tier: 'break-glass', decision: 'auto-authorized', authorizationGrant: { grantId: issued.grantId } });
    expect(JSON.parse(await readFile(first.receipt!.file, 'utf8'))).toMatchObject({ tier: 'break-glass', authorizationGrant: { grantId: issued.grantId } });
    vi.setSystemTime(Date.now() + 1);
    expect(await authorizeAdminPlan(f.project, f.action.category, { repair: true }, f.action.resources, { grantId: issued.grantId }))
      .toMatchObject({ enforced: true, receipt: { effectId: expect.any(String) } });
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls.slice(1).map(c => JSON.parse(c[1].body))).toEqual([
      expect.objectContaining({ event: 'authorization.break-glass.use', grantId: issued.grantId, receiptEffectId: first.receipt!.effectId }),
      expect.objectContaining({ event: 'authorization.break-glass.use', grantId: issued.grantId }),
    ]);
    expect((await checkHitlAuthorization(f.project, f.action, { grantId: issued.grantId, receipt: first.receipt })).reason).toContain('already-consumed');
  });
  it.each(['resources', 'repo', 'environment', 'category', 'inputDigest'] as const)('refuses an out-of-scope %s with a named reason', async field => {
    const f = await breakGlassFixture(roots); const issued = await f.issue();
    const change = { resources: ['other/file'], repo: 'other', environment: 'test', category: 'admin.policy.write', inputDigest: `sha256:${'b'.repeat(64)}` };
    const result = await checkHitlAuthorization(f.project, { ...f.action, [field]: change[field] }, { grantId: issued.grantId });
    expect(result).toMatchObject({ decision: 'escalate', reason: expect.stringMatching(field === 'inputDigest' ? /digest-mismatch/ : new RegExp(field)) });
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('escalates exactly at expiry and opens a durable review until a signed principal outcome clears it', async () => {
    const f = await breakGlassFixture(roots); const issued = await f.issue();
    expect((await authorizationHealth(f.project)).breakGlassReviews).toMatchObject([{ state: 'scheduled' }]);
    await expect(recordBreakGlassReview(f.project, issued.grantId, 'accepted', 'too early')).rejects.toThrow('not-open');
    vi.setSystemTime(new Date(issued.grant.expiresAt));
    await expect(use(f, issued.grantId)).rejects.toThrow('expired');
    expect(await authorizationHealth(f.project)).toMatchObject({ unreviewedBreakGlass: 1, breakGlassReviews: [{ state: 'open', trigger: 'expiry' }] });
    const check = vi.fn(); await checkAuthorizationHealth(f.project, check);
    expect(check).toHaveBeenCalledWith('authorization-grants', 'warn', expect.stringContaining('unreviewed break-glass'));
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    await authorizationCli(['break-glass', 'review', issued.grantId, '--outcome', 'accepted', '--note', 'Reviewed emergency repair'], f.project);
    expect(output).toHaveBeenCalledWith(expect.stringContaining('reviewed'));
    expect(await authorizationHealth(f.project)).toMatchObject({ unreviewedBreakGlass: 0, breakGlassReviews: [{ state: 'reviewed' }] });
    await checkAuthorizationHealth(f.project, check);
    expect(check).toHaveBeenLastCalledWith('authorization-grants', 'ok', expect.any(String));
    const segments = await readAllSegments(f.ledger.paths());
    expect(segments.flatMap(s => s.lines).some(l => l.decoded?.statement.predicate.kind === 'x.aiwg.break-glass-review-outcome')).toBe(true);
  });
  it('revocation opens review immediately and cannot be undone by a review', async () => {
    const f = await breakGlassFixture(roots); const issued = await f.issue();
    vi.setSystemTime(Date.now() + 1); await revokeAuthorizationGrant(f.project, issued.grantId);
    await expect(use(f, issued.grantId)).rejects.toThrow('revocation');
    expect(await authorizationHealth(f.project)).toMatchObject({ unreviewedBreakGlass: 1, breakGlassReviews: [{ state: 'open', trigger: 'revocation' }] });
    await recordBreakGlassReview(f.project, issued.grantId, 'remediated', 'Root cause corrected');
    expect((await authorizationHealth(f.project)).unreviewedBreakGlass).toBe(0);
    await expect(use(f, issued.grantId)).rejects.toThrow('revocation');
  });
  it('trust-root key revocation removes authority but preserves the mandatory review history', async () => {
    const f = await breakGlassFixture(roots); const issued = await f.issue(); vi.setSystemTime(Date.now() + 1);
    f.root.signed.revocations.push({ schemaVersion: 'aiwg.effect.key-revocation.v1', keyId: issued.grant.keyId, identityId: 'operator@example.test', reason: 'synthetic',
      scope: { assetTypes: ['authorization-grant'], namespaces: ['*'], channels: ['break-glass'] },
      effectiveAt: new Date().toISOString() } as any);
    await installAuthorizationRoot(f.project, f.root, f.ledger.now());
    await expect(use(f, issued.grantId)).rejects.toThrow();
    expect((await authorizationHealth(f.project)).unreviewedBreakGlass).toBe(1);
    await expect(recordBreakGlassReview(f.project, issued.grantId, 'rejected', 'Retired key')).rejects.toThrow('principal-required');
  });
  it('records and warns on use notification failure while retaining the receipt and consumption', async () => {
    const f = await breakGlassFixture(roots); const issued = await f.issue(); send.mockRejectedValue(new Error('offline'));
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await use(f, issued.grantId)).toMatchObject({ tier: 'break-glass', receipt: expect.any(Object) });
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('notification-failed'));
    const records = (await readAllSegments(f.ledger.paths())).flatMap(s => s.lines.map(l => l.decoded?.statement.predicate));
    expect(records).toContainEqual(expect.objectContaining({ kind: 'x.aiwg.break-glass-notification', context: expect.objectContaining({ event: 'use', delivered: false }) }));
  });
  it.each([{ category: 'admin.secret.access' }, { category: 'admin.exfiltration' }, { category: 'admin.platform.prompt' }, { resources: ['.env'] }])('never covers restricted effects: %j', async change => {
    const f = await breakGlassFixture(roots); const issued = await f.issue();
    expect(await checkHitlAuthorization(f.project, { ...f.action, ...change }, { grantId: issued.grantId }))
      .toMatchObject({ decision: 'escalate', reason: 'safety-category-requires-explicit-review' });
    expect(send).toHaveBeenCalledTimes(1);
  });
});
