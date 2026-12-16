import { assertRenewalPreparation } from './renewal-preparation.js';
// First-adopt time renewal changes exactly two timestamp strings in each physical config independently.
import { dirname } from 'node:path';
import type { AiwgConfig } from '../../config/aiwg-config.js';
import { getConfigPath } from '../../config/control-config-path.js';
import { projectAiwgPath } from '../../config/project-artifacts.js';
import { parsePublicJson, utcDate } from '../../security/trust-public-io.js';
import { canonicalJson } from '../../security/artifact-trust.js';
import { validateHitlPolicy } from '../../policy/hitl-validation.js';
import { validateShape } from './schema.mjs';
import { optionalPublic, byteDigest } from './inventory.js';
import type { HostPreEnrollmentAdminRepair, HostRegistry } from './schema-types.js';
import type { HitlLayer, HitlPolicy } from '../../policy/hitl-types.js';
import type { MutationFile } from './operation.js';
export function assertFinalRenewalDates(appendix: HostPreEnrollmentAdminRepair): void {
  const now = Date.now();
  if (utcDate(appendix.renewal.preparedAt) > now + 300_000 || now - utcDate(appendix.renewal.preparedAt) > 900_000) throw new Error('RENEWAL_PROPOSAL_EXPIRED');
  for (const source of appendix.renewal.sources) {
    const reviewed = utcDate(source.afterReviewedAt);
    if (reviewed < utcDate(source.beforeReviewedAt) || reviewed > utcDate(appendix.renewal.preparedAt) + 300_000) throw new Error('RENEWAL_FINAL_DATE_WINDOW: prepare fresh operator dates and native approvals');
  }
}
export function applyAdoptionAppendix(file: string, workspace: string, configDigest: string, layers: HitlLayer[], registry: HostRegistry,
  captured: Map<string, Buffer | null>, files: MutationFile[]): { appendix: HostPreEnrollmentAdminRepair; layers: HitlLayer[] } {
  const bytes = optionalPublic(file); if (!bytes) throw new Error('RENEWAL_APPENDIX_MISSING');
  const appendix = validateShape<HostPreEnrollmentAdminRepair>('preEnrollmentAdminRepair', parsePublicJson(bytes));
  assertRenewalPreparation(bytes);
  captured.set(file, bytes);
  if (appendix.workspace !== workspace || appendix.expectedConfigDigest !== configDigest) throw new Error('RENEWAL_WORKSPACE_PREIMAGE_CONFLICT');
  assertFinalRenewalDates(appendix);
  const result = structuredClone(layers), seen = new Set<string>();
  for (const row of appendix.renewal.sources) {
    const source = row.source;
    const index = layers.findIndex(layer => layer.source === source.sourcePath);
    const root = dirname(dirname(source.sourcePath));
    if (index < 0 || source.sourcePath !== getConfigPath(root) || seen.has(source.sourcePath)) throw new Error('RENEWAL_UNCAPTURED_SOURCE');
    seen.add(source.sourcePath);
    const copy = projectAiwgPath(root, 'aiwg.config');
    const expectedCopies = copy !== source.sourcePath && optionalPublic(copy) ? [copy] : [];
    if (canonicalJson(source.copyPaths) !== canonicalJson(expectedCopies)) throw new Error('RENEWAL_COPY_BINDING_CONFLICT');
    const consumers = registry.projects.filter(project => project.ceilingPreimages.some(preimage => [source.sourcePath, ...source.copyPaths].includes(preimage.sourcePath)));
    if (consumers.length) throw new Error(`PRE_ADOPT_SHARED_POLICY_REFUSED: ${source.sourcePath}; consumers ${consumers.map(p => p.id).sort().join(', ')}`);
    const primary = optionalPublic(source.sourcePath);
    if (!primary || byteDigest(primary) !== source.beforeDigest) throw new Error('RENEWAL_POLICY_PREIMAGE_CONFLICT');
    const policy = layers[index].policy;
    if (!policy || !policy.enabled || validateHitlPolicy(policy).length || policy.reviewedAt !== row.beforeReviewedAt || policy.expiresAt !== row.beforeExpiresAt) throw new Error('RENEWAL_POLICY_NON_TIME_INVALID');
    const reviewed = utcDate(row.afterReviewedAt), expires = utcDate(row.afterExpiresAt);
    if (reviewed < utcDate(policy.reviewedAt) || expires <= utcDate(policy.expiresAt) || expires <= Date.now() || expires <= reviewed
      || expires > reviewed + policy.maxAgeSeconds * 1000) throw new Error('RENEWAL_DATE_BOUNDS_INVALID');
    for (const path of [source.sourcePath, ...source.copyPaths]) {
      const before = optionalPublic(path); if (!before) throw new Error('RENEWAL_COPY_MISSING');
      const config = parsePublicJson(before, 1024 * 1024) as AiwgConfig;
      if (canonicalJson(config.authorization?.hitl) !== canonicalJson(policy)) throw new Error('RENEWAL_COPY_POLICY_DIFFERS');
      const candidate = structuredClone(config);
      const candidatePolicy = candidate.authorization!.hitl! as HitlPolicy;
      candidatePolicy.reviewedAt = row.afterReviewedAt; candidatePolicy.expiresAt = row.afterExpiresAt;
      captured.set(path, before);
      files.push({ path, before, after: Buffer.from(canonicalJson(candidate) + '\n') });
    }
    result[index].policy!.reviewedAt = row.afterReviewedAt; result[index].policy!.expiresAt = row.afterExpiresAt;
  }
  for (const layer of result) if (layer.policy && (Date.now() >= utcDate(layer.policy.expiresAt)
    || Date.now() - utcDate(layer.policy.reviewedAt) >= layer.policy.maxAgeSeconds * 1000)) throw new Error(`RENEWAL_OMITTED_LAPSED_SOURCE: ${layer.source}`);
  return { appendix, layers: result };
}
