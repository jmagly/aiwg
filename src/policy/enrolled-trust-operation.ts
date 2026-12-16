// Existing config authorization verbs share the paired registry publication and root-quorum gate.
import { readPublicHostContext } from '../security/trust-host-read.mjs';
import { readHostGrantContext } from '../effects/host-registry/grant-policy.js';
import { canonicalJson, parseTrustRoot, sha256 } from '../security/artifact-trust.js';
import { readPublicFile } from '../security/trust-public-io.js';
import { installAcceptedTrust } from '../security/trust-paired-installer.js';
import type { AdminPlanOptions } from './admin-plan.js';
export async function updateEnrolledAuthorizationTrust(workspace: string, operation: 'delegate' | 'revoke-key', nextFile: string, reference: string, authority: AdminPlanOptions) {
  const context = readHostGrantContext(workspace, new Date().toISOString());
  const current = context.root, nextBytes = readPublicFile(nextFile), next = parseTrustRoot(nextBytes);
  if (operation === 'delegate') {
    const delegation = next.signed.delegations.find(d => d.id === reference && d.authorizationScope);
    if (!delegation || current.signed.delegations.some(d => d.id === reference && canonicalJson(d) === canonicalJson(delegation))) throw new Error('delegation-unchanged');
  } else if (!next.signed.revocations.some(r => r.keyId === reference && !current.signed.revocations.some(old => canonicalJson(old) === canonicalJson(r)))) throw new Error('key-revocation-missing');
  const args = ['--workspace', workspace, '--next', nextFile, '--expected-registry-digest', context.digest,
    '--expected-installed-root-sha256', context.project.acceptedRoot!.rootSha256, '--fingerprint', sha256(nextBytes),
    ...(authority.dryRun ? ['--dry-run'] : []), ...(authority.digest ? ['--authorize', authority.digest] : []), ...(authority.grantId ? ['--grant', authority.grantId] : [])];
  if (readPublicHostContext(workspace, true)!.digest !== context.digest) throw new Error('HOST_REGISTRY_CHANGED');
  const result = await installAcceptedTrust({ operation: 'update', workspace, args });
  if (result.exitCode) throw new Error(result.reasonDetail ?? result.reason);
  return result;
}
