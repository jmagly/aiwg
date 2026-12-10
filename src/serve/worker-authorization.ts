// Host-owned generic launch gate. Role-to-grant matching is the #4932 extension point.
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { parseTrustRoot } from '../security/artifact-trust.js';
import { verifyAuthorizationBundle } from '../effects/authorization-bundle-verifier.js';

export interface WorkerAuthorization {
  bundlePath: string;
  trustRootPath: string;
  bundleDigest: string;
}

/** Recheck at launch, never accept a worker-reported verification result or digest. */
export async function checkWorkerAuthorization(input: {
  authorizationBundle?: string; authorizationTrustRoot?: string;
}, expected?: WorkerAuthorization, at = new Date().toISOString()): Promise<WorkerAuthorization | undefined> {
  const bundlePath = input.authorizationBundle ?? expected?.bundlePath;
  const trustRootPath = input.authorizationTrustRoot ?? expected?.trustRootPath;
  if (!bundlePath && !trustRootPath && !expected) return undefined;
  if (!bundlePath || !trustRootPath || !isAbsolute(bundlePath) || !isAbsolute(trustRootPath)) {
    throw new Error('Worker authorization requires absolute --authorization-bundle and --authorization-trust-root paths');
  }
  const value = JSON.parse(await readFile(bundlePath, 'utf8'));
  const root = parseTrustRoot(await readFile(trustRootPath));
  const result = verifyAuthorizationBundle(value, root, at);
  if (result.status !== 'verified' || !result.bundleDigest) throw new Error(`Worker authorization refused: ${result.reason}`);
  // Proof validation does not enable administrative or break-glass execution in this slice.
  if (result.tier !== 'standard') throw new Error('Worker authorization refused: TIER_REQUIRES_EXPLICIT_REVIEW');
  if (expected && (expected.bundleDigest !== result.bundleDigest || expected.bundlePath !== bundlePath
    || expected.trustRootPath !== trustRootPath)) throw new Error('Worker authorization refused: BUNDLE_DIGEST_MISMATCH');
  return { bundlePath, trustRootPath, bundleDigest: result.bundleDigest };
}
