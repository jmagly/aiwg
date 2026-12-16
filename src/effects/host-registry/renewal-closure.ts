import { refuseDeadConsumers } from './dead-consumers.js';
import { digest } from './files.mjs';
import { canonicalBytes } from './json.mjs';
// Missing lapsed sibling layers expand a shared renewal's explicit proposal; dates remain operator inputs.
import { dirname } from 'node:path';
import { acceptedPolicyLayers } from './administrative.js';
import { shellCommand } from './arguments.js';
import type { AdoptionRenewalSource } from '../../config/adoption-renewal.js';
import type { HostRegistry } from './schema-types.js';
export async function requireRenewalClosure(registry: HostRegistry, sources: AdoptionRenewalSource[]): Promise<void> {
  const targets = new Map(sources.map(s => [`${s.target}/.aiwg/aiwg.config`, s])), discovered = new Map(targets);
  const required = new Set<string>(), now = Date.now();
  let changed = true;
  while (changed) {
    changed = false;
    const consumers = registry.projects.filter(p => p.ceilingPreimages.some(s => discovered.has(s.sourcePath)));
    refuseDeadConsumers(consumers, digest(canonicalBytes(registry)), registry);
    for (const project of consumers) {
      for (const layer of await acceptedPolicyLayers(project)) {
        const p = layer.policy;
        if (!p || discovered.has(layer.source) || now < Date.parse(p.expiresAt) && now - Date.parse(p.reviewedAt) < p.maxAgeSeconds * 1000) continue;
        const source = project.ceilingPreimages.find(s => s.sourcePath === layer.source);
        if (!source) throw new Error('RENEWAL_UNCAPTURED_LAYER');
        const reviewedAt = new Date(now).toISOString(), expiresAt = new Date(now + p.maxAgeSeconds * 1000).toISOString();
        if (Date.parse(expiresAt) <= Date.parse(p.expiresAt)) throw new Error(`RENEWAL_DATE_BOUNDS_UNSATISFIED: ${layer.source}; an expiry beyond the accepted deadline cannot fit the unchanged review interval`);
        discovered.set(layer.source, { target: dirname(dirname(layer.source)), reviewedAt, expiresAt, expectedPolicyDigest: source.digest });
        required.add(layer.source); changed = true;
      }
    }
  }
  if (required.size) {
    const argv = ['aiwg', 'config', 'set', '--key', 'authorization.hitl', '--renew-policy-review', ...[...discovered.values()].flatMap(source => [
      '--target', source.target, '--reviewed-at', source.reviewedAt, '--expires-at', source.expiresAt, '--expected-policy-digest', source.expectedPolicyDigest]), '--dry-run'];
    throw new Error(`RENEWAL_OMITTED_LAPSED_SOURCE: ${[...required].sort().join(', ')}. Review these explicit dates, then run ${shellCommand(argv)}`);
  }
}
