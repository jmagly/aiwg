// Exercise signed approval replacement and pruning through the shared recording owner.
import { mkdir, mkdtemp, readFile, writeFile, stat, access, rm, symlink, copyFile, chmod } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyNode } from '../../helpers/copy-node.js';
import { workerSigningFixture } from '../../helpers/worker-qualification-signing.js';
import { fixtureJson } from '../../conformance/mission-v1/worker-contract-fixtures.js';
import { qualificationDigest } from '../../../src/models/qualification-digest.mjs';
import { workerRoleControlMappings } from '../../../src/models/worker-role-controls.mjs';
import { requiredWorkerControls, loadProviderModelCapabilities, resolveWorkerAdapter, WORKER_OPERATOR_APPROVAL } from '../../../src/models/provider-policy.js';
import { inspectWorkerInstallation, recordWorkerInstallation, workerNegativeFixtureDigest,
  workerNegativeFixtureSuite, loadRecordedWorkerInstallations, inspectRecordedWorkerQualifications,
  loadInstalledWorkerAdapters, createProvider } from '../../../src/models/worker-installation.mjs';
import { doctorWorkerCliFixture } from '../../helpers/doctor-worker-cli.js';
import { writeExecutable } from '../../helpers/write-executable.js';
import { workerResolutionFixture } from '../../fixtures/worker-resolution.js';
import { ConfigLoader } from '../../../src/models/config-loader.js';
import * as invocationOwner from '../../../src/serve/worker-invocation.js';
import * as signingHost from '../../../src/effects/host.js';
import { LedgerSigningKey } from '../../../src/effects/keys.js';
import { prepareRoleHookSettings } from '../../../src/roles/launch.js';
import { prepareInstalledWorkerInvocation } from '../../../src/models/worker-installation.mjs';
import { EffectLedgerError } from '../../../src/effects/errors.js';
import { HostRegistryError } from '../../../src/effects/host-registry/errors.mjs';

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'aiwg-model-recording-')); roots.push(root);
  const cwd = path.join(root, 'workspace');
  const installed = path.join(root, 'installed');
  const config = path.join(root, 'config');
  await Promise.all([mkdir(cwd), mkdir(installed, { mode: 0o755 }), mkdir(config, { mode: 0o700 })]);
  vi.stubEnv('AIWG_CONFIG', config);
  await workerSigningFixture(root, cwd);
  const executable = await copyNode(installed);
  const cli = path.join(installed, 'cli.mjs');
  await writeFile(cli, "console.log('1.0.0');\n", { mode: 0o644 });
  const source = 'export const interfaceVersion = 1; export function register(factory) {}';
  await writeFile(path.join(installed, 'driver.mjs'), source, { mode: 0o644 });
  await writeFile(path.join(installed, 'package.json'), JSON.stringify({ name: 'fixture-driver', version: '1.0.0', type: 'module' }), { mode: 0o644 });
  const adapter = structuredClone(fixtureJson('shared-vectors.json').find((v: any) => v.id === 'adapter-process-shape').value);
  adapter.provider = 'codex';
  adapter.qualification = { status: 'qualified', fixtureDigest: qualificationDigest('synthetic'),
    verifiedAt: new Date().toISOString(), evidenceRef: 'fixture:only' };
  adapter.invocation.versionArgv = [cli];
  adapter.invocation.envAllowlist = ['SYNTHETIC_SETTING'];
  const profile = adapter.invocationProfiles['fixture-shell'];
  profile.envAllowlist = ['SYNTHETIC_SETTING'];
  for (const control of Object.values(profile.controls) as any[]) {
    control.support = 'external'; control.mapping = 'fixture runner'; control.evidence = 'fixture:only';
  }
  const controls = requiredWorkerControls({});
  const installation: any = { adapter, profile: 'fixture-shell', cliVersion: '1.0.0', requiredControls: controls,
    executable, platform: 'linux', cwd, workerWritableRoots: [cwd], runtimeFiles: [cli],
    modules: [{ reference: adapter.runtimeDriver, packageRoot: installed, packageName: 'fixture-driver', packageVersion: '1.0.0',
      modulePath: 'driver.mjs', interfaceVersion: 1, sha256: qualificationDigestRaw(source), adapterIds: ['fixture'], platforms: ['linux'] }],
    effectiveConfigDigest: qualificationDigest('fixture-config'), accountScope: 'synthetic-account',
    boundary: { kind: 'os', identity: 'synthetic-runner', digest: qualificationDigest('boundary'), controls },
    environment: { SYNTHETIC_SETTING: 'fixture-value' }, endpoints: [], allowedEndpoints: [] };
  const instance = { getName: () => adapter.id };
  installation.evidence = { scopeDigest: (await inspectWorkerInstallation(instance, installation)).scopeDigest,
    fixtureDigest: await workerNegativeFixtureDigest(), verifiedAt: new Date().toISOString(), evidenceRef: 'fixture:synthetic-only',
    cases: Object.fromEntries(Object.keys(workerNegativeFixtureSuite.cases).map(id => [id, 'passed'])) };
  const binding = { profile: installation.profile, cliVersion: installation.cliVersion, accountScope: installation.accountScope };
  return { root, cwd, config, installation, instance, binding };
}

function qualificationDigestRaw(value: string) { return `sha256:${createHash('sha256').update(value).digest('hex')}`; }

describe('recorded approval maintenance', () => {
  it.each(['load', 'sign', 'recheck'] as const)('preserves adoption and registry refusals during %s', async stage => {
    for (const error of [new EffectLedgerError('usage', 'Approve this location once. Next: aiwg effect keys adopt --workspace /synthetic --interactive', 'host-adoption-required'),
      new HostRegistryError('HOST_TRANSACTION_PENDING'),
      new EffectLedgerError('integrity', 'HARDWARE_APPROVAL_LANE_REQUIRED', 'HARDWARE_APPROVAL_LANE_REQUIRED')]) {
      const f = await fixture(), opened = signingHost.openLedger;
      const ledger = opened(await signingHost.effectSession(f.cwd)), signer = await ledger.signer();
      const dispose = vi.spyOn(signer, 'dispose');
      if (stage === 'load') vi.spyOn(ledger, 'signer').mockRejectedValue(error);
      else {
        vi.spyOn(ledger, 'signer').mockResolvedValue(signer);
        if (stage === 'sign') vi.spyOn(signer, 'sign').mockRejectedValue(error);
        else vi.spyOn(ledger, 'signingPreflight').mockRejectedValue(error);
      }
      const selected = vi.spyOn(signingHost, 'openLedger').mockReturnValue(ledger);
      try {
        expect(await recordWorkerInstallation(f.instance, { cli: 'fixture', binding: f.binding, installation: f.installation }))
          .toEqual({ status: 'DISABLED', reason: error.message, reasonCode: error instanceof EffectLedgerError ? error.reason : error.code });
        if (stage !== 'load') expect(dispose).toHaveBeenCalledTimes(1);
        await expect(access(path.join(f.config, 'worker-installations.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      } finally { selected.mockRestore(); if (stage === 'load') await signer.dispose(); }
    }
  });
  it.each(['missing-ring', 'locked', 'absent'] as const)('keeps generic key recovery advice for %s', async mode => {
    const f = await fixture(), ledger = signingHost.openLedger(await signingHost.effectSession(f.cwd));
    if (mode === 'missing-ring') await rm(ledger.paths().keyring);
    else if (mode === 'absent') await rm(path.join(f.root, 'synthetic-ledger-key'));
    else vi.spyOn(ledger, 'signer').mockRejectedValue(new EffectLedgerError('key-unavailable', `private ${mode} backend detail`, 'key-unavailable'));
    const selected = vi.spyOn(signingHost, 'openLedger').mockReturnValue(ledger);
    try {
      const result = await recordWorkerInstallation(f.instance, { cli: 'fixture', binding: f.binding, installation: f.installation });
      expect(result).toEqual({ status: 'DISABLED', reason: 'Worker qualification signing trust is unavailable. Check effects.keyProvider in aiwg.config, unlock or restore the existing effect-ledger key, and run aiwg effect keys init if its keyring is not initialized; then re-run aiwg doctor --probe-workers --qualify.' });
      await expect(access(path.join(f.config, 'worker-installations.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { selected.mockRestore(); }
  });
  it('retains typed trust failures through recorded installation listing and invocation diagnostics', async () => {
    const f = await fixture();
    expect(await recordWorkerInstallation(f.instance, { cli: 'fixture', binding: f.binding, installation: f.installation })).toMatchObject({ status: 'ENABLED' });
    const error = new EffectLedgerError('usage', 'Next: aiwg effect keys adopt --workspace /synthetic --interactive', 'host-adoption-required');
    const session = vi.spyOn(signingHost, 'effectSession').mockRejectedValue(error);
    try {
      await expect(loadRecordedWorkerInstallations({ registry: loadProviderModelCapabilities(), cwd: f.cwd })).rejects.toMatchObject({
        message: expect.stringContaining(error.message), details: { rejections: [{ registration: 0,
          reason: 'signature-trust-unavailable', reasonCode: 'host-adoption-required', message: error.message }] } });
      try { await loadRecordedWorkerInstallations({ registry: loadProviderModelCapabilities(), cwd: f.cwd }); }
      catch (failure) { expect(invocationOwner.workerInvocationDiagnostic(failure, '/request')).toMatchObject({
        code: 'OG_ADAPTER_UNQUALIFIED', message: error.message }); }
    } finally { session.mockRestore(); }
  });
  it.each(['delayed', 'wrong-bytes', 'wrong-key', 'short', 'prehash'] as const)('awaits the %s software signer before saving qualification', async mode => {
    const f = await fixture(), opened = vi.mocked(signingHost.openLedger).getMockImplementation() ?? signingHost.openLedger;
    const signerLedger = opened(await signingHost.effectSession(f.cwd));
    const key = await signerLedger.signingKey();
    let resume!: () => void, entered!: () => void;
    const paused = new Promise<void>(resolve => { resume = resolve; });
    const signing = new Promise<void>(resolve => { entered = resolve; });
    const sign = vi.fn(async (bytes: Uint8Array) => {
      entered(); await paused;
      if (mode === 'short') return Buffer.alloc(63);
      if (mode === 'wrong-key') return new LedgerSigningKey((await import('../effects/helpers.js')).testKey('other')).sign(bytes);
      if (mode === 'wrong-bytes') return key.sign(Buffer.from('other bytes'));
      if (mode === 'prehash') return key.sign(createHash('sha512').update(bytes).digest());
      return key.sign(bytes);
    });
    const dispose = vi.fn(async () => {});
    const selected = vi.spyOn(signingHost, 'openLedger').mockImplementation(session => {
      const ledger = opened(session);
      ledger.useSignerProvider({ name: 'synthetic-routine', load: async () => ({ keyid: key.keyid, publicKey: key.publicKey,
        algorithm: 'ed25519', interaction: 'none', maxMessageBytes: Number.MAX_SAFE_INTEGER, sign, dispose }) });
      return ledger;
    });
    try {
      const result = recordWorkerInstallation(f.instance, { cli: 'fixture', binding: f.binding, installation: f.installation });
      await signing;
      const filename = path.join(f.config, 'worker-installations.json');
      await expect(access(filename)).rejects.toMatchObject({ code: 'ENOENT' });
      resume();
      expect(await result).toMatchObject({ status: mode === 'delayed' ? 'ENABLED' : 'DISABLED' });
      if (mode === 'delayed') expect(JSON.parse(await readFile(filename, 'utf8')).registrations[0].signature.sig).toMatch(/==$/);
      else await expect(access(filename)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(sign).toHaveBeenCalledTimes(1); expect(dispose).toHaveBeenCalledTimes(1);
    } finally { resume(); selected.mockRestore(); }
  });
  it('refuses qualification persistence when the final installation signing recheck fails', async () => {
    const f = await fixture();
    const owner = await import('../../../src/models/worker-installation-signer.js');
    const recheck = vi.spyOn(owner, 'qualificationSigningCurrent').mockResolvedValue(false);
    try {
      expect(await recordWorkerInstallation(f.instance, { cli: 'fixture', binding: f.binding, installation: f.installation }))
        .toMatchObject({ status: 'DISABLED' });
      expect(recheck).toHaveBeenCalledTimes(1);
      await expect(access(path.join(f.config, 'worker-installations.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { recheck.mockRestore(); }
  });
  it('reports the installation signing state as current only while the ledger ring and signer still match', async () => {
    const f = await fixture();
    const { qualificationSigningCurrent } = await import('../../../src/models/worker-installation-signer.js');
    const { readLedgerKeyring } = await import('../../../src/effects/ledger.js');
    const ledger = signingHost.openLedger(await signingHost.effectSession(f.cwd));
    const ring = (await readLedgerKeyring(ledger))!, signer = await ledger.signer();
    try {
      expect(await qualificationSigningCurrent(ledger, ring, signer)).toBe(true);
      expect(await qualificationSigningCurrent(ledger, { ...ring, keys: [] }, signer)).toBe(false);
    } finally { await signer.dispose(); }
  });
  it('refuses to record qualification when the loaded signer is not the active ring key', async () => {
    const f = await fixture(), opened = vi.mocked(signingHost.openLedger).getMockImplementation() ?? signingHost.openLedger;
    const dispose = vi.fn(async () => {});
    const selected = vi.spyOn(signingHost, 'openLedger').mockImplementation(session => {
      const ledger = opened(session);
      ledger.signer = async () => ({ keyid: `sha256:${'0'.repeat(64)}`, publicKey: '', algorithm: 'ed25519', interaction: 'none',
        maxMessageBytes: Number.MAX_SAFE_INTEGER, sign: vi.fn(), dispose }) as never;
      return ledger;
    });
    try {
      expect(await recordWorkerInstallation(f.instance, { cli: 'fixture', binding: f.binding, installation: f.installation }))
        .toMatchObject({ status: 'DISABLED' });
      expect(dispose).toHaveBeenCalledTimes(1);
      await expect(access(path.join(f.config, 'worker-installations.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { selected.mockRestore(); }
  });
  it('binds changed hook script bytes in the existing runtime-file installation digest', async () => {
    const f = await fixture();
    const hook = path.join(f.installation.modules[0].packageRoot, 'worker-role-hook.mjs');
    await copyFile('tools/ralph-external/lib/worker-role-hook.mjs', hook);
    await chmod(hook, 0o644);
    f.installation.runtimeFiles.push(hook);
    const before = (await inspectWorkerInstallation(f.instance, f.installation)).scopeDigest;
    await writeFile(hook, '// changed hook\n');
    expect((await inspectWorkerInstallation(f.instance, f.installation)).scopeDigest).not.toBe(before);
    f.installation.evidence.scopeDigest = before;
    expect(await recordWorkerInstallation(f.instance, { cli: 'fixture', binding: f.binding, installation: f.installation })).toMatchObject({ status: 'DISABLED' });
  });
  it('rechecks the effective role permissions and reconstructs per-launch settings in the installed driver', async () => {
    const f = await fixture();
    const adapter = f.installation.adapter;
    adapter.provider = 'claude';
    adapter.qualification.evidenceRef = WORKER_OPERATOR_APPROVAL;
    adapter.qualification.fixtureDigest = await workerNegativeFixtureDigest();
    const permissions: any = { roleName: 'research', sandbox: 'read-only', allowTools: ['Read'], auditLevel: 'minimal' };
    f.installation.permissions = permissions;
    f.installation.requiredControls = [];
    f.installation.evidence.scopeDigest = (await inspectWorkerInstallation(f.instance, f.installation)).scopeDigest;
    const profile = adapter.invocationProfiles['fixture-shell'];
    const { scopeDigest, fixtureDigest, verifiedAt, evidenceRef } = f.installation.evidence;
    profile.installationQualification = { scopeDigest, fixtureDigest, verifiedAt, evidenceRef };
    const briefPath = path.join(f.cwd, 'brief.md'); await writeFile(briefPath, 'Read docs.');
    const accessRole: any = { name: 'research', digest: qualificationDigest('role'), bundlePath: path.join(f.cwd, 'role.json'),
      bundleDigest: qualificationDigest('bundle'), assignment: { agent: 'reader', repo: 'example/repo', environment: 'local' } };
    const context = { accessRole, cwd: f.cwd, briefPath, briefDigest: qualificationDigest('brief'), finalPath: path.join(f.cwd, 'result.json'), permissions };
    const settings = await prepareRoleHookSettings(context);
    const invocation: any = { ...context, argv: [f.installation.executable, '--settings', settings],
      stdoutPath: context.finalPath + '.stdout', stderrPath: context.finalPath + '.stderr', transport: 'shell',
      selected: { profileRef: 'fixture-shell', qualificationDigest: f.installation.evidence.scopeDigest, effort: { value: 'medium' } },
      stdin: adapter.invocation.stdin, envNames: ['SYNTHETIC_SETTING'] };
    vi.stubEnv('SYNTHETIC_SETTING', 'fixture-value');
    const render = vi.fn(input => ['--settings', input.roleHookSettingsPath]);
    const prepare = vi.spyOn(invocationOwner, 'prepareWorkerInvocation').mockResolvedValue(invocation);
    try {
      await expect(prepareInstalledWorkerInvocation({ ...f.instance, buildWorkerArgs: render }, invocation,
        { adapter, adapterId: adapter.id, cliVersion: '1.0.0', permissions, installation: f.installation, boundary: f.installation.boundary })).resolves.toBe(invocation);
      expect(render.mock.calls[0][0].roleHookSettingsPath).toBe(settings);
      await expect(prepareInstalledWorkerInvocation({ ...f.instance, buildWorkerArgs: render }, invocation,
        { adapter, adapterId: adapter.id, cliVersion: '1.0.0', permissions: { ...permissions, allowTools: [] }, installation: f.installation, boundary: f.installation.boundary })).rejects.toThrow('hook invocation binding changed');
    } finally { prepare.mockRestore(); }
  });
  it.each(['codex', 'claude', 'muse'])('binds %s role mapping changes to the existing installation scope digest', async provider => {
    const f = await fixture(), controls = f.installation.adapter.invocationProfiles['fixture-shell'].controls;
    controls.paths = workerRoleControlMappings(provider, '0.0.0').paths;
    const before = (await inspectWorkerInstallation(f.instance, f.installation)).scopeDigest;
    controls.paths.mapping += ' changed path semantics';
    expect((await inspectWorkerInstallation(f.instance, f.installation)).scopeDigest).not.toBe(before);
    f.installation.evidence.scopeDigest = before;
    expect(await recordWorkerInstallation(f.instance, { cli: 'fixture', binding: f.binding, installation: f.installation }))
      .toMatchObject({ status: 'DISABLED' });
  });
  it.each([
    { name: 'legacy approval without a declaration', recorded: false, current: 'absent', accepted: true },
    { name: 'matching declaration', recorded: true, current: 'matching', accepted: true },
    { name: 'changed endpoint', recorded: true, current: 'endpoint', accepted: false },
    { name: 'changed checkpoint', recorded: true, current: 'checkpoint', accepted: false },
    { name: 'added declaration', recorded: false, current: 'matching', accepted: false },
    { name: 'removed declaration', recorded: true, current: 'absent', accepted: false },
    { name: 'no parallelism supplied', recorded: true, current: 'unconfigured', accepted: true },
  ].flatMap(testCase => ['localModels', 'modelLimits', 'codexSandbox'].map(kind => ({ ...testCase, kind }))))
  ('binds $kind declarations in signed approvals: $name (T-OG-03/12)', async ({ recorded, current, accepted, kind }) => {
    const f = await fixture();
    const source: any = kind === 'localModels'
      ? { endpoint: 'http://127.0.0.1:1234/v1', models: [{ id: 'fixture-model', checkpoint: 'fixture-q4-r1' }] }
      : kind === 'modelLimits' ? { 'fixture-model': { contextTokens: 32000, maxOutputTokens: 4000 } }
      : { extraWritableRoots: [path.join(f.root, 'cache')], nixDaemonSocket: true };
    // Use the existing synthetic installed driver so accepted declarations must
    // pass the complete loader, including binary identity and version checks.
    const adapterId = `fixture-${kind.toLowerCase()}-${current}`;
    f.installation.adapter.id = adapterId;
    f.installation.modules[0].adapterIds = [adapterId];
    f.instance.getName = () => adapterId;
    const driver = `export const interfaceVersion = 1; export function register(factory) { factory('${adapterId}', () => ({ getName: () => '${adapterId}', parseOutput: value => value })); }`;
    await writeFile(path.join(f.installation.modules[0].packageRoot, 'driver.mjs'), driver, { mode: 0o644 });
    f.installation.modules[0].sha256 = qualificationDigestRaw(driver);
    f.installation.policy = {};
    f.installation.effectiveConfigDigest = qualificationDigest(f.installation.policy);
    if (recorded) {
      if (kind === 'codexSandbox') f.installation.codexSandbox = source;
      else f.installation[`${kind}Digest`] = qualificationDigest(source);
    }
    f.installation.evidence.scopeDigest = (await inspectWorkerInstallation(f.instance, f.installation)).scopeDigest;
    if (kind === 'codexSandbox' && recorded) {
      expect((await inspectWorkerInstallation(f.instance, { ...f.installation, codexSandbox: undefined })).scopeDigest)
        .not.toBe(f.installation.evidence.scopeDigest);
    }
    vi.stubEnv('SYNTHETIC_SETTING', 'fixture-value');
    expect(await recordWorkerInstallation(f.instance, { cli: 'fixture', binding: f.binding, installation: f.installation }))
      .toMatchObject({ status: 'ENABLED' });
    const configured = structuredClone(source);
    if (kind === 'localModels') {
      if (current === 'endpoint') configured.endpoint = 'http://127.0.0.1:4321/v1';
      if (current === 'checkpoint') configured.models[0].checkpoint = 'other-revision';
    } else if (kind === 'codexSandbox') {
      if (current === 'endpoint') configured.extraWritableRoots = [path.join(f.root, 'other-cache')];
      if (current === 'checkpoint') configured.nixDaemonSocket = false;
    } else {
      if (current === 'endpoint') configured['fixture-model'].contextTokens = 64000;
      if (current === 'checkpoint') configured['fixture-model'].maxOutputTokens = 8000;
    }
    const parallelism = current === 'unconfigured' ? undefined : { clis: { fixture: {
      adapter: 'providers:codex', accountScope: 'synthetic-account', quotaScope: 'synthetic-quota',
      ...(current !== 'absent' ? kind === 'codexSandbox' ? configured : { [kind]: configured } : {}),
    } } };
    const input = { registry: loadProviderModelCapabilities(), cwd: f.cwd, policy: f.installation.policy, parallelism };
    expect(await inspectRecordedWorkerQualifications(input)).toEqual(accepted && parallelism
      ? [{ cli: 'fixture', provider: 'codex' }] : []);
    if (accepted) {
      const loaded = await loadRecordedWorkerInstallations(input);
      expect(Object.keys(loaded.installations)).toEqual(['fixture']);
      expect(loaded.qualificationFailures).toEqual({});
    } else {
      await expect(loadRecordedWorkerInstallations(input)).rejects.toMatchObject({ code: 'OG_ADAPTER_UNQUALIFIED',
        details: { rejections: [{ registration: 0, reason: 'binding-mismatch' }] } });
    }
  });

  it.each(['factory', 'claude'] as const)('#4076 records and reloads providers:%s with its -direct adapter', async cli => {
    const f = await doctorWorkerCliFixture(); roots.push(f.root);
    const version = cli === 'factory' ? '1.0.0' : '2.1.319';
    const binary = path.join(f.root, 'fake-bin', cli === 'factory' ? 'droid' : 'claude');
    await writeExecutable(binary, `#!${process.execPath}
if (process.argv.slice(2).join(' ') !== '--version') process.exit(90);
console.log('${version}${cli === 'claude' ? ' (Claude Code)' : ''}');
`);
    const configFile = path.join(f.project, '.aiwg/aiwg.config');
    const config = JSON.parse(await readFile(configFile, 'utf8'));
    config.providers = [cli];
    config.parallelism.clis = { [cli]: { adapter: `providers:${cli}`, executable: binary,
      accountScope: 'synthetic-account', quotaScope: 'synthetic-quota' } };
    config.parallelism.groups.workers.members[0].cli = cli;
    await writeFile(configFile, JSON.stringify(config));
    const now = new Date().toISOString();
    const worker = workerResolutionFixture().observation;
    Object.assign(worker, { cliId: cli, runtimeVersion: version, accountScope: 'synthetic-account',
      endpointFingerprint: `local-cli:${cli}`, observedAt: now, fetchedAt: now, verifiedAt: now });
    await mkdir(path.join(f.root, '.cache/aiwg'), { recursive: true });
    await writeFile(path.join(f.root, '.cache/aiwg/model-catalog.v1.json'), JSON.stringify({ discovery: { instances: {
      [cli]: { provider: cli, source: 'native', observedAt: now, accountScope: 'local-account',
        accountBinding: 'synthetic-account', runtimeVersion: version, models: [
        { id: 'synthetic-model', apiModelId: 'synthetic-model', llmProvider: 'synthetic', reasoningEfforts: worker.efforts.map(e => e.id), worker },
      ] },
    } } }));
    for (const [name, value] of Object.entries({ HOME: f.root, AIWG_CONFIG: f.config, AIWG_HOME: f.installed })) vi.stubEnv(name, value);
    const models = await new ConfigLoader(f.project).load(config.parallelism);
    if (cli === 'factory') {
      const qualified = await f.run(['doctor', '--probe-workers', '--qualify', '--cli', cli, '--yes', '--json']);
      expect(qualified.code, qualified.stdout + qualified.stderr).toBe(0);
      expect(JSON.parse(qualified.stdout).qualification.status).toBe('recorded');
    } else {
      // Claude retains its external-boundary requirement. Supply a synthetic
      // trusted host approval through the recording owner, not a native exemption.
      const { ClaudeAdapter, ClaudeDirectAdapter } = await import('../../../tools/ralph-external/lib/claude-adapter.mjs');
      expect(new ClaudeDirectAdapter().getName()).toBe('claude-direct');
      expect(new ClaudeAdapter().getName()).toBe('claude');
      const registry = structuredClone(loadProviderModelCapabilities());
      const adapter = structuredClone(registry.providers.claude.workerHealthAdapter!);
      const profile = adapter.invocationProfiles!['direct-shell'];
      const controls = Object.keys(profile.controls);
      for (const control of Object.values(profile.controls)) Object.assign(control,
        { support: 'external', mapping: 'synthetic host boundary', evidence: 'fixture:host' });
      adapter.adapterVersion = JSON.parse(await readFile(path.join(f.installed, 'package.json'), 'utf8')).version;
      adapter.qualification = { status: 'qualified', fixtureDigest: await workerNegativeFixtureDigest(),
        verifiedAt: now, evidenceRef: WORKER_OPERATOR_APPROVAL };
      const modulePath = 'tools/ralph-external/lib/claude-adapter.mjs';
      const modules = [{ reference: adapter.runtimeDriver, packageRoot: f.installed, packageName: 'aiwg',
        packageVersion: adapter.adapterVersion, modulePath, interfaceVersion: 1, adapterIds: [adapter.id], platforms: ['linux'],
        sha256: qualificationDigestRaw(await readFile(path.join(f.installed, modulePath), 'utf8')) }];
      for (const provider of Object.values(registry.providers)) delete provider.workerAdapter;
      registry.workerAdapters = {};
      registry.providers.claude.workerAdapter = adapter;
      await loadInstalledWorkerAdapters({ registry, modules, workerWritableRoots: [f.project] });
      const driver = createProvider(adapter.id);
      const installation: any = { adapter, profile: 'direct-shell', cliVersion: version, now: Date.now(),
        executable: binary, cwd: f.project, workerWritableRoots: [f.project], modules,
        runtimeFiles: [path.join(f.installed, modulePath)], environment: { HOME: f.root, PATH: process.env.PATH },
        effectiveConfigDigest: qualificationDigest(models.defaults.workerSelection), accountScope: 'synthetic-account',
        policy: models.defaults.workerSelection, permissions: config.parallelism.groups.workers.execution,
        requiredControls: [], boundary: { kind: 'os', identity: 'fixture:host', digest: qualificationDigest('fixture:host'), controls } };
      installation.evidence = { scopeDigest: (await inspectWorkerInstallation(driver, installation)).scopeDigest,
        fixtureDigest: adapter.qualification.fixtureDigest, verifiedAt: now, evidenceRef: WORKER_OPERATOR_APPROVAL };
      worker.qualification = { ...adapter.qualification, roles: ['coding'] } as typeof worker.qualification;
      expect(await recordWorkerInstallation(driver, { cli, installation, projectDir: f.project,
        binding: { profile: 'direct-shell', cliVersion: version, accountScope: 'synthetic-account',
          endpointFingerprint: `local-cli:${cli}`, boundary: installation.boundary },
        modelObservations: { provider: cli, source: 'native', observedAt: now, runtimeVersion: version,
          accountScope: 'local-account', accountBinding: 'synthetic-account', models: [
          { id: 'synthetic-model', apiModelId: 'synthetic-model', llmProvider: 'synthetic', reasoningEfforts: worker.efforts.map(e => e.id), worker },
        ] } })).toMatchObject({ status: 'ENABLED' });
    }
    const record = JSON.parse(await readFile(path.join(f.config, 'worker-installations.json'), 'utf8')).registrations[0];
    expect(record.adapter.id).toBe(`${cli}-direct`);
    expect(record.signature).toBeDefined();
    const input = { registry: loadProviderModelCapabilities(), cwd: f.project,
      policy: models.defaults.workerSelection, parallelism: config.parallelism };
    const loaded = await loadRecordedWorkerInstallations(input);
    expect(loaded.qualificationFailures).toEqual({});
    expect(Object.keys(loaded.installations)).toEqual([cli]);
    expect(resolveWorkerAdapter(loaded.registry, `providers:${cli}`)).toEqual(record.adapter);
    const reloaded = await loadRecordedWorkerInstallations({ ...input, registry: loaded.registry });
    expect(resolveWorkerAdapter(reloaded.registry, `providers:${cli}`)).toEqual(record.adapter);
    const customRegistry = structuredClone(input.registry);
    customRegistry.workerAdapters = { ...customRegistry.workerAdapters, [record.adapter.id]: record.adapter };
    const customParallelism = structuredClone(config.parallelism);
    customParallelism.clis[cli].adapter = `workerAdapters:${record.adapter.id}`;
    const custom = await loadRecordedWorkerInstallations({ ...input, registry: customRegistry, parallelism: customParallelism });
    expect(resolveWorkerAdapter(custom.registry, `workerAdapters:${record.adapter.id}`)).toEqual(record.adapter);
    expect(custom.registry.providers[cli].workerAdapter).toBeUndefined();
    const probed = await f.run(['doctor', '--probe-workers', '--cli', cli, '--json']);
    expect(JSON.parse(probed.stdout).workers).toContainEqual(expect.objectContaining({ cli, ready: true }));
    const resolved = await f.resolve();
    expect(resolved.code, resolved.stdout + resolved.stderr).toBe(0);
    expect(JSON.parse(resolved.stdout).invocation).toMatchObject({ readiness: 'launchable', selected: { cli } });
    // Equal bytes/version at another path still cannot replace the approved binary.
    const replacement = path.join(f.root, 'fake-bin/replacement');
    await copyFile(binary, replacement);
    config.parallelism.clis[cli].executable = replacement;
    await expect(loadRecordedWorkerInstallations(input)).rejects.toMatchObject({ code: 'OG_ADAPTER_UNQUALIFIED',
      details: { rejections: [{ registration: 0, reason: 'binary-identity' }] } });
  });

  it.each([false, true])('keeps custom adapters in workerAdapters without a matching provider slot (operator: %s)', async operator => {
    const f = await fixture();
    const id = operator ? 'fixture-operator' : 'fixture';
    f.installation.adapter.id = id; f.installation.modules[0].adapterIds = [id];
    f.instance.getName = () => id;
    const source = `export const interfaceVersion = 1; export function register(factory) { factory('${id}', () => ({ getName: () => '${id}', parseOutput: value => value })); }`;
    await writeFile(path.join(f.installation.modules[0].packageRoot, 'driver.mjs'), source, { mode: 0o644 });
    f.installation.modules[0].sha256 = qualificationDigestRaw(source);
    f.installation.policy = {};
    f.installation.effectiveConfigDigest = qualificationDigest(f.installation.policy);
    if (operator) {
      f.installation.adapter.provider = 'synthetic-provider';
      f.installation.adapter.qualification.evidenceRef = WORKER_OPERATOR_APPROVAL;
      f.installation.evidence.evidenceRef = WORKER_OPERATOR_APPROVAL;
    }
    f.installation.evidence.scopeDigest = (await inspectWorkerInstallation(f.instance, f.installation)).scopeDigest;
    vi.stubEnv('SYNTHETIC_SETTING', 'fixture-value');
    expect(await recordWorkerInstallation(f.instance, { cli: 'fixture', binding: f.binding, installation: f.installation }))
      .toMatchObject({ status: 'ENABLED' });
    const loaded = await loadRecordedWorkerInstallations({ registry: loadProviderModelCapabilities(), cwd: f.cwd, policy: f.installation.policy });
    expect(resolveWorkerAdapter(loaded.registry, `workerAdapters:${id}`).id).toBe(id);
    expect(loaded.registry.providers.codex.workerAdapter).toBeUndefined();
  });

  it('signs and stores canonical approvals, prunes deleted workspaces and replaces an existing exact key', async () => {
    const f = await fixture();
    const alias = path.join(f.root, 'workspace-alias');
    await symlink(f.cwd, alias);
    f.installation.cwd = alias;
    const filename = path.join(f.config, 'worker-installations.json');
    const live = { cli: 'peer', installation: { cwd: f.cwd } };
    const deleted = { cli: 'old', installation: { cwd: path.join(f.root, 'deleted') } };
    await writeFile(filename, JSON.stringify({ version: 1, registrations: [live, deleted] }), { mode: 0o600 });
    const options = { cli: 'fixture', binding: f.binding, installation: f.installation };
    expect(await recordWorkerInstallation(f.instance, options)).toMatchObject({ status: 'ENABLED', cliVersion: '1.0.0' });
    let stored = JSON.parse(await readFile(filename, 'utf8'));
    expect(stored.registrations).toHaveLength(2);
    expect(stored.registrations[0]).toEqual(live);
    expect(stored.registrations[1]).toMatchObject({ cli: 'fixture', signature: { projectDir: f.cwd },
      installation: { cwd: f.cwd, environmentNames: ['SYNTHETIC_SETTING'] } });
    expect(stored.registrations[1].installation).not.toHaveProperty('environment');
    expect(await recordWorkerInstallation(f.instance, options)).toMatchObject({ status: 'ENABLED' });
    stored = JSON.parse(await readFile(filename, 'utf8'));
    expect(stored.registrations.map((record: any) => record.cli)).toEqual(['peer', 'fixture']);
    expect((await stat(filename)).mode & 0o777).toBe(0o600);
    await expect(access(`${filename}.lock`)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
