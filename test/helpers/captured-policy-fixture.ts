// Build two enrolled consumers of a shared policy in the isolated A5 account.
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installHostRegistryUnitAccount } from './host-registry-account.mjs';
import { authorizationRoot, signedRoot } from '../fixtures/effects/authorization-trust.js';
import { testKey } from '../unit/effects/helpers.js';
import { LedgerSigningKey, staticKeyProvider } from '../../src/effects/keys.js';
import { openEffectLedger, initLedgerKeyring } from '../../src/effects/ledger.js';
import { bootstrapTrustRoot, canonicalJson, sha256 } from '../../src/security/artifact-trust.js';
import { registryKeysCommand } from '../../src/cli/handlers/effect-registry.js';
import { byteDigest } from '../../src/effects/host-registry/inventory.js';
import { readRegistry } from '../../src/effects/host-registry/store.mjs';
import { expect, vi } from 'vitest';
import { grantFixture } from '../fixtures/effects/build-grant-fixtures.js';
import { recordAuthorizationGrant } from '../../src/effects/authorization-store.js';
import { effectSession, openLedger } from '../../src/effects/host.js';
import type { AuthorizationGrantV2 } from '../../src/effects/authorization-grant.js';
import type { HostPlan } from '../../src/effects/host-registry/schema-types.js';
import { prepareAuthorizationGrant, recordConfirmedAuthorizationGrant } from '../../src/policy/authorization-capture.js';
import type { PreparedOperation } from '../../src/effects/host-registry/operation.js';
const key = new LedgerSigningKey(testKey('a'));
function config(policy: unknown, effects?: object) { return { version: '1', ...(effects ? { effects } : {}), authorization: { version: '1', default_effect: 'deny', resources: {}, permissions: {}, roles: {}, assignments: [], hitl: policy } }; }
export async function capturedPolicyFixture() {
  let home: string, parent: string, restore: () => void;
  home = fs.mkdtempSync(join(tmpdir(), 'shared-policy-')); restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true }); vi.stubEnv('AIWG_CONFIG', join(home, '.config/aiwg'));
  parent = join(home, 'workspace'); fs.mkdirSync(join(parent, '.aiwg'), { recursive: true, mode: 0o700 });
  const now = Date.now(), policy = { version: '1', enabled: true, reviewedAt: new Date(now - 60000).toISOString(), expiresAt: new Date(now + 86400000).toISOString(), maxAgeSeconds: 2592000,
    profiles: {}, deny: [], requireReview: [], tiers: { administrative: { threshold: 1, maxUses: 1, maxLifetimeSeconds: 3600, categories: ['admin.policy.write', 'admin.delegation.write', 'admin.effect-keys.write'] } } };
  fs.writeFileSync(join(parent, '.aiwg/aiwg.config'), JSON.stringify({ ...config(policy), primaryOnly: 'preserve primary' }, null, 3), { mode: 0o600 });
  const copies = join(home, 'policy copies'); fs.mkdirSync(copies, { mode: 0o700 });
  fs.writeFileSync(join(parent, '.aiwg-location'), copies, { mode: 0o600 });
  fs.writeFileSync(join(copies, 'aiwg.config'), JSON.stringify({ copyOnly: 'preserve different copy', ...config(policy) }, null, 1), { mode: 0o600 });
  const path = join(home, 'key'); fs.writeFileSync(path, testKey('a').export({ type: 'pkcs8', format: 'der' }).toString('base64'), { mode: 0o600 });
  const root = signedRoot(authorizationRoot(['standard', 'administrative']));
  for (const project of ['a', 'b']) {
    const workspace = join(parent, project); fs.mkdirSync(join(workspace, '.aiwg/security'), { recursive: true, mode: 0o700 });
    const raw = Buffer.from(JSON.stringify(config(policy, { tenant: 'local', project, keyProvider: { type: 'file', path } })));
    fs.writeFileSync(join(workspace, '.aiwg/aiwg.config'), raw, { mode: 0o600 });
    const rootPath = join(workspace, '.aiwg/security/artifact-trust-root.json'), statePath = join(workspace, '.aiwg/security/artifact-trust-state.json');
    fs.writeFileSync(rootPath, root, { mode: 0o600 }); fs.writeFileSync(statePath, canonicalJson(bootstrapTrustRoot(root, sha256(root)).state), { mode: 0o600 });
    await initLedgerKeyring(openEffectLedger({ projectDir: workspace, scope: { tenant: 'local', project, subsystem: 'custom' }, writer: 'legacy', keyProvider: staticKeyProvider(testKey('a')) }));
    const view = project === 'a' ? null : await readRegistry();
    const result = await registryKeysCommand({ cwd: workspace, args: ['keys', 'adopt', '--workspace', workspace, '--tenant', 'local', '--project', project, '--expected-config-digest', byteDigest(raw), '--expected-registry-digest', view?.digest ?? 'absent',
      '--trust', 'existing', '--trust-root', rootPath, '--trust-state', statePath, '--expected-root-sha256', sha256(root), '--expected-root-version', '1', '--subsystem', 'review', '--dormant', '--subsystem', 'job', '--dormant', '--subsystem', 'delivery', '--dormant',
      '--subsystem', 'custom', '--id', `legacy-${project}`, '--kind', 'file', '--path', path, '--expected-keyid', key.keyid, '--interactive', '--format', 'json'] } as any, {}, { confirm: async () => {} });
    expect(result?.exitCode, result?.message).toBe(0);
  }
  return { home, parent, restore };
}

export async function approveCapturedPolicy(parent: string, plan: HostPlan, digest: string, only = ['a', 'b']) {
  const view = await readRegistry();
  for (const affected of plan.affectedProjects) {
    const project = view.registry.projects.find(project => project.id === affected.projectId)!;
    if (!only.includes(project.project)) continue;
    const now = new Date().toISOString();
    const grant: AuthorizationGrantV2 = { ...grantFixture(), apiVersion: 'authorization-grant.aiwg.io/v2', tier: 'administrative', grantId: `policy-${project.project}`, keyId: key.keyid,
      signer: { keyId: key.keyid, principal: 'operator@example.test' }, delegationRef: 'operator-standard', actionDigest: digest, createdAt: now, expiresAt: new Date(Date.now() + 120000).toISOString(),
      constraints: { ...grantFixture().constraints, conditions: [], maxUses: 1, maxImpact: 'medium' },
      scope: { categories: ['admin.policy.write'], targets: [`repo:${project.project}`, `workspace:${project.workspace.path}`, `workspace:${parent}`], environments: ['local'], verbs: ['write'], resources: affected.resources } };
    await recordAuthorizationGrant(openLedger(await effectSession(project.workspace.path, 'custom')), grant);
  }
}

export async function approveCapturedRenewal(prepared: PreparedOperation) {
  for (const affected of prepared.plan.affectedProjects) {
    const project = prepared.view!.registry.projects.find(p => p.id === affected.projectId)!;
    const proposal = await prepareAuthorizationGrant(project.workspace.path, { tier: 'administrative', categories: ['admin.policy.write'], verbs: ['write'],
      targets: [`repo:${project.project}`], environments: ['local'], resources: affected.resources, maxImpact: 'medium', maxUses: 1,
      actionDigest: (await import('../../src/effects/host-registry/operation.js')).objectDigest(prepared.plan), delegationRef: 'operator-standard', expiresAt: new Date(Date.now() + 120000).toISOString() }, { id: 'operator', sessionId: 'synthetic' });
    expect(proposal.question.split('\n')[0]).toBe('Renew policy review');
    await recordConfirmedAuthorizationGrant(project.workspace.path, proposal.grant, 'confirmation', { action: 'accept', content: { confirm: 'confirm' } });
  }
}
