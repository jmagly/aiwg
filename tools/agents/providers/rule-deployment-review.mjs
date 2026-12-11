// Describe a retained, sealed stage without promoting or replacing its lease.
import path from 'node:path';
import { planOwner, planSeal, snapshotPreimages } from './rule-deployment-state.mjs';

/** Hashes describe the retained staged bytes, including binary resources.
 * Callers must retain this session until authorization and promotion; a newly
 * prepared stage is a different plan, even if its arguments are identical. */
export function describeRuleDeploymentPlan(plan) {
  if (!planOwner(plan)) throw new Error('Unowned or modified rule deployment plan');
  if (JSON.stringify(snapshotPreimages(plan.staged.map(item => item.path))) !== JSON.stringify(plan.staged)) {
    throw new Error('Staged provider output changed');
  }
  const logical = file => {
    const mapping = [...plan.mappings].sort((a, b) => b.to.length - a.to.length)
      .find(item => file === item.to || file.startsWith(`${item.to}${path.sep}`));
    return mapping ? path.join(mapping.from, path.relative(mapping.to, file))
      : file === plan.stage || file.startsWith(`${plan.stage}${path.sep}`)
        ? path.join(plan.target, path.relative(plan.stage, file)) : file;
  };
  const outputs = new Map();
  const visit = (file, state) => {
    if (state.kind === 'directory') {
      outputs.set(logical(file), { path: logical(file), kind: state.kind, mode: state.mode });
      for (const [name, child] of state.entries) visit(path.join(file, name), child);
    } else outputs.set(logical(file), { path: logical(file), ...state });
  };
  for (const staged of plan.staged) visit(staged.path, staged.state);
  // Return data only: no cleanup leases, temporary path capabilities or mutable
  // references to the prepared plan can escape through the review surface.
  return structuredClone({
    version: 1,
    target: plan.target,
    // Promotion interprets staged text through these exact substitutions.
    // Bind that interpretation without exposing scratch locations or leases.
    normalizationDigest: `sha256:${planSeal({ stage: plan.stage, snapshotRoot: plan.snapshotRoot,
      mappings: plan.mappings.map(({ from, to }) => ({ from, to })), sourceMappings: plan.sourceMappings })}`,
    outputs: [...outputs.values()].sort((a, b) => a.path.localeCompare(b.path)),
    preimages: plan.preimages,
    anchors: plan.anchors,
    roots: plan.mappings.map(item => ({ path: item.from, before: item.before })),
    rootNames: plan.rootNames,
    workspaceDirs: plan.workspaceDirs,
    contextWrites: plan.contextWrites.map(logical),
    corpusRoot: plan.corpusRoot,
    sourcePaths: plan.sourceMappings.map(item => item.from),
  });
}
