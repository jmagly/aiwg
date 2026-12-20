// Protected, immutable previews preserve attempt IDs and candidates for later --authorize or --grant execution.
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { accountPaths, checkedAncestors, checkedFile, atomicPublish, digest } from './files.mjs';
import { canonicalBytes, parseProtectedJson } from './json.mjs';
import { validateShape, validateRegistry } from './schema.mjs';
import { assertSigningBoundary } from './environment.mjs';
import { readJevRegistry } from './store.mjs';
import { objectDigest, type PreparedOperation } from './operation.js';
import { recheckRebind, } from './rebind-validation.js';
import { verifyRebindSources } from './rebind.js';
import { verifyEnrollmentSource } from './enrollment.js';
import { verifyRegisteredRecord } from './registration-routing.js';
import { verifyInitSource } from './init.js';
import { recheckLoadedOperation } from './proposal-recheck.js';
import type { HostPlan, HostProposal } from './schema-types.js';
export function persistOperationProposal(prepared: PreparedOperation): HostProposal | null {
  if (!prepared.view || prepared.plan.operation === 'adopt') return null;
  assertSigningBoundary();
  validateShape('plan', prepared.plan); validateRegistry(prepared.registry);
  if (prepared.files.length > 32 || canonicalBytes(prepared.plan).length > 1024 * 1024 || canonicalBytes(prepared.registry).length > 1024 * 1024) throw new Error('PROPOSAL_TRANSACTION_LIMIT');
  const paths = accountPaths(); checkedAncestors(paths.security, paths.account.uid, paths.security);
  const parent = join(paths.security, 'proposals');
  try { mkdirSync(parent, { mode: 0o700 }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  checkedAncestors(parent, paths.account.uid, parent);
  const directory = join(parent, objectDigest(prepared.plan).slice(7));
  try { mkdirSync(directory, { mode: 0o700 }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  checkedAncestors(directory, paths.account.uid, directory);
  const publish = (name: string, bytes: Buffer) => {
    const path = join(directory, name);
    try { if (!checkedFile(path, paths.account.uid, 32 * 1024 * 1024).equals(bytes)) throw new Error('PROPOSAL_PREIMAGE_CONFLICT'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; atomicPublish(path, bytes, paths.account.uid); }
  };
  const bytes = canonicalBytes(prepared.plan);
  publish('registry-before.json', prepared.view.bytes); publish('registry-after.json', canonicalBytes(prepared.registry));
  for (let index = 0; index < prepared.files.length; index++) for (const side of ['before', 'after'] as const) {
    const bytes = prepared.files[index][side]; if (bytes) publish(`${index}-${side}`, bytes);
  }
  // Plan appears last; incomplete orphan metadata cannot be selected by its digest.
  publish('plan.json', bytes);
  return { kind: 'admin-plan', operatorPath: join(directory, 'plan.json'), digest: digest(bytes), byteLength: bytes.length };
}
export async function loadOperationProposal(planDigest: string): Promise<PreparedOperation> {
  assertSigningBoundary();
  if (!/^sha256:[a-f0-9]{64}$/.test(planDigest)) throw new Error('INVALID_PLAN_DIGEST');
  const paths = accountPaths(), directory = join(paths.security, 'proposals', planDigest.slice(7));
  checkedAncestors(directory, paths.account.uid, directory);
  const plan = validateShape<HostPlan>('plan', parseProtectedJson(checkedFile(join(directory, 'plan.json'), paths.account.uid)));
  if (objectDigest(plan) !== planDigest) throw new Error('PROPOSAL_DIGEST_MISMATCH');
  if (Date.now() - Date.parse(plan.createdAt) > 900_000 || Date.parse(plan.createdAt) > Date.now()) throw new Error('PROPOSAL_EXPIRED');
  if (!['install', 'update', 'repair-state', 'repin', 'init', 'retire', 'unenroll', 'policy-renew', 'policy-write', 'enroll', 'rebind', 'register'].includes(plan.operation)) throw new Error('UNSUPPORTED_PROPOSAL_OPERATION');
  const before = checkedFile(join(directory, 'registry-before.json'), paths.account.uid), after = checkedFile(join(directory, 'registry-after.json'), paths.account.uid);
  if (digest(before) !== plan.registryBefore || digest(after) !== plan.registryAfter) throw new Error('PROPOSAL_REGISTRY_DIGEST_MISMATCH');
  const registry = validateRegistry(parseProtectedJson(after)), old = validateRegistry(parseProtectedJson(before));
  const view = await readJevRegistry();
  if (!view || view.digest !== plan.registryBefore) throw new Error('REGISTRY_CAS_CONFLICT');
  const project = registry.projects.find(project => project.id === plan.projectId) ?? old.projects.find(project => project.id === plan.projectId);
  if (!project) throw new Error('PROPOSAL_PROJECT_MISSING');
  const files = plan.publications.map((file, index) => {
    const load = (side: 'before' | 'after', expected: string | null) => {
      if (expected === null) return null;
      const bytes = checkedFile(join(directory, `${index}-${side}`), paths.account.uid, 32 * 1024 * 1024);
      if (digest(bytes) !== expected) throw new Error('PROPOSAL_FILE_DIGEST_MISMATCH'); return bytes;
    };
    return { path: file.path, before: load('before', file.beforeDigest), after: load('after', file.afterDigest) };
  });
  const prepared: PreparedOperation = { plan, registry, project, view, files, recheck: async () => recheckLoadedOperation(prepared) };
  if (plan.operation === 'register') prepared.beforeCommit = () => verifyRegisteredRecord(prepared);
  if (plan.operation === 'enroll') prepared.beforeCommit = () => verifyEnrollmentSource(prepared);
  if (plan.operation === 'rebind') { prepared.recheck = () => recheckRebind(prepared); prepared.beforeCommit = () => verifyRebindSources(prepared); }
  if (plan.operation === 'init') prepared.beforeCommit = () => verifyInitSource(prepared);
  await prepared.recheck(); return prepared;
}
