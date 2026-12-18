// Synthetic approval for transaction-only adoption tests; authorization is tested separately.
import { dirname, isAbsolute, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import { access, realpath } from 'node:fs/promises';
import { runWorkerMaintenance } from '../../src/config/worker-write.js';
import { projectAiwgPath } from '../../src/config/project-artifacts.js';
import { effectSession, openLedger } from '../../src/effects/host.js';
import { initLedgerKeyring } from '../../src/effects/ledger.js';
import { recordAuthorizationGrant } from '../../src/effects/authorization-store.js';
import { authorizationRoot, installAuthorizationRoot } from '../fixtures/effects/authorization-trust.js';
import { administrativeAction } from '../../src/policy/admin-action.js';
import { hitlPolicyVersion } from '../../src/policy/hitl.js';
import { loadHitlLayers } from '../../src/policy/hitl-config.js';
import { grantFixture } from '../fixtures/effects/build-grant-fixtures.js';
import { applyWorkerAdoption as apply, recoverWorkerAdoption as recover,
  type WorkerProposal, type AdoptionAuthority, type AdoptionOptions } from '../../src/config/worker-adoption.js';

export const adminPolicy = () => ({ version: '1' as const, enabled: true, reviewedAt: new Date().toISOString(),
  maxAgeSeconds: 86400, expiresAt: new Date(Date.now() + 86400_000).toISOString(), profiles: {}, deny: [], requireReview: [],
  tiers: { administrative: { categories: ['admin.config.apply', 'admin.config.recover'], maxLifetimeSeconds: 3600, threshold: 1, maxUses: 100 } } });
const approvals = new Map<string, Promise<string>>();
export function approveAdoption(project: string, digest: string, category = 'admin.config.apply'): Promise<string> {
  const key = `${project}:${category}:${digest}`;
  if (!approvals.has(key)) approvals.set(key, runWorkerMaintenance(() => recordApproval(project, digest, category)));
  return approvals.get(key)!;
}
async function recordApproval(project: string, digest: string, category: string) {
  const ledger = openLedger(await effectSession(project, 'custom'));
  try { await access(projectAiwgPath(project, 'security/artifact-trust-root.json')); }
  catch { await installAuthorizationRoot(project, authorizationRoot(['administrative']), ledger.now()); }
  const resources = [...new Set(['.aiwg/aiwg.config', 'models.json', relative(project, projectAiwgPath(project, 'aiwg.config')).split('\\').join('/')])];
  const action = await administrativeAction(project, category, digest, resources);
  await initLedgerKeyring(ledger);
  const keyId = (await ledger.signerIdentity()).keyid;
  const workspaces = new Set([await realpath(project)]);
  for (const layer of (await loadHitlLayers(project)).layers) {
    if (isAbsolute(layer.source)) workspaces.add(await realpath(dirname(dirname(layer.source))));
  }
  const grant = { ...grantFixture(), apiVersion: 'authorization-grant.aiwg.io/v2', tier: 'administrative',
    grantId: `grant-${randomUUID()}`, keyId, delegationRef: 'operator-standard', signer: { keyId, principal: 'operator@example.test' },
    scope: { categories: [action.category], targets: [`repo:${action.repo}`, ...[...workspaces].map(p => `workspace:${p}`)],
      environments: ['local'], resources: action.resources, verbs: [action.verb!] },
    constraints: { ...grantFixture().constraints, maxImpact: 'medium', maxUses: 100, conditions: [] },
    actionDigest: digest, createdAt: ledger.now(), expiresAt: new Date(Date.now() + 600_000).toISOString(),
    policyVersion: hitlPolicyVersion((await loadHitlLayers(project)).layers) };
  await recordAuthorizationGrant(ledger, grant);
  return grant.grantId;
}
export async function applyWorkerAdoption(project: string, proposal: WorkerProposal, authority?: AdoptionAuthority, options?: AdoptionOptions) {
  if (authority) await approveAdoption(project, proposal.digest).catch(() => {});
  return apply(project, proposal, authority, options);
}
export async function recoverWorkerAdoption(project: string, authority: AdoptionAuthority, options?: AdoptionOptions) {
  if ('digest' in authority && /^sha256:[a-f0-9]{64}$/.test(authority.digest)) await approveAdoption(project, authority.digest, 'admin.config.recover').catch(() => {});
  return recover(project, authority, options);
}
