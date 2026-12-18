// Preserve source config/maintenance module identity for tsx fixture entry points.
export * from '../../src/effects/host.js?account-original';
import { effectSession as original, openLedger as originalLedger } from '../../src/effects/host.js?account-original';
import * as ledgerApi from '../../src/effects/ledger.js';
import { syntheticKeyStore, initializedFixtureLedger } from './cli-test-signing.mjs';
export async function effectSession(project, subsystem, deps = {}) {
  return original(project, subsystem, { keyStore: syntheticKeyStore, ...deps });
}
export function openLedger(session, registry) { return initializedFixtureLedger(originalLedger(session, registry), ledgerApi); }
