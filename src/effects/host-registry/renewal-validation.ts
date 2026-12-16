// Validate date-only renewal against each physical accepted preimage and the complete consumer closure.
import { dirname, join } from 'node:path';
import { canonicalJson } from '../../security/artifact-trust.js';
import { parsePublicJson, utcDate } from '../../security/trust-public-io.js';
import type { AiwgConfig } from '../../config/aiwg-config.js';
import { getConfigPath } from '../../config/control-config-path.js';
import { validateHitlPolicy } from '../../policy/hitl-validation.js';
import { hitlDigest } from '../../policy/hitl.js';
import { accountPaths, checkedFile, digest } from './files.mjs';
import { canonicalBytes } from './json.mjs';
import { optionalPublic } from './inventory.js';
import type { FrozenPlan } from './frozen-plan.js';
export function validateRenewal(material: FrozenPlan, now: string, live = true, _final = true) {
  const { plan, before, after, files } = material, renewal = plan.renewal, time = utcDate(now);
  if (plan.operation !== 'policy-renew' || !renewal || plan.categories.join() !== 'admin.policy.write'
    || plan.registryBefore !== digest(canonicalBytes(before)) || plan.registryAfter !== digest(canonicalBytes(after))) throw new Error('INVALID_RENEWAL_OPERATION');
  if (time < utcDate(plan.createdAt) || time - utcDate(plan.createdAt) > 900_000
    || utcDate(renewal.preparedAt) > utcDate(plan.createdAt) + 300_000) throw new Error('RENEWAL_PROPOSAL_EXPIRED');
  const paths = new Set<string>(), uid = accountPaths().account.uid;
  for (const row of renewal.sources) {
    const source = row.source, path = source.sourcePath;
    if (path !== getConfigPath(dirname(dirname(path))) || paths.has(path)) throw new Error('RENEWAL_SOURCE_INVALID');
    const primary = files.find(file => file.path === path);
    if (!primary?.before || digest(primary.before) !== source.beforeDigest) throw new Error('RENEWAL_SOURCE_DIGEST_MISMATCH');
    const bindings = before.projects.flatMap(p => p.ceilingPreimages).filter(s => s.sourcePath === path);
    if (!bindings.length || bindings.some(s => s.sourceId !== source.sourceId || s.digest !== source.beforeDigest)
      || source.copyPaths.some(copy => !before.projects.some(p => p.ceilingPreimages.some(s => s.sourcePath === path) && p.ceilingPreimages.some(s => s.sourcePath === copy)))) throw new Error('RENEWAL_SOURCE_BINDING_MISMATCH');
    const policy = (parsePublicJson(primary.before) as AiwgConfig).authorization?.hitl;
    if (!policy?.enabled || validateHitlPolicy(policy).length || policy.reviewedAt !== row.beforeReviewedAt
      || policy.expiresAt !== row.beforeExpiresAt) throw new Error('RENEWAL_NON_TIME_POLICY_INVALID');
    const reviewed = utcDate(row.afterReviewedAt), expires = utcDate(row.afterExpiresAt);
    if (reviewed < utcDate(policy.reviewedAt)
      || reviewed > utcDate(renewal.preparedAt) + 300_000 || expires <= time || expires <= utcDate(policy.expiresAt)
      || expires <= reviewed || expires > reviewed + policy.maxAgeSeconds * 1000) throw new Error('RENEWAL_FINAL_DATE_WINDOW');
    for (const filePath of [path, ...source.copyPaths]) {
      if (paths.has(filePath)) throw new Error('RENEWAL_DUPLICATE_SOURCE'); paths.add(filePath);
      const write = files.find(file => file.path === filePath);
      if (!write?.before || !write.after) throw new Error('RENEWAL_COPY_MISSING');
      const old = parsePublicJson(write.before) as AiwgConfig, candidate = parsePublicJson(write.after) as AiwgConfig;
      if (canonicalJson(old.authorization?.hitl) !== canonicalJson(policy)
        || candidate.authorization?.hitl?.reviewedAt !== row.afterReviewedAt || candidate.authorization.hitl.expiresAt !== row.afterExpiresAt) throw new Error('RENEWAL_COPY_POLICY_DIFFERS');
      const expected = structuredClone(old); expected.authorization!.hitl!.reviewedAt = row.afterReviewedAt; expected.authorization!.hitl!.expiresAt = row.afterExpiresAt;
      if (canonicalJson(expected) !== canonicalJson(candidate)) throw new Error('RENEWAL_NON_TIME_DIFF');
      if (live && !optionalPublic(filePath)?.equals(write.before)) throw new Error('RENEWAL_PREIMAGE_CHANGED');
    }
  }
  const consumers = before.projects.filter(p => p.ceilingPreimages.some(s => paths.has(s.sourcePath)));
  if (!consumers.length || hitlDigest(consumers.map(p => p.id).sort()) !== hitlDigest(plan.affectedProjects.map(p => p.projectId).sort())) throw new Error('RENEWAL_CONSUMER_CLOSURE_CHANGED');
  for (const project of consumers) {
    const next = after.projects.find(p => p.id === project.id), affected = plan.affectedProjects.find(p => p.projectId === project.id)!;
    if (!next || affected.beforeRecordDigest !== hitlDigest(project) || affected.afterRecordDigest !== hitlDigest(next)
      || affected.categories.join() !== 'admin.policy.write') throw new Error('RENEWAL_RECORD_MISMATCH');
    const resources = project.ceilingPreimages.filter(s => paths.has(s.sourcePath)).map(s => `host:effect-policy:${s.sourceId}`).sort();
    if (hitlDigest(resources) !== hitlDigest(affected.resources)) throw new Error('RENEWAL_RESOURCE_MISMATCH');
    const expected = structuredClone(project);
    for (const source of expected.ceilingPreimages) {
      const snapshot = checkedFile(join(accountPaths().security, 'policies', `${source.digest.slice(7)}.json`), uid);
      if (digest(snapshot) !== source.digest || live && !optionalPublic(source.sourcePath)?.equals(snapshot)) throw new Error('RENEWAL_ACCEPTED_PREIMAGE_CHANGED');
      const policy = (parsePublicJson(snapshot) as AiwgConfig).authorization?.hitl;
      if (!policy?.enabled || validateHitlPolicy(policy).length) throw new Error('RENEWAL_NON_TIME_POLICY_INVALID');
      const write = files.find(file => file.path === source.sourcePath);
      if (!write && (time >= utcDate(policy.expiresAt) || time - utcDate(policy.reviewedAt) >= policy.maxAgeSeconds * 1000)) throw new Error(`RENEWAL_OMITTED_LAPSED_SOURCE: ${source.sourcePath}`);
      if (write) {
        if (!paths.has(write.path) || !write.before?.equals(snapshot) || !write.after) throw new Error('RENEWAL_UNCAPTURED_SOURCE');
        source.digest = digest(write.after);
        const copy = files.find(file => file.path === join(accountPaths().security, 'policies', `${source.digest.slice(7)}.json`));
        if (!copy?.after?.equals(write.after)) throw new Error('RENEWAL_SNAPSHOT_MISSING');
      }
    }
    if (hitlDigest(expected) !== hitlDigest(next)) throw new Error('RENEWAL_AUTHORITY_DIFF');
  }
  const expected = structuredClone(before); expected.revision++;
  expected.projects = expected.projects.map(p => after.projects.find(n => n.id === p.id && consumers.some(c => c.id === p.id)) ?? p);
  if (hitlDigest(expected) !== hitlDigest(after)) throw new Error('RENEWAL_REGISTRY_NON_TIME_DIFF');
  const snapshots = new Set(consumers.flatMap(p => after.projects.find(n => n.id === p.id)!.ceilingPreimages.map(s => join(accountPaths().security, 'policies', `${s.digest.slice(7)}.json`))));
  if (files.some(file => !paths.has(file.path) && !snapshots.has(file.path))) throw new Error('RENEWAL_UNRELATED_PUBLICATION');
  return { createdAt: plan.createdAt, consumers, paths };
}
