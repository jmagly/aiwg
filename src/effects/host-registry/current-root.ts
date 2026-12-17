// Local authority uses an exclusive expiry boundary around the unchanged portable root verifier.
import { bootstrapTrustRoot, parseTrustRoot, type RootBootstrapResult } from '../../security/artifact-trust.js';
export function bootstrapCurrentTrustRoot(bytes: Uint8Array, expected: string, now = new Date().toISOString()): RootBootstrapResult {
  const expiry = parseTrustRoot(bytes).signed.expiresAt;
  const result = bootstrapTrustRoot(bytes, expected, Date.parse(now) >= Date.parse(expiry) ? expiry : now);
  if (Date.parse(now) >= Date.parse(result.root.signed.expiresAt)) throw new Error('HOST_ROOT_EXPIRED: The signed root has expired; use aiwg verify trust repin with the previous accepted pair and a separately checked candidate.');
  return result;
}
