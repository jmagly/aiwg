// Preserve stale qualification preimages and expose all bound consumers in the authorized plan.
import { join } from 'node:path';
import { accountPaths, checkedFile, digest } from './files.mjs';
import { assertTransitMeasurementAllowed } from './transit-qualification.js';
import { transitBindings } from './transit-resources.js';
import type { HostPlan, HostRegistry } from './schema-types.js';
import type { TransitProvider } from '../transit-signer.js';

export function transitRegistrationReview(provider: TransitProvider, registry: HostRegistry): NonNullable<HostPlan['transitQualification']> {
  return { action: provider.qualification ? 'requalification' : 'qualification', providerId: provider.id,
    previousDigest: provider.qualification?.digest ?? null, bindings: transitBindings(registry, provider) };
}
export function transitRegistrationPreimage(provider: TransitProvider, registry: HostRegistry, caDigest: string) {
  assertTransitMeasurementAllowed(provider, registry, caDigest);
  if (!provider.qualification) return [];
  const paths = accountPaths(), path = join(paths.security, 'qualification', provider.qualification.digest.slice(7) + '.json');
  return [{ path, digest: digest(checkedFile(path, paths.account.uid, 64 * 1024)) }];
}
