// Provider-local qualification invalidation and independence from ordinary file-key work.
import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { transitResourcesDigest } from '../../../../src/effects/host-registry/transit-resources.js';
import type { HostRegistry } from '../../../../src/effects/host-registry/schema-types.js';
import type { TransitProvider } from '../../../../src/effects/transit-signer.js';
function fixture() {
  const registry: HostRegistry = JSON.parse(readFileSync('test/fixtures/host-registry/schema/valid-strict-transit.json', 'utf8'));
  const provider = registry.providers.find(p => p.kind === 'transit') as TransitProvider;
  const project = registry.projects[0]; project.approvalPolicy = 'legacy-bound';
  project.routine.job = { providerRef: provider.id }; project.formatFloors.push({ subsystem: 'job', minimumGrantVersion: 1, minimumBundleVersion: 1, v3RecordVersion: 1 });
  provider.auth = { method: 'approle', mount: 'approle', role: 'signing', roleIdRef: 'session', secretIdRef: 'secret',
    maxTtlSeconds: 60, secretIdUseBudget: 32, policyEvidence: { digest: `sha256:${'a'.repeat(64)}` } };
  registry.credentialInputs.push({ id: 'secret', kind: 'native', service: 'aiwg.effect-signing.inputs', account: 'input/secret', toolRef: 'secret-tool' });
  provider.escrowLocations.push({ origin: provider.origin, mount: 'escrow', path: 'signing' });
  registry.jevRefusals.push({ kind: 'approle', origin: provider.origin, authMount: 'approle', role: 'signing' },
    { kind: 'kv-path', origin: provider.origin, mount: 'escrow', path: 'signing' });
  const original = transitResourcesDigest(registry, provider);
  return { registry, provider, project, original, current: () => transitResourcesDigest(registry, provider) };
}
it.each(['provider', 'approval-key', 'tool', 'credential', 'project', 'sibling-binding', 'sibling-floor', 'refusal', 'tombstone', 'qualification', 'strict'])(
  'ignores unrelated %s changes', change => {
    const f = fixture(), { registry, provider, project } = f;
    if (change === 'provider') registry.providers.push({ ...provider, id: 'other' });
    if (change === 'approval-key') registry.providers.push({ ...registry.providers[0], id: 'separate-file-approval' });
    if (change === 'tool') registry.tools.find(t => t.id === 'systemd-creds')!.version = 'changed';
    if (change === 'credential') registry.credentialInputs.push({ id: 'unused', kind: 'private-file', path: '/synthetic/unused' });
    if (change === 'project') registry.projects.push({ ...structuredClone(project), id: 'other', routine: { custom: { providerRef: 'routine' } } });
    if (change === 'sibling-binding') project.routine.review = { providerRef: 'routine' };
    if (change === 'sibling-floor') project.formatFloors.find(f => f.subsystem === 'custom')!.minimumBundleVersion = 1;
    if (change === 'refusal') registry.jevRefusals.push({ kind: 'approle', origin: provider.origin, authMount: 'approle', role: 'other' });
    if (change === 'tombstone') registry.tombstones.push({ kind: 'credential-input', id: 'other', retiredAt: new Date().toISOString(), recordDigest: f.original, retirement: null });
    if (change === 'qualification') provider.qualification = { digest: f.original };
    if (change === 'strict') {
      project.approvalPolicy = 'strict-independent';
      project.formatFloors = project.formatFloors.map(f => ({ ...f, minimumGrantVersion: 3, minimumBundleVersion: 2, v3RecordVersion: 2 }));
    }
    expect(f.current()).toBe(f.original);
  });
it.each(['provider', 'input', 'tool', 'dependency', 'binding', 'floor', 'workspace', 'artifact-root', 'git', 'tenant', 'project', 'refusal', 'escrow', 'input-tombstone', 'provider-tombstone', 'bound-project'])(
  'invalidates changed signing dependency: %s', change => {
    const f = fixture(), { registry, provider, project } = f;
    if (change === 'provider') provider.keyVersion++;
    if (change === 'input') registry.credentialInputs.find(i => i.id === 'secret')!.id = 'missing';
    if (change === 'tool') registry.tools.find(t => t.id === 'secret-tool')!.version = 'changed';
    if (change === 'dependency') registry.tools.find(t => t.id === 'secret-tool')!.dependencies.push({ path: '/synthetic/lib', digest: f.original });
    if (change === 'binding') delete project.routine.job;
    if (change === 'floor') project.formatFloors.find(f => f.subsystem === 'job')!.minimumGrantVersion = 2;
    if (change === 'workspace') project.workspace.inode = '99';
    if (change === 'artifact-root') project.artifactRoot.inode = '99';
    if (change === 'git') project.gitDir = { ...project.workspace, path: '/synthetic/git' };
    if (change === 'tenant') project.tenant = 'other';
    if (change === 'project') project.project = 'other';
    if (change === 'refusal') registry.jevRefusals = registry.jevRefusals.filter(g => g.kind !== 'approle');
    if (change === 'escrow') registry.jevRefusals = registry.jevRefusals.filter(g => g.kind !== 'kv-path' || g.mount !== 'escrow');
    if (change === 'input-tombstone' || change === 'provider-tombstone') registry.tombstones.push({ kind: change === 'input-tombstone' ? 'credential-input' : 'provider',
      id: change === 'input-tombstone' ? 'secret' : provider.id, retiredAt: new Date().toISOString(), recordDigest: f.original, retirement: null });
    if (change === 'bound-project') registry.projects.push({ ...structuredClone(project), id: 'other' });
    expect(f.current()).not.toBe(f.original);
  });
