// Read exact protected proposal bytes without running callbacks, signing, or publishing metadata.
import { join } from 'node:path';
import { accountPaths, checkedFile, digest } from './files.mjs';
import { parseProtectedJson } from './json.mjs';
import { validateShape, validateRegistry } from './schema.mjs';
import { hitlDigest } from '../../policy/hitl.js';
import type { HostPlan } from './schema-types.js';
export function readFrozenPlan(planDigest: string) {
  if (!/^sha256:[a-f0-9]{64}$/.test(planDigest)) throw new Error('INVALID_PLAN_DIGEST');
  const paths = accountPaths(), directory = join(paths.security, 'proposals', planDigest.slice(7));
  const read = (name: string) => checkedFile(join(directory, name), paths.account.uid, 32 * 1024 * 1024);
  const plan = validateShape<HostPlan>('plan', parseProtectedJson(read('plan.json')));
  if (hitlDigest(plan) !== planDigest) throw new Error('PROPOSAL_DIGEST_MISMATCH');
  const load = (side: 'before' | 'after') => {
    const bytes = read(`registry-${side}.json`);
    if (digest(bytes) !== (side === 'before' ? plan.registryBefore : plan.registryAfter)) throw new Error('PROPOSAL_REGISTRY_DIGEST_MISMATCH');
    return validateRegistry(parseProtectedJson(bytes));
  };
  const before = load('before'), after = load('after');
  const files = plan.publications.map((file, index) => {
    const load = (side: 'before' | 'after', expected: string | null) => {
      if (expected === null) return null;
      const bytes = read(`${index}-${side}`);
      if (digest(bytes) !== expected) throw new Error('PROPOSAL_FILE_DIGEST_MISMATCH'); return bytes;
    };
    return { path: file.path, before: load('before', file.beforeDigest), after: load('after', file.afterDigest) };
  });
  return { plan, before, after, files };
}
export type FrozenPlan = ReturnType<typeof readFrozenPlan>;
