import { dirname } from 'node:path';
import { projectAiwgPath } from '../config/project-artifacts.js';
// Readiness checks the renewal descriptor through the real resolver without enabling a temporal waiver.
import { resolveHitlAuthorization, hitlDigest } from './hitl.js';
import { validateShape } from '../effects/host-registry/schema.mjs';
import type { HostProject } from '../effects/host-registry/schema-types.js';
import type { HitlAction, HitlContext } from './hitl-types.js';
const prospective = new WeakMap<HitlAction, string>();
export function isRenewalReadiness(action: HitlAction, context: { layers: HitlContext['layers']; now: string }): boolean {
  return prospective.get(action) === hitlDigest({ layers: context.layers, now: context.now });
}
export function resolveRenewalReadiness(base: HitlAction, context: HitlContext, project: HostProject) {
  const sources = context.layers.flatMap(layer => {
    const policy = layer.policy, source = project.ceilingPreimages.find(s => s.sourcePath === layer.source);
    if (!policy || !source) return [];
    return [{ source: { sourceId: source.sourceId, sourcePath: source.sourcePath, beforeDigest: source.digest,
      copyPaths: project.ceilingPreimages.filter(s => s.sourcePath !== source.sourcePath && s.sourcePath === projectAiwgPath(dirname(dirname(source.sourcePath)), 'aiwg.config')).map(s => s.sourcePath) },
      beforeReviewedAt: policy.reviewedAt, beforeExpiresAt: policy.expiresAt, afterReviewedAt: context.now,
      afterExpiresAt: new Date(Date.parse(context.now) + policy.maxAgeSeconds * 1000).toISOString() }];
  });
  const renewal = { preparedAt: context.now, sources };
  validateShape('policyRenewal', renewal);
  const action = { ...base, projectId: project.id, policyRenewal: renewal };
  prospective.set(action, hitlDigest({ layers: context.layers, now: context.now }));
  try { return resolveHitlAuthorization(action, context); } finally { prospective.delete(action); }
}
