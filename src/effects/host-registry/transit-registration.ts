// Import bound transit evidence or one exact prospective routine enrollment.
import { transitBindings } from './transit-resources.js';
import { SUBSYSTEMS } from './arguments.js';
import { validateTransitQualification, transitResourcesDigest } from './transit-qualification.js';
import type { TransitProvider } from '../transit-signer.js';
import type { HostRegistry } from './schema-types.js';

export function validateTransitRegistration(provider: TransitProvider, registry: HostRegistry, value: unknown, caDigest: string, projectId: string) {
  const resources = value && typeof value === 'object' && 'resourcesDigest' in value ? value.resourcesDigest : null;
  if (transitBindings(registry, provider).length) return validateTransitQualification(provider, registry, value, caDigest);
  if (resources === transitResourcesDigest(registry, provider)) throw new Error('TRANSIT_PROSPECTIVE_BINDING_REQUIRED');
  for (const subsystem of SUBSYSTEMS) {
    const candidate = structuredClone(registry), project = candidate.projects.find(p => p.id === projectId)!;
    // Registration may anticipate enrollment of a dormant source; replacement remains a rebind/rotation.
    if (project.routine[subsystem] || !project.dormantSubsystems.includes(subsystem)) continue;
    project.routine[subsystem] = { providerRef: provider.id };
    project.dormantSubsystems = project.dormantSubsystems.filter(s => s !== subsystem);
    if (!project.formatFloors.some(f => f.subsystem === subsystem)) project.formatFloors.push({ subsystem, minimumGrantVersion: 1, minimumBundleVersion: 1, v3RecordVersion: 1 });
    if (resources === transitResourcesDigest(candidate, provider)) return validateTransitQualification(provider, candidate, value, caDigest);
  }
  // Preserve the existing specific refusal and all runtime checks, including the resource digest.
  return validateTransitQualification(provider, registry, value, caDigest);
}
