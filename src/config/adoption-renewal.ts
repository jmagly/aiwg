import { retainRenewalPreparation } from '../effects/host-registry/renewal-preparation.js';
// Prepare an inert date-only appendix; acceptance must recheck every source and host preimage.
import { existsSync } from 'node:fs';
import { getConfigPath, type AiwgConfig } from './aiwg-config.js';
import { projectAiwgPath } from './project-artifacts.js';
import { loadHitlLayers } from '../policy/hitl-config.js';
import { canonicalJson } from '../security/artifact-trust.js';
import { parsePublicJson } from '../security/trust-public-io.js';
import { validateHitlPolicy } from '../policy/hitl-validation.js';
import { assertSigningBoundary } from '../effects/host-registry/environment.mjs';
import { readJevRegistry } from '../effects/host-registry/store.mjs';
import { validateShape } from '../effects/host-registry/schema.mjs';
import { utcDate } from '../security/trust-public-io.js';
import type { HostPreEnrollmentAdminRepair, HostRenewalSource } from '../effects/host-registry/schema-types.js';
import { renewalConfig, renewalDirectory, renewalFile, optionalRenewalFile, renewalDigest } from './adoption-renewal-inputs.js';
export interface AdoptionRenewalSource {
  /** First target is the workspace; subsequent targets must be its governing layers. */
  target: string;
  reviewedAt: string;
  expiresAt: string;
  expectedPolicyDigest: string;
}
export interface PreparedAdoptionRenewal {
  preparedAt: string;
  appendix: HostPreEnrollmentAdminRepair;
}
export async function prepareAdoptionRenewal(sources: AdoptionRenewalSource[]): Promise<PreparedAdoptionRenewal> {
  assertSigningBoundary();
  if (!sources.length || sources.length > 32) throw new Error('Supply 1–32 complete renewal source groups');
  const preparedAt = new Date().toISOString(), now = utcDate(preparedAt);
  const workspace = renewalDirectory(sources[0].target);
  const view = await readJevRegistry();
  const captured = new Map<string, Buffer>();
  const missingCopies = new Set<string>(), routing = new Map<string, string>();
  const read = (file: string): Buffer => {
    const bytes = renewalFile(file);
    if (captured.has(file) && !captured.get(file)!.equals(bytes)) throw new Error(`Renewal preimage changed: ${file}`);
    captured.set(file, bytes);
    return bytes;
  };
  const load = () => loadHitlLayers(workspace, {
    readConfig: async root => {
      const file = getConfigPath(root), copy = projectAiwgPath(root, 'aiwg.config');
      if (!existsSync(file) && !existsSync(copy)) return null;
      if (!existsSync(file)) throw new Error(`Migrate renewal policy to fixed control path: ${file}`);
      const bytes = read(file);
      if (copy !== file) {
        const copyBytes = optionalRenewalFile(copy);
        if (copyBytes && canonicalJson((parsePublicJson(copyBytes) as AiwgConfig).authorization?.hitl ?? null) !== canonicalJson((parsePublicJson(bytes) as AiwgConfig).authorization?.hitl ?? null)) throw new Error(`Renewal compatibility copy differs: ${copy}`);
      }
      return renewalConfig(file) as AiwgConfig;
    },
    readText: async file => read(file).toString('utf8'),
  });
  const { layers } = await load();
  const workspaceConfig = read(getConfigPath(workspace));
  const seen = new Set<string>(), renewalSources: HostRenewalSource[] = [];
  for (const source of sources) {
    const root = renewalDirectory(source.target), file = getConfigPath(root);
    if (seen.has(file)) throw new Error(`Duplicate renewal source: ${file}`);
    seen.add(file);
    const layer = layers.find(layer => layer.source === file);
    if (!layer?.policy) throw new Error(`Renewal target is not a governing policy: ${file}`);
    const policy = layer.policy;
    if (validateHitlPolicy(policy).length || !policy.enabled) throw new Error(`Renewal cannot repair disabled or invalid policy: ${file}`);
    const bytes = read(file), beforeDigest = renewalDigest(bytes);
    if (source.expectedPolicyDigest !== beforeDigest) throw new Error(`Renewal policy digest mismatch: ${file}`);
    const copy = projectAiwgPath(root, 'aiwg.config'), copyPaths: string[] = [];
    routing.set(root, copy);
    if (copy !== file) {
      const copyBytes = optionalRenewalFile(copy);
      if (copyBytes) {
        if (canonicalJson((parsePublicJson(copyBytes) as AiwgConfig).authorization?.hitl ?? null) !== canonicalJson((parsePublicJson(bytes) as AiwgConfig).authorization?.hitl ?? null)) throw new Error(`Renewal compatibility copy differs: ${copy}`);
        captured.set(copy, copyBytes); copyPaths.push(copy);
      } else missingCopies.add(copy);
    }
    const consumers = view?.registry.projects.filter(project => project.ceilingPreimages.some(preimage =>
      [file, ...copyPaths].includes(preimage.sourcePath))).map(project => project.id).sort() ?? [];
    if (consumers.length) throw new Error(`PRE_ADOPT_SHARED_POLICY_REFUSED: ${file}; consumers: ${consumers.join(', ')}; use the existing config writer with every consumer's admin.policy.write authority`);
    const reviewed = utcDate(source.reviewedAt), expires = utcDate(source.expiresAt);
    if (reviewed > now + 300_000 || reviewed < utcDate(policy.reviewedAt)) throw new Error(`Invalid renewal reviewedAt: ${file}`);
    if (expires <= now || expires <= utcDate(policy.expiresAt) || expires <= reviewed
      || expires > reviewed + policy.maxAgeSeconds * 1000 || now - reviewed >= policy.maxAgeSeconds * 1000) {
      throw new Error(`Renewal must advance expiry within the unchanged review interval: ${file}`);
    }
    renewalSources.push({ source: { sourceId: `policy-${renewalDigest(Buffer.from(file)).slice(7, 63)}`,
      sourcePath: file, beforeDigest, copyPaths }, beforeReviewedAt: policy.reviewedAt,
      beforeExpiresAt: policy.expiresAt, afterReviewedAt: source.reviewedAt, afterExpiresAt: source.expiresAt });
  }
  for (const layer of layers) if (layer.policy) {
    const policy = layer.policy;
    if (validateHitlPolicy(policy).length || !policy.enabled) throw new Error(`Renewal cannot repair disabled or invalid policy: ${layer.source}`);
    if ((now >= utcDate(policy.expiresAt) || now - utcDate(policy.reviewedAt) >= policy.maxAgeSeconds * 1000)
      && !seen.has(layer.source)) throw new Error(`Renew every lapsed governing policy: ${layer.source}`);
  }
  const again = await load();
  if (JSON.stringify(again.layers) !== JSON.stringify(layers)) throw new Error('Renewal policy topology changed');
  for (const [file, bytes] of captured) if (!renewalFile(file).equals(bytes)) throw new Error(`Renewal preimage changed: ${file}`);
  for (const [root, copy] of routing) if (projectAiwgPath(root, 'aiwg.config') !== copy) throw new Error('Renewal copy routing changed');
  for (const file of missingCopies) if (optionalRenewalFile(file) !== null) throw new Error(`Renewal copy appeared: ${file}`);
  if ((await readJevRegistry())?.digest !== view?.digest) throw new Error('Renewal host preimage changed');
  const appendix: HostPreEnrollmentAdminRepair = { schemaVersion: 'aiwg.host-key-admin-repair.v1', workspace,
    expectedConfigDigest: renewalDigest(workspaceConfig), renewal: { preparedAt, sources: renewalSources } };
  validateShape('preEnrollmentAdminRepair', appendix);
  retainRenewalPreparation(Buffer.from(canonicalJson(appendix) + '\n'));
  return { preparedAt, appendix };
}
