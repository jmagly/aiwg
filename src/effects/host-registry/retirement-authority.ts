import { identityIsReachable } from './retirement-identity.js';
// Retirement uses a surviving sibling's ordinary ledger, or terminal consent only without surviving authority.
import { join } from 'node:path';
import { accountPaths, checkedFile } from './files.mjs';
import { bootstrapCurrentTrustRoot } from './current-root.js';
import { parseTrustRoot } from '../../security/artifact-trust.js';
import { acceptedPolicyLayers } from './administrative.js';
import { objectDigest } from './operation.js';
import type { HostPlan, HostProject, HostRegistry } from './schema-types.js';

export function retirementSiblings(project: HostProject, registry: HostRegistry): HostProject[] {
  if (!project.acceptedRoot) return [];
  const paths = accountPaths(), now = Date.now();
  const acceptedRoot = (entry: HostProject) => {
    const accepted = entry.acceptedRoot!;
    const bytes = checkedFile(join(paths.security, 'roots', `${accepted.rootSha256}.json`), paths.account.uid, 32 * 1024 * 1024);
    const root = parseTrustRoot(bytes);
    bootstrapCurrentTrustRoot(bytes, accepted.rootSha256, 'accepted', root.signed.issuedAt);
    if (root.signed.version !== accepted.version) throw new Error('RETIREMENT_ACCEPTED_ROOT_MISMATCH');
    return root;
  };
  const root = acceptedRoot(project);
  const lineage = (value: typeof root) => objectDigest(value.signed.root.keyIds.map(id => {
    const identity = value.signed.identities.find(identity => identity.id === id)!;
    return identity.kind === 'public-key' ? { kind: identity.kind, algorithm: identity.algorithm, publicKey: identity.publicKey }
      : { kind: identity.kind, profile: identity.profile, subjectAlternativeName: identity.subjectAlternativeName, issuer: identity.issuer ?? null };
  }).map(objectDigest).sort());
  const siblings = registry.projects.filter(sibling => sibling.id !== project.id && sibling.acceptedRoot && identityIsReachable(sibling.workspace))
    .filter(sibling => { const candidate = acceptedRoot(sibling); return Date.parse(candidate.signed.issuedAt) <= now
      && now < Date.parse(candidate.signed.expiresAt) && lineage(candidate) === lineage(root); })
    .sort((a, b) => a.id.localeCompare(b.id));
  return siblings;
}

export function retirementConsumers(plan: HostPlan, registry: HostRegistry): HostProject[] {
  if (plan.operation !== 'retire') return plan.affectedProjects.map(affected => {
    const project = registry.projects.find(p => p.id === affected.projectId);
    if (!project) throw new Error('UNKNOWN_ADMINISTRATIVE_CONSUMER');
    return project;
  });
  const dead = registry.projects.find(p => p.id === plan.projectId);
  if (!dead) throw new Error('RETIREMENT_PROJECT_MISSING');
  const siblings = retirementSiblings(dead, registry), authority = plan.retirementAuthorization;
  if (!authority) throw new Error('RETIREMENT_AUTHORIZATION_PATH_REQUIRED');
  if (authority.method === 'terminal-only') {
    if (siblings.length) throw new Error('ADMINISTRATIVE_GRANT_REQUIRED: sibling authority survives');
    if (plan.affectedProjects.length !== 1) throw new Error('RETIREMENT_CONSUMER_MISMATCH');
    return [];
  }
  const sibling = siblings.find(p => p.id === authority.projectId);
  if (!sibling || plan.affectedProjects.length !== 2) throw new Error('RETIREMENT_AUTHORITY_CHANGED');
  const affected = plan.affectedProjects.find(p => p.projectId === sibling.id);
  if (!affected || affected.beforeRecordDigest !== objectDigest(sibling) || affected.afterRecordDigest !== objectDigest(sibling)
    || affected.categories.join() !== 'admin.effect-keys.write' || affected.resources.join() !== 'host:effect-key-registry') throw new Error('RETIREMENT_CONSUMER_MISMATCH');
  return [sibling];
}

export async function recheckRetirementAuthority(plan: HostPlan, registry: HostRegistry): Promise<void> {
  for (const sibling of retirementConsumers(plan, registry)) await acceptedPolicyLayers(sibling);
}
