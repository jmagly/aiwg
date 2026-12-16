import { installAccountSigning } from '../../helpers/account-signing.js';
// Real signed grants, receipts and one-use consumption on the config apply boundary.
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyConfig, readAiwgConfig, writeAiwgConfig } from '../../../src/config/aiwg-config.js';
import { applyWorkerAdoption, proposeWorkerAdoption } from '../../../src/config/worker-adoption.js';
import { main } from '../../../src/config/cli.js';
import { loadHitlLayers } from '../../../src/policy/hitl-config.js';
import { recordHitlAuthorization } from '../../../src/policy/hitl-receipt.js';
import { consumeHitlAuthorization } from '../../../src/policy/hitl-consume.js';
import { explainAuthorization } from '../../../src/policy/authorization-operations.js';
import { administrativeAction, requireAdministrativeAction } from '../../../src/policy/admin-action.js';
import { prepareAuthorizationGrant, recordConfirmedAuthorizationGrant } from '../../../src/policy/authorization-capture.js';
import { effectSession, openLedger } from '../../../src/effects/host.js';
import { readAuthorizationGrants } from '../../../src/effects/authorization-store.js';
import { authorizationRoot, installAuthorizationRoot } from '../../fixtures/effects/authorization-trust.js';
import { rotateKey } from '../../../src/effects/ledger.js';
import { LedgerSigningKey, staticKeyProvider } from '../../../src/effects/keys.js';
import { testKey, testKeySeedHex } from '../effects/helpers.js';
import { adminPolicy } from '../../helpers/admin-adoption.js';

const roots: string[] = [];
const resources = ['.aiwg/aiwg.config', 'models.json'];
const confirmation = { action: 'accept', content: { confirm: 'confirm' } };
async function fixture(threshold = 1) {
  const root = await mkdtemp(join(tmpdir(), 'aiwg-admin-')); roots.push(root);
  for (const dir of ['install/agentic/code/frameworks/sdlc-complete/config', 'user']) await mkdir(join(root, dir), { recursive: true });
  vi.stubEnv('HOME', join(root, 'user'));
  vi.stubEnv('AIWG_HOME', join(root, 'install')); vi.stubEnv('AIWG_CONFIG', join(root, 'user'));
  installAccountSigning(testKeySeedHex('a'));
  vi.stubEnv('AIWG_ARTIFACTS_PATH', join(root, '.aiwg'));
  const policy = adminPolicy(); policy.tiers.administrative.threshold = threshold; policy.tiers.administrative.maxUses = 1;
  await writeFile(join(root, 'install/agentic/code/frameworks/sdlc-complete/config/models-v2.json'), JSON.stringify({ version: '2.0', defaults: { provider: 'codex', tier: 'standard' }, tiers: {}, providers: {} }));
  await writeAiwgConfig(root, { ...emptyConfig(), providers: ['codex'], parallelism: { worker_dispatch: true, worker_mode: 'managed' },
    authorization: { version: '1', default_effect: 'deny', resources: {}, permissions: {}, roles: {}, assignments: [], hitl: policy } });
  await writeFile(join(root, 'models.json'), JSON.stringify({ defaults: { workerSelection: {} } }));
  const proposal = await proposeWorkerAdoption(root, { parallelism: { worker_dispatch: true, worker_mode: 'managed', max_parallel_subagents: 2 } });
  const ledger = openLedger(await effectSession(root, 'custom'));
  await installAuthorizationRoot(root, authorizationRoot(['administrative']), ledger.now());
  return { root, proposal, ledger };
}
async function prepare(root: string, digest: string, scopeResources = resources) {
  const action = await administrativeAction(root, 'admin.config.apply', digest, scopeResources);
  return prepareAuthorizationGrant(root, { tier: 'administrative', actionDigest: digest, delegationRef: 'operator-standard',
    categories: [action.category], targets: [`repo:${action.repo}`], environments: ['local'], resources: action.resources,
    verbs: ['apply'], maxImpact: 'medium', expiresAt: new Date(Date.now() + 600_000).toISOString() }, { id: 'human', sessionId: 'native-session' });
}
async function approve(root: string, digest: string, scopeResources = resources) {
  const prepared = await prepare(root, digest, scopeResources);
  const result = await recordConfirmedAuthorizationGrant(root, prepared.grant, 'native-event', confirmation);
  return result.grantId;
}
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

describe('administrative config adoption', () => {
  it('escalates without a grant and names a supplied grant digest mismatch without applying', async () => {
    const f = await fixture();
    await expect(applyWorkerAdoption(f.root, f.proposal)).rejects.toThrow('administrative-grant-missing');
    await expect(applyWorkerAdoption(f.root, f.proposal, { digest: `sha256:${'f'.repeat(64)}` })).rejects.toThrow('administrative-digest-mismatch');
    const grantId = await approve(f.root, `sha256:${'f'.repeat(64)}`);
    await expect(applyWorkerAdoption(f.root, f.proposal, { grantId })).rejects.toThrow('administrative-digest-mismatch');
    expect((await readAiwgConfig(f.root))?.parallelism?.activation).toBeUndefined();
  });
  it.each(['--grant', '--authorize'])('applies via %s with a signed receipt linking the grant', async flag => {
    const f = await fixture(); const grantId = await approve(f.root, f.proposal.digest);
    const action = await administrativeAction(f.root, 'admin.config.apply', f.proposal.digest, resources);
    expect(await explainAuthorization(f.root, action)).toMatchObject({ decision: 'auto-authorized', matchingGrant: { grant: { grantId } }, nearestGrant: null });
    const file = join(f.root, 'review.json'); await writeFile(file, JSON.stringify(f.proposal));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await main(['set', '--project', '--target', f.root, '--apply', file, flag, flag === '--grant' ? grantId : f.proposal.digest]);
    expect((await readAiwgConfig(f.root))?.parallelism?.activation?.revision).toBe(1);
    const { readdir } = await import('node:fs/promises');
    const dir = join(f.root, '.aiwg/effects/authorization');
    const receipt = JSON.parse(await readFile(join(dir, (await readdir(dir))[0]), 'utf8'));
    expect(receipt).toMatchObject({ tier: 'administrative', decision: 'auto-authorized', authorizationGrant: { grantId }, action: { inputDigest: f.proposal.digest } });
    await expect(requireAdministrativeAction(f.root, 'admin.config.apply', f.proposal.digest, resources, { grantId })).rejects.toThrow('already-used');
  });
  it('requires the exact scope of every written compatibility config copy', async () => {
    const f = await fixture(); const config = (await readAiwgConfig(f.root))!;
    const corpus = join(f.root, 'corpus'); await mkdir(corpus);
    vi.stubEnv('AIWG_ARTIFACTS_PATH', corpus); await writeAiwgConfig(f.root, config);
    await installAuthorizationRoot(f.root, authorizationRoot(['administrative']), f.ledger.now());
    const proposal = await proposeWorkerAdoption(f.root, { parallelism: { worker_dispatch: true, worker_mode: 'managed', max_parallel_subagents: 2 } });
    const shortGrant = await approve(f.root, proposal.digest);
    await expect(applyWorkerAdoption(f.root, proposal, { grantId: shortGrant }, { regenerate: async () => {} })).rejects.toThrow('descriptor-mismatch');
    const grantId = await approve(f.root, proposal.digest, [...resources, 'corpus/aiwg.config']);
    await applyWorkerAdoption(f.root, proposal, { grantId }, { regenerate: async () => {} });
    expect(await readFile(join(corpus, 'aiwg.config'), 'utf8')).toBe(await readFile(join(f.root, '.aiwg/aiwg.config'), 'utf8'));
  });
  it('refuses compatibility writes outside the descriptor project boundary', async () => {
    const f = await fixture(); const config = (await readAiwgConfig(f.root))!;
    const corpus = await mkdtemp(join(tmpdir(), 'aiwg-admin-external-')); roots.push(corpus);
    vi.stubEnv('AIWG_ARTIFACTS_PATH', corpus); await writeAiwgConfig(f.root, config);
    await installAuthorizationRoot(f.root, authorizationRoot(['administrative']), f.ledger.now());
    const proposal = await proposeWorkerAdoption(f.root, { parallelism: { worker_dispatch: true, worker_mode: 'managed', max_parallel_subagents: 2 } });
    const grantId = await approve(f.root, proposal.digest); const before = await readFile(join(corpus, 'aiwg.config'), 'utf8');
    await expect(applyWorkerAdoption(f.root, proposal, { grantId }, { regenerate: async () => {} })).rejects.toThrow('administrative-resource-outside-project');
    expect(await readFile(join(corpus, 'aiwg.config'), 'utf8')).toBe(before);
    expect((await readAiwgConfig(f.root))?.parallelism?.activation).toBeUndefined();
  });
  it('refreshes the administrative clock under the consumption lock', async () => {
    const f = await fixture(); const grantId = await approve(f.root, f.proposal.digest);
    const action = await administrativeAction(f.root, 'admin.config.apply', f.proposal.digest, resources);
    const context = { now: f.ledger.now(), layers: (await loadHitlLayers(f.root)).layers, grantId };
    const receipt = await recordHitlAuthorization(f.ledger, action, context);
    expect(receipt.resolution.decision).toBe('auto-authorized');
    const grant = (await readAuthorizationGrants(f.ledger)).grants.find(g => g.grant.grantId === grantId)!.grant;
    vi.spyOn(f.ledger, 'now').mockReturnValue(grant.expiresAt);
    const consumed = await consumeHitlAuthorization(f.ledger, action, context, { file: receipt.file, effectId: receipt.intent.effectId });
    expect(consumed.decision).toBe('escalate');
    expect(consumed.reason).toContain('expired');
  });
  it('one of two required signatures is insufficient', async () => {
    const f = await fixture(2); const grantId = await approve(f.root, f.proposal.digest);
    await expect(applyWorkerAdoption(f.root, f.proposal, { grantId })).rejects.toThrow('administrative-threshold-not-met:1/2');
    expect((await readAiwgConfig(f.root))?.parallelism?.activation).toBeUndefined();
  });
  it('consumes two real independent delegated approvals and serializes competing dispatches', async () => {
    const f = await fixture(2); const root = authorizationRoot(['administrative']);
    const bob = new LedgerSigningKey(testKey('b'));
    root.signed.identities.push({ id: 'bob', independenceGroup: 'operator', kind: 'public-key', algorithm: 'ed25519', publicKey: bob.publicKey });
    root.signed.delegations[0].keyIds.push('bob');
    await installAuthorizationRoot(f.root, root, f.ledger.now());
    const grantId = await approve(f.root, f.proposal.digest);
    await rotateKey(f.ledger, staticKeyProvider(testKey('b')));
    installAccountSigning(testKeySeedHex('b'));
    await approve(f.root, f.proposal.digest);
    await expect(requireAdministrativeAction(f.root, 'admin.config.apply', f.proposal.digest, resources, { grantId })).rejects.toThrow('threshold-not-met:1/2');
    root.signed.identities.find(p => p.id === 'bob')!.independenceGroup = 'bob';
    await installAuthorizationRoot(f.root, root, f.ledger.now());
    const outcomes = await Promise.allSettled([1, 2].map(() => requireAdministrativeAction(f.root, 'admin.config.apply', f.proposal.digest, resources, { grantId })));
    const successes = outcomes.filter(r => r.status === 'fulfilled');
    expect(successes.length).toBeLessThanOrEqual(1);
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') expect(String(outcome.reason)).toMatch(/already-used|authorization-ledger-invalid/);
    }
    const authorized = successes.length ? (successes[0] as PromiseFulfilledResult<any>).value
      : await requireAdministrativeAction(f.root, 'admin.config.apply', f.proposal.digest, resources, { grantId });
    expect(authorized.authorizationGrants).toHaveLength(2);
    await expect(requireAdministrativeAction(f.root, 'admin.config.apply', f.proposal.digest, resources, { grantId })).rejects.toThrow('already-used');
  });
  it.each([undefined, { action: 'accept' }, { action: 'accept', content: { confirm: true } }, { action: 'decline', content: { confirm: 'confirm' } }])('does not record without native confirmation: %j', async result => {
    const f = await fixture(); const prepared = await prepare(f.root, f.proposal.digest);
    expect(prepared.question).toContain(f.proposal.digest);
    expect(prepared.grant.constraints.maxUses).toBe(1);
    await expect(recordConfirmedAuthorizationGrant(f.root, prepared.grant, 'claimed-event', result)).rejects.toThrow('Native confirmation required');
    expect((await readAuthorizationGrants(f.ledger)).grants).toEqual([]);
  });
  it('rejects administrative requests beyond policy lifetime or use ceilings', async () => {
    const f = await fixture(); const action = await administrativeAction(f.root, 'admin.config.apply', f.proposal.digest, resources);
    const proposal = { tier: 'administrative' as const, actionDigest: f.proposal.digest, delegationRef: 'operator-standard',
      categories: [action.category], targets: [`repo:${action.repo}`], environments: ['local'], resources,
      verbs: ['apply'], maxImpact: 'medium' as const, expiresAt: new Date(Date.now() + 7200_000).toISOString() };
    await expect(prepareAuthorizationGrant(f.root, proposal, { id: 'human', sessionId: 's' })).rejects.toMatchObject({
      name: 'AuthorizationExpiryError', reason: 'expires-at-over-limit', maxLifetimeSeconds: 3600,
      hostTime: expect.any(String), maximumExpiresAt: expect.any(String),
      message: expect.stringContaining('expiresAt exceeds the allowed maximum lifetime'),
    });
    await expect(prepareAuthorizationGrant(f.root, { ...proposal, expiresAt: new Date(Date.now() + 600_000).toISOString(), maxUses: 2 }, { id: 'human', sessionId: 's' })).rejects.toThrow('Administrative use ceiling exceeded');
  });
  it('missing CLI values and unsigned standing authorization refuse headlessly', async () => {
    const f = await fixture(); const file = join(f.root, 'review.json'); await writeFile(file, JSON.stringify(f.proposal));
    await expect(main(['set', '--project', '--target', f.root, '--apply', file, '--grant'])).rejects.toThrow('single value');
    await expect(main(['set', '--project', '--target', f.root, '--apply', file])).rejects.toThrow('administrative-grant-missing');
    await expect(main(['set', '--project', '--target', f.root, '--apply', file, '--grant', 'one', '--authorize', f.proposal.digest])).rejects.toThrow('one authorization selector');
    await expect(main(['set', '--project', '--target', f.root, '--recover'])).rejects.toThrow('administrative-grant-missing');
    await expect(main(['set', '--project', '--target', f.root, '--recover', '--grant', 'missing'])).rejects.toThrow('No interrupted apply');
    await expect(main(['set', '--project', '--target', f.root, '--recover', '--authorize', f.proposal.digest])).rejects.toThrow('No interrupted apply');
    await expect(main(['set', '--project', '--target', f.root, '--recover', '--grant', 'one', '--authorize', f.proposal.digest])).rejects.toThrow('Recovery requires exactly one authorization');
    await expect(main(['set', '--project', '--target', f.root, '--propose', file, '--grant', 'one'])).rejects.toThrow('Use --propose FILE');
    const standing = join(f.root, 'standing.json');
    await writeFile(standing, JSON.stringify({ project: f.root, revision: 0, fields: ['/parallelism'] }));
    await expect(main(['set', '--project', '--target', f.root, '--recover', '--standing-authorization', standing])).rejects.toThrow('No interrupted apply');
    await expect(applyWorkerAdoption(f.root, f.proposal, { project: f.root, revision: 0, fields: ['/parallelism'] })).rejects.toThrow('administrative-grant-missing');
  });
});
