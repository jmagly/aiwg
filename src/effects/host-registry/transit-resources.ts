// Bind transit measurements only to the provider's signing dependency closure.
import { objectDigest } from './operation.js';
import type { HostRegistry, HostFormatFloor, HostSubsystem } from './schema-types.js';
import type { TransitProvider } from '../transit-signer.js';

export function transitInputs(registry: HostRegistry, provider: TransitProvider) {
  const refs = provider.auth.method === 'token-file' ? [provider.auth.inputRef] : [provider.auth.roleIdRef, provider.auth.secretIdRef];
  return registry.credentialInputs.filter(input => refs.includes(input.id)).sort((a, b) => a.id.localeCompare(b.id));
}
export function transitBindings(registry: HostRegistry, provider: TransitProvider) {
  return registry.projects.flatMap(project => Object.entries(project.routine)
    .filter(([, binding]) => binding?.providerRef === provider.id)
    .map(([subsystem]) => ({ projectId: project.id, subsystem: subsystem as HostSubsystem }))).sort((a, b) =>
    a.projectId.localeCompare(b.projectId) || a.subsystem.localeCompare(b.subsystem));
}
function signingFloor(floor: HostFormatFloor, strict: boolean) {
  // The standard strict-approval lift changes approval envelopes, not the exact-byte
  // transit signing contract. Other floor changes still invalidate measurements.
  return strict && floor.minimumGrantVersion === 3 && floor.minimumBundleVersion === 2 && floor.v3RecordVersion === 2
    ? { ...floor, minimumGrantVersion: 1, minimumBundleVersion: 1, v3RecordVersion: 1 } : floor;
}
export function transitResourcesDigest(registry: HostRegistry, provider: TransitProvider): string {
  const { qualification: _qualification, ...configuration } = provider;
  const inputs = transitInputs(registry, provider);
  const inputIds = provider.auth.method === 'token-file' ? [provider.auth.inputRef] : [provider.auth.roleIdRef, provider.auth.secretIdRef];
  const toolIds = inputs.flatMap(input => input.kind === 'native' ? [input.toolRef] : []);
  const projects = registry.projects.flatMap(project => {
    const routine = Object.fromEntries(Object.entries(project.routine).filter(([, binding]) => binding?.providerRef === provider.id));
    if (!Object.keys(routine).length) return [];
    return [{ id: project.id, tenant: project.tenant, project: project.project,
      workspace: project.workspace, artifactRoot: project.artifactRoot, gitDir: project.gitDir, routine,
      formatFloors: project.formatFloors.filter(floor => Object.hasOwn(routine, floor.subsystem))
        .map(floor => signingFloor(floor, project.approvalPolicy === 'strict-independent')).sort((a, b) => a.subsystem.localeCompare(b.subsystem)) }];
  }).sort((a, b) => a.id.localeCompare(b.id));
  const jevRefusals = registry.jevRefusals.filter(guard => guard.kind === 'approle'
    ? provider.auth.method === 'approle' && guard.origin === provider.origin && guard.authMount === provider.auth.mount && guard.role === provider.auth.role
    : provider.escrowLocations.some(location => location.origin === guard.origin && location.mount === guard.mount && location.path === guard.path));
  const tombstones = registry.tombstones.filter(t => t.kind === 'provider' && t.id === provider.id
    || t.kind === 'credential-input' && inputIds.includes(t.id) || t.kind === 'tool' && toolIds.includes(t.id));
  return objectDigest({ provider: configuration, credentialInputs: inputs,
    tools: registry.tools.filter(tool => toolIds.includes(tool.id)).sort((a, b) => a.id.localeCompare(b.id)), projects, jevRefusals, tombstones });
}
