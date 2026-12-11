// Real grant/ledger/trust fixtures; all keys and settings live under temp HOME.
import { writeAiwgConfig } from '../../src/config/aiwg-config.js';
import { ensureAuthorization } from '../../src/policy/hitl-config.js';
import { administrativeAction } from '../../src/policy/admin-action.js';
import { prepareAuthorizationGrant, recordConfirmedAuthorizationGrant, type GrantProposal } from '../../src/policy/authorization-capture.js';
import { adminConsumerFixture } from './admin-consumers.js';
import { adminPolicy } from './admin-adoption.js';
import { authorizationRoot, installAuthorizationRoot } from '../fixtures/effects/authorization-trust.js';

export async function breakGlassFixture(roots: string[]) {
  const f = await adminConsumerFixture(roots, false);
  const policy = adminPolicy();
  policy.tiers = { ...policy.tiers, 'break-glass': { categories: ['admin.rule.write', 'admin.policy.write'],
    threshold: 1, maxUses: 3, notifications: [{ type: 'webhook', url: 'https://notify.example.test/emergency', secretEnv: 'AIWG_BREAK_GLASS_TEST_SECRET' }] } } as typeof policy.tiers;
  policy.deny = [{ categories: ['admin.rule.write'] }];
  ensureAuthorization(f.config).hitl = policy;
  await writeAiwgConfig(f.project, f.config);
  const root = authorizationRoot(['break-glass']);
  const installed = await installAuthorizationRoot(f.project, root, f.ledger.now());
  const action = await administrativeAction(f.project, 'admin.rule.write', `sha256:${'a'.repeat(64)}`, ['rules/emergency.md']);
  const proposal: GrantProposal = { tier: 'break-glass', reason: 'Repair a blocked policy', actionDigest: action.inputDigest,
    delegationRef: 'operator-standard', categories: [action.category], targets: [action.target!], environments: ['local'],
    resources: ['rules/**'], verbs: ['write'], maxImpact: 'medium', maxUses: 3,
    expiresAt: new Date(Date.now() + 600_000).toISOString() };
  const prepare = (change: Partial<GrantProposal> = {}) => prepareAuthorizationGrant(f.project, { ...proposal, ...change }, { id: 'human', sessionId: 'native-session' });
  const issue = async () => {
    const prepared = await prepare();
    const recorded = await recordConfirmedAuthorizationGrant(f.project, prepared.grant, 'native-break-glass-event',
      { action: 'accept', content: { confirm: 'confirm' } });
    return { ...recorded, ...prepared };
  };
  return { ...f, root, installed, action, proposal, prepare, issue };
}
