// CLI inputs remain scriptable and cannot stand in for a native human confirmation.
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { breakGlassFixture } from '../../helpers/break-glass.js';
import { authorizationCli } from '../../../src/config/authorization-cli.js';
import { buildWorkspaceStatus, buildVerificationProbe } from '../../../tools/cli/workspace-status.mjs';
import { revokeAuthorizationGrant, authorizationHealth } from '../../../src/policy/authorization-operations.js';
import { installAuthorizationRoot } from '../../fixtures/effects/authorization-trust.js';

const roots: string[] = [];
beforeEach(() => {
  vi.stubEnv('AIWG_BREAK_GLASS_TEST_SECRET', 'synthetic');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

describe('break-glass CLI lifecycle', () => {
  it.each([
    ['unknown'], ['issue', '--reason'], ['issue', '--unknown', 'value'], ['issue', '--reason', 'a', '--reason', 'b'],
    ['issue', '--scope-file', 'scope'], ['issue', '--reason', '--target'], ['review'], ['review', '--outcome', 'accepted', '--note', 'review'], ['review', 'grant', '--outcome', 'accepted'],
  ])('refuses missing, duplicate or unknown inputs without prompting: %j', async (...args) => {
    const f = await breakGlassFixture(roots);
    await expect(authorizationCli(['break-glass', ...args], f.project)).rejects.toThrow();
  });
  it('prints discoverable flag help', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await authorizationCli(['break-glass'], '/var/tmp');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('--scope-file'));
    log.mockClear(); await authorizationCli(['break-glass', '--help'], '/var/tmp');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('--expires-at'));
  });
  it('validates all issue inputs but always defers creation to native MCP confirmation', async () => {
    const f = await breakGlassFixture(roots); const file = join(f.project, 'scope.json');
    const scope = { categories: f.proposal.categories, targets: f.proposal.targets, environments: f.proposal.environments,
      resources: f.proposal.resources, verbs: f.proposal.verbs, maxImpact: f.proposal.maxImpact };
    await writeFile(file, JSON.stringify(scope));
    const args = ['break-glass', 'issue', '--scope-file', file, '--reason', 'Repair blocked policy', '--expires-at', f.proposal.expiresAt,
      '--action-digest', f.action.inputDigest!, '--delegation-ref', 'operator-standard', '--target', f.project];
    await expect(authorizationCli([...args, '--max-uses', '2', '--json'], f.project)).rejects.toThrow('native-confirmation-required');
    await expect(authorizationCli(args, f.project)).rejects.toThrow('native-confirmation-required');
    await expect(authorizationCli([...args, '--max-uses', '0'], f.project)).rejects.toThrow('positive integer');
    await writeFile(file, JSON.stringify({ ...scope, grantedBy: 'agent' }));
    await expect(authorizationCli(args, f.project)).rejects.toThrow('scope fields');
    for (const invalid of [null, 'scope']) {
      await writeFile(file, JSON.stringify(invalid));
      await expect(authorizationCli(args, f.project)).rejects.toThrow('scope fields');
    }
    await writeFile(file, 'private-scope-canary: malformed JSON');
    const refused = await authorizationCli(args, f.project).catch(error => error);
    expect(refused.message).toBe('Invalid scope fields');
    expect(refused.message).not.toContain('private-scope-canary');
  });
  it('shows open reviews in normal status and probe, then clears the warning after a CLI outcome', async () => {
    const f = await breakGlassFixture(roots); const issued = await f.issue();
    await revokeAuthorizationGrant(f.project, issued.grantId);
    const status = await buildWorkspaceStatus(f.project);
    expect(status.authorization).toMatchObject({ unreviewedBreakGlass: 1 });
    expect(status.health.issues).toContainEqual(expect.objectContaining({ severity: 'warning', message: expect.stringContaining('unreviewed break-glass') }));
    expect((await buildVerificationProbe(f.project)).authorization.unreviewedBreakGlass).toBe(1);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const args = ['break-glass', 'review', issued.grantId, '--outcome', 'rejected', '--note', 'Emergency repair requires follow-up', '--json', '--target', f.project];
    await authorizationCli(args, f.project);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('receipt'));
    expect((await buildWorkspaceStatus(f.project)).authorization.unreviewedBreakGlass).toBe(0);
    expect((await authorizationHealth(f.project)).unreviewedBreakGlass).toBe(0);
    await expect(authorizationCli(args, f.project)).rejects.toThrow('not-open');
  });
  it('warns rather than reporting review health as clear when ledger verification fails', async () => {
    const f = await breakGlassFixture(roots); await f.issue();
    await writeFile(join(f.ledger.paths().segments, 'cli.jsonl'), 'corrupt-ledger\n');
    const status = await buildWorkspaceStatus(f.project);
    expect(status.health.issues).toContainEqual(expect.objectContaining({ severity: 'warning',
      message: expect.stringContaining('review state is unverified') }));
  });
  it('requires a valid outcome, note and current trust-root principal for review', async () => {
    const f = await breakGlassFixture(roots); const issued = await f.issue(); await revokeAuthorizationGrant(f.project, issued.grantId);
    const base = ['break-glass', 'review', issued.grantId, '--outcome'];
    await expect(authorizationCli([...base, 'invalid', '--note', 'review'], f.project)).rejects.toThrow('outcome-and-note-required');
    await expect(authorizationCli([...base, 'accepted', '--note', '  '], f.project)).rejects.toThrow('outcome-and-note-required');
    f.root.signed.identities = f.root.signed.identities.filter(i => i.id !== 'operator@example.test');
    f.root.signed.delegations = [];
    await installAuthorizationRoot(f.project, f.root, f.ledger.now());
    await expect(authorizationCli([...base, 'accepted', '--note', 'review'], f.project)).rejects.toThrow('principal-required');
  });
});
