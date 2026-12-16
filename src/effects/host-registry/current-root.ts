// Local authority uses an exclusive expiry boundary around the unchanged portable root verifier.
import { bootstrapTrustRoot, type RootBootstrapResult } from '../../security/artifact-trust.js';
export function bootstrapCurrentTrustRoot(bytes: Uint8Array, expected: string, now = new Date().toISOString()): RootBootstrapResult {
  const result = bootstrapTrustRoot(bytes, expected, now);
  if (Date.parse(now) >= Date.parse(result.root.signed.expiresAt)) throw new Error('HOST_ROOT_EXPIRED');
  return result;
}
