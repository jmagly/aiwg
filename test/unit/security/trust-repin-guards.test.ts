// Repin refusal tests reach individual history, time, authority, review and acknowledgement guards.
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authoringFixture, treeBytes, type AuthoringFixture } from '../../fixtures/effects/authorization-trust-authoring.js';
import { repinFixture } from '../../fixtures/effects/authorization-trust-repin.js';
import { installAcceptedTrust, prepareTrustInstall } from '../../../src/security/trust-paired-installer.js';
import { recheckTrustRepin } from '../../../src/security/trust-repin.js';
import { canonicalJson, sha256 } from '../../../src/security/artifact-trust.js';
import { readRegistry } from '../../../src/effects/host-registry/store.mjs';
import { recheckRecoveryCandidates } from '../../../src/effects/host-registry/recovery-validation.js';
import { objectDigest } from '../../../src/effects/host-registry/operation.js';
import { runtime } from '../../../src/effects/host-registry/runtime.mjs';
import type { HostArchiveHistory, HostJournal } from '../../../src/effects/host-registry/schema-types.js';

let h: AuthoringFixture;
const consent = { confirm: vi.fn(async () => {}) };
beforeEach(() => { h = authoringFixture(); vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg')); consent.confirm.mockClear(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); h.cleanup(); });
const request = (args: string[]) => ({ operation: 'repin' as const, workspace: h.workspace, args, interaction: consent });
const live = (name: 'root' | 'state') => join(h.workspace, `.aiwg/security/artifact-trust-${name}.json`);
type Fixture = ReturnType<typeof repinFixture>;
function candidate(f: Fixture) {
  const bytes = f.signBody(f.root); writeFileSync(h.file('next.json'), bytes);
  f.args[f.args.indexOf('--fingerprint') + 1] = sha256(bytes);
}
function replacePrevious(f: Fixture, rootBytes: Buffer, state = { ...f.state, rootSha256: sha256(rootBytes) }) {
  const stateBytes = Buffer.from(canonicalJson(state) + '\n');
  writeFileSync(h.file('previous.json'), rootBytes); writeFileSync(live('root'), rootBytes); writeFileSync(live('state'), stateBytes);
  for (const [bytes, kind] of [[rootBytes, 'roots'], [stateBytes, 'states']] as const) writeFileSync(join(h.security, kind, `${sha256(bytes)}.json`), bytes, { mode: 0o600 });
  h.registry.projects[0].acceptedRoot = { rootSha256: sha256(rootBytes), version: JSON.parse(rootBytes.toString()).signed.version };
  h.registry.projects[0].acceptedStateDigest = `sha256:${sha256(stateBytes)}`; h.save();
}
async function refuses(args: string[], reason: string) {
  const before = treeBytes(h.home), result = await installAcceptedTrust(request(args));
  expect(result.reason, JSON.stringify(result)).toBe(reason); expect(result.exitCode).not.toBe(0);
  expect(consent.confirm).not.toHaveBeenCalled(); expect(treeBytes(h.home)).toEqual(before);
}
it('refuses REPIN_IDENTITY_HISTORY_CHANGED even for an inactive identity', async () => {
  const f = repinFixture(h); f.root.signed.identities[1].independenceGroup = 'changed'; candidate(f);
  await refuses(f.args, 'REPIN_IDENTITY_HISTORY_CHANGED');
});
it('refuses candidate issuance after previous issuance but before trustedTime', async () => {
  const f = repinFixture(h); f.root.signed.issuedAt = '2026-11-29T00:00:00Z'; candidate(f);
  expect(Date.parse(f.root.signed.issuedAt)).toBeGreaterThan(Date.parse(JSON.parse(f.previous.toString()).signed.issuedAt));
  expect(Date.parse(f.root.signed.issuedAt)).toBeLessThan(Date.parse(f.state.trustedTime));
  await refuses(f.args, 'REPIN_REQUIRES_FORWARD_VERSION_AND_TIME');
});
it('recheck refuses REPIN_MIXED_AUTHORITY_REFUSED when approval policy is changed with repin', async () => {
  const f = repinFixture(h), prepared = await prepareTrustInstall(request(f.args));
  prepared.project.approvalPolicy = 'strict-independent';
  await expect(recheckTrustRepin(prepared)).rejects.toThrow('REPIN_MIXED_AUTHORITY_REFUSED');
});

function archive(history: HostArchiveHistory, persist = true) {
  const bytes = Buffer.from(canonicalJson(history)), digest = `sha256:${sha256(bytes)}` as const;
  mkdirSync(join(h.security, 'histories'), { mode: 0o700 }); writeFileSync(join(h.security, 'histories', `${sha256(bytes)}.json`), bytes, { mode: 0o600 });
  const directory = join(h.workspace, '.aiwg/security/trust-archive/retained'); mkdirSync(directory, { recursive: true, mode: 0o700 });
  const approvals = Buffer.from(canonicalJson({ schemaVersion: 'aiwg.host-archived-approvals.v1', entries: [] }));
  writeFileSync(join(directory, 'approval-history.json'), approvals, { mode: 0o600 });
  h.registry.projects[0].archivedTrust.push({ archiveId: 'retained', rootDigest: null, stateDigest: null, reason: 'retained refusal history',
    historyDigest: digest, highestRootVersion: history.highestRootVersion, approvalHistoryDigest: `sha256:${sha256(approvals)}` }); if (persist) h.save();
}
it.each(['floor', 'revocation'] as const)('repin enforces assertReplacementHistory %s without acknowledgement bypass', async kind => {
  const f = repinFixture(h), old = JSON.parse(f.previous.toString());
  old.signed.version = 2; replacePrevious(f, f.signBody(old), { ...f.state, rootVersion: 2, rootSha256: sha256(f.signBody(old)) });
  f.root.signed.version = 3; candidate(f);
  const prepared = kind === 'floor' ? await prepareTrustInstall(request(f.args)) : null;
  archive({ parsed: true, highestRootVersion: kind === 'floor' ? 3 : 1,
    revocations: kind === 'revocation' ? [{ identityId: 'operator@example.test', keyId: `sha256:${'a'.repeat(64)}`, effectiveAt: '2026-01-01T00:00:00Z',
      reason: 'permanent archive denial', scope: { assetTypes: ['authorization-grant'], namespaces: ['*'], channels: ['*'] } }] : [],
    identities: [], delegationIds: [], approvalCutoff: null, blockedSpkis: [] }, kind !== 'floor');
  if (prepared) {
    // Simulate retained history becoming stricter between preparation and its final recheck.
    prepared.view!.registry.projects[0].archivedTrust = h.registry.projects[0].archivedTrust;
    prepared.project.archivedTrust = h.registry.projects[0].archivedTrust;
    await expect(recheckTrustRepin(prepared)).rejects.toThrow('ARCHIVED_ROOT_VERSION_FLOOR');
  } else await refuses(f.args, 'ARCHIVED_REVOCATION_REQUIRED');
});

it.each(['added', 'removed', 'narrowed', 'widened', 'tiers', 'expiry'] as const)('terminal and dry-run reviews list delegation %s contents; approvals remain preserved', async kind => {
  const f = repinFixture(h), old = JSON.parse(f.previous.toString());
  // Remove the fixture's routine expiry extension so each case changes only the named property.
  f.root.signed.delegations[0].expiresAt = old.signed.delegations[0].expiresAt;
  if (kind === 'widened') {
    old.signed.delegations[0].scope.namespaces = ['example/repo']; replacePrevious(f, f.signBody(old));
  }
  h.registry.projects[0].approvals = [{ principal: 'operator@example.test', tier: 'standard', providerRef: 'routine',
    publicSpkiDer: h.registry.providers[0].publicSpkiDer!, delegationIds: ['operator-standard'], mode: 'legacy-bound' }]; h.save();
  const before = structuredClone(old.signed.delegations);
  if (kind === 'added') f.root.signed.delegations.push({ ...structuredClone(f.root.signed.delegations[0]), id: 'added-delegation' });
  if (kind === 'removed') f.root.signed.delegations = [];
  if (kind === 'narrowed') f.root.signed.delegations[0].scope.namespaces = ['example/repo'];
  if (kind === 'tiers') { f.root.signed.root.authorizationScope!.tiers = ['standard', 'administrative']; f.root.signed.delegations[0].authorizationScope!.tiers = ['administrative']; }
  if (kind === 'expiry') f.root.signed.delegations[0].expiresAt = '2027-01-01T00:00:00Z';
  candidate(f);
  const dry = await installAcceptedTrust(request([...f.args, '--dry-run']));
  expect(dry.exitCode, JSON.stringify(dry)).toBe(0);
  const changes = dry.review!.plan.repin!.changedDelegations;
  const id = kind === 'added' ? 'added-delegation' : 'operator-standard';
  expect(changes).toHaveLength(1); expect(changes[0]).toContain(id);
  expect(changes[0]).toContain(canonicalJson(before.find((d: { id: string }) => d.id === id) ?? null));
  expect(changes[0]).toContain(canonicalJson(f.root.signed.delegations.find(d => d.id === id) ?? null));
  const plain = await h.text([...f.args, '--dry-run']);
  expect(plain.exitCode, plain.message).toBe(0);
  for (const change of changes) expect(plain.message).toContain(JSON.stringify(change));
  const result = await installAcceptedTrust(request(f.args));
  expect(result.exitCode, JSON.stringify(result)).toBe(0); expect(result.earlierApprovalsPreserved).toBe(true);
  const display = JSON.parse(consent.confirm.mock.calls[0][0]); expect(display.plan.repin.changedDelegations).toEqual(changes);
  expect((await readRegistry()).registry.projects[0].approvals).toEqual(h.registry.projects[0].approvals);
});

it.each(['old-root', 'old-state', 'pin-source'] as const)('dropped-revocation acknowledgement binds changed %s even with coherent stored copies', async kind => {
  const f = repinFixture(h, true); f.root.signed.revocations = []; candidate(f);
  const prepared = await prepareTrustInstall(request([...f.args, '--dry-run'])), ack = prepared.plan.repin!.requiredAcknowledgement!;
  const candidateBytes = readFileSync(h.file('next.json'));
  expect(ack).toBe(`sha256:${sha256(Buffer.from(canonicalJson({
    previousRoot: `sha256:${sha256(f.previous)}`, previousState: `sha256:${sha256(f.stateBytes)}`,
    candidate: `sha256:${sha256(candidateBytes)}`, fingerprint: sha256(candidateBytes), pinSource: 'same-computer',
    droppedRevocations: JSON.parse(f.previous.toString()).signed.revocations.map(canonicalJson),
  })))}`);
  if (kind === 'old-root') replacePrevious(f, Buffer.from(JSON.stringify(JSON.parse(f.previous.toString()), null, 2)));
  if (kind === 'old-state') replacePrevious(f, f.previous, { ...f.state, channels: {} });
  if (kind === 'pin-source') { f.args[f.args.indexOf('--pin-source') + 1] = 'checked-elsewhere'; f.args.splice(f.args.indexOf('--ack-same-computer'), 1); }
  await refuses([...f.args, '--ack-dropped-revocations', ack], 'DROPPED_REVOCATIONS_ACKNOWLEDGEMENT_REQUIRED');
});
it.each(['previous-copy', 'live-root', 'live-state', 'accepted-root', 'accepted-state', 'root-snapshot', 'state-snapshot'] as const)(
  'an acknowledged repin refuses substitution of the stored %s', async kind => {
    const f = repinFixture(h, true); f.root.signed.revocations = []; candidate(f);
    const prepared = await prepareTrustInstall(request([...f.args, '--dry-run'])), ack = prepared.plan.repin!.requiredAcknowledgement!;
    if (kind === 'previous-copy') writeFileSync(h.file('previous.json'), Buffer.concat([f.previous, Buffer.from(' ')]));
    if (kind === 'live-root') writeFileSync(live('root'), Buffer.concat([f.previous, Buffer.from(' ')]));
    if (kind === 'live-state') writeFileSync(live('state'), Buffer.concat([f.stateBytes, Buffer.from(' ')]));
    if (kind === 'accepted-root') { h.registry.projects[0].acceptedRoot!.rootSha256 = 'a'.repeat(64); h.save(); }
    if (kind === 'accepted-state') { h.registry.projects[0].acceptedStateDigest = `sha256:${'a'.repeat(64)}`; h.save(); }
    if (kind === 'root-snapshot' || kind === 'state-snapshot') {
      const bytes = kind === 'root-snapshot' ? f.previous : f.stateBytes;
      writeFileSync(join(h.security, kind === 'root-snapshot' ? 'roots' : 'states', `${sha256(bytes)}.json`), 'substituted');
    }
    await refuses([...f.args, '--ack-dropped-revocations', ack], kind.endsWith('snapshot') ? 'IMMUTABLE_HOST_SNAPSHOT_CHANGED' : kind === 'accepted-root' ? 'TRUST_INSTALL_REFUSED' : 'HOST_ROOT_MISMATCH');
  });

it('recovery rejects an administrative authorization for a terminal-only repin journal', async () => {
  const f = repinFixture(h), before = await readRegistry(), rename = runtime.fs.renameSync;
  vi.spyOn(runtime.fs, 'renameSync').mockImplementation((from, to) => {
    if (String(to) === live('state')) throw new Error('synthetic crash'); return rename(from, to);
  });
  expect((await installAcceptedTrust(request(f.args))).exitCode).not.toBe(0); vi.restoreAllMocks();
  const journal: HostJournal = JSON.parse(readFileSync(join(h.security, 'transaction.json'), 'utf8'));
  const after = JSON.parse(readFileSync(join(h.security, 'transactions', journal.id, 'registry-after.json'), 'utf8'));
  await recheckRecoveryCandidates(journal, before.registry, after);
  journal.authorization.method = 'administrative';
  await expect(recheckRecoveryCandidates(journal, before.registry, after)).rejects.toThrow('REPIN_TERMINAL_AUTHORIZATION_REQUIRED');
});

it('authorize rechecks a tampered stored delegation review even with its digest and directory updated', async () => {
  const f = repinFixture(h);
  const dry = await installAcceptedTrust(request([...f.args, '--dry-run']));
  expect(dry.exitCode, JSON.stringify(dry)).toBe(0);
  const plan = dry.review!.plan, oldDirectory = join(h.security, 'proposals', objectDigest(plan).slice(7));
  expect(plan.repin!.changedDelegations.length).toBeGreaterThan(0);
  plan.repin!.changedDelegations = [];
  const digest = objectDigest(plan), directory = join(h.security, 'proposals', digest.slice(7));
  writeFileSync(join(oldDirectory, 'plan.json'), canonicalJson(plan) + '\n'); renameSync(oldDirectory, directory);
  const before = treeBytes(h.home);
  const result = await installAcceptedTrust(request(['--authorize', digest]));
  expect(result.reason, JSON.stringify(result)).toBe('REPIN_PLAN_INVALID');
  expect(consent.confirm).not.toHaveBeenCalled(); expect(treeBytes(h.home)).toEqual(before);
});
it('repin terminal and dry-run review escape U+202E in delegation fields', async () => {
  const f = repinFixture(h);
  f.root.signed.delegations[0].authorizationScope!.resources = ['docs/\u202e']; candidate(f);
  const dry = await installAcceptedTrust(request([...f.args, '--dry-run']));
  expect(dry.exitCode, JSON.stringify(dry)).toBe(0);
  const changes = dry.review!.plan.repin!.changedDelegations;
  expect(changes.join()).toContain('docs/\\u202e'); expect(changes.join()).not.toContain('\u202e');
  const plain = await h.text([...f.args, '--dry-run']);
  expect(plain.exitCode, plain.message).toBe(0); expect(plain.message).not.toContain('\u202e');
  const result = await installAcceptedTrust(request(f.args));
  expect(result.exitCode, JSON.stringify(result)).toBe(0);
  expect(consent.confirm.mock.calls[0][0]).not.toContain('\u202e');
  expect(JSON.parse(consent.confirm.mock.calls[0][0]).plan.repin.changedDelegations).toEqual(changes);
});

it('repin terminal and dry-run review escape U+202E in dropped revocations', async () => {
  const f = repinFixture(h, true), old = JSON.parse(f.previous.toString());
  old.signed.revocations[0].reason = 'revoked/\u202e'; replacePrevious(f, f.signBody(old));
  f.root.signed.revocations = []; candidate(f);
  const dry = await installAcceptedTrust(request([...f.args, '--dry-run']));
  expect(dry.exitCode, JSON.stringify(dry)).toBe(0);
  const review = dry.review!.plan.repin!;
  expect(review.droppedRevocations.join()).toContain('revoked/\\u202e'); expect(review.droppedRevocations.join()).not.toContain('\u202e');
  const plain = await h.text([...f.args, '--dry-run']);
  expect(plain.exitCode, plain.message).toBe(0); expect(plain.message).not.toContain('\u202e');
  const result = await installAcceptedTrust(request([...f.args, '--ack-dropped-revocations', review.requiredAcknowledgement!]));
  expect(result.exitCode, JSON.stringify(result)).toBe(0);
  expect(consent.confirm.mock.calls[0][0]).not.toContain('\u202e');
  expect(JSON.parse(consent.confirm.mock.calls[0][0]).plan.repin.droppedRevocations).toEqual(review.droppedRevocations);
});
