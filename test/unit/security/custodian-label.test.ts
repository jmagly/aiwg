// Canonical roots make the frozen threshold counter safe without changing its study fingerprint.
import { sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { normalizeCustodianLabel } from '../../../src/security/custodian-label.js';
import { bootstrapTrustRoot, parseTrustRoot, sha256, trustRootSigningBytes, validateTrustRoot } from '../../../src/security/artifact-trust.js';
import { authorizationRoot } from '../../fixtures/effects/authorization-trust.js';
import { testKey } from '../effects/helpers.js';

function rootWithGroups(a: string, b: string) {
  const root = authorizationRoot();
  root.signed.identities[0].independenceGroup = a;
  root.signed.identities[1].independenceGroup = b;
  root.signed.root.keyIds = root.signed.identities.map(identity => identity.id);
  root.signed.root.threshold = 2;
  const payload = trustRootSigningBytes(root);
  root.signatures = ['trust-root', 'a'].map((key, index) => ({ identityId: root.signed.identities[index].id,
    sig: sign(null, payload, testKey(key)).toString('base64') }));
  return root;
}

describe('shared custodian normalization', () => {
  it.each([['Joe', 'joe '], ['Joe', 'JOE'], ['Straße', 'STRASSE'], ['Éva', 'E\u0301VA'], ['ΟΣ', 'οσ']])('folds %s and %s together', (a, b) => {
    expect(normalizeCustodianLabel(a)).toBe(normalizeCustodianLabel(b));
  });
  it('collapses Unicode whitespace and normalizes NFC', () => {
    expect(normalizeCustodianLabel('\u0085  E\u0301va\t\u00a0 Smith \u0085')).toBe('éva smith');
  });
  it.each(['joe ', 'JOE'])('refuses Joe/%s before the frozen counter can double count', label => {
    const root = rootWithGroups('Joe', label);
    const bytes = Buffer.from(JSON.stringify(root));
    for (const verify of [() => validateTrustRoot(root), () => parseTrustRoot(bytes), () => bootstrapTrustRoot(bytes, sha256(bytes), '2026-06-01T00:00:00Z')]) {
      expect(verify).toThrow('"Joe"');
      expect(verify).toThrow(JSON.stringify(label));
      expect(verify).toThrow('aiwg effect keys adopt --trust archive-invalid');
    }
  });
  it.each([' Joe', 'Joe\tSmith', 'Joe  Smith', 'E\u0301va', '   '])('refuses noncanonical label %j', label => {
    expect(() => validateTrustRoot(rootWithGroups(label, 'Ann'))).toThrow('Create a new trust root');
  });
  it('verifies a valid Joe/Ann 2-of-2 using the unchanged frozen path', () => {
    const root = rootWithGroups('Joe', 'Ann');
    const bytes = Buffer.from(JSON.stringify(root));
    expect(bootstrapTrustRoot(bytes, sha256(bytes), '2026-06-01T00:00:00Z').authorizedIdentities).toEqual(['operator@example.test', 'root']);
  });
  it('counts repeated identical groups once for structural capacity', () => {
    expect(() => validateTrustRoot(rootWithGroups('Joe', 'Joe'))).toThrow('threshold exceeds');
  });
});
