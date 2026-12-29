// PIV account-resource writes invalidate a qualified transit provider only when its own signing closure changes (#5110, #5015).
import { expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { invalidatedQualifications } from '../../../tools/security/piv/qualification-plan.mjs';
import type { HostRegistry } from '../../../src/effects/host-registry/schema-types.js';
import type { TransitProvider } from '../../../src/effects/transit-signer.js';
vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src');
function fixture() {
  const registry: HostRegistry = JSON.parse(readFileSync('test/fixtures/host-registry/schema/valid-strict-transit.json', 'utf8'));
  const provider = registry.providers.find(p => p.kind === 'transit') as TransitProvider;
  registry.projects[0].routine.job = { providerRef: provider.id };
  provider.qualification = { digest: `sha256:${'b'.repeat(64)}` };
  return { registry, provider };
}
it('does not invalidate transit for a new PIV tool record outside its closure', async () => {
  const { registry } = fixture(), after = structuredClone(registry);
  after.tools.push({ ...structuredClone(registry.tools[0]), id: 'piv-ykman-synthetic' });
  expect(await invalidatedQualifications(registry, after)).toEqual([]);
});
it('does not invalidate transit for an unrelated private-file input', async () => {
  const { registry } = fixture(), after = structuredClone(registry);
  after.credentialInputs.push({ id: 'unrelated', kind: 'private-file', path: '/synthetic/unrelated' });
  expect(await invalidatedQualifications(registry, after)).toEqual([]);
});
it('invalidates transit when its own configuration changes', async () => {
  const { registry, provider } = fixture(), after = structuredClone(registry);
  (after.providers.find(p => p.id === provider.id) as TransitProvider).key = 'changed';
  expect(await invalidatedQualifications(registry, after)).toEqual([{ id: provider.id, kind: 'transit', qualification: provider.qualification!.digest }]);
});
it('invalidates transit when the provider disappears', async () => {
  const { registry, provider } = fixture(), after = structuredClone(registry);
  after.providers = after.providers.filter(p => p.id !== provider.id);
  expect(await invalidatedQualifications(registry, after)).toEqual([{ id: provider.id, kind: 'transit', qualification: provider.qualification!.digest }]);
});
