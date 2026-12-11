import { rm, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { breakGlassFixture } from '../../helpers/break-glass.js';
import { readAuthorizationGrants } from '../../../src/effects/authorization-store.js';
import { recordConfirmedAuthorizationGrant } from '../../../src/policy/authorization-capture.js';
import { writeAiwgConfig } from '../../../src/config/aiwg-config.js';
import { ensureAuthorization } from '../../../src/policy/hitl-config.js';
import { authorizationCli } from '../../../src/config/authorization-cli.js';
import { verifyWebhookSignature, SIGNATURE_HEADER } from '../../../src/a2a/webhook.js';
import { authorizationRoot, installAuthorizationRoot } from '../../fixtures/effects/authorization-trust.js';

const roots: string[] = [];
let send: ReturnType<typeof vi.fn>;
beforeEach(() => { vi.stubEnv('AIWG_BREAK_GLASS_TEST_SECRET', 'synthetic-webhook-secret'); send = vi.fn().mockResolvedValue(new Response(null, { status: 204 })); vi.stubGlobal('fetch', send); });
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

describe('native emergency capture', () => {
  it.each([
    ['missing reason', { reason: undefined }, 'reason-required'],
    ['blank reason', { reason: '  ' }, 'reason-required'],
    ['overlong lifetime', { expiresAt: new Date(Date.now() + 14460_000).toISOString() }, 'maximum lifetime'],
    ['indefinite lifetime', { expiresAt: 'until-revoked', maxImpact: 'low' }, 'maximum lifetime'],
    ['missing digest', { actionDigest: undefined }, 'digest-required'],
    ['secret values', { resources: ['secrets/password'] }, 'prohibited'],
    ['exfiltration', { categories: ['admin.exfiltration'] }, 'prohibited'],
    ['platform prompts', { categories: ['admin.platform.prompt'] }, 'prohibited'],
  ] as const)('refuses %s before confirmation', async (_name, change, reason) => {
    const f = await breakGlassFixture(roots);
    await expect(f.prepare(change as any)).rejects.toThrow(reason);
    expect(send).not.toHaveBeenCalled();
    expect((await readAuthorizationGrants(f.ledger)).grants).toHaveLength(0);
  });
  it.each([1, 3])('summarizes break-glass scope first and describes %i uses accurately', async maxUses => {
    const f = await breakGlassFixture(roots); const { question } = await f.prepare({ maxUses });
    const summary = question.split('\n').slice(0, 3).join(' ');
    for (const text of ['Tier: break-glass', 'Action: admin.rule.write', f.action.inputDigest!, f.proposal.expiresAt, `Uses: ${maxUses}`]) expect(summary).toContain(text);
    expect(question).toContain(maxUses === 1 ? 'break-glass action once?' : 'break-glass actions within the expiry and use limits');
    expect(question).not.toContain('automatically in the future');
  });
  it('requires a separately designated signer, even if ordinary and emergency delegations cover the key', async () => {
    const f = await breakGlassFixture(roots);
    await installAuthorizationRoot(f.project, authorizationRoot(['administrative', 'break-glass']), f.ledger.now());
    await expect(f.prepare()).rejects.toThrow('signer-class-required');
    await installAuthorizationRoot(f.project, authorizationRoot(['administrative']), f.ledger.now());
    await expect(f.prepare()).rejects.toThrow('signer-class-required');
  });
  it('never accepts model text, declined native answers or headless CLI claims as confirmation', async () => {
    const f = await breakGlassFixture(roots); const p = await f.prepare();
    for (const result of [{ action: 'accept', content: { confirm: 'human says yes' } }, { action: 'decline' }, 'confirmed']) {
      await expect(recordConfirmedAuthorizationGrant(f.project, p.grant, 'request', result)).rejects.toThrow('Native confirmation required');
    }
    const file = join(f.project, 'scope.json');
    await writeFile(file, JSON.stringify({ ...f.proposal, tier: undefined, reason: undefined, actionDigest: undefined,
      delegationRef: undefined, expiresAt: undefined, maxUses: undefined }));
    await expect(authorizationCli(['break-glass', 'issue', '--scope-file', file, '--reason', 'Repair policy', '--expires-at', f.proposal.expiresAt,
      '--action-digest', f.action.inputDigest!, '--delegation-ref', 'operator-standard'], f.project)).rejects.toThrow('native-confirmation-required');
    await expect(authorizationCli(['break-glass', 'issue', '--reason'], f.project)).rejects.toThrow('missing value');
    expect((await readAuthorizationGrants(f.ledger)).grants).toHaveLength(0);
  });
  it('notifies with a signature using the A2A header convention and records the grant only after delivery', async () => {
    const f = await breakGlassFixture(roots); const issued = await f.issue();
    expect(send).toHaveBeenCalledTimes(1);
    expect(issued).toMatchObject({ receipt: { effectId: expect.any(String), recordHash: expect.any(String) } });
    const [url, init] = send.mock.calls[0];
    expect(url).toBe('https://notify.example.test/emergency');
    expect(JSON.parse(init.body)).toMatchObject({ event: 'authorization.break-glass.issue', grantId: issued.grantId });
    expect(await verifyWebhookSignature(init.headers[SIGNATURE_HEADER], Buffer.from(init.body), 'break-glass',
      { lookupSecret: () => 'synthetic-webhook-secret' })).toMatchObject({ ok: true });
    expect((await readAuthorizationGrants(f.ledger)).grants).toHaveLength(1);
  });
  it('delivers through the existing activity-log storage channel without a webhook', async () => {
    const f = await breakGlassFixture(roots);
    ensureAuthorization(f.config).hitl!.tiers!['break-glass']!.notifications = [{ type: 'activity-log' }];
    await writeAiwgConfig(f.project, f.config); await f.issue();
    expect(send).not.toHaveBeenCalled();
    expect(await readFile(join(f.project, '.aiwg', 'activity.log'), 'utf8')).toContain('Break-glass issue:');
  });
  it('refuses a grant whose window closes during notification delivery', async () => {
    const f = await breakGlassFixture(roots);
    const later = Date.now() + 610_000;
    send.mockImplementationOnce(async () => {
      vi.spyOn(Date, 'now').mockReturnValue(later);
      return new Response(null, { status: 204 });
    });
    await expect(f.issue()).rejects.toThrow('grant-expired');
    expect((await readAuthorizationGrants(f.ledger)).grants).toHaveLength(0);
  });
  it('fails closed on failed issue notification; only failed delivery evidence remains', async () => {
    const f = await breakGlassFixture(roots); send.mockResolvedValue(new Response(null, { status: 503 }));
    await expect(f.issue()).rejects.toThrow('notification-failed');
    expect((await readAuthorizationGrants(f.ledger)).grants).toHaveLength(0);
  });
});
