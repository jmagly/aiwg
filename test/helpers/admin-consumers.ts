import { writeCliTestAccount } from './cli-test-account.mjs';
import { installAccountSigning } from './account-signing.js';
// Real native-confirmation capture with synthetic offline keys and temp HOME only.
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { vi } from 'vitest';
import { emptyConfig, writeAiwgConfig } from '../../src/config/aiwg-config.js';
import { ensureAuthorization } from '../../src/policy/hitl-config.js';
import type { HitlAction } from '../../src/policy/hitl-types.js';
import { prepareAuthorizationGrant, recordConfirmedAuthorizationGrant } from '../../src/policy/authorization-capture.js';
import { effectSession, openLedger } from '../../src/effects/host.js';
import { authorizationRoot, installAuthorizationRoot } from '../fixtures/effects/authorization-trust.js';
import { testKeySeedHex } from '../unit/effects/helpers.js';
import { adminPolicy } from './admin-adoption.js';

export async function adminConsumerFixture(roots: string[], enabled = true) {
  const project = await mkdtemp(join(tmpdir(), 'aiwg-admin-consumers-')); roots.push(project);
  await mkdir(join(project, 'user'));
  vi.stubEnv('HOME', join(project, 'user'));
  vi.stubEnv('AIWG_CONFIG', join(project, 'user'));
  vi.stubEnv('AIWG_ARTIFACTS_PATH', join(project, '.aiwg'));
  installAccountSigning(testKeySeedHex('a'));
  const config = emptyConfig();
  if (enabled) {
    const policy = adminPolicy(); policy.tiers.administrative.maxUses = 1;
    policy.tiers.administrative.categories = ['admin.rule.write', 'admin.policy.write', 'admin.delegation.write'];
    ensureAuthorization(config).hitl = policy;
  }
  await writeAiwgConfig(project, config);
  const ledger = openLedger(await effectSession(project, 'custom'));
  const root = authorizationRoot(['administrative', 'standard']);
  if (enabled) await installAuthorizationRoot(project, root, ledger.now());
  const accountFile = writeCliTestAccount(project, testKeySeedHex('a'));
  return { project, config, root, ledger, accountFile };
}

export async function nativeAdminApproval(project: string, action: HitlAction) {
  const prepared = await prepareAuthorizationGrant(project, { tier: 'administrative', actionDigest: action.inputDigest!,
    delegationRef: 'operator-standard', categories: [action.category], targets: [action.target!],
    environments: ['local'], resources: action.resources, verbs: [action.verb!], maxImpact: 'medium',
    expiresAt: new Date(Date.now() + 600_000).toISOString() }, { id: 'human', sessionId: 'native-session' });
  return recordConfirmedAuthorizationGrant(project, prepared.grant, 'native-event',
    { action: 'accept', content: { confirm: 'confirm' } });
}

export async function writePolicyInput(project: string, policy: unknown) {
  const file = join(project, 'policy.json'); await writeFile(file, JSON.stringify(policy)); return file;
}
