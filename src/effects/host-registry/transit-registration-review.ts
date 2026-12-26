// Preserve stale qualification preimages and expose all bound consumers in the authorized plan.
import { join } from 'node:path';
import { accountPaths, checkedAncestors, checkedFile, digest } from './files.mjs';
import { runtime } from './runtime.mjs';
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
  const directory = join(paths.security, 'qualification');
  const recheck = checkedAncestors(paths.security, paths.account.uid, paths.security);
  let before: string | null = null;
  try {
    // Only ENOENT proves absence; symlinks, permissions and unsafe ancestors refuse.
    runtime.fs.lstatSync(directory);
    const checkDirectory = checkedAncestors(directory, paths.account.uid, directory);
    try { before = digest(checkedFile(path, paths.account.uid, 64 * 1024)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    checkDirectory();
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  recheck();
  return [{ path, digest: before }];
}
