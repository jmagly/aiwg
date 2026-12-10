// Tier modeling must preserve legacy standard behavior and fail closed for future authority.
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { resolveHitlAuthorization } from '../../../src/policy/hitl.js';
import { readHitlReceipt, validateHitlPolicy } from '../../../src/policy/hitl-validation.js';
import { readAuthorizationGrant, type AuthorizationGrantV2 } from '../../../src/effects/authorization-grant.js';
import { readAuthorizationGrants, recordAuthorizationGrant } from '../../../src/effects/authorization-store.js';
import { decodeSegmentLine, recordHashFor } from '../../../src/effects/records.js';
import { authorizationGrantFailure } from '../../../src/effects/authorization-grant.js';
import { checkSignature, keyringFailure } from '../../../src/effects/keyring.js';
import { readDecisionReceipt } from '../../../src/effects/decision-evidence.js';
import { payloadDigest } from '../../../src/effects/identity.js';
import { canonicalJson } from '../../../src/security/artifact-trust.js';
import { consumeHitlAuthorization } from '../../../src/policy/hitl-consume.js';
import { recordIntent, reconcileEffect } from '../../../src/effects/ledger.js';
import { createVerifierRegistry } from '../../../src/effects/verifiers/registry.js';
import { fileDigestVerifier } from '../../../src/effects/verifiers/file.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { action, context } from '../../fixtures/policy/hitl.js';
import { installAuthorizationRoot, authorizationRoot } from '../../fixtures/effects/authorization-trust.js';
import { harness } from '../effects/helpers.js';
const fixture = (path: string) => readFileSync(new URL(`../../fixtures/${path}`, import.meta.url), 'utf8');
const grant = (tier: AuthorizationGrantV2['tier']): AuthorizationGrantV2 => JSON.parse(fixture(`effects/valid/grant-v2.${tier}.json`));

describe('tier compatibility and execution boundary', () => {
  it.each(['standard', 'administrative', 'break-glass'] as const)('stores and reads v2 %s through the existing signed ledger', async tier => {
    const h = harness();
    try {
      const ledger = h.ledger();
      const g = grant(tier);
      g.keyId = g.signer.keyId = (await ledger.signingKey()).keyid;
      await installAuthorizationRoot(h.dir, authorizationRoot([tier]), ledger.now());
      const stored = await recordAuthorizationGrant(ledger, g);
      const read = await readAuthorizationGrants(ledger);
      expect(read.failures).toEqual([]);
      expect(read.grants).toMatchObject([{ grant: g, effectId: stored.effectId }]);
    } finally { h.cleanup(); }
  });
  it.each(['standard', 'administrative', 'break-glass'] as const)('resolves %s without enabling future flows or applying tier ceilings', tier => {
    const g = grant(tier); const a = action(); const c = context();
    g.scope = { categories: [a.category], targets: [`repo:${a.repo}`, 'workspace:/synthetic'],
      resources: ['src/**'], environments: ['testnet'], verbs: ['edit'] };
    g.constraints.conditions = []; delete g.constraints.maxUses;
    g.expiresAt = '2026-10-28T00:00:00Z';
    c.durableAuthorization = { grants: [{ grant: g, effectId: 'effect-test', recordHash: `sha256:${'a'.repeat(64)}` }],
      failures: [], workspaces: ['/synthetic'], uses: {} };
    // Model-only ceilings cannot enable privileged execution or change standard matching.
    c.layers[0].policy!.tiers = { standard: { categories: ['repo.read'], maxLifetimeSeconds: 1, threshold: 3 },
      administrative: { categories: [a.category], maxLifetimeSeconds: 86400, threshold: 1 },
      'break-glass': { categories: [a.category], maxLifetimeSeconds: 86400, threshold: 1 } };
    expect(validateHitlPolicy(c.layers[0].policy)).toEqual([]);
    const result = resolveHitlAuthorization(a, c);
    expect(result.decision).toBe(tier === 'standard' ? 'auto-authorized' : 'escalate');
    if (tier !== 'standard') expect(result.reason).toContain('authorization-tier-unavailable');
  });
  it('verifies fixed legacy grant and receipt signatures and digests without rewriting bytes', () => {
    expect(readdirSync(new URL('../../fixtures/effects/compatibility/', import.meta.url)).sort())
      .toEqual(['authorization-v1.signed.json', 'receipt.v1.json', 'verify-empty.v1.json']);
    const legacy = JSON.parse(fixture('effects/compatibility/authorization-v1.signed.json'));
    expect(keyringFailure(legacy.keyring)).toBeNull();
    for (const line of [legacy.signedGrant, legacy.signedReceipt]) {
      const decoded = decodeSegmentLine(JSON.stringify(line));
      if ('failure' in decoded) throw new Error(decoded.failure);
      const { envelope } = decoded.line;
      const sig = envelope.signatures[0];
      expect(checkSignature(legacy.keyring, sig.keyid, sig.sig, envelope.payloadType,
        decoded.payload, decoded.statement.predicate.recordedAt)).toBe('ok');
      expect(recordHashFor(decoded.payload)).toBe(line.recordHash);
      expect(authorizationGrantFailure(decoded.statement.predicate)).toBeNull();
      if (decoded.statement.predicate.authorizationGrant) {
        const raw = decoded.statement.predicate.authorizationGrant;
        expect(raw).not.toHaveProperty('tier');
        const before = canonicalJson(raw);
        expect(readAuthorizationGrant(raw).tier).toBe('standard');
        expect(canonicalJson(raw)).toBe(before);
      } else {
        const bytes = fixture('policy/valid/hitl-receipt.legacy.json');
        expect(payloadDigest(bytes)).toBe(decoded.statement.predicate.payloadDigest);
        const raw = JSON.parse(bytes);
        expect(raw).not.toHaveProperty('tier');
        expect(readHitlReceipt(raw).tier).toBe('standard');
        expect(JSON.stringify(raw) + '\n').toBe(bytes);
      }
    }
  });
  it('consumes unchanged legacy receipt bytes through signed reconciliation', async () => {
    const h = harness();
    try {
      const c = context(); h.clock.now = Date.parse(c.now); const ledger = h.ledger();
      const bytes = fixture('policy/valid/hitl-receipt.legacy.json'); const digest = payloadDigest(bytes);
      const root = join(h.dir, '.aiwg'); const file = join(root, 'effects/authorization', `${digest.slice(7)}.json`);
      await mkdir(dirname(file), { recursive: true }); await writeFile(file, bytes);
      const intent = await recordIntent(ledger, { kind: 'file.digest', target: `file:${file}@${digest}`, payloadDigest: digest,
        context: { receiptDigest: digest, decision: 'auto-authorized' } });
      expect(await readDecisionReceipt(ledger, { target: `file:${file}@${digest}`, payloadDigest: digest,
        context: { receiptDigest: digest, decision: 'auto-authorized' } } as any)).toMatchObject({ tier: 'standard' });
      await reconcileEffect(ledger, intent.effectId, { verifiers: createVerifierRegistry([fileDigestVerifier({ root })]) });
      expect(await consumeHitlAuthorization(ledger, action(), c, { file, effectId: intent.effectId }))
        .toMatchObject({ decision: 'auto-authorized', provenance: 'project-policy' });
    } finally { h.cleanup(); }
  });
});
