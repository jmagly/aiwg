// A never-accepted legacy-bound installation binds only candidate principals using the registered routine public key.
import { publicKeyFingerprint, type ArtifactTrustRoot } from '../../security/artifact-trust.js';
import type { HostProject, HostRegistry } from './schema-types.js';
export function initialApprovals(project: HostProject, registry: HostRegistry, root: ArtifactTrustRoot): HostProject['approvals'] {
  if (project.approvalPolicy !== 'legacy-bound') throw new Error('STRICT_INITIAL_APPROVALS_REQUIRE_FORMAT_OWNER');
  const provider = registry.providers.find(p => p.id === project.routine.custom?.providerRef);
  if (!provider) return [];
  return root.signed.identities.flatMap(identity => identity.kind !== 'public-key' || identity.algorithm !== 'ed25519'
    || publicKeyFingerprint(identity.publicKey) !== publicKeyFingerprint(provider.publicSpkiDer) ? []
    : (['standard', 'administrative', 'break-glass'] as const).flatMap(tier => {
      const delegationIds = root.signed.delegations.filter(d => d.keyIds.includes(identity.id) && d.authorizationScope?.tiers.includes(tier)).map(d => d.id);
      return delegationIds.length ? [{ principal: identity.id, tier, providerRef: provider.id, publicSpkiDer: provider.publicSpkiDer, delegationIds, mode: 'legacy-bound' as const }] : [];
    }));
}
