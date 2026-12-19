// Live reader gates use the existing temporary registry account; no HOME or signing environment overrides.
import { sign } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authoringFixture, type AuthoringFixture } from '../../fixtures/effects/authorization-trust-authoring.js';
import { strictAt, strictBundleFixture, fixtureProof, fixtureStatement, fixtureReplace } from '../../fixtures/effects/strict-approval.js';
import { grantDelegationFailure } from '../../../src/effects/authorization-trust.js';
import { installAuthorizationRoot } from '../../fixtures/effects/authorization-trust.js';
import { authorizationReadLedger } from '../../../src/policy/authorization-operations.js';
import { refreshDurableAuthorization } from '../../../src/policy/hitl-durable-store.js';
import { matchDurableAuthorization } from '../../../src/policy/hitl-durable.js';
import { resolveAdministrativeAuthorization } from '../../../src/policy/hitl-administrative.js';
import { glob } from '../../../src/policy/hitl.js';
import { compileRoleBundle } from '../../../src/roles/bundle.js';
import { hostGrantFailure } from '../../../src/effects/host-registry/grant-policy.js';
import { bindHostAcceptance } from '../../../src/effects/host-registry/host-acceptance.js';
import { openEffectLedger, recordIntent } from '../../../src/effects/ledger.js';
import { recordAuthorizationGrant, readAuthorizationGrants } from '../../../src/effects/authorization-store.js';
import { verifyLedger } from '../../../src/effects/verify.js';
import { bootstrapTrustRoot, canonicalJson, sha256, trustRootSigningBytes } from '../../../src/security/artifact-trust.js';
import { exportAuthorizationBundle } from '../../../src/effects/authorization-bundle.js';
import { indexName } from '../../../src/effects/store.js';
import { payloadDigest } from '../../../src/effects/identity.js';
import { authorizationGrantIdentity, type AuthorizationGrantV3 } from '../../../src/effects/authorization-grant.js';
import { checkWorkerAuthorization } from '../../../src/serve/worker-authorization.js';
import { validateWorkerLaunchAuthorization } from '../../../tools/ralph-external/lib/worker-authorization.mjs';
import type { AuthorizationBundle } from '../../../src/effects/authorization-bundle-types.js';

let h: AuthoringFixture;
beforeEach(() => { h = authoringFixture(); vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src'); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); h.cleanup(); });
async function seed() {
  const b = await strictBundleFixture(h.workspace), s = fixtureStatement(b), g = s.predicate.authorizationGrant as AuthorizationGrantV3;
  // Match the existing host fixture's registered custom ledger scope.
  const scope = { tenant: 'local', project: 'effects-project', subsystem: 'custom' as const };
  b.keyring.scope = scope; b.checkpoint.scope = scope;
  const { effectId } = await import('../../../src/effects/identity.js');
  const { fixtureLine, fixtureCheckpoint } = await import('../../fixtures/effects/strict-approval.js');
  let previous: string | null = null;
  b.inclusion.segments[0].lines = b.inclusion.segments[0].lines.map((line, index) => {
    const statement = JSON.parse(Buffer.from(line.envelope.payload, 'base64').toString('utf8'));
    statement.predicate.scope = scope;
    statement.predicate.effectId = effectId({ scope, ...authorizationGrantIdentity(statement.predicate.authorizationGrant.grantId) });
    statement.predicate.prev = previous;
    const result = fixtureLine(statement, 'a', index === 1); previous = result.recordHash; return result;
  });
  b.grantRecordHash = previous!; fixtureCheckpoint(b);
  await installAuthorizationRoot(h.workspace, b.trustRoot, strictAt);
  const rootBytes = readFileSync(join(h.workspace, '.aiwg/security/artifact-trust-root.json'));
  const stateBytes = readFileSync(join(h.workspace, '.aiwg/security/artifact-trust-state.json'));
  const project = h.registry.projects[0];
  project.acceptedRoot = { rootSha256: sha256(rootBytes), version: b.rootVersion };
  project.acceptedStateDigest = payloadDigest(stateBytes);
  project.approvals = [{ principal: 'operator@example.test', tier: 'standard', providerRef: 'routine',
    publicSpkiDer: h.registry.providers[0].publicSpkiDer, delegationIds: [g.delegationRef], mode: 'legacy-bound' }];
  h.save();
  writeFileSync(join(h.workspace, '.aiwg/aiwg.config'), JSON.stringify({ effects: { tenant: 'local', project: 'effects-project' } }));
  const ledger = bindHostAcceptance(openEffectLedger({ projectDir: h.workspace, scope, writer: 'reader', clock: () => Date.parse(strictAt) }), true);
  const paths = ledger.paths(); mkdirSync(paths.segments, { recursive: true, mode: 0o700 });
  persist(b, ledger);
  return { b, g, ledger, project };
}
function persist(b: AuthorizationBundle, ledger: ReturnType<typeof openEffectLedger>) {
  const paths = ledger.paths(), key = Buffer.alloc(32, 7);
  mkdirSync(paths.index, { recursive: true, mode: 0o700 });
  writeFileSync(paths.indexKey, key.toString('hex'), { mode: 0o600 });
  writeFileSync(paths.keyring, canonicalJson(b.keyring), { mode: 0o600 });
  writeFileSync(join(paths.segments, 'writer-a.jsonl'), b.inclusion.segments[0].lines.map(l => canonicalJson(l) + '\n').join(''), { mode: 0o600 });
  for (const line of b.inclusion.segments[0].lines) {
    const p = JSON.parse(Buffer.from(line.envelope.payload, 'base64').toString('utf8')).predicate;
    const entry = { schemaVersion: 'aiwg.effect.index.v1', effectId: p.effectId, role: 'intent', phase: p.phase, payloadDigest: p.payloadDigest, writer: line.writer, seq: line.seq, recordHash: line.recordHash };
    writeFileSync(join(paths.index, indexName(key, ledger.scope, p.effectId, 'intent')), canonicalJson(entry) + '\n', { mode: 0o600 });
  }
}
// Strict activation is fixture-only; product activation remains part of slice 4b.
function fixtureStrictHost(b: AuthorizationBundle, project: AuthoringFixture['registry']['projects'][number]) {
  const g = fixtureStatement(b).predicate.authorizationGrant as AuthorizationGrantV3;
  const publicSpkiDer = (b.trustRoot.signed.identities.find(p => p.id === g.signer.principal) as { publicKey: string }).publicKey;
  h.registry.providers.push({ ...h.registry.providers[0], id: 'independent-approval', path: h.file('never-read-approval'), publicSpkiDer });
  project.approvalPolicy = 'strict-independent';
  project.formatFloors = [{ subsystem: 'custom', minimumGrantVersion: 3, v3RecordVersion: 2, minimumBundleVersion: 2 }];
  project.approvals = [{ principal: g.signer.principal, tier: 'standard', providerRef: 'independent-approval', publicSpkiDer,
    delegationIds: [g.delegationRef], mode: 'independent' }];
  h.save();
}
async function fixtureAcceptRoot(b: AuthorizationBundle, project: AuthoringFixture['registry']['projects'][number]) {
  await installAuthorizationRoot(h.workspace, b.trustRoot, strictAt);
  project.acceptedRoot = { rootSha256: sha256(readFileSync(join(h.workspace, '.aiwg/security/artifact-trust-root.json'))), version: b.rootVersion };
  project.acceptedStateDigest = payloadDigest(readFileSync(join(h.workspace, '.aiwg/security/artifact-trust-state.json')));
  h.save();
}
function writeBundle(b: AuthorizationBundle) {
  const authorizationBundle = h.file('bundle.json'), authorizationTrustRoot = h.file('root.json');
  writeFileSync(authorizationBundle, canonicalJson(b)); writeFileSync(authorizationTrustRoot, canonicalJson(b.trustRoot));
  return { authorizationBundle, authorizationTrustRoot };
}
it('reads historical v3 records but grants no live authority under the current host policy', async () => {
  const { ledger, g } = await seed();
  expect((await verifyLedger(ledger)).ok).toBe(true);
  const read = await readAuthorizationGrants(ledger);
  expect(read.failures).toEqual([]); expect(read.grants).toEqual([]);
  expect(read.rejected?.some(r => r.reason === 'host-strict-approval-not-active')).toBe(true);
  const snapshot = (await refreshDurableAuthorization(ledger, { now: strictAt, layers: [] })).durableAuthorization!;
  expect(matchDurableAuthorization({ category: 'docs.edit', repo: 'example/repo', environment: 'local', resources: ['docs/a.md'], reversible: true, impact: 'low' }, snapshot, Date.parse(strictAt), glob).match).toBeUndefined();
  expect(snapshot.grants.find(e => e.grant.grantId === g.grantId)).toBeUndefined();
});
it.each(['principal', 'tier', 'delegation', 'key', 'retired', 'mode', 'same-key'])('strict host tuple rejects wrong %s', async change => {
  const { project, g, b } = await seed(); const keyId = b.inclusion.segments[0].lines[1].envelope.signatures[0].keyid;
  project.approvalPolicy = 'strict-independent'; project.approvals[0].mode = 'independent';
  project.approvals[0].principal = 'approval';
  project.approvals[0].publicSpkiDer = (b.trustRoot.signed.identities.find(p => p.id === 'approval') as { publicKey: string }).publicKey;
  expect(hostGrantFailure(project, g, keyId, strictAt)).toBeNull();
  if (change === 'principal') project.approvals[0].principal = 'other';
  if (change === 'tier') project.approvals[0].tier = 'administrative';
  if (change === 'delegation') project.approvals[0].delegationIds = ['other'];
  if (change === 'key') project.approvals[0].publicSpkiDer = h.registry.providers[0].publicSpkiDer;
  if (change === 'retired') { project.retiredApprovals.push({ ...project.approvals[0], retiredAt: strictAt }); project.approvals = []; }
  if (change === 'mode') project.approvals[0].mode = 'legacy-bound';
  if (change === 'same-key') g.keyId = keyId;
  expect(hostGrantFailure(project, g, keyId, strictAt)).not.toBeNull();
});
it('returns committed duplicates and exports new bundles only under the strict host policy', async () => {
  const { ledger, g, b, project } = await seed();
  await expect(recordAuthorizationGrant(ledger, g)).resolves.toMatchObject({ idempotent: true });
  await expect(recordIntent(ledger, { ...authorizationGrantIdentity(g.grantId), authorizationGrant: g,
    payloadDigest: payloadDigest(canonicalJson(g)) })).resolves.toMatchObject({ idempotent: true });
  const fresh = { ...g, grantId: 'unaccepted-new-grant' };
  await expect(recordAuthorizationGrant(ledger, fresh)).rejects.toBeDefined();
  mkdirSync(ledger.paths().checkpoints, { recursive: true, mode: 0o700 });
  writeFileSync(join(ledger.paths().checkpoints, '0.json'), canonicalJson(b.checkpoint), { mode: 0o600 });
  await expect(exportAuthorizationBundle(ledger, { grant: g.grantId })).rejects.toBeDefined();
  fixtureStrictHost(b, project);
  await expect(exportAuthorizationBundle(ledger, { grant: g.grantId })).resolves.toMatchObject({ schemaVersion: 'aiwg.authorization-bundle.v2' });
});
it('refuses a paired attacker root/state at live read, compile, durable/admin/break-glass, and local worker gates', async () => {
  const { ledger, b } = await seed();
  // A completely valid attacker proof and root/state pair cannot change the host pin.
  const attacker = structuredClone(b.trustRoot);
  const { testKey } = await import('./helpers.js');
  const { LedgerSigningKey } = await import('../../../src/effects/keys.js');
  const attackerRoot = new LedgerSigningKey(testKey('attacker-root')), attackerApproval = new LedgerSigningKey(testKey('attacker-approval'));
  Object.assign(attacker.signed.identities.find(p => p.id === 'root')!, { publicKey: attackerRoot.publicKey });
  Object.assign(attacker.signed.identities.find(p => p.id === 'approval')!, { publicKey: attackerApproval.publicKey });
  const s = fixtureStatement(b), g = s.predicate.authorizationGrant as AuthorizationGrantV3;
  g.keyId = g.signer.keyId = attackerApproval.keyid;
  const routine = b.inclusion.segments[0].lines[1].envelope.signatures[0].keyid;
  fixtureProof(g, routine, {}, canonicalJson, 'attacker-approval');
  attacker.signatures = [{ identityId: 'root', sig: sign(null, trustRootSigningBytes(attacker), testKey('attacker-root')).toString('base64') }];
  const bytes = Buffer.from(canonicalJson(attacker)), state = bootstrapTrustRoot(bytes, sha256(bytes), strictAt).state;
  writeFileSync(join(h.workspace, '.aiwg/security/artifact-trust-root.json'), bytes);
  writeFileSync(join(h.workspace, '.aiwg/security/artifact-trust-state.json'), canonicalJson(state));
  expect((await import('../../../src/effects/authorization-trust.js')).grantDelegationFailure(attacker, g, routine, strictAt, strictAt)).toBeNull();
  b.trustRoot = attacker; fixtureReplace(b, s); persist(b, ledger);
  await expect(readAuthorizationGrants(ledger)).rejects.toThrow('HOST_ROOT_MISMATCH');
  const productionRead = await authorizationReadLedger(h.workspace);
  await expect(readAuthorizationGrants(productionRead)).rejects.toThrow('HOST_ROOT_MISMATCH');
  await expect(refreshDurableAuthorization(ledger, { now: strictAt, layers: [] })).rejects.toThrow('HOST_ROOT_MISMATCH');
  const yaml = readFileSync(h.file('role.yaml'), 'utf8');
  await expect(compileRoleBundle(ledger, yaml, { agent: 'researcher', repo: 'example/repo', environment: 'local' }, 'grant')).rejects.toBeDefined();
  const snapshot = { grants: [], failures: [], workspaces: [h.workspace], uses: {}, rejected: [{ reason: 'HOST_ROOT_MISMATCH' }] };
  for (const tier of ['administrative', 'break-glass'] as const) {
    expect(resolveAdministrativeAuthorization({ category: 'admin.config.apply', repo: 'example/repo', environment: 'local', resources: ['docs/a'], reversible: true, impact: 'low', inputDigest: payloadDigest('action') },
      { now: strictAt, layers: [], durableAuthorization: snapshot }, 'policy', glob, tier).decision).toBe('escalate');
  }
  const input = writeBundle(b);
  const adoption = await (await import('../../../src/policy/authorization-adoption-plan.js')).authorizationAdoptionPlan(h.workspace, { now: () => strictAt, evidenceFiles: [input.authorizationBundle] });
  expect(adoption).toMatchObject({ granted: false, grants: [] });
  expect(adoption.unrepresentable).toContainEqual(expect.objectContaining({ field: 'trustRoot' }));
  await expect(checkWorkerAuthorization({ ...input, cwd: h.workspace }, undefined, strictAt)).rejects.toThrow('HOST_ROOT_MISMATCH');
  await expect(validateWorkerLaunchAuthorization(input, { cwd: h.workspace }, strictAt)).rejects.toThrow('HOST_ROOT_MISMATCH');
});
it('invalid proof never supplies authority even when its outer signature verifies', async () => {
  const { b, ledger } = await seed();
  const s = fixtureStatement(b), g = s.predicate.authorizationGrant as AuthorizationGrantV3;
  fixtureProof(g, b.inclusion.segments[0].lines[1].envelope.signatures[0].keyid, { grantDigest: payloadDigest('wrong') });
  fixtureReplace(b, s);
  persist(b, ledger);
  expect((await verifyLedger(ledger)).ok).toBe(true);
  expect((await readAuthorizationGrants(ledger)).grants).toEqual([]);
});

it('a tuple cannot activate strict authority while the host policy stays legacy-bound', async () => {
  const { project, g, b } = await seed();
  project.approvals[0].principal = 'approval'; project.approvals[0].mode = 'independent';
  project.approvals[0].publicSpkiDer = (b.trustRoot.signed.identities.find(p => p.id === 'approval') as { publicKey: string }).publicKey;
  const routine = b.inclusion.segments[0].lines[1].envelope.signatures[0].keyid;
  expect(hostGrantFailure(project, g, routine, strictAt)).toBe('host-strict-approval-not-active');
});

it('a fixture-only strict registry requires a valid compact proof on live reads', async () => {
  const { b, project, g, ledger } = await seed();
  fixtureStrictHost(b, project);
  expect((await readAuthorizationGrants(ledger)).grants.map(e => e.grant.grantId)).toEqual([g.grantId]);
  const s = fixtureStatement(b), bad = s.predicate.authorizationGrant as AuthorizationGrantV3;
  bad.approvalProof.signatures[0].sig = Buffer.alloc(64).toString('base64'); fixtureReplace(b, s); persist(b, ledger);
  expect((await verifyLedger(ledger)).ok).toBe(true);
  const read = await readAuthorizationGrants(ledger);
  expect(read.grants).toEqual([]); expect(read.failures).toEqual([]);
  expect(read.rejected).toContainEqual(expect.objectContaining({ reason: 'approval-signature' }));
});

it('archives the approval public identity rather than the routine outer key for v3', async () => {
  const { b, project, g } = await seed();
  const { captureArchivedApprovals } = await import('../../../src/effects/host-registry/archive-approvals.js');
  const { stageArchiveHistory } = await import('../../../src/effects/host-registry/archive-history.js');
  const archive = { archiveId: 'fixture-archive', rootDigest: null, stateDigest: null, reason: 'synthetic', historyDigest: payloadDigest('history'), highestRootVersion: 1 };
  const history = { parsed: false, highestRootVersion: 1, revocations: [], identities: [], delegationIds: [], approvalCutoff: strictAt, blockedSpkis: [] as string[] };
  project.archivedTrust = [archive]; stageArchiveHistory(archive, history);
  const publicSpkiDer = (b.trustRoot.signed.identities.find(p => p.id === 'approval') as { publicKey: string }).publicKey;
  project.approvals.push({ principal: 'approval', tier: 'standard', providerRef: 'fixture-only', publicSpkiDer, delegationIds: [g.delegationRef], mode: 'independent' });
  const plan = { reapprovalRequired: [] } as unknown as import('../../../src/effects/host-registry/schema-types.js').HostPlan;
  const files: import('../../../src/effects/host-registry/operation.js').MutationFile[] = [];
  await captureArchivedApprovals(project, plan, files, new Map());
  const saved = JSON.parse(files[0].after!.toString('utf8'));
  expect(saved.entries.find((e: { grantId: string }) => e.grantId === g.grantId).publicSpkiDer).toBe(publicSpkiDer);
  expect(history.blockedSpkis).toContain(g.keyId);
  project.approvals.pop();
  const fallbackFiles: typeof files = [];
  const fallbackPlan = { reapprovalRequired: [] } as unknown as typeof plan;
  await captureArchivedApprovals(project, fallbackPlan, fallbackFiles, new Map());
  expect(JSON.parse(fallbackFiles[0].after!.toString('utf8')).entries.some((entry: { grantId: string }) => entry.grantId === g.grantId)).toBe(false);
  expect(fallbackPlan.reapprovalRequired).toContainEqual({ grantId: g.grantId,
    effectId: fixtureStatement(b).predicate.effectId, writer: 'writer-a', reason: 'approval-proof-unverified' });
});

it.each(['routine', 'planned-approval'] as const)('an unverifiable archive record cannot permanently block its claimed %s key', async claimed => {
  const { b, ledger, project } = await seed();
  const statement = fixtureStatement(b), grant = statement.predicate.authorizationGrant as AuthorizationGrantV3;
  const publicSpkiDer = claimed === 'routine' ? b.keyring.keys[0].publicKey
    : (b.trustRoot.signed.identities.find(identity => identity.id === 'approval') as { publicKey: string }).publicKey;
  grant.keyId = payloadDigest(Buffer.from(publicSpkiDer, 'base64')); grant.signer.keyId = grant.keyId;
  grant.approvalProof.signatures[0] = { keyid: grant.keyId, sig: Buffer.alloc(64).toString('base64') };
  fixtureReplace(b, statement); persist(b, ledger);
  const { captureArchivedApprovals } = await import('../../../src/effects/host-registry/archive-approvals.js');
  const { stageArchiveHistory } = await import('../../../src/effects/host-registry/archive-history.js');
  const archive = { archiveId: 'forged-archive', rootDigest: null, stateDigest: null, reason: 'synthetic', historyDigest: payloadDigest('history'), highestRootVersion: 1 };
  const history = { parsed: true, highestRootVersion: 1, revocations: [], identities: [], delegationIds: [], approvalCutoff: strictAt, blockedSpkis: [] as string[] };
  project.archivedTrust = [archive]; stageArchiveHistory(archive, history);
  // Even a matching registered tuple does not establish that this record proves its key claim.
  project.approvals.push({ principal: grant.signer.principal, tier: grant.tier, providerRef: 'fixture-only', publicSpkiDer,
    delegationIds: [grant.delegationRef], mode: 'independent' });
  const plan = { reapprovalRequired: [] } as unknown as import('../../../src/effects/host-registry/schema-types.js').HostPlan;
  const files: import('../../../src/effects/host-registry/operation.js').MutationFile[] = [];
  await captureArchivedApprovals(project, plan, files, new Map());
  expect(history.blockedSpkis).not.toContain(grant.keyId);
  expect(JSON.parse(files[0].after!.toString('utf8')).entries.some((entry: { grantId: string }) => entry.grantId === grant.grantId)).toBe(false);
  expect(plan.reapprovalRequired).toContainEqual({ grantId: grant.grantId, effectId: statement.predicate.effectId,
    writer: 'writer-a', reason: 'approval-proof-unverified' });
});

it('an unverifiable v3 revocation cannot suppress another record reapproval', async () => {
  const { b, ledger, project } = await seed();
  const earlier = JSON.parse(Buffer.from(b.inclusion.segments[0].lines[0].envelope.payload, 'base64').toString('utf8')).predicate.authorizationGrant;
  const statement = fixtureStatement(b), grant = statement.predicate.authorizationGrant as AuthorizationGrantV3;
  grant.revokes = earlier.grantId;
  grant.revocation = { state: 'revoked', revokedAt: grant.createdAt, decisionEventId: payloadDigest('unproved-revocation') };
  fixtureReplace(b, statement); persist(b, ledger);
  const { captureArchivedApprovals } = await import('../../../src/effects/host-registry/archive-approvals.js');
  const { stageArchiveHistory } = await import('../../../src/effects/host-registry/archive-history.js');
  const archive = { archiveId: 'forged-revocation', rootDigest: null, stateDigest: null, reason: 'synthetic', historyDigest: payloadDigest('history'), highestRootVersion: 1 };
  stageArchiveHistory(archive, { parsed: true, highestRootVersion: 1, revocations: [], identities: [], delegationIds: [], approvalCutoff: null, blockedSpkis: [] });
  project.archivedTrust = [archive];
  const plan = { reapprovalRequired: [] } as unknown as import('../../../src/effects/host-registry/schema-types.js').HostPlan;
  await captureArchivedApprovals(project, plan, [], new Map());
  expect(plan.reapprovalRequired).toContainEqual(expect.objectContaining({ grantId: earlier.grantId, reason: 'root-replaced' }));
  expect(plan.reapprovalRequired).toContainEqual(expect.objectContaining({ grantId: grant.grantId, reason: 'approval-proof-unverified' }));
});

it('reads a v3 action digest for frozen-preview selection without granting authority', async () => {
  const { b, ledger, g } = await seed();
  const statement = fixtureStatement(b), grant = statement.predicate.authorizationGrant as AuthorizationGrantV3;
  grant.actionDigest = payloadDigest('fixture-only frozen preview');
  fixtureProof(grant, b.inclusion.segments[0].lines[1].envelope.signatures[0].keyid); fixtureReplace(b, statement); persist(b, ledger);
  const proposal = await import('../../../src/effects/host-registry/proposal.js');
  const selected = { project: { workspace: { path: h.workspace } } } as unknown as import('../../../src/effects/host-registry/operation.js').PreparedOperation;
  const load = vi.spyOn(proposal, 'loadOperationProposal').mockResolvedValue(selected);
  const { selectedProposal } = await import('../../../src/effects/host-registry/proposal-selection.js');
  const { parseRegistryArgs } = await import('../../../src/effects/host-registry/arguments.js');
  expect(await selectedProposal(h.workspace, parseRegistryArgs(['--workspace', h.workspace, '--grant', g.grantId]))).toBe(selected);
  expect(load).toHaveBeenCalledWith(grant.actionDigest);
  expect((await readAuthorizationGrants(ledger)).grants).toEqual([]);
});


it('strict host requires distinct keys even when the tuple fingerprint matches the approval key', async () => {
  const { b, project, g } = await seed(); fixtureStrictHost(b, project);
  const routine = b.inclusion.segments[0].lines[1].envelope.signatures[0].keyid;
  expect(hostGrantFailure(project, g, routine, strictAt)).toBeNull();
  // Only independence fails: the tuple still matches grant.keyId byte for byte.
  expect(hostGrantFailure(project, g, g.keyId, strictAt)).toBe('host-independent-approval-required');
});

it('strict host refuses an otherwise eligible v2 grant with strict-approval-proof-required', async () => {
  const { b, project, g } = await seed(); fixtureStrictHost(b, project);
  const { approvalProof: _proof, ...body } = g;
  const legacy = { ...body, apiVersion: 'authorization-grant.aiwg.io/v2' as const };
  // The strict registry was validated and saved by the fixture. Keep its distinct
  // approval tuple valid for this legacy signer so only the version gate refuses.
  project.approvalPolicy = 'legacy-bound';
  expect(grantDelegationFailure(b.trustRoot, legacy, legacy.keyId, strictAt, strictAt)).toBeNull();
  expect(hostGrantFailure(project, legacy, legacy.keyId, strictAt)).toBe('host-grant-format-floor');
  project.formatFloors.forEach(floor => { floor.minimumGrantVersion = 1; });
  expect(hostGrantFailure(project, legacy, legacy.keyId, strictAt)).toBeNull();
  project.approvalPolicy = 'strict-independent';
  expect(hostGrantFailure(project, legacy, legacy.keyId, strictAt)).toBe('strict-approval-proof-required');
});

it('strict host denies an archived v3 approval key while the routine key and principal remain unblocked', async () => {
  const { b, project, g } = await seed(); fixtureStrictHost(b, project);
  const routine = b.inclusion.segments[0].lines[1].envelope.signatures[0].keyid;
  expect(hostGrantFailure(project, g, routine, strictAt)).toBeNull();
  const { stageArchiveHistory } = await import('../../../src/effects/host-registry/archive-history.js');
  const { archivedApprovalFailure } = await import('../../../src/effects/host-registry/history.js');
  const bytes = Buffer.from(canonicalJson({ schemaVersion: 'aiwg.host-archived-approvals.v1', entries: [] }));
  const directory = join(h.workspace, '.aiwg/security/trust-archive/key-only');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(join(directory, 'approval-history.json'), bytes, { mode: 0o600 });
  const archive = { archiveId: 'key-only', rootDigest: null, stateDigest: null, reason: 'synthetic',
    historyDigest: payloadDigest('history'), highestRootVersion: 1, approvalHistoryDigest: payloadDigest(bytes) };
  project.acceptedRoot!.version = 2; project.archivedTrust = [archive];
  stageArchiveHistory(archive, { parsed: true, highestRootVersion: 1, revocations: [], identities: [], delegationIds: [],
    approvalCutoff: null, blockedSpkis: [g.keyId] });
  expect(archivedApprovalFailure(project, g.signer.principal, routine, g.createdAt, strictAt)).toBeNull();
  expect(hostGrantFailure(project, g, routine, strictAt)).toBe('archived-authority-denied');
});

it('hostless ledger reads exclude v3 from grants and the durable snapshot', async () => {
  const { ledger, g, b } = await seed();
  const hostless = openEffectLedger({ projectDir: h.workspace, scope: ledger.scope, writer: 'hostless', clock: () => Date.parse(strictAt) });
  const routine = b.inclusion.segments[0].lines[1].envelope.signatures[0].keyid;
  expect(grantDelegationFailure(b.trustRoot, g, routine, strictAt, strictAt)).toBeNull();
  expect((await verifyLedger(hostless)).ok).toBe(true);
  const read = await readAuthorizationGrants(hostless);
  expect(read.failures).toEqual([]);
  expect(read.rejected).toContainEqual(expect.objectContaining({ reason: 'host-strict-approval-not-active', seq: 1 }));
  expect(read.grants.map(e => e.grant.grantId)).not.toContain(g.grantId);
  const snapshot = (await refreshDurableAuthorization(hostless, { now: strictAt, layers: [] })).durableAuthorization!;
  expect(snapshot.grants.map(e => e.grant.grantId)).not.toContain(g.grantId);
  expect(snapshot.rejected).toContainEqual(expect.objectContaining({ reason: 'host-strict-approval-not-active', seq: 1 }));
});

it('live trust refuses a revoked routine key without a checkpoint revocation check', async () => {
  const { b, project, ledger } = await seed(); fixtureStrictHost(b, project);
  const g = fixtureStatement(b).predicate.authorizationGrant as AuthorizationGrantV3;
  const routine = b.inclusion.segments[0].lines[1].envelope.signatures[0].keyid;
  expect((await readAuthorizationGrants(ledger)).grants.map(e => e.grant.grantId)).toContain(g.grantId);
  // No checkpoint is persisted: this must reach grantDelegationFailure's routine-key revocation.
  b.trustRoot.signed.revocations.push({ schemaVersion: 'aiwg.effect.key-revocation.v1', identityId: 'operator@example.test', keyId: routine, effectiveAt: strictAt,
    compromisedFrom: g.createdAt, reason: 'Synthetic routine compromise', scope: b.trustRoot.signed.root.scope });
  await fixtureAcceptRoot(b, project);
  expect((await verifyLedger(ledger)).ok).toBe(true);
  expect(hostGrantFailure(project, g, routine, strictAt)).toBeNull();
  const read = await readAuthorizationGrants(ledger);
  expect(read.failures).toEqual([]);
  expect(read.rejected).toContainEqual(expect.objectContaining({ reason: 'key-revoked', seq: 1 }));
  expect(read.grants).toEqual([]);
});
