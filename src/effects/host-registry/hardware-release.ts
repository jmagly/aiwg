// Enabled after the 2026-12-25 titan run 11 and its independent check.
// Evidence: sha256:e8a522815c00150bbbff591b4b34a206fdfefb106417de91506b361c42eff00f.
// Each provider still needs its own matching, protected qualification record.
import { hardwareCandidateActive } from './hardware-bootstrap.js';
import type { HardwareProvider } from '../process-signer.js';
import type { HostRegistry } from './schema-types.js';
export const HARDWARE_SIGNING_QUALIFIED = true;
export function assertHardwareRelease(provider: HardwareProvider, registry: HostRegistry): void {
  if (!HARDWARE_SIGNING_QUALIFIED && !hardwareCandidateActive({ ...provider, qualification: null }, registry)) {
    throw new Error('HARDWARE_SIGNING_NOT_QUALIFIED');
  }
}
