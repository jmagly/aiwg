// Capture previews use the same accepted-root boundary as final signing for production host handles.
import { readHostGrantContext } from '../effects/host-registry/grant-policy.js';
import { requiresHostAcceptance } from '../effects/host-registry/host-acceptance.js';
import { readAuthorizationTrust } from '../effects/authorization-trust.js';
import type { EffectLedger } from '../effects/ledger.js';
export async function readCaptureAuthorizationTrust(ledger: EffectLedger) {
  const now = ledger.now();
  return requiresHostAcceptance(ledger) ? readHostGrantContext(ledger.projectDir, now).root : readAuthorizationTrust(ledger.projectDir, now);
}
