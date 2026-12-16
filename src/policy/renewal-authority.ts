import { isRenewalReadiness } from './renewal-readiness.js';
// A renewal waiver is derived from protected bytes for this exact descriptor, never a context flag.
import { join } from 'node:path';
import { readFrozenPlan, type FrozenPlan } from '../effects/host-registry/frozen-plan.js';
import { validateRenewal } from '../effects/host-registry/renewal-validation.js';
import { accountPaths, checkedFile, digest } from '../effects/host-registry/files.mjs';
import { readPublicHostContext } from '../security/trust-host-read.mjs';
import { parsePublicJson } from '../security/trust-public-io.js';
import { hitlDigest, resolveHitlAuthorization } from './hitl.js';
import type { HitlAction, HitlContext, HitlLayer } from './hitl-types.js';
import type { AiwgConfig } from '../config/aiwg-config.js';
const recovery = new WeakMap<HitlAction, { material: FrozenPlan; layersDigest: string; now: string }>();
export function protectedRenewal(action: HitlAction, layers: HitlLayer[], now: string) {
  if (!action.policyRenewal) return null;
  if (isRenewalReadiness(action, { layers, now })) return null;
  const retained = recovery.get(action);
  const material = retained?.material ?? readFrozenPlan(action.inputDigest!);
  const { plan, before } = material;
  const checked = validateRenewal(material, now, !retained);
  if (hitlDigest(action.policyRenewal) !== hitlDigest(plan.renewal) || action.inputDigest !== hitlDigest(plan)
    || action.category !== 'admin.policy.write' || action.verb !== 'write' || action.environment !== 'local') throw new Error('RENEWAL_DESCRIPTOR_MISMATCH');
  const project = checked.consumers.find(p => p.id === action.projectId && p.project === action.repo && plan.affectedProjects.some(a => a.projectId === p.id
    && hitlDigest(a.resources) === hitlDigest(action.resources)));
  if (!project || action.target !== `repo:${project.project}`) throw new Error('RENEWAL_CONSUMER_MISMATCH');
  if (retained) {
    if (retained.now !== now || retained.layersDigest !== hitlDigest(layers)) throw new Error('RENEWAL_RECOVERY_CONTEXT_CHANGED');
  } else {
    const context = readPublicHostContext(project.workspace.path, true)!;
    if (context.digest !== plan.registryBefore || hitlDigest(context.registry) !== hitlDigest(before)) throw new Error('RENEWAL_REGISTRY_CHANGED');
  }
  for (const layer of layers) {
    const source = project.ceilingPreimages.find(s => s.sourcePath === layer.source);
    if (!source) throw new Error('RENEWAL_UNCAPTURED_LAYER');
    const snapshot = checkedFile(join(accountPaths().security, 'policies', `${source.digest.slice(7)}.json`), accountPaths().account.uid);
    if (digest(snapshot) !== source.digest || hitlDigest((parsePublicJson(snapshot) as AiwgConfig).authorization?.hitl) !== hitlDigest(layer.policy)) throw new Error('RENEWAL_LAYER_CHANGED');
  }
  // Every primary governing source is present; compatibility copies are separately checked above.
  if (project.ceilingPreimages.some(s => s.sourcePath.endsWith('/.aiwg/aiwg.config') && !layers.some(l => l.source === s.sourcePath))) throw new Error('RENEWAL_LAYER_OMITTED');
  return { createdAt: plan.createdAt };
}
export function renewalForDigest(inputDigest: string) {
  if (!inputDigest) return null;
  try { const material = readFrozenPlan(inputDigest); return material.plan.operation === 'policy-renew' ? material : null; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}
export function resolveFrozenRenewal(action: HitlAction, context: HitlContext, material: FrozenPlan) {
  validateRenewal(material, context.now, false);
  recovery.set(action, { material, now: context.now, layersDigest: hitlDigest(context.layers) });
  try { return resolveHitlAuthorization(action, context); } finally { recovery.delete(action); }
}
export function renewalQuestion(plan: FrozenPlan['plan']): string {
  return ['Renew policy review', ...plan.renewal!.sources.map(row => `${row.source.sourcePath}: reviewedAt ${row.beforeReviewedAt} -> ${row.afterReviewedAt}; expiresAt ${row.beforeExpiresAt} -> ${row.afterExpiresAt}.`),
    `Affected projects: ${plan.affectedProjects.map(p => p.projectId).sort().join(', ')}. Plan digest: ${hitlDigest(plan)}.`].join('\n');
}
