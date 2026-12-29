// A process-local, expiring candidate scope breaks qualification's enrollment cycle in a checked Linux account.
import { AsyncLocalStorage } from 'node:async_hooks';
import { qualificationAccount } from './hardware-account.js';
import { canonicalJson } from '../../security/artifact-trust.js';
import { checkedAncestors } from './files.mjs';
import type { HostRegistry, HostProvider } from './schema-types.js';
const active = new AsyncLocalStorage<{ provider: string; resources: string; expires: number }>();
const resources = (r: HostRegistry) => canonicalJson({ tools: r.tools, credentialInputs: r.credentialInputs,
  providers: r.providers.map(({ qualification: _q, ...p }) => p), tombstones: r.tombstones, jevRefusals: r.jevRefusals });
function checkQualificationAccount(): void {
  const { account, paths } = qualificationAccount();
  checkedAncestors(paths.security, account.uid, paths.security);
}
export async function withHardwareCandidate<T>(registry: HostRegistry, provider: HostProvider, run: () => Promise<T>, startedAt = Date.now(), qualificationProjectId?: string): Promise<T> {
  hardwareBootstrapOS.qualificationAccount();
  if (!Number.isFinite(startedAt) || startedAt <= 0) throw new Error('HARDWARE_BOOTSTRAP_CHANGED');
  if (provider.kind !== 'hardware' || registry.providers.filter(p => canonicalJson(p) === canonicalJson(provider)).length !== 1
    || registry.providers.filter(p => p.id === provider.id).length !== 1
    || registry.projects.some(p => Object.values(p.routine).some(r => r?.providerRef === provider.id)
      || !provider.qualification && (qualificationProjectId === undefined || p.id !== qualificationProjectId)
        && [...p.approvals, ...p.retiredApprovals].some(a => a.providerRef === provider.id))) throw new Error('HARDWARE_BOOTSTRAP_CANDIDATE_REQUIRED');
  const scope = { provider: canonicalJson(provider), resources: resources(registry), expires: Math.min(Date.now(), startedAt) + 3_600_000 };
  return active.run(scope, async () => { try { return await run(); } finally { scope.expires = 0; } });
}
/** Expiry (ms since epoch) of the current candidate scope, or null outside one. Read-only; never extends it. */
export function hardwareCandidateExpiresAt(): number | null {
  const scope = active.getStore();
  return scope && scope.expires > 0 ? scope.expires : null;
}
export function hardwareCandidateActive(provider: HostProvider, registry: HostRegistry): boolean {
  const scope = active.getStore();
  if (!scope) return false;
  hardwareBootstrapOS.qualificationAccount();
  const original = JSON.parse(scope.provider);
  // A replacement reference must be verified from its saved evidence, even while requalifying.
  if (canonicalJson({ ...provider, qualification: original.qualification }) === scope.provider && canonicalJson(provider) !== scope.provider) return false;
  if (Date.now() >= scope.expires || canonicalJson(provider) !== scope.provider || resources(registry) !== scope.resources) throw new Error('HARDWARE_BOOTSTRAP_CHANGED');
  return true;
}
// Internal OS seam, like runtime.mjs; never supplied by configuration, argv or environment.
export const hardwareBootstrapOS = { qualificationAccount: checkQualificationAccount };
export function hardwareQualificationLink(old: HostProvider, next: HostProvider, registry: HostRegistry): boolean {
  return old.kind === 'hardware' && next.kind === 'hardware' && next.qualification !== null
    && canonicalJson({ ...old, qualification: null }) === canonicalJson({ ...next, qualification: null }) && hardwareCandidateActive(old, registry);
}
