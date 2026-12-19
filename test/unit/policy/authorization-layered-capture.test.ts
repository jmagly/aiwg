import { grantFixture } from '../../fixtures/effects/build-grant-fixtures.js';
import { withCapturePreparation } from '../../../src/policy/authorization-prepare-context.js';
import { readHostGrantContext } from '../../../src/effects/host-registry/grant-policy.js';
import { recordIntent } from '../../../src/effects/ledger.js';
// Nested real policies must remain issuable and bind exactly the current canonical workspace set.
import { mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { strictEnrollmentFixture } from '../../fixtures/effects/strict-enrollment.js';
import { authorizationRoot } from '../../fixtures/effects/authorization-trust.js';
import { prepareEnrollment } from '../../../src/effects/host-registry/enrollment.js';
import { parseRegistryArgs } from '../../../src/effects/host-registry/arguments.js';
import { digest } from '../../../src/effects/host-registry/files.mjs';
import { prepareAuthorizationGrant, recordConfirmedAuthorizationGrant } from '../../../src/policy/authorization-capture.js';
import { prepareRoleAuthorizationGrant } from '../../../src/policy/authorization-role-capture.js';
import { compileRoleBundle, roleAuthorityScope } from '../../../src/roles/bundle.js';
import { compileAccessRole } from '../../../src/roles/compile.js';
import { readAuthorizationGrants } from '../../../src/effects/authorization-store.js';
import { effectSession, openLedger } from '../../../src/effects/host.js';
import { writeCheckpoint } from '../../../src/effects/checkpoint.js';
import { exportAuthorizationBundle, verifyAuthorizationBundle } from '../../../src/effects/authorization-bundle.js';
import { memoryCheckpointSink } from '../../../src/effects/checkpoint-sinks.js';
import * as checkpointSinks from '../../../src/effects/checkpoint-sinks.js';
import { loadHitlLayers } from '../../../src/policy/hitl-config.js';
import { layeredWorkspaces, exactWorkspaceTargets, workspaceTargetsDigest } from '../../../src/policy/authorization-workspaces.js';
import { matchDurableAuthorization } from '../../../src/policy/hitl-durable.js';
import { testKey } from '../effects/helpers.js';
import { LedgerSigningKey } from '../../../src/effects/keys.js';
import * as seal from '../../../src/policy/authorization-strict-capture.js';
import { readRegistry } from '../../../src/effects/host-registry/store.mjs';
const cleanup: Array<() => void> = [];
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); cleanup.splice(0).forEach(fn => fn()); });
const accepted = { action: 'accept', content: { confirm: 'confirm' } };
const categories = ['admin.policy.write', 'admin.delegation.write', 'admin.effect-keys.write'];
async function setup(tier: 'standard' | 'administrative' | 'break-glass' = 'standard', role = false, nested = true) {
  const roleYaml = readFileSync('agentic/code/frameworks/ops-complete/templates/roles/research.yaml', 'utf8') + '    allowed_paths: [docs]\n';
  const assignment = { agent: 'researcher', repo: 'example/repo', environment: 'local' as const };
  const root = authorizationRoot([tier], 'approval');
  root.signed.identities.push({ id: 'routine', independenceGroup: 'routine', kind: 'public-key', algorithm: 'ed25519', publicKey: new LedgerSigningKey(testKey('a')).publicKey });
  if (role) root.signed.delegations[0].authorizationScope = roleAuthorityScope(compileAccessRole(roleYaml), assignment);
  const h = await strictEnrollmentFixture(root); cleanup.push(h.cleanup);
  vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg'));
  vi.spyOn(checkpointSinks, 'gitRefCheckpointSink').mockReturnValue(memoryCheckpointSink());
  const now = Date.now(), policy = { version: '1', enabled: true, reviewedAt: new Date(now - 1000).toISOString(),
    expiresAt: new Date(now + 86400000).toISOString(), maxAgeSeconds: 2592000, profiles: {}, deny: [], requireReview: [],
    ...(tier !== 'standard' ? { tiers: { [tier]: { threshold: 1, maxUses: 1, maxLifetimeSeconds: 3600, categories,
      ...(tier === 'break-glass' ? { notifications: [{ type: 'activity-log' }] } : {}) } } } : {}) };
  const paths = [join(h.workspace, '.aiwg/aiwg.config'), ...(nested ? [join(h.home, '.aiwg/aiwg.config')] : [])];
  mkdirSync(join(h.home, '.aiwg'), { mode: 0o700 });
  if (tier !== 'standard') { h.registry.projects[0].adminPolicy = 'grant-required'; mkdirSync(join(h.security, 'policies'), { mode: 0o700 }); }
  for (const [index, path] of paths.entries()) {
    const config = { ...(index === 0 ? JSON.parse(readFileSync(path, 'utf8')) : {}),
      authorization: { version: '1', default_effect: 'deny', resources: {}, permissions: {}, roles: {}, assignments: [], hitl: policy } };
    const bytes = Buffer.from(JSON.stringify(config)); writeFileSync(path, bytes, { mode: 0o600 });
    if (tier !== 'standard') {
      const hash = digest(bytes); writeFileSync(join(h.security, 'policies', `${hash.slice(7)}.json`), bytes, { mode: 0o600 });
      h.registry.projects[0].ceilingPreimages.push({ sourceId: `policy-${index}`, sourcePath: path, digest: hash });
    }
  }
  h.save();
  const args = await h.args(); args[args.indexOf('--tier') + 1] = tier;
  const enroll = async () => {
    args[args.indexOf('--expected-registry-digest') + 1] = (await readRegistry()).digest;
    return prepareEnrollment(parseRegistryArgs(args));
  };
  const capture = () => role ? prepareRoleAuthorizationGrant(h.workspace, { roleYaml, ...assignment, principal: 'operator@example.test', delegationRef: 'operator-standard', expiresAt: 'until-revoked' }, { id: 'human', sessionId: 'layered-role' })
    : prepareAuthorizationGrant(h.workspace, { tier, principal: 'operator@example.test', delegationRef: 'operator-standard',
      categories: [tier === 'standard' ? 'repo.read' : 'admin.effect-keys.write'], targets: ['repo:effects-project'], environments: ['local'],
      resources: [tier === 'standard' ? 'docs/guide' : 'host:effect-key-registry'], verbs: [tier === 'standard' ? 'read' : 'write'], maxImpact: 'low',
      expiresAt: new Date(Date.now() + 120000).toISOString(), ...(tier !== 'standard' ? { actionDigest: `sha256:${'b'.repeat(64)}`, reason: 'Emergency test' } : {}) }, { id: 'human', sessionId: 'layered' });
  return { h, root, tier, roleYaml, assignment, enroll, capture, ancestor: join(h.home, '.aiwg/aiwg.config'), policy };
}
it.each(['standard', 'administrative', 'break-glass', 'role'] as const)('issues a verified nested-config %s approval end to end', async kind => {
  const t = await setup(kind === 'role' ? 'standard' : kind, kind === 'role');
  const calls = vi.spyOn(LedgerSigningKey.prototype, 'sign');
  const prepared = await t.enroll(); expect(calls).not.toHaveBeenCalled(); await t.h.enroll(prepared);
  const { grant } = await t.capture();
  expect(grant.scope.targets.filter(s => s.startsWith('workspace:'))).toEqual([t.h.home, t.h.workspace].sort().map(p => `workspace:${p}`));
  await recordConfirmedAuthorizationGrant(t.h.workspace, grant, `event-${kind}`, accepted);
  const ledger = openLedger(await effectSession(t.h.workspace, 'custom'));
  const read = await readAuthorizationGrants(ledger);
  expect(read.rejected ?? []).toEqual([]); expect(read.grants).toHaveLength(1); expect(read.grants[0].grant.apiVersion).toBe('authorization-grant.aiwg.io/v3');
  if (kind === 'role') await expect(compileRoleBundle(ledger, t.roleYaml, t.assignment, grant.grantId)).resolves.toMatchObject({ grantId: grant.grantId });
  await writeCheckpoint(ledger);
  const bundle = await exportAuthorizationBundle(ledger, { grant: grant.grantId });
  const policy = { approvalPolicy: 'strict-independent' as const, workspace: t.h.workspace, workspaces: [t.h.home, t.h.workspace],
    ...(kind === 'role' ? { roleResource: `role:${compileAccessRole(t.roleYaml).digest}`, assignment: t.assignment } : {}) };
  expect(verifyAuthorizationBundle(bundle, t.root, ledger.now(), policy).status).toBe('verified');
  expect(verifyAuthorizationBundle(bundle, t.root, ledger.now(), { ...policy, workspaces: [t.h.workspace] }).status).not.toBe('verified');
});
it.each(['add', 'remove'] as const)('ceases matching when an ancestor config is %sed after issuance', async change => {
  const t = await setup('standard', false, change === 'remove'); await t.h.enroll(await t.enroll());
  const { grant } = await t.capture(); await recordConfirmedAuthorizationGrant(t.h.workspace, grant, `topology-${change}`, accepted);
  const ledger = openLedger(await effectSession(t.h.workspace, 'custom')), read = await readAuthorizationGrants(ledger);
  const action = { category: 'repo.read', repo: 'effects-project', environment: 'local', resources: ['docs/guide'], verb: 'read', reversible: true, impact: 'low' as const };
  const match = async () => matchDurableAuthorization(action, { ...read, uses: {}, workspaces: layeredWorkspaces(t.h.workspace, (await loadHitlLayers(t.h.workspace)).layers) }, Date.now(), (a, b) => a === b);
  expect((await match()).match).toBeDefined();
  if (change === 'remove') unlinkSync(t.ancestor);
  else writeFileSync(t.ancestor, JSON.stringify({ authorization: { version: '1', default_effect: 'deny', resources: {}, permissions: {}, roles: {}, assignments: [], hitl: t.policy } }), { mode: 0o600 });
  expect((await match()).nearest?.fields).toContain('workspace');
});
it('refuses activation when real capture preparation cannot be sealed, without signing or publishing', async () => {
  const t = await setup(), sign = vi.spyOn(LedgerSigningKey.prototype, 'sign');
  vi.spyOn(seal, 'sealNativeCapture').mockRejectedValue(new Error('synthetic-unsealable-layer'));
  await expect(t.enroll()).rejects.toThrow('STRICT_CAPTURE_PREFLIGHT_FAILED: operator@example.test/standard: synthetic-unsealable-layer');
  expect(sign).not.toHaveBeenCalled(); expect((await readRegistry()).registry.projects[0].approvalPolicy).toBe('legacy-bound');
});
it('refuses an enrolled tier with no live policy ceiling in the real preparer', async () => {
  const t = await setup('administrative');
  const path = join(t.h.workspace, '.aiwg/aiwg.config'), config = JSON.parse(readFileSync(path, 'utf8'));
  delete config.authorization.hitl.tiers;
  const bytes = Buffer.from(JSON.stringify(config)); writeFileSync(path, bytes);
  const hash = digest(bytes), preimage = t.h.registry.projects[0].ceilingPreimages[0]; preimage.digest = hash;
  writeFileSync(join(t.h.security, 'policies', `${hash.slice(7)}.json`), bytes, { mode: 0o600 }); t.h.save();
  await expect(t.enroll()).rejects.toThrow('STRICT_CAPTURE_PREFLIGHT_FAILED');
});
it('workspace bindings reject subsets, supersets, duplicates and reorderings', () => {
  const paths = ['/a', '/b'], targets = ['repo:example', 'workspace:/a', 'workspace:/b'];
  expect(exactWorkspaceTargets(targets, paths)).toBe(true);
  for (const wrong of [targets.slice(0, 2), [...targets, 'workspace:/c'], [...targets, 'workspace:/b'], [targets[0], targets[2], targets[1]]]) {
    expect(exactWorkspaceTargets(wrong, paths)).toBe(false);
  }
});

it.each(['subset', 'superset', 'reorder'] as const)('seal rejects an exact layered scope %s mutation', async mode => {
  const t = await setup(); await t.h.enroll(await t.enroll());
  const { grant } = await t.capture(), mutated = structuredClone(grant);
  if (mode === 'subset') mutated.scope.targets.pop();
  if (mode === 'superset') mutated.scope.targets.push('workspace:/extra');
  if (mode === 'reorder') mutated.scope.targets.reverse();
  const ledger = openLedger(await effectSession(t.h.workspace, 'custom'));
  await expect(seal.sealNativeCapture(ledger, mutated)).rejects.toThrow('STRICT_CAPTURE_EXACT_WORKSPACE_REQUIRED');
});
it('workspace proof digest binds every canonical layer', () => {
  expect(workspaceTargetsDigest(['workspace:/a', 'workspace:/b'])).not.toBe(workspaceTargetsDigest(['workspace:/a', 'workspace:/c']));
  expect(() => workspaceTargetsDigest(['workspace:/b', 'workspace:/a'])).toThrow('NONCANONICAL_WORKSPACE_TARGETS');
});

it.each(['missing key', 'wrong key', 'wrong selector', 'wrong scope'] as const)('preflight refuses an unusable routine source: %s', async mode => {
  const t = await setup(), sign = vi.spyOn(LedgerSigningKey.prototype, 'sign');
  const provider = t.h.registry.providers.find(p => p.id === 'routine')!;
  if (provider.kind !== 'file') throw new Error('software routine fixture required');
  if (mode === 'missing key') unlinkSync(provider.path);
  if (mode === 'wrong key') writeFileSync(provider.path, testKey('wrong-routine').export({ format: 'der', type: 'pkcs8' }).toString('base64'), { mode: 0o600 });
  const path = join(t.h.workspace, '.aiwg/aiwg.config'), config = JSON.parse(readFileSync(path, 'utf8'));
  if (mode === 'wrong selector') config.effects.keyProvider.ref = 'approval';
  if (mode === 'wrong scope') config.effects.project = 'other-project';
  writeFileSync(path, JSON.stringify(config));
  await expect(t.enroll()).rejects.toThrow('STRICT_CAPTURE_PREFLIGHT_FAILED');
  expect(sign).not.toHaveBeenCalled(); expect((await readRegistry()).registry.projects[0].approvalPolicy).toBe('legacy-bound');
});

it('preflight context forbids routine audit signing as well as approval signing', async () => {
  const t = await setup(), sign = vi.spyOn(LedgerSigningKey.prototype, 'sign');
  const ledger = openLedger(await effectSession(t.h.workspace, 'custom'));
  await expect(withCapturePreparation(t.h.workspace, readHostGrantContext(t.h.workspace, ledger.now()), () =>
    recordIntent(ledger, { kind: 'x.fixture.audit', target: 'x-fixture:audit', payloadDigest: `sha256:${'a'.repeat(64)}`, context: {} })))
    .rejects.toThrow('CAPTURE_PREFLIGHT_SIGNING_FORBIDDEN');
  expect(sign).not.toHaveBeenCalled();
});

it.each(['v1', 'v2'] as const)('legacy %s grant stops matching after ancestor removal in a non-strict project', async version => {
  const t = await setup();
  expect((await readRegistry()).registry.projects[0].approvalPolicy).toBe('legacy-bound');
  const grant = grantFixture(); grant.constraints.conditions = []; grant.expiresAt = 'until-revoked';
  grant.scope.targets = ['repo:example/repo', ...layeredWorkspaces(t.h.workspace, (await loadHitlLayers(t.h.workspace)).layers).map(path => `workspace:${path}`)];
  const value = version === 'v1' ? grant : { ...grant, apiVersion: 'authorization-grant.aiwg.io/v2' as const, tier: 'standard' as const,
    keyId: `sha256:${'d'.repeat(64)}`, delegationRef: 'operator-standard', signer: { keyId: `sha256:${'d'.repeat(64)}`, principal: 'operator@example.test' } };
  const action = { category: 'tracker.write', repo: 'example/repo', environment: 'development', resources: ['issues/1'], verb: 'create', reversible: true, impact: 'low' as const };
  const match = async () => matchDurableAuthorization(action, { grants: [{ grant: value, effectId: 'legacy-effect', recordedAt: grant.createdAt } as any],
    uses: {}, workspaces: layeredWorkspaces(t.h.workspace, (await loadHitlLayers(t.h.workspace)).layers) }, Date.now(), (pattern, path) => pattern === 'issues/**' && path === 'issues/1');
  expect((await match()).match).toBeDefined();
  unlinkSync(t.ancestor);
  expect((await match()).nearest?.fields).toContain('workspace');
});
