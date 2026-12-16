// The quorum-only exception compares every signed member, including administrative-only changes.
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isPureRevocationAppend } from '../../../src/security/trust-root-diff.js';
import { updateAuthorizationTrust } from '../../../src/policy/authorization-trust-operations.js';
import { authorizeAdminPlan } from '../../../src/policy/admin-plan.js';
import { authorizationRoot, signedRoot, installAuthorizationRoot } from '../../fixtures/effects/authorization-trust.js';
import { LedgerSigningKey } from '../../../src/effects/keys.js';
import { harness, testKey } from '../effects/helpers.js';
vi.mock('../../../src/policy/admin-plan.js', async importOriginal => ({ ...await importOriginal<object>(), authorizeAdminPlan: vi.fn() }));
afterEach(() => vi.resetAllMocks());
function pair() {
  const current = authorizationRoot(['standard', 'administrative']);
  current.signed.revocations.push({ identityId: 'operator@example.test', effectiveAt: '2026-06-01T00:00:00Z',
    reason: 'old', scope: structuredClone(current.signed.root.scope) });
  const next = structuredClone(current); next.signed.version++;
  next.signed.revocations.push({ ...structuredClone(current.signed.revocations[0]), effectiveAt: '2026-07-01T00:00:00Z', reason: 'new', schemaVersion: 'aiwg.effect.key-revocation.v1', keyId: new LedgerSigningKey(testKey('a')).keyid });
  return { current, next };
}
describe('pure appended revocation full diff', () => {
  it('allows only appended validated revocations with N+1 and nondecreasing issuance', () => {
    const { current, next } = pair(); next.signed.issuedAt = '2026-02-01T00:00:00Z';
    expect(isPureRevocationAppend(current, next)).toBe(true);
  });
  it.each(['no-append', 'removal', 'edit-reason', 'edit-window', 'edit-scope', 'reorder', 'expiry', 'policy', 'root', 'root-membership', 'root-threshold', 'identity', 'sigstore', 'admin-delegation', 'version', 'issuedAt'])("rejects %s from the exception", change => {
    const { current, next } = pair();
    if (change === 'no-append') next.signed.revocations.pop();
    if (change === 'removal') next.signed.revocations.shift();
    if (change === 'edit-reason') next.signed.revocations[0].reason = 'edited';
    if (change === 'edit-window') next.signed.revocations[0].compromisedFrom = '2026-05-01T00:00:00Z';
    if (change === 'edit-scope') next.signed.revocations[0].scope.namespaces = ['example/repo'];
    if (change === 'reorder') next.signed.revocations.reverse();
    if (change === 'expiry') next.signed.expiresAt = '2027-06-01T00:00:00Z';
    if (change === 'policy') next.signed.policy.maxFreezeSeconds++;
    if (change === 'root') next.signed.root.authorizationScope!.categories = ['role.change'];
    if (change === 'root-membership') next.signed.root.keyIds.push('operator@example.test');
    if (change === 'root-threshold') { next.signed.root.keyIds.push('operator@example.test'); next.signed.root.threshold = 2; }
    if (change === 'identity') next.signed.identities[0].independenceGroup = 'other';
    if (change === 'sigstore') next.signed.sigstoreProfiles.push({ id: 'public', trustedRoot: {}, tlogThreshold: 0, ctlogThreshold: 0, timestampThreshold: 0 });
    if (change === 'admin-delegation') next.signed.delegations[0].authorizationScope!.tiers = ['administrative'];
    if (change === 'version') next.signed.version++;
    if (change === 'issuedAt') next.signed.issuedAt = '2025-01-01T00:00:00Z';
    // A narrowed root ceiling must still contain its child for structural validity.
    if (change === 'root') next.signed.delegations[0].authorizationScope!.categories = ['role.change'];
    expect(isPureRevocationAppend(current, next)).toBe(false);
  });
  it('validates in-memory roots before classifying', () => {
    const { current, next } = pair(); next.signed.identities[0].independenceGroup = ' ROOT ';
    expect(() => isPureRevocationAppend(current, next)).toThrow('Invalid custodian labels');
  });
  it.each([false, true])('gates mixed/admin-only changes and warns for pure revocation (pure=%s)', async pure => {
    const h = harness();
    try {
      const { current, next } = pair();
      if (!pure) next.signed.delegations[0].authorizationScope!.tiers = ['administrative'];
      const installed = await installAuthorizationRoot(h.dir, current, new Date().toISOString());
      const candidate = join(h.dir, 'candidate.json'); await writeFile(candidate, signedRoot(next));
      const before = await readFile(installed.rootFile);
      vi.mocked(authorizeAdminPlan).mockRejectedValue(new Error('admin authority required'));
      if (pure) {
        const result = await updateAuthorizationTrust(h.dir, 'revoke-key', candidate, next.signed.revocations[1].keyId!, { dryRun: true });
        expect(result).toMatchObject({ warnings: [expect.stringContaining('last usable administrative path')] });
        expect(authorizeAdminPlan).not.toHaveBeenCalled();
      } else {
        await expect(updateAuthorizationTrust(h.dir, 'delegate', candidate, 'operator-standard')).rejects.toThrow('admin authority required');
        expect(authorizeAdminPlan).toHaveBeenCalledWith(h.dir, 'admin.delegation.write', expect.anything(), expect.anything(), {});
      }
      expect(await readFile(installed.rootFile)).toEqual(before);
    } finally { h.cleanup(); }
  });
});
