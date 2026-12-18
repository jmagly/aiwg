// Deterministic complete authorization proof; all keys are public synthetic fixtures.
import { canonicalJson } from '../../../src/security/artifact-trust.js';
import { authorizationGrantIdentity, type AuthorizationGrantV2 } from '../../../src/effects/authorization-grant.js';
import { effectId, payloadDigest } from '../../../src/effects/identity.js';
import { createGenesisKeyring, keyringDigest } from '../../../src/effects/keyring.js';
import { LedgerSigningKey, signVerifiedPae } from '../../../src/effects/keys.js';
import { signSegmentLine, statementFor } from '../../../src/effects/records.js';
import { CHECKPOINT_PAYLOAD_TYPE, RECORD_SCHEMA_VERSION } from '../../../src/effects/types.js';
import type { AuthorizationBundle } from '../../../src/effects/authorization-bundle-types.js';
import { testKey, scope } from '../../unit/effects/helpers.js';
import { authorizationRoot, signedRoot } from './authorization-trust.js';
import { grantFixture } from './build-grant-fixtures.js';

export async function bundleFixture(tier: AuthorizationGrantV2['tier'] = 'standard', at = '2026-09-24T10:00:00.000Z'): Promise<AuthorizationBundle> {
  const key = new LedgerSigningKey(testKey('a'));
  const trustRoot = authorizationRoot([tier]); signedRoot(trustRoot);
  const expiresAt = new Date(Date.parse(at) + 86400_000).toISOString();
  const grant: AuthorizationGrantV2 = { ...grantFixture(), createdAt: at, expiresAt, apiVersion: 'authorization-grant.aiwg.io/v2',
    tier, keyId: key.keyid, delegationRef: 'operator-standard',
    ...(tier !== 'standard' ? { actionDigest: payloadDigest('synthetic proposed input') } : {}),
    ...(tier === 'break-glass' ? { reason: 'Synthetic emergency', reviewRequiredBy: expiresAt } : {}),
    signer: { principal: 'operator@example.test', keyId: key.keyid } };
  const identity = { scope, ...authorizationGrantIdentity(grant.grantId) };
  const line = (await signSegmentLine(statementFor({ ...identity, schemaVersion: RECORD_SCHEMA_VERSION,
    effectId: effectId(identity), idDerivation: 'aiwg.effect/v1', phase: 'intent',
    payloadDigest: payloadDigest(canonicalJson(grant)), writer: 'writer-a', seq: 0, prev: null,
    recordedAt: grant.createdAt, links: {}, authorizationGrant: grant }), key));
  const keyring = createGenesisKeyring(scope, key, '2026-01-01T00:00:00Z');
  const writers = [{ writer: 'writer-a', segment: 'segments/writer-a.jsonl', count: 1, headHash: line.recordHash }];
  const body = { schemaVersion: 'aiwg.effect.checkpoint.v1' as const, scope, sequence: 0,
    createdAt: new Date(Date.parse(at) + 1000).toISOString().replace('.000Z', 'Z'), writers, root: payloadDigest(canonicalJson(writers)),
    keyringDigest: keyringDigest(keyring), previousCheckpoint: null };
  return { schemaVersion: 'aiwg.authorization-bundle.v1', trustRoot, rootVersion: 1, keyring,
    checkpoint: { ...body, signatures: [{ keyid: key.keyid,
      sig: await signVerifiedPae(key, CHECKPOINT_PAYLOAD_TYPE, Buffer.from(canonicalJson(body)), key) }] },
    inclusion: { segments: [{ writer: 'writer-a', lines: [line] }] }, grantRecordHash: line.recordHash };
}

export async function buildBundleFixtures(): Promise<Map<string, unknown>> {
  const valid = await bundleFixture();
  const invalid = structuredClone(valid); delete (invalid as Partial<AuthorizationBundle>).checkpoint;
  return new Map([['valid/bundle.complete.json', valid], ['invalid/bundle.missing-checkpoint.json', invalid]]);
}
