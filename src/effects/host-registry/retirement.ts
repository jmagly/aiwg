import { retirementSiblings, recheckRetirementAuthority } from './retirement-authority.js';
import { identityIsReachable } from './retirement-identity.js';
// Authority removal keeps immutable records and deny history, including for a positively absent workspace.
import { join } from 'node:path';
import { accountPaths, checkedFile } from './files.mjs';
import { readJevRegistry } from './store.mjs';
import { signingPreflight } from './environment.mjs';
import { bootstrapTrustRoot, parseTrustRoot, canonicalJson } from '../../security/artifact-trust.js';
import { parsePublicJson } from '../../security/trust-public-io.js';
import { newPlan, objectDigest, sealOperation, type PreparedOperation } from './operation.js';
import { required, onlyFlags, type RegistryArgs } from './arguments.js';
import type { HostProject, HostRetirement } from './schema-types.js';
export function observeRetirement(project: HostProject): HostRetirement['reason'] {
  if (!identityIsReachable(project.workspace)) return 'workspace-absent';
  if (!project.acceptedRoot) throw new Error('RETIREMENT_DEATH_NOT_PROVED: use ordinary gated unenroll');
  const bytes = checkedFile(join(accountPaths().security, 'roots', `${project.acceptedRoot.rootSha256}.json`), accountPaths().account.uid, 32 * 1024 * 1024);
  parsePublicJson(bytes);
  const root = parseTrustRoot(bytes);
  bootstrapTrustRoot(bytes, project.acceptedRoot.rootSha256, root.signed.issuedAt);
  if (Date.now() < Date.parse(root.signed.expiresAt)) throw new Error('RETIREMENT_DEATH_NOT_PROVED: root has not expired');
  return 'root-expired';
}
export async function prepareRetirement(args: RegistryArgs, operation: 'retire' | 'unenroll' = 'retire'): Promise<PreparedOperation> {
  onlyFlags(args, ['project-id', 'workspace', 'expected-record-digest', 'expected-registry-digest', 'reason', 'authorization-project-id', 'interactive', 'grant', 'authorize']);
  if (args.groups.length || args.delegations.length) throw new Error('Unexpected retirement groups');
  signingPreflight();
  const view = await readJevRegistry();
  if (!view || required(args, 'expected-registry-digest') !== view.digest) throw new Error('REGISTRY_CAS_CONFLICT');
  const original = view.registry.projects.find(p => operation === 'retire' ? p.id === required(args, 'project-id') : p.workspace.path === required(args, 'workspace'));
  if (!original) throw new Error('HOST_PROJECT_NOT_ENROLLED');
  const recordDigest = objectDigest(original);
  if (operation === 'retire' && required(args, 'expected-record-digest') !== recordDigest) throw new Error('RECORD_DIGEST_CONFLICT');
  const reason = required(args, 'reason'); if (!reason.trim()) throw new Error('Supply a retirement reason');
  const observed = operation === 'retire' ? observeRetirement(original) : null;
  const registry = structuredClone(view.registry); registry.revision++;
  registry.projects = registry.projects.filter(p => p.id !== original.id);
  const retirement: HostRetirement | null = observed ? { projectId: original.id, reason: observed, observedAt: new Date().toISOString(), recordDigest } : null;
  registry.tombstones.push({ kind: 'project', id: original.id, recordDigest, retiredAt: new Date().toISOString(), retirement });
  const plan = newPlan(operation, original, view, registry, objectDigest({ reason })); plan.retirement = retirement;
  if (operation === 'retire') {
    const siblings = retirementSiblings(original, view.registry);
    const selected = args.flags.get('authorization-project-id');
    const sibling = selected ? siblings.find(p => p.id === selected) : siblings[0];
    if (selected && !sibling) throw new Error('RETIREMENT_AUTHORITY_NOT_ENROLLED');
    plan.retirementAuthorization = sibling ? { method: 'sibling-grant', projectId: sibling.id } : { method: 'terminal-only' };
    if (sibling) plan.affectedProjects.push({ projectId: sibling.id, beforeRecordDigest: objectDigest(sibling), afterRecordDigest: objectDigest(sibling), categories: ['admin.effect-keys.write'], resources: ['host:effect-key-registry'] });
  }
  const prepared: PreparedOperation = { registry, plan, project: original, view,
    files: [{ path: join(accountPaths().security, 'retired', `${recordDigest.slice(7)}.json`), before: null, after: Buffer.from(canonicalJson(original)) }],
    recheck: async () => {
      if (operation === 'retire') await recheckRetirementAuthority(plan, view.registry);
      if (operation === 'retire' && observeRetirement(original) !== observed) throw new Error('RETIREMENT_DEATH_CHANGED');
      if (recordDigest !== objectDigest(original)) throw new Error('RECORD_DIGEST_CONFLICT');
    } };
  sealOperation(prepared); return prepared;
}
