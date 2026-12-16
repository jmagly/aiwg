// Synthetic signed roots for grant authority tests. No user key stores are accessed.
import { sign } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { projectAiwgWritePath } from '../../../src/config/project-artifacts.js';
import { bootstrapTrustRoot, trustRootSigningBytes, sha256, verifyRootTransition,
  type ArtifactTrustRoot, type ArtifactTrustState } from '../../../src/security/artifact-trust.js';
import { LedgerSigningKey } from '../../../src/effects/keys.js';
import type { AuthorizationTier } from '../../../src/effects/authorization-grant.js';
import { testKey } from '../../unit/effects/helpers.js';

export function authorizationRoot(tiers: AuthorizationTier[] = ['standard'], label = 'a'): ArtifactTrustRoot {
  const root = new LedgerSigningKey(testKey('trust-root'));
  const key = new LedgerSigningKey(testKey(label));
  const scope = { assetTypes: ['*'], namespaces: ['*'], channels: ['*'] };
  const authorizationScope = { tiers, categories: ['*'], repos: ['*'], environments: ['*'], resources: ['*'] };
  return {
    mediaType: 'application/vnd.aiwg.artifact-trust-root.v1+json', signed: {
      schemaVersion: 'aiwg.artifact-trust-root.v1', version: 1,
      issuedAt: '2026-01-01T00:00:00Z', expiresAt: '2028-01-01T00:00:00Z',
      identities: [
        { id: 'root', independenceGroup: 'root', kind: 'public-key', algorithm: 'ed25519', publicKey: root.publicKey },
        { id: 'operator@example.test', independenceGroup: 'operator', kind: 'public-key', algorithm: 'ed25519', publicKey: key.publicKey },
      ], sigstoreProfiles: [], root: { keyIds: ['root'], threshold: 1, scope, authorizationScope },
      delegations: [{ id: 'operator-standard', parent: 'root', keyIds: ['operator@example.test'], threshold: 1,
        scope, authorizationScope: structuredClone(authorizationScope), notBefore: '2026-01-01T00:00:00Z', expiresAt: '2027-01-01T00:00:00Z' }],
      revocations: [], policy: { name: 'synthetic', requireMaterialDigests: false, maxFreezeSeconds: 86400, allowPolicyExempt: [] },
    }, signatures: [{ sig: 'unsigned-synthetic-placeholder' }],
  };
}

export function signedRoot(root: ArtifactTrustRoot): Buffer {
  root.signatures = [{ identityId: 'root', sig: sign(null, trustRootSigningBytes(root), testKey('trust-root')).toString('base64') }];
  return Buffer.from(`${JSON.stringify(root, null, 2)}\n`);
}

export async function installAuthorizationRoot(projectDir: string, root: ArtifactTrustRoot, now: string) {
  const rootFile = projectAiwgWritePath(projectDir, 'security', 'artifact-trust-root.json');
  const stateFile = projectAiwgWritePath(projectDir, 'security', 'artifact-trust-state.json');
  const bytes = signedRoot(root);
  let state = bootstrapTrustRoot(bytes, sha256(bytes), now).state;
  await mkdir(dirname(rootFile), { recursive: true, mode: 0o755 });
  await writeFile(rootFile, bytes, { mode: 0o644 }); await writeFile(stateFile, JSON.stringify(state), { mode: 0o600 });
  return { rootFile, stateFile, async transition(next: ArtifactTrustRoot, at: string) {
    const nextBytes = signedRoot(next);
    state = verifyRootTransition(bytes, nextBytes, state, at).state;
    await writeFile(rootFile, nextBytes); await writeFile(stateFile, JSON.stringify(state));
  }, state: () => state as ArtifactTrustState };
}
