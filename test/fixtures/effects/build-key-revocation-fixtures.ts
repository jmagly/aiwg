// New key-revocation records are entries in the existing signed root.revocations array.
export function buildKeyRevocationFixtures(): Map<string, unknown> {
  const record = {
    schemaVersion: 'aiwg.effect.key-revocation.v1', keyId: `sha256:${'d'.repeat(64)}`,
    identityId: 'operator@example.test', effectiveAt: '2026-09-25T10:00:00Z',
    compromisedFrom: '2026-09-24T10:00:00Z', compromisedUntil: '2026-09-24T11:00:00Z',
    scope: { assetTypes: ['authorization-grant'], namespaces: ['example/*'], channels: ['*'] },
    reason: 'Synthetic custody compromise',
  };
  const files = new Map<string, unknown>([['valid/key-revocation.compromise.json', record]]);
  const invalid = (name: string, mutate: (value: any) => void) => {
    const copy = structuredClone(record); mutate(copy); files.set(`invalid/key-revocation.${name}.json`, copy);
  };
  invalid('missing-key-id', copy => { delete copy.keyId; });
  invalid('bad-key-id', copy => { copy.keyId = 'unknown'; });
  invalid('missing-effective', copy => { delete copy.effectiveAt; });
  invalid('bad-time', copy => { copy.compromisedFrom = 'yesterday'; });
  invalid('missing-start', copy => { delete copy.compromisedFrom; });
  invalid('blank-reason', copy => { copy.reason = ' '; });
  return files;
}
