// Synthetic enrolled-account journeys join public authoring to installation and native role approval.
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authoringFixture, treeBytes, type AuthoringFixture } from '../../fixtures/effects/authorization-trust-authoring.js';
import { p256Key, legacyTrust } from '../../fixtures/effects/authorization-trust-legacy.js';
import { repinFixture } from '../../fixtures/effects/authorization-trust-repin.js';
import * as terminal from '../../../src/effects/host-registry/terminal.js';
import { testKey } from '../effects/helpers.js';
import { emptyConfig } from '../../../src/config/aiwg-config.js';
import { installAcceptedTrust } from '../../../src/security/trust-paired-installer.js';
import { bootstrapTrustRoot, sha256, canonicalJson, trustRootSigningBytes } from '../../../src/security/artifact-trust.js';
import { asRoot, parseDraft } from '../../../src/security/trust-authoring.js';
import { readRegistry } from '../../../src/effects/host-registry/store.mjs';
import { effectSession, openLedger } from '../../../src/effects/host.js';
import { LedgerSigningKey } from '../../../src/effects/keys.js';
import { createGenesisKeyring } from '../../../src/effects/keyring.js';
import { registryStatus } from '../../../src/effects/host-registry/status.js';
import { prepareRoleAuthorizationGrant, recordConfirmedAuthorizationGrant } from '../../../src/policy/authorization-role-capture.js';
import { compileRoleBundle, verifyRoleBundle } from '../../../src/roles/bundle.js';
import { registryKeysCommand } from '../../../src/cli/handlers/effect-registry.js';
import { prepareAuthorizationGrant } from '../../../src/policy/authorization-capture.js';
import { runtime } from '../../../src/effects/host-registry/runtime.mjs';

let h: AuthoringFixture;
const consent = { confirm: async () => {} };
beforeEach(() => { h = authoringFixture(); vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg')); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); h.cleanup(); });
function signingConfig(ceiling = false) {
  const provider = h.registry.providers[0]; if (provider.kind !== 'file') throw new Error('fixture provider');
  writeFileSync(provider.path, testKey('a').export({ type: 'pkcs8', format: 'der' }).toString('base64'), { mode: 0o600 });
  const config = { ...emptyConfig(), effects: { tenant: 'local', project: 'effects-project', keyProvider: { type: 'registered', ref: 'routine' } } };
  if (ceiling) {
    config.authorization = { version: '1', default_effect: 'deny', resources: {}, permissions: {}, roles: {}, assignments: [],
      hitl: { version: '1', enabled: true, reviewedAt: new Date(Date.now() - 60000).toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString(),
        maxAgeSeconds: 2592000, profiles: {}, deny: [], requireReview: [],
        tiers: { administrative: { categories: ['admin.delegation.write', 'admin.policy.write', 'admin.effect-keys.write'], threshold: 1, maxLifetimeSeconds: 3600, maxUses: 1 } } } };
  }
  const configPath = join(h.workspace, '.aiwg/aiwg.config'), bytes = Buffer.from(canonicalJson(config));
  writeFileSync(configPath, bytes, { mode: 0o600 });
  if (ceiling) {
    mkdirSync(join(h.security, 'policies'), { mode: 0o700 }); writeFileSync(join(h.security, 'policies', `${sha256(bytes)}.json`), bytes, { mode: 0o600 });
    h.registry.projects[0].adminPolicy = 'grant-required';
    h.registry.projects[0].ceilingPreimages = [{ sourceId: 'source-fixture', sourcePath: configPath, digest: `sha256:${sha256(bytes)}` }]; h.save();
    // Existing enrolled-key cohort already has its public genesis ring before first root acceptance.
    const key = new LedgerSigningKey(testKey('a')), directory = join(h.workspace, '.aiwg/effects/custom');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(join(directory, 'keyring.json'), canonicalJson(createGenesisKeyring({ tenant: 'local', project: 'effects-project', subsystem: 'custom' }, key, new Date().toISOString())), { mode: 0o600 });
  }
}
function installArgs(extra: string[] = []) {
  const bytes = readFileSync(h.file('root.json'));
  return ['--workspace', h.workspace, '--root', h.file('root.json'), '--fingerprint', sha256(bytes),
    '--expected-registry-digest', `sha256:${sha256(readFileSync(h.registryFile))}`, '--first-enrollment', '--ack-first-enrollment-no-admin', '--interactive', ...extra];
}
async function install(args = installArgs()) {
  return installAcceptedTrust({ operation: 'bootstrap', workspace: h.workspace, args, interaction: consent });
}

describe('P01/P05 full public and native role journey', () => {
  it.each(['ed25519', 'p256'] as const)('%s authors, installs, checks status and obtains a native-confirmed role bundle', async algorithm => {
    if (algorithm === 'p256') { h.cleanup(); h = authoringFixture(p256Key()); vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg')); }
    signingConfig(); const draft = await h.init();
    const exported = await h.run(['trust', 'export-signing-bytes', '--draft', h.file('draft.json'), '--out', h.file('payload')]);
    expect(exported.response.exitCode).toBe(0); expect(readFileSync(h.file('payload'))).toEqual(trustRootSigningBytes(asRoot(draft)));
    expect((await h.run(['trust', 'inspect', '--signing-bytes', h.file('payload')])).response.exitCode).toBe(0);
    const attached = await h.attach(); expect(attached.response.exitCode, attached.response.message).toBe(0);
    expect((await h.run(['trust', 'inspect', '--file', h.file('root.json')])).response.exitCode).toBe(0);
    const installed = await install(); expect(installed.exitCode, JSON.stringify(installed)).toBe(0);
    const status = await h.run(['trust', 'status']); expect(status.response.exitCode, status.response.message).toBe(0);
    expect(status.result.acceptedRoot!.rootSha256).toBe(sha256(readFileSync(h.file('root.json'))));
    expect(status.result.independentCheck).toBe(false);
    const beforeRetry = treeBytes(h.home);
    const retried = await install(['--retry', '--transaction-id', `tx-${installed.attemptId}`, '--interactive']);
    expect(retried.exitCode, JSON.stringify(retried)).toBe(0); expect(retried.reason).toBe('HOST_TRANSACTION_COMPLETED');
    expect(treeBytes(h.home)).toEqual(beforeRetry);
    const swapped = await install(['--retry', '--transaction-id', `tx-${installed.attemptId}`, '--interactive', '--root', h.file('root.json')]);
    expect(swapped.exitCode).toBe(2); expect(swapped.reason).toBe('TRUST_INSTALL_REFUSED'); expect(treeBytes(h.home)).toEqual(beforeRetry);
    const init = await registryKeysCommand({ cwd: h.workspace, args: ['keys', 'init', '--workspace', h.workspace, '--subsystem', 'custom',
      '--expected-keyid', new LedgerSigningKey(testKey('a')).keyid, '--expected-registry-digest', (await readRegistry()).digest, '--interactive', '--format', 'json'] } as any, {}, consent);
    expect(init!.exitCode, init!.message).toBe(0);
    const proposal = { roleYaml: readFileSync(h.file('role.yaml'), 'utf8'), agent: 'researcher', repo: 'example/repo', environment: 'local' as const,
      principal: 'operator', delegationRef: 'research', expiresAt: 'until-revoked' };
    const prepared = await prepareRoleAuthorizationGrant(h.workspace, proposal, { id: 'human', sessionId: 'synthetic-native' });
    expect(prepared.question).toContain(proposal.roleYaml);
    await recordConfirmedAuthorizationGrant(h.workspace, prepared.grant, 'native-role', { action: 'accept', content: { confirm: 'confirm' } });
    const ledger = openLedger(await effectSession(h.workspace, 'custom'));
    const bundle = await compileRoleBundle(ledger, proposal.roleYaml, proposal, prepared.grant.grantId);
    expect((await verifyRoleBundle(ledger, bundle, { agent: proposal.agent, repo: proposal.repo, environment: proposal.environment })).name).toBe('research');
  });
});

describe('P06/P08 same readiness at first acceptance and administrative authoring', () => {
  it('configured ceiling uses effects-project separately from example/repo and refuses missing first-enrollment acknowledgement', async () => {
    signingConfig(true);
    await h.init(['--admin-delegation-ref', 'maintenance', '--admin-resource', 'host:effect-key-registry', '--admin-resource', '.aiwg/aiwg.config',
      '--admin-resource', 'host:effect-policy:source-fixture', '--admin-resource', '.aiwg/security/artifact-trust-root.json', '--admin-resource', '.aiwg/security/artifact-trust-state.json']);
    expect((await h.attach()).response.exitCode).toBe(0);
    const before = treeBytes(h.home), args = installArgs(), index = args.indexOf('--ack-first-enrollment-no-admin'); args.splice(index, 1);
    const refused = await install(args);
    expect(refused.exitCode).toBe(2); expect(refused.reason).toBe('FIRST_ENROLLMENT_ACKNOWLEDGEMENT_REQUIRED'); expect(treeBytes(h.home)).toEqual(before);
    const installed = await install(); expect(installed.exitCode, JSON.stringify(installed)).toBe(0);
    const view = await readRegistry(); expect(view.registry.projects[0].adminPolicy).toBe('grant-required');
    const paths = (await registryStatus(h.workspace)).administrativePaths; expect(paths).toHaveLength(3); expect(paths.every(path => path.usable)).toBe(true);
    const admin = parseDraft(readFileSync(h.file('draft.json'))).signed.delegations.find(d => d.id === 'maintenance')!;
    expect(admin.authorizationScope!.repos).toEqual(['effects-project']);
    const liveBefore = treeBytes(h.workspace), registryBefore = readFileSync(h.registryFile);
    const removal = await h.run(['trust', 'draft', 'next', '--workspace', h.workspace, '--change', 'remove-delegation', '--delegation-ref', 'maintenance',
      '--expires-at', '2099-01-01T00:00:00Z', '--out', h.file('stranded.json')]);
    expect(removal.response.exitCode).toBe(2); expect(removal.result.reason).toBe('INVALID_AUTHORING_INPUT');
    expect(treeBytes(h.workspace)).toEqual(liveBefore); expect(readFileSync(h.registryFile)).toEqual(registryBefore);
    const draft = await h.run(['trust', 'draft', 'next', '--workspace', h.workspace, '--change', 'replace-admin-delegation', '--admin-principal', 'operator',
      '--admin-delegation-ref', 'maintenance', '--admin-resource', 'host:effect-key-registry', '--admin-resource', 'host:effect-policy:source-fixture',
      '--admin-resource', '.aiwg/aiwg.config', '--admin-resource', '.aiwg/security/artifact-trust-root.json', '--admin-resource', '.aiwg/security/artifact-trust-state.json',
      '--expires-at', '2099-01-01T00:00:00Z', '--out', h.file('next.json')]);
    expect(draft.response.exitCode, draft.response.message).toBe(0);
    const attached = await h.attach(h.file('next.json'), h.file('next-root.json'), h.key, 'offline', ['--workspace', h.workspace]);
    expect(attached.response.exitCode, attached.response.message).toBe(0);
    const updateArgs = ['--workspace', h.workspace, '--next', h.file('next-root.json'), '--fingerprint', sha256(readFileSync(h.file('next-root.json'))),
      '--expected-registry-digest', (await readRegistry()).digest, '--expected-installed-root-sha256', sha256(readFileSync(h.file('root.json')))];
    const preview = await installAcceptedTrust({ operation: 'update', workspace: h.workspace, args: [...updateArgs, '--dry-run'] });
    expect(preview.exitCode, JSON.stringify(preview)).toBe(0); expect(preview.planDigest).toMatch(/^sha256:/);
    const prepared = await prepareAuthorizationGrant(h.workspace, { tier: 'administrative', actionDigest: preview.planDigest!, delegationRef: 'maintenance',
      categories: ['admin.delegation.write'], targets: ['repo:effects-project'], environments: ['local'],
      resources: ['.aiwg/security/artifact-trust-root.json', '.aiwg/security/artifact-trust-state.json'], verbs: ['write'], maxImpact: 'medium',
      maxUses: 1, expiresAt: new Date(Date.now() + 120000).toISOString() }, { id: 'human', sessionId: 'synthetic-admin' });
    await recordConfirmedAuthorizationGrant(h.workspace, prepared.grant, 'native-admin', { action: 'accept', content: { confirm: 'confirm' } });
    const updated = await installAcceptedTrust({ operation: 'update', workspace: h.workspace, args: ['--workspace', h.workspace, '--authorize', preview.planDigest!] });
    expect(updated.exitCode, JSON.stringify(updated)).toBe(0); expect((await readRegistry()).registry.projects[0].acceptedRoot!.version).toBe(2);
    const revokeDraft = await h.run(['trust', 'draft', 'next', '--workspace', h.workspace, '--change', 'revoke-host-key', '--key-id', new LedgerSigningKey(testKey('a')).keyid,
      '--effective-at', new Date().toISOString(), '--compromised-from', '2026-01-01T00:00:00Z', '--reason', 'synthetic last-path compromise',
      '--expires-at', '2099-01-01T00:00:00Z', '--out', h.file('revoke.json')]);
    expect(revokeDraft.response.exitCode, revokeDraft.response.message).toBe(0);
    expect((await h.attach(h.file('revoke.json'), h.file('revoked-root.json'), h.key, 'offline', ['--workspace', h.workspace])).response.exitCode).toBe(0);
    const beforeEffects = treeBytes(join(h.workspace, '.aiwg/effects'));
    const revoked = await installAcceptedTrust({ operation: 'update', workspace: h.workspace, args: ['--workspace', h.workspace, '--next', h.file('revoked-root.json'),
      '--fingerprint', sha256(readFileSync(h.file('revoked-root.json'))), '--expected-registry-digest', (await readRegistry()).digest,
      '--expected-installed-root-sha256', sha256(readFileSync(h.file('next-root.json')))] });
    expect(revoked.exitCode, JSON.stringify(revoked)).toBe(0); expect(revoked.reason).toBe('ROOT_QUORUM_REVOCATION_ACCEPTED');
    expect((await readRegistry()).registry.projects[0].acceptedRoot!.version).toBe(3); expect(treeBytes(join(h.workspace, '.aiwg/effects'))).toEqual(beforeEffects);
  });

  it('externally prepared genesis with missing minority possession refuses without changing authority', async () => {
    const f = legacyTrust('ed25519');
    f.root.signed.root.keyIds.push('operator@example.test'); // threshold one, second authority has not signed.
    writeFileSync(h.file('root.json'), f.signBody(f.root)); const before = treeBytes(h.home);
    const result = await install(); expect(result.exitCode).toBe(2); expect(result.reason).toBe('ROOT_MEMBER_POSSESSION_REQUIRED');
    expect(result.independentCheck).toBe(false); expect(treeBytes(h.home)).toEqual(before);
    const publicResult = await h.text(['trust', 'bootstrap', '--root', h.file('root.json'), '--fingerprint', sha256(readFileSync(h.file('root.json'))), '--state', h.file('public-state.json'), '--json']);
    const publicJson = JSON.parse(publicResult.message!);
    expect(publicResult.exitCode).toBe(27); expect(publicJson.diagnostics[0].code).toBe('CLI_INPUT_ERROR'); expect(publicJson.independentCheck).toBe(false);
    expect(treeBytes(h.home)).toEqual(before);
  });

  it('P06 expired-root repin performs an explicit forward acceptance preserving history', async () => {
    const f = repinFixture(h), confirm = vi.spyOn(terminal, 'terminalConfirm').mockResolvedValue();
    const response = await h.text(f.args);
    expect(response.exitCode, response.message).toBe(0);
    expect(confirm).toHaveBeenCalledOnce();
    const view = await readRegistry(); expect(view.registry.projects[0].acceptedRoot).toEqual({ rootSha256: sha256(f.next), version: 2 });
    const state = JSON.parse(readFileSync(join(h.workspace, '.aiwg/security/artifact-trust-state.json'), 'utf8'));
    expect(state.channels).toEqual(f.state.channels); expect(Date.parse(state.trustedTime)).toBeGreaterThanOrEqual(Date.parse(f.state.trustedTime));
    expect(readFileSync(join(h.security, 'roots', `${sha256(f.previous)}.json`))).toEqual(f.previous);
    expect(readFileSync(join(h.security, 'states', `${sha256(f.stateBytes)}.json`))).toEqual(f.stateBytes);
  });
});

describe('P13 invalid legacy adoption does not load a signing source', () => {
  it.each(['normalized-quorum', 'private-public-material', 'trailing-der'] as const)('refuses %s with exact exit/reason and byte-identical protected files', async kind => {
    rmSync(h.registryFile); const f = legacyTrust('ed25519');
    const initial = bootstrapTrustRoot(f.bytes, sha256(f.bytes)).state;
    if (kind === 'normalized-quorum') {
      f.root.signed.identities[0].independenceGroup = 'Joe'; f.root.signed.identities[1].independenceGroup = 'joe ';
      f.root.signed.root.keyIds.push('operator@example.test'); f.root.signed.root.threshold = 2;
    } else {
      const identity = f.root.signed.identities[0]; if (identity.kind !== 'public-key') throw new Error('fixture identity');
      identity.publicKey = kind === 'private-public-material' ? testKey('trust-root').export({ format: 'pem', type: 'pkcs8' }).toString()
        : Buffer.concat([Buffer.from(identity.publicKey, 'base64'), Buffer.from('trailing')]).toString('base64');
    }
    const bytes = f.signBody(f.root), root = join(h.workspace, '.aiwg/security/artifact-trust-root.json'), state = join(h.workspace, '.aiwg/security/artifact-trust-state.json');
    initial.rootSha256 = sha256(bytes); writeFileSync(root, bytes, { mode: 0o600 }); writeFileSync(state, canonicalJson(initial), { mode: 0o600 });
    const provider = h.registry.providers[0]; if (provider.kind !== 'file') throw new Error('fixture provider');
    const config = Buffer.from(canonicalJson({ effects: { tenant: 'local', project: 'effects-project', keyProvider: { type: 'file', path: provider.path } } }));
    writeFileSync(join(h.workspace, '.aiwg/aiwg.config'), config, { mode: 0o600 });
    const argv = ['keys', 'adopt', '--workspace', h.workspace, '--tenant', 'local', '--project', 'effects-project', '--expected-config-digest', `sha256:${sha256(config)}`,
      '--expected-registry-digest', 'absent', '--trust', 'existing', '--trust-root', root, '--trust-state', state, '--expected-root-sha256', sha256(bytes), '--expected-root-version', '1',
      '--subsystem', 'review', '--dormant', '--subsystem', 'job', '--dormant', '--subsystem', 'delivery', '--dormant', '--subsystem', 'custom', '--id', 'legacy-custom',
      '--kind', 'file', '--path', provider.path, '--expected-keyid', new LedgerSigningKey(testKey('a')).keyid, '--interactive', '--format', 'json'];
    const before = treeBytes(h.home), confirm = vi.fn(), source = vi.spyOn(runtime.fs, 'readFileSync');
    const response = await registryKeysCommand({ cwd: h.workspace, args: argv } as any, {}, { confirm });
    const result = JSON.parse(response!.message!);
    expect(response!.exitCode, response!.message).toBe(kind === 'trailing-der' ? 2 : 6); expect(result.reason).toBe('REGISTRY_INPUT_REFUSED');
    expect(result.independentCheck).toBe(false); expect(confirm).not.toHaveBeenCalled();
    expect(source.mock.calls.some(([path]) => String(path) === provider.path)).toBe(false); expect(treeBytes(h.home)).toEqual(before);
  });
  it.each(['internal', 'external'] as const)('P13 malformed %s legacy refusal prints the byte-and-absence-bound archive-invalid command', async location => {
    rmSync(h.registryFile); const provider = h.registry.providers[0]; if (provider.kind !== 'file') throw new Error('fixture provider');
    const root = location === 'internal' ? join(h.workspace, '.aiwg/security/artifact-trust-root.json') : h.file('external-root.json');
    const state = location === 'internal' ? join(h.workspace, '.aiwg/security/artifact-trust-state.json') : h.file('external-state.json');
    const malformed = Buffer.from('{malformed'); writeFileSync(root, malformed, { mode: 0o600 });
    const config = Buffer.from(canonicalJson({ effects: { tenant: 'local', project: 'effects-project', keyProvider: { type: 'file', path: provider.path } } }));
    writeFileSync(join(h.workspace, '.aiwg/aiwg.config'), config, { mode: 0o600 });
    const args = ['keys', 'adopt', '--workspace', h.workspace, '--tenant', 'local', '--project', 'effects-project', '--expected-config-digest', `sha256:${sha256(config)}`,
      '--expected-registry-digest', 'absent', '--trust', 'existing', '--trust-root', root, '--trust-state', state, '--expected-root-sha256', sha256(malformed), '--expected-root-version', '1',
      '--subsystem', 'review', '--dormant', '--subsystem', 'job', '--dormant', '--subsystem', 'delivery', '--dormant', '--subsystem', 'custom', '--id', 'legacy-custom',
      '--kind', 'file', '--path', provider.path, '--expected-keyid', new LedgerSigningKey(testKey('a')).keyid, '--interactive', '--format', 'json'];
    const before = treeBytes(h.home), confirm = vi.fn();
    const response = await registryKeysCommand({ cwd: h.workspace, args } as any, {}, { confirm }); const result = JSON.parse(response!.message!);
    expect(response!.exitCode).toBe(6); expect(result.reason).toBe('REGISTRY_INPUT_REFUSED'); expect(result.independentCheck).toBe(false);
    expect(confirm).not.toHaveBeenCalled(); expect(treeBytes(h.home)).toEqual(before);
    const argv: string[] = result.adoptArgv;
    expect(argv).toEqual(['aiwg', 'effect', 'keys', 'adopt', '--workspace', h.workspace, '--tenant', 'local', '--project', 'effects-project',
      '--expected-config-digest', `sha256:${sha256(config)}`, '--expected-registry-digest', 'absent', '--trust', 'archive-invalid', '--trust-root', root,
      '--trust-state', state, '--expected-root-file-digest', `sha256:${sha256(malformed)}`, '--expected-state-file-digest', 'absent', '--archive-reason',
      'archive invalid legacy trust; end its approval authority', '--subsystem', 'review', '--dormant', '--subsystem', 'job', '--dormant', '--subsystem',
      'delivery', '--dormant', '--subsystem', 'custom', '--id', 'legacy-custom', '--kind', 'file', '--path', provider.path, '--confirm-loaded-key', '--interactive']);
  });
});
