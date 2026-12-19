import { archivedHistory } from '../../../../src/effects/host-registry/archive-history.js';
import { registryStatus } from '../../../../src/effects/host-registry/status.js';
// Trust migration, archival and state repair use synthetic roots and a temporary account only.
import { legacyTrust } from '../../../fixtures/effects/authorization-trust-legacy.js';
import { terminalOS } from '../../../../src/effects/host-registry/terminal.js';
import { sign } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
import { authorizationRoot, signedRoot } from '../../../fixtures/effects/authorization-trust.js';
import { testKey } from '../helpers.js';
import { LedgerSigningKey, staticKeyProvider } from '../../../../src/effects/keys.js';
import { openEffectLedger, initLedgerKeyring } from '../../../../src/effects/ledger.js';
import { bootstrapTrustRoot, canonicalJson, channelStateKey, sha256, trustRootSigningBytes, verifyThresholdSignatures } from '../../../../src/security/artifact-trust.js';
import { installAcceptedTrust } from '../../../../src/security/trust-paired-installer.js';
import { prepareAdoptionRenewal } from '../../../../src/config/adoption-renewal.js';
import { registryKeysCommand } from '../../../../src/cli/handlers/effect-registry.js';
import { byteDigest } from '../../../../src/effects/host-registry/inventory.js';
import { validateRegistry } from '../../../../src/effects/host-registry/schema.mjs';
import { readRegistry } from '../../../../src/effects/host-registry/store.mjs';
import { assertReplacementHistory, archivedApprovalFailure } from '../../../../src/effects/host-registry/history.js';
import { strictBundleFixture, fixtureLine, fixtureStatement } from '../../../fixtures/effects/strict-approval.js';
import { authorizationGrantIdentity, type AuthorizationGrantV3 } from '../../../../src/effects/authorization-grant.js';
import { effectId } from '../../../../src/effects/identity.js';
import { verifyLedger } from '../../../../src/effects/verify.js';
import { indexName } from '../../../../src/effects/store.js';
let home: string, workspace: string, path: string, rootPath: string, statePath: string, restore: () => void, configPath: string;
const key = new LedgerSigningKey(testKey('a')), consent = { confirm: async () => {} };
beforeEach(async () => {
  home = fs.mkdtempSync(join(tmpdir(), 'trust-lifecycle-')); restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  vi.stubEnv('AIWG_CONFIG', join(home, '.config/aiwg'));
  workspace = join(home, 'workspace'); fs.mkdirSync(join(workspace, '.aiwg/security'), { recursive: true, mode: 0o700 });
  path = join(home, 'legacy-key'); fs.writeFileSync(path, testKey('a').export({ type: 'pkcs8', format: 'der' }).toString('base64'), { mode: 0o600 });
  configPath = join(workspace, '.aiwg/aiwg.config');
  fs.writeFileSync(configPath, JSON.stringify({ effects: { tenant: 'local', project: 'fixture', keyProvider: { type: 'file', path } } }), { mode: 0o600 });
  rootPath = join(workspace, '.aiwg/security/artifact-trust-root.json'); statePath = join(workspace, '.aiwg/security/artifact-trust-state.json');
  await initLedgerKeyring(openEffectLedger({ projectDir: workspace, scope: { tenant: 'local', project: 'fixture', subsystem: 'custom' }, writer: 'legacy', keyProvider: staticKeyProvider(testKey('a')) }));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); restore(); fs.rmSync(home, { recursive: true, force: true }); });
function baseArgs() { return ['keys', 'adopt', '--workspace', workspace, '--tenant', 'local', '--project', 'fixture', '--expected-config-digest', byteDigest(fs.readFileSync(configPath)), '--expected-registry-digest', 'absent']; }
function groups() { return ['--subsystem', 'review', '--dormant', '--subsystem', 'job', '--dormant', '--subsystem', 'delivery', '--dormant', '--subsystem', 'custom', '--id', 'legacy-custom', '--kind', 'file', '--path', path, '--expected-keyid', key.keyid]; }
function existing(root: Buffer) { return ['--trust', 'existing', '--trust-root', rootPath, '--trust-state', statePath, '--expected-root-sha256', sha256(root), '--expected-root-version', String(JSON.parse(root.toString()).signed.version)]; }
async function run(flags: string[]) { const result = await registryKeysCommand({ cwd: workspace, args: [...flags, '--format', 'json'] } as any, {}, consent); return { ...result, json: JSON.parse(result!.message!) }; }
function install(root = authorizationRoot(), invalidSignature = false) {
  const bytes = signedRoot(root); fs.writeFileSync(rootPath, bytes, { mode: 0o600 });
  const at = new Date(Math.min(Date.now(), Date.parse(root.signed.expiresAt) - 1000)).toISOString();
  fs.writeFileSync(statePath, canonicalJson(bootstrapTrustRoot(bytes, sha256(bytes), at).state), { mode: 0o600 });
  if (!invalidSignature) return bytes;
  root.signatures[0].sig = Buffer.alloc(64).toString('base64');
  const invalid = Buffer.from(canonicalJson(root)); fs.writeFileSync(rootPath, invalid); return invalid;
}
describe('paired lifecycle and negative history', () => {
  it.each(['malformed', 'expired'] as const)('a planted v3 approval without a tuple cannot block %s root archive', async kind => {
    const bundle = await strictBundleFixture(workspace), scope = { tenant: 'local', project: 'fixture', subsystem: 'custom' as const };
    bundle.keyring.scope = scope;
    let previous: string | null = null;
    bundle.inclusion.segments[0].lines = bundle.inclusion.segments[0].lines.map((line, index) => {
      const statement = JSON.parse(Buffer.from(line.envelope.payload, 'base64').toString('utf8'));
      statement.predicate.scope = scope;
      statement.predicate.effectId = effectId({ scope, ...authorizationGrantIdentity(statement.predicate.authorizationGrant.grantId) });
      statement.predicate.prev = previous;
      const result = fixtureLine(statement, 'a', index === 1); previous = result.recordHash; return result;
    });
    const ledger = openEffectLedger({ projectDir: workspace, scope, writer: 'reader' }), paths = ledger.paths();
    fs.writeFileSync(paths.keyring, canonicalJson(bundle.keyring));
    fs.writeFileSync(join(paths.segments, 'writer-a.jsonl'), bundle.inclusion.segments[0].lines.map(line => canonicalJson(line) + '\n').join(''), { mode: 0o600 });
    const indexKey = Buffer.from(fs.readFileSync(paths.indexKey, 'utf8'), 'hex');
    for (const line of bundle.inclusion.segments[0].lines) {
      const p = JSON.parse(Buffer.from(line.envelope.payload, 'base64').toString('utf8')).predicate;
      const entry = { schemaVersion: 'aiwg.effect.index.v1', effectId: p.effectId, role: 'intent', phase: p.phase,
        payloadDigest: p.payloadDigest, writer: line.writer, seq: line.seq, recordHash: line.recordHash };
      fs.writeFileSync(join(paths.index, indexName(indexKey, scope, p.effectId, 'intent')), canonicalJson(entry) + '\n', { mode: 0o600 });
    }
    expect(await verifyLedger(ledger)).toMatchObject({ ok: true, failures: [] });
    if (kind === 'malformed') fs.writeFileSync(rootPath, '{malformed', { mode: 0o600 });
    else {
      const root = authorizationRoot(); root.signed.expiresAt = new Date(Date.now() - 86400000).toISOString();
      root.signed.delegations[0].expiresAt = root.signed.expiresAt; install(root);
    }
    const result = await run([...baseArgs(), '--trust', 'archive-invalid', '--trust-root', rootPath, '--trust-state', statePath,
      '--expected-root-file-digest', byteDigest(fs.readFileSync(rootPath)), '--expected-state-file-digest', fs.existsSync(statePath) ? byteDigest(fs.readFileSync(statePath)) : 'absent',
      '--archive-reason', 'recover despite planted approval', ...groups(), '--interactive']);
    expect(result.exitCode, result.message).toBe(0);
    const project = (await readRegistry()).registry.projects[0], archive = project.archivedTrust[0];
    const grant = fixtureStatement(bundle).predicate.authorizationGrant as AuthorizationGrantV3;
    expect(archivedHistory(archive).blockedSpkis).not.toContain(grant.keyId);
    expect(result.json.reapprovalRequired).toContainEqual({ grantId: grant.grantId,
      effectId: fixtureStatement(bundle).predicate.effectId, writer: 'writer-a', reason: 'approval-proof-unverified' });
    const history = JSON.parse(fs.readFileSync(join(workspace, '.aiwg/security/trust-archive', archive.archiveId, 'approval-history.json'), 'utf8'));
    expect(history.entries.some((entry: { grantId: string }) => entry.grantId === grant.grantId)).toBe(false);
    expect(fs.existsSync(rootPath)).toBe(false);
  });
  it('first adoption atomically renews a lapsed ceiling and preserves all three real maintenance paths', async () => {
    const now = Date.now(), config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    config.authorization = { version: '1', default_effect: 'deny', resources: {}, permissions: {}, roles: {}, assignments: [], hitl: { version: '1', enabled: true, reviewedAt: new Date(now - 40 * 86400000).toISOString(), expiresAt: new Date(now - 10 * 86400000).toISOString(),
      maxAgeSeconds: 2592000, profiles: {}, deny: [], requireReview: [], tiers: { administrative: { categories: ['admin.delegation.write', 'admin.policy.write', 'admin.effect-keys.write'], maxLifetimeSeconds: 3600, threshold: 1, maxUses: 1 } } } };
    fs.writeFileSync(configPath, JSON.stringify(config));
    const bytes = install(authorizationRoot(['standard', 'administrative']));
    const beforeDigest = byteDigest(fs.readFileSync(configPath));
    const prepared = await prepareAdoptionRenewal([{ target: workspace, reviewedAt: new Date(now - 60000).toISOString(), expiresAt: new Date(now + 20 * 86400000).toISOString(), expectedPolicyDigest: beforeDigest }]);
    const appendix = join(home, 'renewal.json'); fs.writeFileSync(appendix, canonicalJson(prepared.appendix), { mode: 0o600 });
    const result = await run([...baseArgs(), ...existing(bytes), ...groups(), '--prepare-admin-plan', appendix, '--interactive']);
    expect(result.exitCode, result.message).toBe(0);
    const view = await readRegistry(), project = view.registry.projects[0];
    expect(project.adminPolicy).toBe('grant-required'); expect(project.ceilingPreimages[0].digest).not.toBe(beforeDigest);
    const current = JSON.parse(fs.readFileSync(configPath, 'utf8')); delete current.authorization.hitl.reviewedAt; delete current.authorization.hitl.expiresAt;
    delete config.authorization.hitl.reviewedAt; delete config.authorization.hitl.expiresAt; expect(current).toEqual(config);
    const status = await run(['keys', 'status', '--workspace', workspace]);
    expect(status.exitCode, status.message).toBe(0); expect(status.json.administrativePaths).toHaveLength(3);
    expect(status.json.administrativePaths.every((row: any) => row.usable)).toBe(true);
  });
  it('state-only repair restores host-accepted channels and time after the live state is deleted', async () => {
    const bytes = install(), state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    state.channels[channelStateKey('fixture', 'stable')] = { namespace: 'fixture', channel: 'stable', sequence: 4, artifactSha256: 'f'.repeat(64), version: '1', verifiedAt: new Date(Date.now() - 60000).toISOString() };
    fs.writeFileSync(statePath, canonicalJson(state));
    expect((await run([...baseArgs(), ...existing(bytes), ...groups(), '--interactive'])).exitCode).toBe(0);
    const view = await readRegistry(); fs.unlinkSync(statePath);
    const result = await installAcceptedTrust({ operation: 'update', workspace, interaction: consent, args: ['trust', 'update', '--workspace', workspace, '--repair-state', '--expected-registry-digest', view.digest,
      '--expected-root-sha256', sha256(bytes), '--expected-state-file-digest', 'absent', '--interactive'] });
    expect(result.exitCode, JSON.stringify(result)).toBe(0);
    const repaired = JSON.parse(fs.readFileSync(statePath, 'utf8')); expect(repaired.channels).toEqual(state.channels);
    expect(Date.parse(repaired.trustedTime)).toBeGreaterThanOrEqual(Date.parse(state.trustedTime));
    expect((await readRegistry()).registry.projects[0].acceptedRoot).toEqual(view.registry.projects[0].acceptedRoot);
  });
  it.each([false, true])('archives an expired root with revocations and refuses omission, alias reuse and version reset (bad signature: %s)', async invalidSignature => {
    const root = authorizationRoot(); root.signed.version = 4; root.signed.expiresAt = new Date(Date.now() - 86400000).toISOString(); root.signed.delegations[0].expiresAt = root.signed.expiresAt;
    root.signed.revocations.push({ schemaVersion: 'aiwg.effect.key-revocation.v1', identityId: 'operator@example.test', keyId: key.keyid, effectiveAt: '2026-02-01T00:00:00Z', scope: { assetTypes: ['*'], namespaces: ['*'], channels: ['*'] }, reason: 'fixture revocation' });
    install(root, invalidSignature); const rootDigest = byteDigest(fs.readFileSync(rootPath)), stateDigest = byteDigest(fs.readFileSync(statePath));
    const result = await run([...baseArgs(), '--trust', 'archive-invalid', '--trust-root', rootPath, '--trust-state', statePath, '--expected-root-file-digest', rootDigest,
      '--expected-state-file-digest', stateDigest, '--archive-reason', 'expired synthetic root', ...groups(), '--interactive']);
    expect(result.exitCode, result.message).toBe(0); expect(fs.existsSync(rootPath)).toBe(false); expect(fs.existsSync(statePath)).toBe(false);
    const project = (await readRegistry()).registry.projects[0]; expect(project.acceptedRoot).toBeNull(); expect(archivedHistory(project.archivedTrust[0]).highestRootVersion).toBe(4);
    const next = authorizationRoot(); expect(() => assertReplacementHistory(project, next)).toThrow('VERSION_FLOOR');
    next.signed.version = 5; expect(() => assertReplacementHistory(project, next)).toThrow('REVOCATION_REQUIRED');
    next.signed.revocations = root.signed.revocations; expect(() => assertReplacementHistory(project, next)).toThrow('AUTHORITY_DENIED');
  });
  it('malformed root freezes a cutoff, blocks earlier approvals and requires a fresh UUID namespace', async () => {
    fs.writeFileSync(rootPath, '{malformed', { mode: 0o600 });
    const result = await run([...baseArgs(), '--trust', 'archive-invalid', '--trust-root', rootPath, '--trust-state', statePath, '--expected-root-file-digest', byteDigest(fs.readFileSync(rootPath)),
      '--expected-state-file-digest', 'absent', '--archive-reason', 'malformed synthetic root', ...groups(), '--interactive']);
    expect(result.exitCode, result.message).toBe(0);
    const project = (await readRegistry()).registry.projects[0], history = archivedHistory(project.archivedTrust[0]);
    expect(history.parsed).toBe(false); expect(history.approvalCutoff).toBeTruthy();
    expect(archivedApprovalFailure(project, undefined, key.keyid, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')).toBeTruthy();
    expect(() => assertReplacementHistory(project, authorizationRoot())).toThrow('FRESH_NAMESPACE_REQUIRED');
  });
  it.each([false, true])('an unverified higher state version cannot raise the retained root floor (bad signature: %s)', async invalidSignature => {
    const root = authorizationRoot(); root.signed.expiresAt = new Date(Date.now() - 86400000).toISOString(); root.signed.delegations[0].expiresAt = root.signed.expiresAt;
    install(root, invalidSignature); const state = JSON.parse(fs.readFileSync(statePath, 'utf8')); state.rootVersion = 9;
    fs.writeFileSync(statePath, canonicalJson(state));
    const result = await run([...baseArgs(), '--trust', 'archive-invalid', '--trust-root', rootPath, '--trust-state', statePath, '--expected-root-file-digest', byteDigest(fs.readFileSync(rootPath)),
      '--expected-state-file-digest', byteDigest(fs.readFileSync(statePath)), '--archive-reason', 'expired with later state', ...groups(), '--interactive']);
    expect(result.exitCode, result.message).toBe(0);
    const project = (await readRegistry()).registry.projects[0]; expect(archivedHistory(project.archivedTrust[0]).highestRootVersion).toBe(1);
    const candidate = authorizationRoot(); candidate.signed.version = 1;
    expect(() => assertReplacementHistory(project, candidate)).toThrow('VERSION_FLOOR');
  });
});

describe('multi-location archival discovery', () => {
  it.each([false, true])('archives every differing safe state copy and enforces every retained digest (bad signature: %s)', async invalidSignature => {
    const root = authorizationRoot(); root.signed.expiresAt = new Date(Date.now() - 86400000).toISOString(); root.signed.delegations[0].expiresAt = root.signed.expiresAt;
    const bytes = install(root, invalidSignature), externalRoot = join(home, 'external-root.json'), externalState = join(home, 'external-state.json');
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8')); state.channels[channelStateKey('fixture', 'stable')] = { namespace: 'fixture', channel: 'stable', sequence: 8, artifactSha256: 'e'.repeat(64), version: '8', verifiedAt: new Date(Date.now() - 60000).toISOString() };
    fs.writeFileSync(externalRoot, bytes, { mode: 0o600 }); fs.writeFileSync(externalState, canonicalJson(state), { mode: 0o600 });
    const result = await run([...baseArgs(), '--trust', 'archive-invalid', '--trust-root', externalRoot, '--trust-state', externalState,
      '--expected-root-file-digest', byteDigest(bytes), '--expected-state-file-digest', byteDigest(fs.readFileSync(externalState)), '--archive-reason', 'expired with distinct states', ...groups(), '--interactive']);
    expect(result.exitCode, result.message).toBe(0);
    const project = (await readRegistry()).registry.projects[0], archive = project.archivedTrust[0];
    expect(archive.discoveredFiles).toHaveLength(4);
    expect(new Set(archive.discoveredFiles!.filter(f => f.archiveName.endsWith('-state.json')).map(f => f.digest)).size).toBe(2);
    for (const file of [rootPath, statePath]) expect(fs.existsSync(file)).toBe(false);
    expect(fs.readFileSync(externalRoot)).toEqual(bytes); expect(fs.existsSync(externalState)).toBe(true);
    const extra = archive.discoveredFiles!.find(f => f.sourcePath === statePath)!;
    fs.writeFileSync(join(workspace, '.aiwg/security/trust-archive', archive.archiveId, extra.archiveName), 'tampered');
    expect(() => assertReplacementHistory(project, authorizationRoot())).toThrow('ARCHIVED_DISCOVERY_INVALID');
  });
});

describe('complete bounded registry status', () => {
  it('distinguishes needs-adopt and not-enrolled without loading keys', async () => {
    fs.unlinkSync(path);
    expect(await registryStatus(workspace)).toMatchObject({ registryState: 'needs-adopt', exitCode: 2 });
    fs.rmSync(join(workspace, '.aiwg/effects'), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify({ effects: { tenant: 'local', project: 'fixture' } }));
    expect(await registryStatus(workspace)).toMatchObject({ registryState: 'not-enrolled', exitCode: 2 });
  });
  it('reports enrolled, state repair needed and retired even after the workspace disappears', async () => {
    const bytes = install(); expect((await run([...baseArgs(), ...existing(bytes), ...groups(), '--interactive'])).exitCode).toBe(0);
    expect(await registryStatus(workspace)).toMatchObject({ registryState: 'enrolled', exitCode: 0 });
    const state = fs.readFileSync(statePath); fs.unlinkSync(statePath);
    const repair = await registryStatus(workspace);
    expect(repair).toMatchObject({ registryState: 'repair-needed', exitCode: 6 });
    expect(repair.remediationArgv).toContain('--repair-state'); expect(repair.remediationArgv).toContain('absent');
    fs.writeFileSync(statePath, state, { mode: 0o600 });
    expect((await run(['keys', 'unenroll', '--workspace', workspace, '--expected-registry-digest', (await readRegistry()).digest, '--reason', 'synthetic retirement', '--interactive'])).exitCode).toBe(0);
    fs.rmSync(workspace, { recursive: true });
    expect(await registryStatus(workspace)).toMatchObject({ registryState: 'retired', reason: 'HOST_PROJECT_RETIRED', exitCode: 2 });
  });
  it('finishes first paired install after key-only adoption and binds legacy approval tuples', async () => {
    expect((await run([...baseArgs(), '--trust', 'none', ...groups(), '--interactive'])).exitCode).toBe(0);
    const candidate = signedRoot(authorizationRoot(['standard', 'administrative'])), file = join(home, 'new-root.json'); fs.writeFileSync(file, candidate, { mode: 0o600 });
    const result = await installAcceptedTrust({ operation: 'bootstrap', workspace, interaction: consent, args: ['--workspace', workspace, '--root', file,
      '--fingerprint', sha256(candidate), '--expected-registry-digest', (await readRegistry()).digest, '--first-enrollment', '--ack-first-enrollment-no-admin', '--interactive'] });
    expect(result.exitCode, JSON.stringify(result)).toBe(0);
    expect((await readRegistry()).registry.projects[0].approvals.map(a => a.tier).sort()).toEqual(['administrative', 'standard']);
  });
});
it('B5 stores negative history beside the registry and refuses a digest mismatch', async () => {
  const body = authorizationRoot(); body.signed.expiresAt = '2026-12-01T00:00:00.000Z';
  signedRoot(body); body.signatures[0].sig = Buffer.alloc(64).toString('base64');
  const bytes = Buffer.from(canonicalJson(body)); fs.writeFileSync(rootPath, bytes, { mode: 0o600 });
  fs.writeFileSync(statePath, '{}', { mode: 0o600 });
  const result = await run([...baseArgs(), '--trust', 'archive-invalid', '--trust-root', rootPath, '--trust-state', statePath,
    '--expected-root-file-digest', byteDigest(bytes), '--expected-state-file-digest', byteDigest(Buffer.from('{}')), '--archive-reason', 'expired fixture', ...groups(), '--interactive']);
  expect(result.exitCode, result.message).toBe(0);
  const project = (await readRegistry()).registry.projects[0], archive = project.archivedTrust[0];
  expect(archive).not.toHaveProperty('history'); expect(archivedHistory(archive).highestRootVersion).toBe(body.signed.version);
  const history = join(home, '.config/aiwg/security/histories', `${archive.historyDigest.slice(7)}.json`);
  fs.writeFileSync(history, '{}'); expect(() => archivedHistory(archive)).toThrow('ARCHIVED_NEGATIVE_HISTORY_INVALID');
});
it('C3 tampering with preparedAt in a public appendix cannot change the host sample', async () => {
  const { assertRenewalPreparation, retainRenewalPreparation } = await import('../../../../src/effects/host-registry/renewal-preparation.js');
  const appendix = { preparedAt: new Date().toISOString() }, bytes = Buffer.from(canonicalJson(appendix));
  retainRenewalPreparation(Buffer.from(canonicalJson(appendix) + '\n')); assertRenewalPreparation(bytes);
  appendix.preparedAt = new Date(Date.now() + 300000).toISOString();
  expect(() => assertRenewalPreparation(Buffer.from(canonicalJson(appendix)))).toThrow();
});

it('an expired never-adopted root adopts through its status archive-invalid command', async () => {
  const root = authorizationRoot(); root.signed.expiresAt = '2026-12-01T00:00:00Z'; root.signed.delegations[0].expiresAt = root.signed.expiresAt;
  const bytes = install(root);
  const refused = await run([...baseArgs(), ...existing(bytes), ...groups(), '--interactive']);
  expect(refused.json.reason).toBe('HOST_ROOT_EXPIRED'); expect(refused.message).not.toContain('repin');
  expect(refused.json.remediationArgv).toContain('archive-invalid');
  const status = await registryStatus(workspace);
  expect(status.reason).toBe('HOST_ADOPTION_REQUIRED'); expect(status.adoptArgv).toContain('archive-invalid');
  expect(status.adoptArgv).not.toContain('repin');
  const result = await run(status.adoptArgv.slice(2));
  expect(result.exitCode, result.message).toBe(0);
  const project = (await readRegistry()).registry.projects[0];
  expect(project.acceptedRoot).toBeNull(); expect(project.archivedTrust).toHaveLength(1);
  expect(fs.existsSync(rootPath)).toBe(false); expect(fs.existsSync(statePath)).toBe(false);
});
it.each([
  { next: false, advice: 'archive-invalid' },
  { next: true, advice: 're-signing' },
])('apply-time expiry with next-root=$next refuses with $advice guidance', async ({ next, advice }) => {
  const start = '2026-12-17T00:00:00Z', boundary = '2026-12-17T00:01:00Z';
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(start));
  const root = authorizationRoot();
  root.signed.expiresAt = next ? '2026-12-17T00:02:00Z' : boundary;
  root.signed.delegations[0].expiresAt = root.signed.expiresAt;
  const bytes = install(root), state = fs.readFileSync(statePath);
  const args = [...baseArgs(), ...existing(bytes), ...groups(), '--interactive'];
  if (next) {
    const candidate = structuredClone(root); candidate.signed.version++; candidate.signed.issuedAt = start;
    candidate.signed.expiresAt = boundary; candidate.signed.delegations[0].expiresAt = boundary;
    const file = join(home, 'next-root.json'), candidateBytes = signedRoot(candidate);
    fs.writeFileSync(file, candidateBytes, { mode: 0o600 });
    args.push('--next-root', file, '--expected-next-root-sha256', sha256(candidateBytes));
  }
  const confirm = vi.fn(async () => {
    // Advance only at terminal confirmation, after preparation and its live-root recheck.
    if (confirm.mock.calls.length === 2) vi.setSystemTime(new Date(boundary));
  });
  const result = await registryKeysCommand({ cwd: workspace, args: [...args, '--json'] } as any, {}, { confirm });
  const refused = JSON.parse(result!.message!);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(result!.exitCode).toBe(1); expect(refused.exitCode).toBe(1);
  expect(refused.reason).toBe('HOST_ROOT_EXPIRED');
  const resign = 'create a new draft with a later expiry and have it signed again';
  if (advice === 'archive-invalid') {
    const prepareRefusal = await run(args);
    expect(refused.reasonDetail).toBe(prepareRefusal.json.reasonDetail);
    expect(refused.reasonDetail).toContain('never-adopted legacy root has expired; use archive-invalid');
    expect(refused.reasonDetail).not.toContain(resign);
    expect(refused.remediationArgv).toEqual([
      'aiwg', 'effect', ...baseArgs(), '--trust', 'archive-invalid', '--trust-root', rootPath, '--trust-state', statePath,
      '--expected-root-file-digest', byteDigest(bytes), '--expected-state-file-digest', byteDigest(state),
      '--archive-reason', 'archive invalid legacy trust; end its approval authority', ...groups(), '--interactive',
    ]);
    expect(refused.remediationArgv).toEqual(prepareRefusal.json.remediationArgv);
  } else {
    expect(refused.reasonDetail).toContain(resign);
    expect(refused.reasonDetail).not.toContain('archive-invalid');
    expect(refused.remediationArgv).not.toContain('archive-invalid');
  }
  expect(fs.readFileSync(rootPath)).toEqual(bytes); expect(fs.readFileSync(statePath)).toEqual(state);
  for (const file of ['key-registry.json', 'transaction.json']) expect(fs.existsSync(join(home, '.config/aiwg/security', file))).toBe(false);
});
it.each(['existing', 'archive-invalid'])('a signed non-strict root refuses %s adoption with policy guidance and no archival command', async mode => {
  const root = authorizationRoot(); root.signed.delegations[0].authorizationScope!.resources = ['role:*'];
  const bytes = install(root), before = fs.readFileSync(statePath);
  const trust = mode === 'existing' ? existing(bytes) : ['--trust', 'archive-invalid', '--trust-root', rootPath, '--trust-state', statePath,
    '--expected-root-file-digest', byteDigest(bytes), '--expected-state-file-digest', byteDigest(before), '--archive-reason', 'policy refused'];
  const result = await run([...baseArgs(), ...trust, ...groups(), '--interactive']);
  expect(result.exitCode).not.toBe(0);
  expect(result.json.reason).toBe(mode === 'existing' ? 'REGISTRY_INPUT_REFUSED' : 'VALID_ROOT_REQUIRES_STATE_ONLY_REPAIR');
  if (mode === 'existing') expect(result.json.reasonDetail).toContain('Invalid exact-role delegation');
  expect(result.json.reasonDetail).toContain('externally signed N+1 root');
  expect(result.json.reasonDetail).toContain('--next-root');
  expect(result.json.remediationArgv).not.toContain('archive-invalid'); expect(result.json.adoptArgv).not.toContain('archive-invalid');
  expect(fs.readFileSync(rootPath)).toEqual(bytes); expect(fs.readFileSync(statePath)).toEqual(before);
});
it('a badly signed root refusal still prints the byte-bound archive-invalid command', async () => {
  const bytes = install(authorizationRoot(), true);
  const result = await run([...baseArgs(), ...existing(bytes), ...groups(), '--interactive']);
  expect(result.exitCode).not.toBe(0);
  expect(result.json.remediationArgv[result.json.remediationArgv.indexOf('--trust') + 1]).toBe('archive-invalid');
  expect(result.json.remediationArgv).toContain(byteDigest(bytes)); expect(fs.readFileSync(rootPath)).toEqual(bytes);
});

it('each discovered root is checked alone even when selected root is malformed and state is absent', async () => {
  const bytes = install(), external = join(home, 'malformed-root.json'); fs.writeFileSync(external, '{bad', { mode: 0o600 });
  fs.unlinkSync(statePath);
  const result = await run([...baseArgs(), '--trust', 'archive-invalid', '--trust-root', external, '--trust-state', statePath,
    '--expected-root-file-digest', byteDigest(Buffer.from('{bad')), '--expected-state-file-digest', 'absent', '--archive-reason', 'malformed selected root', ...groups(), '--interactive']);
  expect(result.json.reason).toBe('VALID_ROOT_REQUIRES_STATE_ONLY_REPAIR');
  expect(fs.readFileSync(rootPath)).toEqual(bytes);
});

it.each(['near-label', 'missing-signature'])('%s normalized-quorum-invalid roots adopt key-only through archive-invalid', async kind => {
  const root = authorizationRoot(); root.signed.root.keyIds = ['root', 'operator@example.test']; root.signed.root.threshold = 2;
  if (kind === 'near-label') { root.signed.identities[0].independenceGroup = 'Joe'; root.signed.identities[1].independenceGroup = ' joe '; }
  signedRoot(root);
  if (kind === 'near-label') root.signatures.push({ identityId: 'operator@example.test', sig: sign(null, trustRootSigningBytes(root), testKey('a')).toString('base64') });
  expect(verifyThresholdSignatures(trustRootSigningBytes(root), root.signatures, root.signed.root.keyIds, 2, root.signed.identities).satisfied).toBe(kind === 'near-label');
  fs.writeFileSync(rootPath, canonicalJson(root), { mode: 0o600 });
  const status = await registryStatus(workspace);
  expect(status.adoptArgv).toContain('archive-invalid'); expect(status.adoptArgv).not.toContain('repin');
  const result = await run(status.adoptArgv.slice(2));
  expect(result.exitCode, result.message).toBe(0);
  const project = (await readRegistry()).registry.projects[0];
  expect(project.acceptedRoot).toBeNull(); expect(project.archivedTrust).toHaveLength(1);
});

it.each(['ed25519', 'compressed-ec', 'rsa'] as const)('P13 trailing-DER %s roots adopt through the exact archive-invalid command', async kind => {
  const f = legacyTrust(kind), identity = f.root.signed.identities[0];
  if (identity.kind !== 'public-key') throw new Error('fixture identity');
  identity.publicKey = Buffer.concat([Buffer.from(identity.publicKey, 'base64'), Buffer.from('trailing DER')]).toString('base64');
  const bytes = f.signBody(f.root), state = Buffer.from(canonicalJson(bootstrapTrustRoot(bytes, sha256(bytes)).state));
  expect(bootstrapTrustRoot(bytes, sha256(bytes)).authorizedIdentities).toEqual(['root']);
  fs.writeFileSync(rootPath, bytes, { mode: 0o600 }); fs.writeFileSync(statePath, state, { mode: 0o600 });
  const status = await registryStatus(workspace);
  expect(status.adoptArgv).toContain('archive-invalid');
  const result = await run(status.adoptArgv.slice(2));
  expect(result.exitCode, result.message).toBe(0);
  const project = (await readRegistry()).registry.projects[0], archive = project.archivedTrust[0];
  expect(project.acceptedRoot).toBeNull(); expect(project.archivedTrust).toHaveLength(1);
  expect(fs.readFileSync(join(workspace, '.aiwg/security/trust-archive', archive.archiveId, 'artifact-trust-root.json'))).toEqual(bytes);
  expect(fs.existsSync(rootPath)).toBe(false); expect(fs.existsSync(statePath)).toBe(false);
});
function nextAdoption() {
  const old = authorizationRoot(); old.signed.delegations[0].authorizationScope!.resources = ['role:*'];
  const previous = install(old), state = fs.readFileSync(statePath), next = structuredClone(old);
  next.signed.version++; next.signed.issuedAt = new Date(Date.now() - 1000).toISOString();
  next.signed.delegations[0].authorizationScope!.resources = ['docs/*'];
  const candidate = signedRoot(next), file = join(home, 'next-root.json'); fs.writeFileSync(file, candidate, { mode: 0o600 });
  return { old, previous, state, next, candidate, file, args: [...baseArgs(), ...existing(previous), '--next-root', file, '--expected-next-root-sha256', sha256(candidate), ...groups(), '--interactive'] };
}
it('a role:* root adopts a compliant N+1 end to end and retains both exact pairs', async () => {
  const f = nextAdoption(), status = await registryStatus(workspace);
  expect(status.reasonDetail).toContain('--next-root'); expect(status.reasonDetail).toContain('--expected-root-sha256');
  const command = status.reasonDetail!.split('\n').at(-1)!.split(' ');
  command[command.indexOf('--next-root') + 1] = f.file;
  command[command.indexOf('--expected-next-root-sha256') + 1] = sha256(f.candidate);
  const result = await run(command.slice(2)); expect(result.exitCode, result.message).toBe(0);
  const project = (await readRegistry()).registry.projects[0];
  expect(project.acceptedRoot).toEqual({ rootSha256: sha256(f.candidate), version: 2 });
  expect(fs.readFileSync(rootPath)).toEqual(f.candidate);
  const state = fs.readFileSync(statePath); expect(JSON.parse(state.toString()).channels).toEqual(JSON.parse(f.state.toString()).channels);
  for (const [bytes, kind] of [[f.previous, 'roots'], [f.state, 'states'], [f.candidate, 'roots'], [state, 'states']] as const) {
    expect(fs.readFileSync(join(home, '.config/aiwg/security', kind, `${sha256(bytes)}.json`))).toEqual(bytes);
  }
});
it.each(['wrong-predecessor', 'non-N+1', 'missing-signature', 'missing-possession', 'non-terminal'] as const)('N+1 adoption refuses %s with its code', async kind => {
  const f = nextAdoption();
  if (kind === 'wrong-predecessor') {
    const other = structuredClone(f.old); other.signed.policy.name = 'different predecessor';
    const file = join(home, 'other-root.json'); fs.writeFileSync(file, signedRoot(other));
    f.args[f.args.indexOf('--trust-root') + 1] = file;
  }
  if (kind === 'non-N+1') { f.next.signed.version = 3; fs.writeFileSync(f.file, signedRoot(f.next)); }
  if (kind === 'missing-signature') {
    f.next.signatures = [{ identityId: 'operator@example.test', sig: sign(null, trustRootSigningBytes(f.next), testKey('a')).toString('base64') }];
    fs.writeFileSync(f.file, canonicalJson(f.next));
  }
  if (kind === 'missing-possession') { f.next.signed.root.keyIds.push('operator@example.test'); fs.writeFileSync(f.file, signedRoot(f.next)); }
  f.args[f.args.indexOf('--expected-next-root-sha256') + 1] = sha256(fs.readFileSync(f.file));
  const before = fs.readFileSync(rootPath), state = fs.readFileSync(statePath);
  let result;
  if (kind === 'non-terminal') {
    vi.spyOn(terminalOS, 'open').mockImplementation(() => { throw new Error('no terminal'); });
    const response = await registryKeysCommand({ cwd: workspace, args: [...f.args, '--json'] } as any);
    result = JSON.parse(response!.message!);
  } else result = (await run(f.args)).json;
  expect(result.reason, JSON.stringify(result)).toBe(kind === 'wrong-predecessor' ? 'CONFLICTING_DISCOVERED_ROOTS' : kind === 'non-N+1' ? 'REGISTRY_INPUT_REFUSED' : ['missing-signature', 'missing-possession'].includes(kind) ? 'ROOT_MEMBER_POSSESSION_REQUIRED' : 'FOREGROUND_TERMINAL_REQUIRED');
  if (kind === 'non-N+1') expect(result.reasonDetail).toContain('Expected monotonic N+1 transition');
  expect(result.exitCode).not.toBe(0); expect(fs.existsSync(join(home, '.config/aiwg/security/key-registry.json'))).toBe(false);
  expect(fs.readFileSync(rootPath)).toEqual(before); expect(fs.readFileSync(statePath)).toEqual(state);
});

it.each([
  { tiers: ['standard', 'break-glass'] as const }, { tiers: ['standard', 'administrative', 'break-glass'] as const },
])('adopts and reads legacy shared-tier tuples $tiers', async ({ tiers }) => {
  const bytes = install(authorizationRoot([...tiers]));
  const result = await run([...baseArgs(), ...existing(bytes), ...groups(), '--interactive']);
  expect(result.exitCode, result.message).toBe(0);
  const registry = (await readRegistry()).registry;
  expect(registry.projects[0].approvals.map(tuple => tuple.tier).sort()).toEqual([...tiers].sort());
  expect(registry.projects[0].approvals.every(tuple => tuple.mode === 'legacy-bound')).toBe(true);
  expect(() => validateRegistry(registry)).not.toThrow();
});
it('adopts a legacy routine root member with shared emergency authority', async () => {
  const root = authorizationRoot(['standard', 'administrative', 'break-glass']);
  root.signed.root.keyIds.push('operator@example.test');
  const bytes = install(root);
  const result = await run([...baseArgs(), ...existing(bytes), ...groups(), '--interactive']);
  expect(result.exitCode, result.message).toBe(0);
  expect(() => validateRegistry((JSON.parse(fs.readFileSync(join(home, '.config/aiwg/security/key-registry.json'), 'utf8'))))).not.toThrow();
});
