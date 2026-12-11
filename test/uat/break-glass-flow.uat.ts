/**
 * UAT: break-glass operator journey (#4934)
 *
 * One end-to-end story through the surfaces an operator uses, against a real
 * temp project, real signed effect ledger and real trust root (synthetic
 * offline keys, temp HOME). Only the outbound webhook transport is stubbed;
 * its HMAC signature is verified against the configured secret.
 *
 *   1. A policy-denied admin action is blocked.
 *   2. An agent cannot issue break-glass: the CLI defers to native
 *      confirmation, and an MCP client without a native form records nothing.
 *   3. A human issues it through the MCP native form; issuing notifies.
 *   4. Inside the window the blocked action runs, with a break-glass receipt
 *      and a use notification; an out-of-scope action is still refused.
 *   5. At expiry the grant stops working, a mandatory review opens, and
 *      status/doctor warn.
 *   6. A principal records the review through the CLI; the warning clears and
 *      the outcome is signed into the ledger.
 *
 * Run on demand (included in npm run uat): npm run uat
 */
import { createHmac } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { breakGlassFixture } from '../helpers/break-glass.js';
import { createServer } from '../../src/mcp/server.mjs';
import { readAuthorizationGrants } from '../../src/effects/authorization-store.js';
import { requireAdministrativeAction } from '../../src/policy/admin-action.js';
import { authorizeAdminPlan } from '../../src/policy/admin-plan.js';
import { checkHitlAuthorization } from '../../src/policy/hitl-check.js';
import { hitlDigest } from '../../src/policy/hitl.js';
import { authorizationCli } from '../../src/config/authorization-cli.js';
import { readAllSegments } from '../../src/effects/reader.js';
import { buildWorkspaceStatus } from '../../tools/cli/workspace-status.mjs';
import { checkAuthorizationHealth } from '../../tools/cli/authorization-health.mjs';

const SECRET = 'synthetic-uat-webhook-secret';
const roots: string[] = [];
const servers: Array<{ close(): Promise<void> }> = [];
let send: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-10T19:00:00Z'));
  vi.stubEnv('AIWG_BREAK_GLASS_TEST_SECRET', SECRET);
  send = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', send);
});

afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** Decode one sent notification and prove its X-AIWG-Signature matches the secret. */
function notification(call: unknown[]) {
  const [url, init] = call as [string, { headers: Record<string, string>; body: string }];
  const header = init.headers['x-aiwg-signature'];
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header ?? '');
  expect(match, 'signed X-AIWG-Signature header').not.toBeNull();
  expect(createHmac('sha256', SECRET).update(`${match![1]}.${init.body}`).digest('hex')).toBe(match![2]);
  return { url, body: JSON.parse(init.body) as Record<string, unknown> };
}

async function connect(project: string, nativeForm: boolean, onQuestion?: (message: string) => void) {
  const server = await createServer({ projectDir: project });
  const client = new Client({ name: 'uat-operator', version: '1' }, { capabilities: nativeForm ? { elicitation: { form: {} } } : {} });
  if (nativeForm) client.setRequestHandler(ElicitRequestSchema, async request => {
    onQuestion?.(request.params.message);
    return { action: 'accept', content: { confirm: 'confirm' } };
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  servers.push(client, server);
  return client;
}

describe('UAT: break-glass operator journey', () => {
  it('blocks, refuses agent issuance, authorizes inside the window, then forces a signed review', async () => {
    const f = await breakGlassFixture(roots);
    const plan = { repair: 'restore emergency rule' };
    f.proposal.actionDigest = f.action.inputDigest = hitlDigest(plan);

    // 1. The policy denies admin.rule.write, so the action is blocked without a grant.
    await expect(requireAdministrativeAction(f.project, f.action.category, f.action.inputDigest!, f.action.resources))
      .rejects.toThrow();

    // 2a. The terminal path validates the request but never creates the grant itself.
    const scopeArgs = ['break-glass', 'issue', '--reason', f.proposal.reason!, '--expires-at', f.proposal.expiresAt,
      '--action-digest', f.action.inputDigest!, '--delegation-ref', 'operator-standard', '--target', f.project];
    await expect(authorizationCli(scopeArgs, f.project)).rejects.toThrow();
    // 2b. An MCP client with no native confirmation form cannot record a grant.
    const agent = await connect(f.project, false);
    const refused = await agent.callTool({ name: 'aiwg_authorization_grant_request', arguments: f.proposal });
    expect(refused.isError).toBe(true);
    expect((await readAuthorizationGrants(f.ledger)).grants).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();

    // 3. A human confirms through the native form; the prompt states the reason and the review duty.
    const questions: string[] = [];
    const operator = await connect(f.project, true, message => questions.push(message));
    const issued = await operator.callTool({ name: 'aiwg_authorization_grant_request', arguments: f.proposal });
    expect(issued.isError).not.toBe(true);
    expect(questions).toHaveLength(1);
    expect(questions[0]).toContain(f.proposal.reason);
    expect(questions[0]).toContain('Review opens');
    const grants = (await readAuthorizationGrants(f.ledger)).grants;
    expect(grants).toHaveLength(1);
    const grant = grants[0].grant as unknown as { grantId: string; expiresAt: string; tier: string };
    expect(grant.tier).toBe('break-glass');
    expect(send).toHaveBeenCalledTimes(1);
    expect(notification(send.mock.calls[0])).toMatchObject({ url: 'https://notify.example.test/emergency',
      body: expect.objectContaining({ grantId: grant.grantId }) });

    // 4. Inside the window the blocked action runs, receipted and notified.
    vi.setSystemTime(Date.now() + 60_000);
    const authorized = await authorizeAdminPlan(f.project, f.action.category, plan, f.action.resources, { grantId: grant.grantId });
    expect(authorized).toMatchObject({ enforced: true, receipt: { effectId: expect.any(String) } });
    expect(send).toHaveBeenCalledTimes(2);
    expect(notification(send.mock.calls[1]).body).toMatchObject({ event: 'authorization.break-glass.use', grantId: grant.grantId });
    const receiptFile = (authorized as { receipt?: { file?: string } }).receipt?.file;
    if (receiptFile) expect(JSON.parse(await readFile(receiptFile, 'utf8'))).toMatchObject({ tier: 'break-glass' });
    // Out-of-scope work is still refused, and does not notify.
    const outOfScope = await checkHitlAuthorization(f.project, { ...f.action, resources: ['src/unrelated.ts'] }, { grantId: grant.grantId });
    expect(outOfScope.decision).toBe('escalate');
    expect(send).toHaveBeenCalledTimes(2);
    // While the window is open, nothing is waiting for review yet.
    expect((await buildWorkspaceStatus(f.project)).authorization).toMatchObject({ unreviewedBreakGlass: 0 });

    // 5. At expiry the grant stops working and a mandatory review opens.
    vi.setSystemTime(new Date(grant.expiresAt));
    await expect(authorizeAdminPlan(f.project, f.action.category, plan, f.action.resources, { grantId: grant.grantId }))
      .rejects.toThrow('expired');
    const status = await buildWorkspaceStatus(f.project);
    expect(status.authorization).toMatchObject({ unreviewedBreakGlass: 1 });
    expect(status.health.issues).toContainEqual(expect.objectContaining({ severity: 'warning',
      message: expect.stringContaining('unreviewed break-glass') }));
    const doctor = vi.fn();
    await checkAuthorizationHealth(f.project, doctor);
    expect(doctor).toHaveBeenCalledWith('authorization-grants', 'warn', expect.stringContaining('unreviewed break-glass'));

    // 6. A principal records the outcome; the warning clears and the outcome is signed.
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await authorizationCli(['break-glass', 'review', grant.grantId, '--outcome', 'accepted',
      '--note', 'Emergency rule restored; policy fixed upstream', '--target', f.project], f.project);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('reviewed'));
    expect((await buildWorkspaceStatus(f.project)).authorization).toMatchObject({ unreviewedBreakGlass: 0 });
    await checkAuthorizationHealth(f.project, doctor);
    expect(doctor).toHaveBeenLastCalledWith('authorization-grants', 'ok', expect.any(String));
    const predicates = (await readAllSegments(f.ledger.paths())).flatMap(s => s.lines.map(l => l.decoded?.statement.predicate.kind));
    expect(predicates).toContain('x.aiwg.break-glass-review-outcome');
    // A review never restores authority.
    await expect(authorizeAdminPlan(f.project, f.action.category, plan, f.action.resources, { grantId: grant.grantId }))
      .rejects.toThrow();
  });
});
