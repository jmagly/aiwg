import { layeredWorkspaces } from '../../policy/authorization-workspaces.js';
import { isPolicyRecapture } from './policy-recapture.js';
import { maintenanceContext } from './trust-maintenance.js';
import { oldRebindLayers } from './rebind-config.js';
import { resolveRenewalReadiness } from '../../policy/renewal-readiness.js';
// Prospective administrative readiness runs the real resolver with nonpersistent, root-eligible grants.
import { dirname } from 'node:path';
import { loadHitlLayers } from '../../policy/hitl-config.js';
import { resolveHitlAuthorization, hitlPolicyVersion, hitlDigest } from '../../policy/hitl.js';
import { hostGrantFailure } from './grant-policy.js';
import { grantDelegationFailure } from '../authorization-trust.js';
import { publicKeyFingerprint, type ArtifactTrustRoot } from '../../security/artifact-trust.js';
import { normalizeCustodianLabel } from '../../security/custodian-label.js';
import { optionalPublic, byteDigest } from './inventory.js';
import { parsePublicJson } from '../../security/trust-public-io.js';
import { projectAiwgPath } from '../../config/project-artifacts.js';
import type { AiwgConfig } from '../../config/aiwg-config.js';
import { getConfigPath } from '../../config/control-config-path.js';
import { accountPaths } from './files.mjs';
import { checkedFile } from './files.mjs';
import type { HitlAction, HitlLayer } from '../../policy/hitl-types.js';
import type { AuthorizationGrantV2 } from '../authorization-grant.js';
import type { HostAdministrativePath, HostProject, HostRegistry } from './schema-types.js';
export const ADMIN_CATEGORIES = ['admin.delegation.write', 'admin.policy.write', 'admin.effect-keys.write'] as const;
export const categoryResources = (category: string, resources: string[]): string[] => resources.filter(resource =>
  category === 'admin.delegation.write' ? !resource.startsWith('host:')
    : category === 'admin.effect-keys.write' ? resource.startsWith('host:') && !resource.startsWith('host:effect-policy:')
      : !resource.startsWith('host:') || resource.startsWith('host:effect-policy:'));
export function hostAction(project: HostProject, category: string, inputDigest: string, resources?: string[]): HitlAction {
  resources ??= category === 'admin.delegation.write' ? ['.aiwg/security/artifact-trust-root.json', '.aiwg/security/artifact-trust-state.json']
    : category === 'admin.policy.write' ? project.ceilingPreimages.length ? project.ceilingPreimages.map(source => `host:effect-policy:${source.sourceId}`) : ['.aiwg/aiwg.config']
    : ['host:effect-key-registry'];
  return { projectId: project.id, category, repo: project.project, target: `repo:${project.project}`, environment: 'local', verb: 'write', resources: [...resources].sort(), reversible: true, impact: 'medium', inputDigest };
}
export async function policyLayers(workspace: string): Promise<HitlLayer[]> {
  const result = await loadHitlLayers(workspace, { readConfig: async root => {
    const bytes = optionalPublic(getConfigPath(root));
    return bytes ? parsePublicJson(bytes, 1024 * 1024) as AiwgConfig : null;
  } });
  return result.layers;
}
export async function acceptedPolicyLayers(project: HostProject): Promise<HitlLayer[]> {
  const maintenance = maintenanceContext(project.workspace.path);
  if (maintenance && isPolicyRecapture(maintenance.material)) return oldRebindLayers(project, project);
  if (maintenance?.material.plan.operation === 'rebind') return oldRebindLayers(maintenance.material.before.projects.find(p => p.id === project.id)!, project);
  const current = await policyLayers(project.workspace.path);
  if (project.adminPolicy === 'terminal-or-grant') {
    if (current.some(layer => layer.policy?.tiers?.administrative || layer.policy?.tiers?.['break-glass'])) throw new Error('HOST_POLICY_TOPOLOGY_CHANGED');
    return current;
  }
  const expectedPaths = new Set<string>();
  const snapshots = new Map<string, AiwgConfig>();
  for (const layer of current) {
    const root = dirname(dirname(layer.source));
    if (layer.source !== getConfigPath(root)) throw new Error('HOST_POLICY_SOURCE_NOT_FIXED');
    expectedPaths.add(layer.source);
    const copy = projectAiwgPath(root, 'aiwg.config');
    if (copy !== layer.source && optionalPublic(copy)) expectedPaths.add(copy);
  }
  if (expectedPaths.size !== project.ceilingPreimages.length || project.ceilingPreimages.some(p => !expectedPaths.has(p.sourcePath))) throw new Error('HOST_POLICY_TOPOLOGY_CHANGED');
  for (const source of project.ceilingPreimages) {
    const bytes = optionalPublic(source.sourcePath);
    if (!bytes || byteDigest(bytes) !== source.digest) throw new Error(`HOST_POLICY_PREIMAGE_CHANGED: ${source.sourcePath}. Run aiwg effect keys policy recapture`);
    const snapshot = checkedFile(`${accountPaths().security}/policies/${source.digest.slice(7)}.json`, accountPaths().account.uid);
    if (byteDigest(snapshot) !== source.digest) throw new Error('HOST_POLICY_SNAPSHOT_INVALID');
    snapshots.set(source.sourcePath, parsePublicJson(snapshot) as AiwgConfig);
  }
  return current.map(layer => ({ source: layer.source, policy: snapshots.get(layer.source)?.authorization?.hitl }));
}
export async function administrativeReadiness(workspace: string, root: ArtifactTrustRoot, project: HostProject,
  registry: HostRegistry, suppliedLayers?: HitlLayer[], now = new Date().toISOString()): Promise<HostAdministrativePath[]> {
  const layers = suppliedLayers ?? await acceptedPolicyLayers(project);
  if (project.adminPolicy === 'terminal-or-grant') return ADMIN_CATEGORIES.map(category => ({ projectId: project.id, category, usable: true, reason: 'TERMINAL_OR_GRANT', remediationArgv: [] }));
  const workspaces = layeredWorkspaces(workspace, layers);
  return ADMIN_CATEGORIES.map(category => {
    const action = hostAction(project, category, hitlDigest({ readiness: true, projectId: project.id, category, now }));
    const grants: Array<{ grant: AuthorizationGrantV2; effectId: string; recordHash: string }> = [];
    for (const tier of ['administrative', 'break-glass'] as const) {
      const ceilings = layers.map(layer => layer.policy?.tiers?.[tier]);
      const seconds = Math.min(120, ...ceilings.map(c => c?.maxLifetimeSeconds ?? 0));
      if (seconds <= 0) continue;
      for (const tuple of project.approvals.filter(tuple => tuple.tier === tier)) for (const delegationRef of tuple.delegationIds) {
        const strict = project.approvalPolicy === 'strict-independent';
        if (strict && tuple.mode !== 'independent') continue;
        const keyId = `sha256:${publicKeyFingerprint(tuple.publicSpkiDer)}`;
        const grant = { apiVersion: 'authorization-grant.aiwg.io/v2', grantId: `prospective-${grants.length}`,
          scope: { categories: [category], targets: [`repo:${project.project}`, ...workspaces.map(path => `workspace:${path}`)], environments: ['local'], resources: action.resources, verbs: ['write'] },
          constraints: { reversible: true, maxImpact: 'medium', exclusions: ['secrets', 'destructive', 'production', 'policy-override'], maxUses: 1, conditions: [] },
          grantedBy: { kind: 'human', id: 'prospective', issuer: 'prospective', authenticationRef: 'prospective' },
          provenance: { provider: 'prospective', sessionId: 'prospective', userTurnDigest: hitlDigest('prospective') }, questionDigest: hitlDigest(action), policyVersion: hitlPolicyVersion(layers),
          createdAt: now, expiresAt: new Date(Date.parse(now) + seconds * 1000).toISOString(), revocation: { state: 'active' }, tier,
          keyId, delegationRef, signer: { principal: tuple.principal, keyId, delegationRef }, actionDigest: action.inputDigest!,
          ...(tier === 'break-glass' ? { reason: 'Prospective readiness: break-glass review required', reviewRequiredBy: new Date(Date.parse(now) + seconds * 1000).toISOString() } : {}) } as AuthorizationGrantV2;
        const provider = registry.providers.find(provider => provider.id === tuple.providerRef);
        const routine = registry.providers.find(provider => provider.id === project.routine.custom?.providerRef);
        // Prospective readiness validates the approval identity and scope without inventing a signed proof.
        const approvalProject = strict ? { ...project, approvalPolicy: 'legacy-bound' as const,
          // This synthetic v2 identity/scope probe never supplies authority or persists a grant.
          formatFloors: project.formatFloors.map(floor => ({ ...floor, minimumGrantVersion: 1 as const })) } : project;
        if (!provider || provider.publicSpkiDer !== tuple.publicSpkiDer || strict && (!routine || routine.publicSpkiDer === tuple.publicSpkiDer || !['file', 'hardware'].includes(provider.kind))
          || hostGrantFailure(approvalProject, grant, keyId, now) || grantDelegationFailure(root, grant, keyId, now, now)) continue;
        grants.push({ grant, effectId: `prospective-${grants.length}`, recordHash: hitlDigest(grant) });
      }
    }
    const context = { layers, now, durableAuthorization: { grants, failures: [], workspaces, uses: {}, digestUses: {},
      principalGroups: Object.fromEntries(root.signed.identities.map(identity => [identity.id, normalizeCustodianLabel(identity.independenceGroup)])) } };
    let resolved = resolveHitlAuthorization(action, context);
    if (category === 'admin.policy.write' && resolved.decision === 'auto-authorized') resolved = resolveRenewalReadiness(action, context, project);
    return { projectId: project.id, category, usable: resolved.decision === 'auto-authorized', reason: resolved.reason.toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 128),
      remediationArgv: resolved.decision === 'auto-authorized' ? [] : ['aiwg', 'verify', 'trust', 'status', '--workspace', workspace, '--json'] };
  });
}
