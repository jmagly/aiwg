// Public remediation describes exact non-time edits and date-only proposals without changing authority.
import { dirname } from 'node:path';
import { ADMIN_CATEGORIES } from './administrative.js';
import { readDiagnosticRegistry } from './public-view.js';
import type { HitlLayer } from '../../policy/hitl-types.js';
import type { HostProject } from './schema-types.js';
export function manualPolicyRepair(layers: HitlLayer[]): string {
  const view = readDiagnosticRegistry();
  const edits = layers.flatMap(layer => {
    const categories = layer.policy?.tiers?.administrative?.categories;
    if (!categories) return [`Edit ${layer.source}: define the administrative tier with explicit threshold, maxLifetimeSeconds, maxUses and categories ${JSON.stringify(ADMIN_CATEGORIES)}; retain every existing field.`];
    const missing = ADMIN_CATEGORIES.filter(c => !categories.includes(c));
    if (!missing.length) return [];
    const consumers = view?.registry.projects.filter(p => p.ceilingPreimages.some(s => s.sourcePath === layer.source)).map(p => p.id).sort() ?? [];
    return [`${consumers.length ? `Captured consumers ${consumers.join(', ')}. Prepare a --value-file candidate for the ordinary all-consumer config writer. ` : 'Edit '}${layer.source}, JSON pointer /authorization/hitl/tiers/administrative/categories: before ${JSON.stringify(categories)}; after ${JSON.stringify([...categories, ...missing])}. Append only the missing categories; retain threshold/maxLifetimeSeconds/maxUses/deny/requireReview and every other field.`];
  });
  return [...edits, 'No AIWG write has occurred. If root/delegation additions are required, prepare them with aiwg verify trust draft next; independently sign the exact exported bytes. Rerun the complete filled adopt --dry-run after review.'].join('\n');
}
export function policyRenewalArgv(project: HostProject, layers: HitlLayer[], now = new Date().toISOString()): string[] {
  const time = Date.parse(now), argv = ['aiwg', 'config', 'set', '--key', 'authorization.hitl', '--renew-policy-review'];
  for (const layer of layers) {
    const policy = layer.policy, source = project.ceilingPreimages.find(s => s.sourcePath === layer.source);
    if (!policy || !source || time < Date.parse(policy.expiresAt) && time - Date.parse(policy.reviewedAt) < policy.maxAgeSeconds * 1000) continue;
    const expires = new Date(time + Math.min(policy.maxAgeSeconds * 1000, 20 * 86400000)).toISOString();
    argv.push('--target', dirname(dirname(layer.source)), '--reviewed-at', now, '--expires-at', expires, '--expected-policy-digest', source.digest);
  }
  argv.push('--dry-run'); return argv;
}
