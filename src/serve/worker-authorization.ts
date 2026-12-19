// Host-owned launch gate verifies proof and the exact signed role assignment together.
import type { WorkerResolvedInvocation } from '../mission-protocol/types.js';
import type { AuthorizationBundle } from '../effects/authorization-bundle-types.js';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { parseTrustRoot } from '../security/artifact-trust.js';
import { verifyAuthorizationBundle } from '../effects/authorization-bundle-verifier.js';
import { localBundlePolicy } from '../effects/authorization-bundle-host.js';
import { isEffectSchemaValid } from '../effects/schema.js';

export interface WorkerAuthorization {
  bundlePath: string;
  trustRootPath: string;
  bundleDigest: string;
}

/** Recheck at launch, never accept a worker-reported verification result or digest. */
export async function checkWorkerAuthorization(input: {
  authorizationBundle?: string; authorizationTrustRoot?: string;
} & Pick<WorkerResolvedInvocation, 'accessRole' | 'cwd' | 'briefPath'>, expected?: WorkerAuthorization, at = new Date().toISOString()): Promise<WorkerAuthorization | undefined> {
  try {
    // Role modules read the authorization ledger and project configuration; load
    // them only for role-bound launches so proof-only and raw shell checks stay
    // independent of project configuration (T-OG-15).
    const roleBundle = input.accessRole
      ? await (await import('../roles/worker.js')).recheckWorkerRoleBinding(input)
      : undefined;
    const bundlePath = input.authorizationBundle ?? expected?.bundlePath;
    const trustRootPath = input.authorizationTrustRoot ?? expected?.trustRootPath;
    if (!bundlePath && !trustRootPath && !expected) return undefined;
    if (!bundlePath || !trustRootPath || !isAbsolute(bundlePath) || !isAbsolute(trustRootPath)) {
      throw new Error('Worker authorization requires absolute --authorization-bundle and --authorization-trust-root paths');
    }
    const value = JSON.parse(await readFile(bundlePath, 'utf8'));
    const root = parseTrustRoot(await readFile(trustRootPath));
    if (!isEffectSchemaValid('authorizationBundle', value) && !isEffectSchemaValid('authorizationBundleV2', value)) {
      throw new Error('Worker authorization refused: MALFORMED_INPUT');
    }
    const local = await localBundlePolicy(value as AuthorizationBundle, root, input.cwd, at, input.accessRole
      ? { roleResource: `role:${input.accessRole.digest}`, assignment: input.accessRole.assignment } : undefined);
    const result = verifyAuthorizationBundle(value, root, at, local?.policy);
    if (result.status !== 'verified' || !result.bundleDigest) throw new Error(`Worker authorization refused: ${result.reason}`);
    // Proof validation does not enable administrative or break-glass execution in this slice.
    if (result.tier !== 'standard') throw new Error('Worker authorization refused: TIER_REQUIRES_EXPLICIT_REVIEW');
    if (expected && (expected.bundleDigest !== result.bundleDigest || expected.bundlePath !== bundlePath
      || expected.trustRootPath !== trustRootPath)) throw new Error('Worker authorization refused: BUNDLE_DIGEST_MISMATCH');
    if (roleBundle && (result.grantId !== roleBundle.grantId
      || (value as AuthorizationBundle).grantRecordHash !== roleBundle.recordHash)) {
      throw new Error('authorization bundle does not cover this role assignment');
    }
    await local?.recheck();
    return { bundlePath, trustRootPath, bundleDigest: result.bundleDigest };
  } catch (error) {
    if (input.accessRole) {
      const { RoleAuthorizationError } = await import('../roles/bundle.js');
      if (!(error instanceof RoleAuthorizationError)) throw new RoleAuthorizationError(input.accessRole.name,
        error instanceof Error ? error.message : 'authorization bundle verification unavailable');
    }
    throw error;
  }
}
