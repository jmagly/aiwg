import { archivedHistory } from '../../../../src/effects/host-registry/archive-history.js';
import { registryStatus } from '../../../../src/effects/host-registry/status.js';
// Trust migration, archival and state repair use synthetic roots and a temporary account only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
import { authorizationRoot, signedRoot } from '../../../fixtures/effects/authorization-trust.js';
import { testKey } from '../helpers.js';
import { LedgerSigningKey, staticKeyProvider } from '../../../../src/effects/keys.js';
import { openEffectLedger, initLedgerKeyring } from '../../../../src/effects/ledger.js';
import { bootstrapTrustRoot, canonicalJson, channelStateKey, sha256 } from '../../../../src/security/artifact-trust.js';
import { installAcceptedTrust } from '../../../../src/security/trust-paired-installer.js';
import { prepareAdoptionRenewal } from '../../../../src/config/adoption-renewal.js';
import { registryKeysCommand } from '../../../../src/cli/handlers/effect-registry.js';
import { byteDigest } from '../../../../src/effects/host-registry/inventory.js';
import { readRegistry } from '../../../../src/effects/host-registry/store.mjs';
import { assertReplacementHistory, archivedApprovalFailure } from '../../../../src/effects/host-registry/history.js';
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
afterEach(() => { vi.unstubAllEnvs(); restore(); fs.rmSync(home, { recursive: true, force: true }); });
function baseArgs() { return ['keys', 'adopt', '--workspace', workspace, '--tenant', 'local', '--project', 'fixture', '--expected-config-digest', byteDigest(fs.readFileSync(configPath)), '--expected-registry-digest', 'absent']; }
function groups() { return ['--subsystem', 'review', '--dormant', '--subsystem', 'job', '--dormant', '--subsystem', 'delivery', '--dormant', '--subsystem', 'custom', '--id', 'legacy-custom', '--kind', 'file', '--path', path, '--expected-keyid', key.keyid]; }
function existing(root: Buffer) { return ['--trust', 'existing', '--trust-root', rootPath, '--trust-state', statePath, '--expected-root-sha256', sha256(root), '--expected-root-version', String(JSON.parse(root.toString()).signed.version)]; }
async function run(flags: string[]) { const result = await registryKeysCommand({ cwd: workspace, args: [...flags, '--format', 'json'] } as any, {}, consent); return { ...result, json: JSON.parse(result!.message!) }; }
function install(root = authorizationRoot()) {
  const bytes = signedRoot(root); fs.writeFileSync(rootPath, bytes, { mode: 0o600 });
  const at = new Date(Math.min(Date.now(), Date.parse(root.signed.expiresAt) - 1000)).toISOString();
  fs.writeFileSync(statePath, canonicalJson(bootstrapTrustRoot(bytes, sha256(bytes), at).state), { mode: 0o600 }); return bytes;
}
describe('paired lifecycle and negative history', () => {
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
  it('archives an expired root with revocations and refuses omission, alias reuse and version reset', async () => {
    const root = authorizationRoot(); root.signed.version = 4; root.signed.expiresAt = new Date(Date.now() - 86400000).toISOString(); root.signed.delegations[0].expiresAt = root.signed.expiresAt;
    root.signed.revocations.push({ schemaVersion: 'aiwg.effect.key-revocation.v1', identityId: 'operator@example.test', keyId: key.keyid, effectiveAt: '2026-02-01T00:00:00Z', scope: { assetTypes: ['*'], namespaces: ['*'], channels: ['*'] }, reason: 'fixture revocation' });
    install(root); const rootDigest = byteDigest(fs.readFileSync(rootPath)), stateDigest = byteDigest(fs.readFileSync(statePath));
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
  it('an unverified higher state version cannot raise the retained root floor', async () => {
    const root = authorizationRoot(); root.signed.expiresAt = new Date(Date.now() - 86400000).toISOString(); root.signed.delegations[0].expiresAt = root.signed.expiresAt;
    install(root); const state = JSON.parse(fs.readFileSync(statePath, 'utf8')); state.rootVersion = 9;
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
  it('archives every differing safe state copy and enforces every retained digest', async () => {
    const root = authorizationRoot(); root.signed.expiresAt = new Date(Date.now() - 86400000).toISOString(); root.signed.delegations[0].expiresAt = root.signed.expiresAt;
    const bytes = install(root), externalRoot = join(home, 'external-root.json'), externalState = join(home, 'external-state.json');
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
  const bytes = signedRoot(body); fs.writeFileSync(rootPath, bytes, { mode: 0o600 });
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
