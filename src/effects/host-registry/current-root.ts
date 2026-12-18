// Local authority uses an exclusive expiry boundary around the unchanged portable root verifier.
import { bootstrapTrustRoot, parseTrustRoot, type RootBootstrapResult } from '../../security/artifact-trust.js';
import { expiredTrustRootGuidance, type TrustRootKind } from '../../security/trust-setup-guidance.js';
export function bootstrapCurrentTrustRoot(bytes: Uint8Array, expected: string, whichRoot: TrustRootKind, now = new Date().toISOString()): RootBootstrapResult {
  const expiry = parseTrustRoot(bytes).signed.expiresAt;
  const result = bootstrapTrustRoot(bytes, expected, Date.parse(now) >= Date.parse(expiry) ? expiry : now);
  if (Date.parse(now) >= Date.parse(result.root.signed.expiresAt)) {
    const advice = expiredTrustRootGuidance(whichRoot);
    throw new Error(`HOST_ROOT_EXPIRED: ${advice.reasonDetail}${advice.remediationArgv.length ? ` See ${advice.remediationArgv.join(' ')}.` : ''}`);
  }
  return result;
}
