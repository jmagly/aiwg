// Release remains closed until independent review of real titan evidence in a separate PR.
import { hardwareCandidateActive } from './hardware-bootstrap.js';
import type { HardwareProvider } from '../process-signer.js';
import type { HostRegistry } from './schema-types.js';
export const HARDWARE_SIGNING_QUALIFIED = false;
export function assertHardwareRelease(provider: HardwareProvider, registry: HostRegistry): void {
  if (!HARDWARE_SIGNING_QUALIFIED && !hardwareCandidateActive({ ...provider, qualification: null }, registry)) {
    throw new Error('HARDWARE_SIGNING_NOT_QUALIFIED');
  }
}
