// Operator changes use the existing pinned trust state and dual-threshold root transitions.
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { projectAiwgWritePath } from '../config/project-artifacts.js';
import { canonicalJson, parseTrustRoot, parseTrustState, sha256, verifyRootTransition } from '../security/artifact-trust.js';
import { readAuthorizationTrust } from '../effects/authorization-trust.js';
import { isPureRevocationAppend } from '../security/trust-root-diff.js';
import { integrityError, usageError } from '../effects/errors.js';
import { ensureLedgerDirectories, replaceFile, withLedgerLock } from '../effects/store.js';
import { authorizationReadLedger } from './authorization-operations.js';
import { administrativeResource, authorizeAdminPlan, captureAdminFile, recheckAdminFiles,
  type AdminPlanOptions } from './admin-plan.js';

export async function authorizationPrincipals(projectDir: string) {
  const root = await readAuthorizationTrust(projectDir, new Date().toISOString());
  return { rootVersion: root.signed.version, principals: root.signed.identities.map(identity => ({
    ...identity, delegations: root.signed.delegations.filter(delegation => delegation.keyIds.includes(identity.id)),
  })), revocations: root.signed.revocations };
}

/** The candidate is signed offline by the root authorities; the CLI never fabricates principal approval. */
export async function updateAuthorizationTrust(projectDir: string, operation: 'delegate' | 'revoke-key',
  nextRootFile: string, reference: string, authority: AdminPlanOptions = {}) {
  const { readPublicHostContext } = await import('../security/trust-host-read.mjs');
  const enrolled = readPublicHostContext(projectDir);
  if (enrolled) {
    const { updateEnrolledAuthorizationTrust } = await import('./enrolled-trust-operation.js');
    return updateEnrolledAuthorizationTrust(projectDir, operation, nextRootFile, reference, authority);
  }
  const ledger = await authorizationReadLedger(projectDir);
  const paths = ledger.paths();
  await ensureLedgerDirectories(paths);
  return withLedgerLock(paths, 'authorization-trust', ledger.lockTimeoutMs, async () => {
    const rootFile = projectAiwgWritePath(projectDir, 'security', 'artifact-trust-root.json');
    const stateFile = projectAiwgWritePath(projectDir, 'security', 'artifact-trust-state.json');
    const currentBytes = await readFile(rootFile);
    const current = parseTrustRoot(currentBytes);
    const state = parseTrustState(await readFile(stateFile));
    const inputs = await Promise.all([rootFile, stateFile].map(captureAdminFile));
    if (sha256(currentBytes) !== state.rootSha256) throw integrityError('authorization-trust-state');
    const nextBytes = await readFile(nextRootFile);
    const next = parseTrustRoot(nextBytes);
    if (operation === 'delegate') {
      const delegation = next.signed.delegations.find(entry => entry.id === reference && entry.authorizationScope);
      if (!delegation || current.signed.delegations.some(entry => entry.id === reference && canonicalJson(entry) === canonicalJson(delegation))) {
        throw usageError(`Candidate must add or change delegation '${reference}'`, 'delegation-unchanged');
      }
    } else {
      const added = next.signed.revocations.find(entry => entry.keyId === reference
        && !current.signed.revocations.some(prior => canonicalJson(prior) === canonicalJson(entry)));
      if (!added) throw usageError('Candidate must add the requested effect key revocation', 'key-revocation-missing');
    }
    const transition = verifyRootTransition(currentBytes, nextBytes, state);
    const pureRevocation = isPureRevocationAppend(current, next);
    const warnings = pureRevocation ? ['Revocation may end the last usable administrative path.'] : [];
    if (!pureRevocation) {
      // trustedTime is monotonic execution metadata, not a caller-controlled policy change.
      const { trustedTime: _trustedTime, ...stateAfter } = transition.state;
      const plan = { operation, reference, rootBefore: sha256(currentBytes), stateBefore: state,
        rootAfter: nextBytes.toString('utf8'), stateAfter, trustedTime: 'advance-to-execution-clock' };
      const checked = await authorizeAdminPlan(projectDir, 'admin.delegation.write', plan,
        [rootFile, stateFile].map(file => administrativeResource(projectDir, file)), authority);
      if (authority.dryRun) return { ...checked, plan };
      await recheckAdminFiles(inputs);
    } else if (authority.dryRun) return { operation, reference, rootVersion: next.signed.version, dryRun: true, warnings };
    // A crash between replacements leaves a digest mismatch and fails closed.
    await replaceFile(dirname(rootFile), rootFile, nextBytes.toString('utf8'));
    await replaceFile(dirname(stateFile), stateFile, `${JSON.stringify(transition.state, null, 2)}\n`);
    return { operation, reference, rootVersion: next.signed.version, rootSha256: transition.rootSha256, warnings };
  });
}
