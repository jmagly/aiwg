// Preserve source config/maintenance module identity for tsx fixture entry points.
export * from '../../src/effects/host.js?account-original';
import { effectSession as original } from '../../src/effects/host.js?account-original';
import { syntheticKeyStore } from './cli-test-signing.mjs';
export async function effectSession(project, subsystem, deps = {}) {
  return original(project, subsystem, { keyStore: syntheticKeyStore, ...deps });
}
