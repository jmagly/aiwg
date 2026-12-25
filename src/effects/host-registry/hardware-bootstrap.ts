// A process-local, expiring candidate scope breaks qualification's enrollment cycle only in the disposable titan account.
import { AsyncLocalStorage } from 'node:async_hooks';
import { hostname, userInfo } from 'node:os';
import { canonicalJson } from '../../security/artifact-trust.js';
import { accountPaths, checkedAncestors } from './files.mjs';
import type { HostRegistry, HostProvider } from './schema-types.js';
const active = new AsyncLocalStorage<{ provider: string; resources: string; expires: number }>();
const resources = (r: HostRegistry) => canonicalJson({ tools: r.tools, credentialInputs: r.credentialInputs,
  providers: r.providers.map(({ qualification: _q, ...p }) => p), tombstones: r.tombstones, jevRefusals: r.jevRefusals });
function fixtureOnly(registry: HostRegistry): void {
  const account = userInfo(), paths = accountPaths();
  if (process.platform !== 'linux' || hostname().split('.')[0] !== 'titan' || account.username !== 'aiwg-piv-fixture'
    || account.uid === 0 || process.getuid?.() !== account.uid || process.geteuid?.() !== account.uid
    || account.homedir !== '/var/lib/aiwg-piv-fixture' || paths.account.homedir !== account.homedir
    || process.env.HOME !== account.homedir || !registry.projects.length
    || registry.projects.some(p => !p.workspace.path.startsWith(account.homedir + '/') || !p.artifactRoot.path.startsWith(account.homedir + '/'))) {
    throw new Error('HARDWARE_BOOTSTRAP_FIXTURE_REQUIRED');
  }
  checkedAncestors(paths.security, account.uid, paths.security);
}
export async function withHardwareCandidate<T>(registry: HostRegistry, provider: HostProvider, run: () => Promise<T>): Promise<T> {
  hardwareBootstrapOS.fixtureOnly(registry);
  if (provider.kind !== 'hardware' || provider.qualification !== null || registry.providers.filter(p => p.id === provider.id).length !== 1) throw new Error('HARDWARE_BOOTSTRAP_CANDIDATE_REQUIRED');
  const scope = { provider: canonicalJson(provider), resources: resources(registry), expires: Date.now() + 3_600_000 };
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
  hardwareBootstrapOS.fixtureOnly(registry);
  if (Date.now() >= scope.expires || canonicalJson(provider) !== scope.provider || resources(registry) !== scope.resources) throw new Error('HARDWARE_BOOTSTRAP_CHANGED');
  return true;
}
// Internal OS seam, like runtime.mjs; never supplied by configuration, argv or environment.
export const hardwareBootstrapOS = { fixtureOnly };
export function hardwareQualificationLink(old: HostProvider, next: HostProvider, registry: HostRegistry): boolean {
  return old.kind === 'hardware' && next.kind === 'hardware' && old.qualification === null && next.qualification !== null
    && canonicalJson({ ...old, qualification: null }) === canonicalJson({ ...next, qualification: null }) && hardwareCandidateActive(old, registry);
}
