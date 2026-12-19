import { withHardwareCandidate, hardwareBootstrapOS } from '../../../src/effects/host-registry/hardware-bootstrap.js';
import * as approvalSources from '../../../src/effects/approval-signer.js';
import * as hardwareQualification from '../../../src/effects/host-registry/hardware-qualification.js';
import { readRegistry } from '../../../src/effects/host-registry/store.mjs';
// Real strict enrollment gates native issuance; delayed synthetic providers exercise every publication boundary.
import { readFileSync, readdirSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { strictEnrollmentFixture } from '../../fixtures/effects/strict-enrollment.js';
import { authorizationRoot, signedRoot } from '../../fixtures/effects/authorization-trust.js';
import { sha256 } from '../../../src/security/artifact-trust.js';
import { prepareEnrollment } from '../../../src/effects/host-registry/enrollment.js';
import { parseRegistryArgs } from '../../../src/effects/host-registry/arguments.js';
import { prepareRoleAuthorizationGrant, recordConfirmedAuthorizationGrant } from '../../../src/policy/authorization-role-capture.js';
import { compileAccessRole } from '../../../src/roles/compile.js';
import { roleAuthorityScope, compileRoleBundle } from '../../../src/roles/bundle.js';
import { effectSession, openLedger } from '../../../src/effects/host.js';
import { LedgerSigningKey } from '../../../src/effects/keys.js';
import { readAuthorizationGrants } from '../../../src/effects/authorization-store.js';
import { readAllSegments } from '../../../src/effects/reader.js';
import { verifyLedger } from '../../../src/effects/verify.js';
import * as checkpointSinks from '../../../src/effects/checkpoint-sinks.js';
import { testKey } from '../effects/helpers.js';
import { writeCheckpoint } from '../../../src/effects/checkpoint.js';
import { exportAuthorizationBundle, verifyAuthorizationBundle } from '../../../src/effects/authorization-bundle.js';
import * as store from '../../../src/effects/store.js';
import { repairPending } from '../../../src/effects/pending-repair.js';
import { listAuthorizationGrants, revokeAuthorizationGrant } from '../../../src/policy/authorization-operations.js';
import { openEffectLedger, recordIntent } from '../../../src/effects/ledger.js';
import { authorizationGrantIdentity, type AuthorizationGrantV3 } from '../../../src/effects/authorization-grant.js';
import { canonicalJson } from '../../../src/security/artifact-trust.js';
import { payloadDigest } from '../../../src/effects/identity.js';
import { fixtureProof } from '../../fixtures/effects/strict-approval.js';
import { recordStrictNativeGrant } from '../../../src/policy/authorization-strict-capture.js';
const cleanups: Array<() => void> = [];
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); cleanups.splice(0).forEach(cleanup => cleanup()); });
const accepted = { action: 'accept', content: { confirm: 'confirm' } };
async function setup() {
  const roleYaml = readFileSync('agentic/code/frameworks/ops-complete/templates/roles/research.yaml', 'utf8') + '    allowed_paths: [docs]\n';
  const proposal = { roleYaml, agent: 'researcher', repo: 'example/repo', environment: 'local' as const,
    principal: 'operator@example.test', delegationRef: 'operator-standard', expiresAt: 'until-revoked' };
  const sink = checkpointSinks.memoryCheckpointSink();
  vi.spyOn(checkpointSinks, 'gitRefCheckpointSink').mockReturnValue(sink);
  const root = authorizationRoot(['standard'], 'approval');
  root.signed.identities.push({ id: 'routine', independenceGroup: 'routine', kind: 'public-key', algorithm: 'ed25519', publicKey: new LedgerSigningKey(testKey('a')).publicKey });
  root.signed.delegations[0].authorizationScope = roleAuthorityScope(compileAccessRole(roleYaml), proposal);
  const h = await strictEnrollmentFixture(root); cleanups.push(h.cleanup);
  vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg'));
  await h.enroll();
  const ledger = openLedger(await effectSession(h.workspace, 'custom', { sink }));
  const prepare = () => prepareRoleAuthorizationGrant(h.workspace, proposal, { id: 'human', sessionId: 'native-session' });
  const capture = async () => (await prepare()).grant;
  return { h, ledger, proposal, prepare, capture };
}
function proofSpy(keyId: string, change?: (bytes: Uint8Array) => Promise<void>) {
  const original = LedgerSigningKey.prototype.sign;
  const calls: Uint8Array[] = [];
  vi.spyOn(LedgerSigningKey.prototype, 'sign').mockImplementation(async function(bytes, options) {
    if (this.keyid === keyId) { calls.push(Buffer.from(bytes)); await change?.(bytes); }
    return original.call(this, bytes, options);
  });
  return calls;
}
async function empty(ledger: ReturnType<typeof openLedger>) {
  expect((await readAuthorizationGrants(ledger)).grants).toEqual([]);
  const paths = ledger.paths();
  expect(existsSync(join(paths.root, 'authorization-index.json'))).toBe(false);
  expect(readdirSync(paths.segments).filter(path => path.endsWith('.pending'))).toEqual([]);
  expect(readdirSync(paths.index)).toEqual([]);
}
it('signs once only after native acceptance and returns the existing ID for duplicate events and restart', async () => {
  const { h, ledger, proposal, prepare } = await setup(), calls = proofSpy(h.approvalKey.keyid);
  const { grant, question } = await prepare();
  expect(question).toContain(proposal.roleYaml); expect(calls).toHaveLength(0);
  await listAuthorizationGrants(h.workspace); expect(calls).toHaveLength(0);
  await expect(recordConfirmedAuthorizationGrant(h.workspace, grant, 'event', { action: 'decline' })).rejects.toThrow('Native confirmation required');
  await empty(ledger); expect(calls).toHaveLength(0);
  const results = await Promise.all([recordConfirmedAuthorizationGrant(h.workspace, grant, 'event', accepted), recordConfirmedAuthorizationGrant(h.workspace, grant, 'event', accepted)]);
  expect(results.map(r => r.grantId)).toEqual([grant.grantId, grant.grantId]); expect(calls).toHaveLength(1);
  expect((await recordConfirmedAuthorizationGrant(h.workspace, structuredClone(grant), 'event', accepted)).grantId).toBe(grant.grantId);
  expect(calls).toHaveLength(1);
  const stored = (await readAuthorizationGrants(ledger)).grants[0].grant;
  expect(stored.apiVersion).toBe('authorization-grant.aiwg.io/v3');
  expect((await readAllSegments(ledger.paths()))[0].lines[0].decoded?.statement.predicate.schemaVersion).toBe('aiwg.effect.record.v2');
  expect((await verifyLedger(ledger)).ok).toBe(true);
  expect((await compileRoleBundle(ledger, proposal.roleYaml, proposal, grant.grantId)).signer.keyId).toBe(h.approvalKey.keyid);
  await writeCheckpoint(ledger);
  const bundle = await exportAuthorizationBundle(ledger, { grant: grant.grantId });
  expect(bundle.schemaVersion).toBe('aiwg.authorization-bundle.v2');
  expect(verifyAuthorizationBundle(bundle, h.root, ledger.now(), { approvalPolicy: 'strict-independent', workspace: h.workspace,
    roleResource: `role:${compileAccessRole(proposal.roleYaml).digest}`, assignment: proposal }).status).toBe('verified');
  expect(calls).toHaveLength(1);
});
it.each(['cancel', 'PIN', 'timeout', 'invalid signature'])('persists nothing on %s and never retries the accepted event', async mode => {
  const { h, ledger, capture } = await setup(), grant = await capture();
  const original = LedgerSigningKey.prototype.sign; let attempts = 0;
  vi.spyOn(LedgerSigningKey.prototype, 'sign').mockImplementation(async function(bytes, options) {
    if (this.keyid === h.approvalKey.keyid) { attempts++; if (mode === 'invalid signature') return Buffer.alloc(64); throw new Error(mode); }
    return original.call(this, bytes, options);
  });
  await expect(recordConfirmedAuthorizationGrant(h.workspace, grant, 'event', accepted)).rejects.toBeDefined();
  await expect(recordConfirmedAuthorizationGrant(h.workspace, grant, 'event', accepted)).rejects.toThrow('FRESH_NATIVE_CAPTURE_REQUIRED');
  expect(attempts).toBe(1); await empty(ledger);
});
it('refuses unavailable role history when a root change narrows a role ceiling', async () => {
  const { h, capture } = await setup(), grant = await capture();
  await recordConfirmedAuthorizationGrant(h.workspace, grant, 'event', accepted);
  await expect(h.prepare()).resolves.toBeDefined();
  const next = structuredClone(h.root); next.signed.version++; next.signed.issuedAt = new Date(Date.now() - 1000).toISOString();
  next.signed.delegations[0].authorizationScope!.categories = next.signed.delegations[0].authorizationScope!.categories.filter(c => !c.startsWith('role.tool.'));
  const bytes = signedRoot(next), path = h.file('narrow-role.json'); writeFileSync(path, bytes, { mode: 0o600 });
  await expect(prepareEnrollment(parseRegistryArgs(await h.args(['--next-root', path, '--expected-next-root-sha256', sha256(bytes),
    '--expected-installed-root-sha256', h.registry.projects[0].acceptedRoot!.rootSha256])))).rejects.toThrow('STRICT_APPROVAL_ELIGIBILITY_UNAVAILABLE');
});
it.each(['host', 'policy', 'draft', 'expiry', 'abort'])('discards %s drift during approval signing before persistence', async mode => {
  const { h, ledger, capture } = await setup(), grant = await capture(), abort = new AbortController();
  const calls = proofSpy(h.approvalKey.keyid, async () => {
    if (mode === 'host') { h.registry.revision++; h.save(); }
    if (mode === 'policy') writeFileSync(join(h.workspace, '.aiwg/aiwg.config'), JSON.stringify({ effects: { tenant: 'local', project: 'effects-project' }, authorization: { hitl: { enabled: true } } }));
    if (mode === 'draft') grant.scope.resources[0] = 'role:*';
    if (mode === 'expiry') grant.expiresAt = new Date(0).toISOString();
    if (mode === 'abort') abort.abort();
  });
  await expect(recordConfirmedAuthorizationGrant(h.workspace, grant, 'event', accepted, { signal: abort.signal })).rejects.toBeDefined();
  expect(calls).toHaveLength(1); await empty(ledger);
});
it.each(['host', 'draft'])('discards %s drift during routine signing before pending or index publication', async mode => {
  const { h, ledger, capture } = await setup(), grant = await capture();
  const original = LedgerSigningKey.prototype.sign; let proof = 0;
  vi.spyOn(LedgerSigningKey.prototype, 'sign').mockImplementation(async function(bytes, options) {
    if (this.keyid === h.approvalKey.keyid) proof++;
    else if (mode === 'host') { h.registry.revision++; h.save(); }
    else grant.scope.resources[0] = 'role:*';
    return original.call(this, bytes, options);
  });
  await expect(recordConfirmedAuthorizationGrant(h.workspace, grant, 'event', accepted)).rejects.toBeDefined();
  expect(proof).toBe(1); await empty(ledger);
});
it('routine audit and checkpoint do not read the approval provider; revocation survives the strict floor', async () => {
  const { h, ledger, capture } = await setup(), grant = await capture();
  await recordConfirmedAuthorizationGrant(h.workspace, grant, 'event', accepted);
  unlinkSync(h.approvalPath);
  expect((await verifyLedger(ledger)).ok).toBe(true); await writeCheckpoint(ledger);
  expect((await readAuthorizationGrants(ledger)).grants).toHaveLength(1);
  expect(await revokeAuthorizationGrant(h.workspace, grant.grantId)).toMatchObject({ revokes: grant.grantId });
  expect((await listAuthorizationGrants(h.workspace)).grants.find(e => e.grant.grantId === grant.grantId)?.status).toBe('revoked');
});

it.each(['host acceptance', 'policy version', 'native event', 'native event absent', 'expiry'])('generic writer refuses v3 with changed %s', async mode => {
  const { h, ledger, capture } = await setup(), draft = await capture();
  await recordConfirmedAuthorizationGrant(h.workspace, draft, 'accepted-source', accepted);
  const grant = structuredClone((await readAuthorizationGrants(ledger)).grants[0].grant) as AuthorizationGrantV3;
  grant.grantId += '-generic';
  if (mode === 'policy version') grant.policyVersion = 'changed-policy';
  if (mode === 'native event') grant.grantedBy.authenticationRef = 'mcp-elicitation:other:event';
  if (mode === 'native event absent') {
    delete grant.provenance.nativeEventRef;
    grant.grantedBy.authenticationRef = `mcp-elicitation:${grant.provenance.sessionId}:undefined`;
  }
  if (mode === 'expiry') grant.expiresAt = new Date(Date.now() - 1).toISOString();
  fixtureProof(grant, h.routineKey.keyid, { signedAt: grant.createdAt });
  const writer = mode === 'host acceptance' ? openEffectLedger({ projectDir: h.workspace, scope: ledger.scope,
    writer: 'generic', keyProvider: { load: async () => new LedgerSigningKey(testKey('a')) } }) : ledger;
  await expect(recordIntent(writer, { ...authorizationGrantIdentity(grant.grantId), authorizationGrant: grant,
    payloadDigest: payloadDigest(canonicalJson(grant)) })).rejects.toThrow(mode === 'host acceptance' ? 'host-strict-approval-not-active' : 'strict-capture-input-changed');
  expect((await readAuthorizationGrants(ledger)).grants.map(entry => entry.grant.grantId)).toEqual([draft.grantId]);
});

it('refuses a conflicting grant for a persisted native event', async () => {
  const { h, ledger, capture } = await setup(), first = await capture();
  await recordConfirmedAuthorizationGrant(h.workspace, first, 'same-event', accepted);
  const second = await capture();
  expect(second.grantId).not.toBe(first.grantId);
  await expect(recordConfirmedAuthorizationGrant(h.workspace, second, 'same-event', accepted)).rejects.toThrow('NATIVE_EVENT_CONFLICT');
  expect((await readAuthorizationGrants(ledger)).grants.map(entry => entry.grant.grantId)).toEqual([first.grantId]);
});

it('C59 refuses a conflicting draft while the native event is in flight', async () => {
  const { h, ledger, capture } = await setup(), first = await capture(), second = await capture();
  let release!: () => void, notify!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { notify = resolve; });
  proofSpy(h.approvalKey.keyid, async () => { notify(); await gate; });
  const recording = recordConfirmedAuthorizationGrant(h.workspace, first, 'in-flight-event', accepted);
  await started;
  const conflict = recordStrictNativeGrant(ledger, second, 'in-flight-event', accepted);
  release();
  await expect(conflict).rejects.toThrow('NATIVE_EVENT_CONFLICT');
  await recording;
  expect((await readAuthorizationGrants(ledger)).grants.map(entry => entry.grant.grantId)).toEqual([first.grantId]);
});

it('cleans unclaimed pending output when cancelled after pending publication', async () => {
  const { h, ledger, capture } = await setup(), grant = await capture(), abort = new AbortController();
  const original = store.writePending;
  vi.spyOn(store, 'writePending').mockImplementation(async (...args) => { await original(...args); abort.abort(); });
  await expect(recordConfirmedAuthorizationGrant(h.workspace, grant, 'event', accepted, { signal: abort.signal })).rejects.toBeDefined();
  await empty(ledger);
});
it.each(['derived index', 'append', 'pending cleanup'])('reports a committed grant ID when %s fails, without signing again', async mode => {
  const { h, ledger, capture } = await setup(), grant = await capture(), calls = proofSpy(h.approvalKey.keyid);
  const replace = store.replaceFile;
  let failure;
  if (mode === 'derived index') failure = vi.spyOn(store, 'replaceFile').mockImplementation(async (...args) => {
    if (args[1].endsWith('/authorization-index.json')) throw new Error('synthetic cleanup failure'); return replace(...args);
  });
  else if (mode === 'append') failure = vi.spyOn(store, 'appendSegmentLine').mockRejectedValue(new Error('synthetic append failure'));
  else failure = vi.spyOn(store, 'clearPending').mockRejectedValue(new Error('synthetic cleanup failure'));
  const recorded = await recordConfirmedAuthorizationGrant(h.workspace, grant, 'event', accepted);
  expect(recorded).toMatchObject({ status: 'recorded', grantId: grant.grantId, diagnostic: 'APPROVAL_COMMITTED_CLEANUP_REQUIRED' });
  expect((await recordConfirmedAuthorizationGrant(h.workspace, structuredClone(grant), 'event', accepted)).grantId).toBe(grant.grantId);
  expect(calls).toHaveLength(1); failure.mockRestore();
  await repairPending(ledger.paths(), ledger.writer, ledger.scope);
  expect((await readAuthorizationGrants(ledger)).grants.map(e => e.grant.grantId)).toEqual([grant.grantId]);
});

it('T08 loads hardware only after native acceptance and never in routine audit/checkpoint/verification paths', async () => {
  const { h, ledger, prepare } = await setup();
  Object.assign(h.registry, (await readRegistry()).registry);
  const source = h.registry.providers.find(p => p.id === 'approval')!;
  const tool = { id: 'fake-piv', path: '/fixture/pinned-python', digest: payloadDigest('fake-tool'), version: 'fixture', ownerUid: 0, mode: 0o755, dependencies: [] };
  h.registry.tools.push(tool);
  h.registry.providers[h.registry.providers.indexOf(source)] = { id: source.id, kind: 'hardware', toolRef: tool.id, moduleRef: tool.id,
    publicSpkiDer: source.publicSpkiDer, interaction: 'required', qualification: null, escrowLocations: [],
    serial: '12345678', slot: '9c', protocol: 'aiwg-signer.v1', maxMessageBytes: 1024, pinPolicy: 'always', touchPolicy: 'always' };
  h.save();
  vi.spyOn(hardwareBootstrapOS, 'fixtureOnly').mockImplementation(() => {});
  await withHardwareCandidate(h.registry, h.registry.providers.find(p => p.id === 'approval')!, async () => {
  vi.spyOn(hardwareQualification, 'registeredHardwareTools').mockReturnValue({ tool, module: tool });
  const loads = vi.spyOn(approvalSources, 'loadApprovalSigner').mockImplementation(async () => new LedgerSigningKey(testKey('approval')));
  const { grant } = await prepare();
  expect(loads).not.toHaveBeenCalled();
  await expect(recordConfirmedAuthorizationGrant(h.workspace, grant, 'declined', { action: 'decline' })).rejects.toThrow('Native confirmation required');
  expect(loads).not.toHaveBeenCalled();
  await recordConfirmedAuthorizationGrant(h.workspace, grant, 'hardware-event', accepted);
  expect(loads).toHaveBeenCalledTimes(1);
  loads.mockClear();
  await recordIntent(ledger, { kind: 'file.digest', target: 'file:docs/read@' + payloadDigest('routine'), payloadDigest: payloadDigest('routine'), context: {} });
  await writeCheckpoint(ledger); await verifyLedger(ledger); await listAuthorizationGrants(h.workspace);
  await exportAuthorizationBundle(ledger, { grant: grant.grantId });
  expect(loads).not.toHaveBeenCalled();
  });
});
