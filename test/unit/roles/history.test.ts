// Grant retention must never resurrect a revoked role assignment.
import { expect, it } from 'vitest';
import { signedRoleFixture } from '../../fixtures/role-bundle.js';
import { recordAuthorizationGrant } from '../../../src/effects/authorization-store.js';
import { recordOutcome } from '../../../src/effects/ledger.js';
import { purgeEffect } from '../../../src/effects/lifecycle.js';
import { verifyRoleBundle } from '../../../src/roles/bundle.js';
import { DECISION_LIFECYCLE_SURFACES, DECISION_LIFECYCLE_VERSION, type DecisionLifecyclePolicy } from '../../../src/decision/lifecycle.js';
import { present } from '../effects/helpers.js';

it('never restores a role when a revocation record is purged', async () => {
  const f = await signedRoleFixture();
  try {
    const revoke = { ...f.grant, grantId: 'role-revocation', revokes: f.grant.grantId,
      revocation: { state: 'revoked' as const, revokedAt: f.ledger.now(), decisionEventId: f.role.digest } };
    const receipt = await recordAuthorizationGrant(f.ledger, revoke);
    await recordOutcome(f.ledger, receipt.effectId, { phase: 'completed', payloadDigest: receipt.payloadDigest,
      verification: present('x.aiwg.authorization-grant', f.ledger.now()) });
    await expect(verifyRoleBundle(f.ledger, f.bundle, f.assignment)).rejects.toThrow('active signer-bound grant');
    f.h.clock.advance(1000);
    const lifecycle: DecisionLifecyclePolicy = { version: DECISION_LIFECYCLE_VERSION,
      surfaces: Object.fromEntries(DECISION_LIFECYCLE_SURFACES.map(surface => [surface, { classification: 'restricted',
        accessScopes: ['effect-ledger'], retentionMs: 1, export: 'denied', deletion: 'tombstone', backup: 'expire-with-primary' }])) as DecisionLifecyclePolicy['surfaces'] };
    await purgeEffect(f.ledger, receipt.effectId, { lifecycle });
    await expect(verifyRoleBundle(f.ledger, f.bundle, f.assignment)).rejects.toThrow("Role 'research': authorization history unavailable");
  } finally { f.h.cleanup(); }
});
