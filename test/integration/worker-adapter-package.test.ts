import { childTempEnv } from '../helpers/child-temp-env.mjs';
import { execFile, type ExecFileOptions } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, copyFile, cp, lstat, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { inspectCliPackageClosure } from '../helpers/cli-package-closure.mjs';
import { buildCliPackage } from '../../tools/release/build-cli-package.mjs';
import { fixtureJson, fixtureRoot } from '../conformance/mission-v1/worker-contract-fixtures.js';
import { workerInputSchema } from '../fixtures/ralph-worker-protocol.mjs';

async function timed<T>(phase: string, operation: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try { return await operation(); }
  finally {
    if (process.env.AIWG_PACKAGE_TEST_TIMINGS) console.log(`[package-phase] ${phase}: ${(performance.now() - start).toFixed(1)} ms`);
  }
}
const run = promisify(execFile);
const exec = (command: string, args: string[], options: ExecFileOptions = {}) => timed(
  command === 'npm' ? `npm ${args[0]} ${args[1]}` : command === process.execPath ? 'driver' : command,
  () => run(command, args, { ...options, encoding: 'utf8' }),
);
async function fileDigest(filename: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
    await expect(lstat(root)).rejects.toMatchObject({ code: 'ENOENT' });
  }
});

// Reuse immutable pack output only; each install still owns a fresh consumer root.
type PackedPackage = { name: string; filename: string; files: Array<{ path: string }> };
const packages = new Map<string, Promise<{ packed: PackedPackage; tarball: string }>>();
const packageRoots: string[] = [];
function packedPackage(target: string) {
  if (!packages.has(target)) packages.set(target, (async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'aiwg-worker-tarball-'));
    packageRoots.push(root);
    const stage = path.join(root, 'stage');
    if (target === '@aiwg/cli') await timed('build @aiwg/cli', () => buildCliPackage({ outputDir: stage }));
    await writeFile(path.join(root, 'empty.npmrc'), '');
    await writeFile(path.join(root, 'empty-global.npmrc'), '');
    const { stdout } = await exec('npm', ['pack', target === 'aiwg' ? process.cwd() : stage,
      '--ignore-scripts', '--json', '--pack-destination', root], {
      cwd: root, timeout: 60_000, maxBuffer: 64 * 1024 * 1024,
      env: { ...childTempEnv(), PATH: process.env.PATH, HOME: root, XDG_CONFIG_HOME: path.join(root, 'config'),
        npm_config_userconfig: path.join(root, 'empty.npmrc'), npm_config_globalconfig: path.join(root, 'empty-global.npmrc'),
        npm_config_cache: path.join(root, 'cache'), npm_config_update_notifier: 'false' },
    });
    const packed: PackedPackage = JSON.parse(stdout)[0];
    return { packed, tarball: path.join(root, packed.filename) };
  })());
  return packages.get(target)!;
}
afterAll(async () => {
  for (const root of packageRoots) {
    await rm(root, { recursive: true, force: true });
    await expect(lstat(root)).rejects.toMatchObject({ code: 'ENOENT' });
  }
});
let nodeDigest: Promise<string> | undefined;

describe('T-OG-14 published package installed adapter paths', () => {
  it('@aiwg/cli packs the runtime import graph from every shipped entry point', async () => {
    const { packed } = await packedPackage('@aiwg/cli');
    const files = new Set(packed.files.map(file => file.path));
    const result = inspectCliPackageClosure(process.cwd(), [...files]);
    expect(result.visited).toContain('dist/src/mcp/tools/worker-invoke.mjs');
    expect(result.visited).toContain('dist/src/api/index.js');
    expect(files.has('tools/providers/pi-bridge-policy.mjs')).toBe(true);
    expect(result.visited).toContain('dist/src/policy/hitl-config.js');
    expect(result.violations).toEqual([]);
    // Preserve the worker environment's constructed data dependency as well.
    expect(files.has('agentic/code/providers/model-capabilities.v1.json')).toBe(true);
  }, 60_000);

  it.each(['aiwg', '@aiwg/cli'])('%s loads session environment policy from an extracted package', async target => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'aiwg-session-env-package-'));
    roots.push(root);
    const { packed, tarball } = await packedPackage(target);
    const files = packed.files.map((file: any) => file.path);
    expect(files).toContain('tools/ralph-external/lib/session-environment.mjs');
    expect(files).toContain('agentic/code/providers/model-capabilities.v1.json');
    await exec('tar', ['-xzf', tarball, '-C', root]);
    // No checkout fallback or dependency install: this module must find its
    // provider policy using only its package-relative URL in the shipped tree.
    const { stdout: result } = await exec(process.execPath, ['--input-type=module', '-e', `
      import { buildSessionEnvironment } from './package/tools/ralph-external/lib/session-environment.mjs';
      console.log(JSON.stringify(buildSessionEnvironment('codex', {}, {
        OPENAI_API_KEY: 'synthetic-provider', AIWG_GITEA_TOKEN: 'synthetic-denied',
      })));
    `], { cwd: root, timeout: 10_000, env: { ...childTempEnv(), PATH: process.env.PATH, HOME: root } });
    expect(JSON.parse(result)).toEqual({ OPENAI_API_KEY: 'synthetic-provider' });
  }, 60_000);

  it.each(['aiwg', '@aiwg/cli'])('%s loads a third module and catalog outside the checkout', async target => {
    // Build prerequisite: npx tsc && npm run build:copy-mjs. Registry installs
    // use only public package dependencies; no model service or account store.
    const root = await mkdtemp(path.join(os.tmpdir(), 'aiwg-worker-package-'));
    roots.push(root);
    // The hosted runner's Node permissions are outside the fixture's control.
    // Qualify an owned copy with the same bytes, never the runner executable.
    const fixtureNode = path.join(root, 'node');
    const unsafeNode = path.join(root, 'node-unsafe');
    await copyFile(process.execPath, fixtureNode);
    await copyFile(process.execPath, unsafeNode);
    await chmod(fixtureNode, 0o500);
    await chmod(unsafeNode, 0o775);
    const expectedNodeDigest = await (nodeDigest ??= fileDigest(process.execPath));
    expect(await fileDigest(fixtureNode)).toBe(expectedNodeDigest);
    expect(await fileDigest(unsafeNode)).toBe(expectedNodeDigest);
    expect((await stat(fixtureNode)).mode & 0o777).toBe(0o500);
    expect((await stat(unsafeNode)).mode & 0o777).toBe(0o775);
    const { packed, tarball } = await packedPackage(target);
    await writeFile(path.join(root, 'empty.npmrc'), '');
    await writeFile(path.join(root, 'empty-global.npmrc'), '');
    expect(packed.name).toBe(target);
    const files = new Set(packed.files.map((file: any) => file.path));
    for (const required of ['tools/ralph-external/lib/provider-adapter.mjs', 'tools/ralph-external/lib/worker-health.mjs', 'tools/_resolve-impl.mjs',
      'dist/src/models/provider-policy.js', 'dist/src/serve/worker-invocation.js', 'schemas/models/provider-model-capabilities.v1.schema.json']) expect(files.has(required), required).toBe(true);
    if (target === 'aiwg') expect(files.has('tools/ralph-external/index.mjs')).toBe(true);
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
    const npmEnv = { ...childTempEnv(), PATH: process.env.PATH, HOME: root, XDG_CONFIG_HOME: path.join(root, 'config'), npm_config_cache: process.env.AIWG_PACKAGE_TEST_NPM_CACHE ?? path.join(root, 'cache'),
      npm_config_userconfig: path.join(root, 'empty.npmrc'), npm_config_globalconfig: path.join(root, 'empty-global.npmrc'),
      npm_config_update_notifier: 'false' };
    const installStarted = Date.now();
    try {
      await exec('npm', ['install', tarball, '--ignore-scripts', '--no-audit', '--no-fund',
        // A transient registry 5xx (seen on main CI, 2026-10-29) must not fail the package check; retries stay inside the 90 s cap.
        // A provided warm cache is preferred, and the registry still serves any miss (CI run 96515 hit the cap cold).
        '--fetch-retries=2', '--fetch-retry-mintimeout=1000', '--fetch-retry-maxtimeout=5000', '--fetch-timeout=10000', ...(process.env.AIWG_PACKAGE_TEST_NPM_CACHE ? ['--prefer-offline'] : []),
        // HTTP-level logging shows which registry requests finished, and how long each took, before the cap (CI run 125711 lost that output).
        '--loglevel=http'], {
        cwd: root, timeout: 90_000, maxBuffer: 8 * 1024 * 1024, env: npmEnv,
      });
    } catch (error: any) {
      const tail = String(error?.stderr ?? '').trim().split('\n').slice(-40).join('\n');
      throw new Error(`npm install of ${packed.filename} failed after ${Date.now() - installStarted} ms `
        + `(killed=${Boolean(error?.killed)}, signal=${error?.signal ?? 'none'}, code=${error?.code ?? 'none'}); last npm log lines:\n${tail || '(no npm output)'}`,
        { cause: error });
    }
    const installed = path.join(root, 'node_modules', target);
    expect((await lstat(installed)).isSymbolicLink()).toBe(false);
    await expect(lstat(path.join(installed, 'src'))).rejects.toMatchObject({ code: 'ENOENT' });
    const driverRoot = path.join(root, 'fixture-driver');
    await mkdir(driverRoot, { mode: 0o755 });
    await cp(path.join(fixtureRoot, 'third-worker-adapter.mjs'), path.join(driverRoot, 'driver.mjs'));
    await chmod(path.join(driverRoot, 'driver.mjs'), 0o644);
    const driver = await readFile(path.join(driverRoot, 'driver.mjs'));
    await writeFile(path.join(driverRoot, 'package.json'), JSON.stringify({ name: 'fixture-driver', version: '1.0.0', type: 'module' }), { mode: 0o644 });
    const metadata = structuredClone(fixtureJson('shared-vectors.json').find((v: any) => v.id === 'adapter-process-shape').value);
    metadata.id = 'third-fixture'; metadata.runtimeDriver = 'installed:third-fixture';
    metadata.catalogAdapter = { kind: 'module', locator: 'installed:third-fixture', parser: 'fixture-v1' };
    const workspace = path.join(root, 'workspace');
    await mkdir(workspace);
    for (const filename of ['ralph-worker-cli.mjs', 'ralph-worker-protocol.mjs']) {
      await cp(path.resolve('test/fixtures', filename), path.join(driverRoot, filename));
      await chmod(path.join(driverRoot, filename), 0o644);
    }
    const fixtureConfig = path.join(root, 'fake-worker-config.json');
    await writeFile(fixtureConfig, JSON.stringify({ version: '1.0.0' }));
    const request = {
      metadata, modules: [{ reference: metadata.runtimeDriver, packageRoot: driverRoot, packageName: 'fixture-driver', packageVersion: '1.0.0',
        modulePath: 'driver.mjs', interfaceVersion: 1, sha256: `sha256:${createHash('sha256').update(driver).digest('hex')}`,
        adapterIds: [metadata.id], platforms: ['linux'] }], workerWritableRoots: [workspace],
    };
    const invocation = structuredClone(fixtureJson('mission-vectors.json').find((v: any) => v.id === 'resolved-shell').value);
    const profileAdapter = structuredClone(metadata);
    profileAdapter.id = 'claude';
    for (const control of Object.values(profileAdapter.invocationProfiles['fixture-shell'].controls) as any[]) {
      control.support = 'external'; control.mapping = 'synthetic installed fixture boundary';
    }
    profileAdapter.invocation.stdin = 'closed';
    profileAdapter.invocation.envAllowlist = ['AIWG_FAKE_WORKER_CONFIG'];
    profileAdapter.invocation.versionArgv = [path.join(driverRoot, 'ralph-worker-cli.mjs'), '--qualification-version'];
    profileAdapter.invocationProfiles['fixture-shell'].envAllowlist = ['AIWG_FAKE_WORKER_CONFIG'];
    profileAdapter.qualification = { status: 'qualified', fixtureDigest: invocation.selected.qualificationDigest,
      verifiedAt: '2026-10-07T00:00:00Z', evidenceRef: 'fixture:synthetic-only' };
    profileAdapter.invocationProfiles = { [invocation.selected.profileRef]: structuredClone(profileAdapter.invocationProfiles['fixture-shell']) };
    const mcpInvocation = structuredClone(fixtureJson('mission-vectors.json').find((v: any) => v.id === 'resolved-mcp').value);
    const schemas = { input: workerInputSchema, output: { type: 'object' } };
    for (const key of ['input', 'output'] as const) {
      mcpInvocation.mcp[`${key}SchemaDigest`] = `sha256:${createHash('sha256').update(JSON.stringify(schemas[key])).digest('hex')}`;
    }
    mcpInvocation.mcp.arguments = { invocationId: 'installed-transport-fixture', workspace: mcpInvocation.cwd,
      selection: { provider: mcpInvocation.selected.inferenceProvider, model: mcpInvocation.selected.model, effort: null }, brief: 'Synthetic installed brief' };
    const mcpAdapter = structuredClone(profileAdapter);
    const mcpProfile = mcpAdapter.invocationProfiles[mcpInvocation.selected.profileRef];
    mcpProfile.transport = 'mcp';
    const { arguments: _arguments, timeoutSeconds: _timeout, ...binding } = mcpInvocation.mcp;
    mcpProfile.mcp = { ...binding, cancel: 'uncertain' };
    Object.assign(request, { invocation, profileAdapter, mcpInvocation, mcpAdapter, schemas, fixtureNode, unsafeNode });
    await writeFile(path.join(root, 'request.json'), JSON.stringify(request));
    await writeFile(path.join(installed, 'probe.mjs'), `
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { SessionLauncher } from './tools/ralph-external/session-launcher.mjs';
import { loadHitlLayers } from './tools/providers/pi-bridge-policy.mjs';
import { registerWorkerInvokeToolset } from './dist/src/mcp/tools/worker-invoke.mjs';
if (typeof SessionLauncher !== 'function' || typeof registerWorkerInvokeToolset !== 'function') throw new Error('Installed worker runtime unavailable');
import { loadProviderModelCapabilities, resolveWorkerInstallation, requiredWorkerControls } from './dist/src/models/provider-policy.js';
import { qualificationDigest } from './dist/src/models/qualification-digest.mjs';
import { ProviderAdapter, createProvider, ensureProvidersRegistered, listProviders, workerNegativeFixtureDigest, workerNegativeFixtureSuite } from './tools/ralph-external/lib/provider-adapter.mjs';
const { metadata, invocation, profileAdapter, mcpInvocation, mcpAdapter, schemas, fixtureNode, unsafeNode, ...trusted } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const registry = { ...loadProviderModelCapabilities(), workerAdapters: { fixture: metadata } };
await ensureProvidersRegistered({ registry, ...trusted });
const adapter = createProvider(metadata.id);
const cwd = trusted.workerWritableRoots[0];
const fixtureCli = path.join(trusted.modules[0].packageRoot, 'ralph-worker-cli.mjs');
class QualifiedFixtureDriver extends ProviderAdapter {
  getName() { return 'claude'; }
  buildWorkerArgs(value) { return [fixtureCli, '--model', value.selected.model, '--final-output', value.finalPath]; }
}
const driver = new QualifiedFixtureDriver();
const selectionEvidence = {
  role: 'efficiency',
  permissions: { sandbox: 'workspace-write', approval: 'never' },
  boundary: { kind: 'os', identity: 'fixture:external-boundary', digest: qualificationDigest('synthetic installed fixture'), controls: requiredWorkerControls({}) },
  policy: { roleGuidance: { efficiency: { groups: ['synthesis'], tier: 'economy',
    initialEffort: null, effortLadder: [], allowNotApplicableEffort: true } } },
  modelObservation: { observedAt: '2026-10-07T00:00:00Z', lifecycle: 'active',
    effortSupport: 'not-applicable', dataUse: { processing: 'local', productImprovement: false, retentionDays: null } },
};
async function prepareQualified(value, metadata) {
  Object.assign(value, { cwd, briefPath: path.join(cwd, 'brief'), stdoutPath: path.join(cwd, 'stdout'),
    stderrPath: path.join(cwd, 'stderr'), finalPath: path.join(cwd, 'final') });
  if (value.transport === 'shell') {
    Object.assign(value, { argv: [fixtureNode, ...driver.buildWorkerArgs(value)], stdin: 'closed', envNames: ['AIWG_FAKE_WORKER_CONFIG'] });
  } else value.mcp.arguments.workspace = cwd;
  const profile = metadata.invocationProfiles[value.selected.profileRef];
  const qualification = { ...selectionEvidence, adapter: metadata, cliVersion: '1.0.0', requiredControls: ['model'],
    now: Date.parse('2026-10-07T00:00:00Z'), platform: 'linux',
    ...(value.transport === 'mcp' ? { mcp: profile.mcp, mcpSchemas: schemas } : {}) };
  const installation = { ...qualification, ...trusted, modules: trusted.modules.map(entry => ({ ...entry, adapterIds: ['claude'] })),
    profile: value.selected.profileRef, executable: fixtureNode, cwd, runtimeFiles: [fixtureCli, path.join(path.dirname(fixtureCli), 'ralph-worker-protocol.mjs')],
    accountScope: 'fixture-only', effectiveConfigDigest: qualificationDigest({}), environment: { AIWG_FAKE_WORKER_CONFIG: process.env.AIWG_FAKE_WORKER_CONFIG },
    effort: value.selected.effort.value,
    ...(value.transport === 'mcp' ? { mcpServerDigest: qualificationDigest(profile.mcp) } : {}) };
  try {
    await driver.inspectWorkerInstallation({ ...installation, executable: unsafeNode });
    throw new Error('Unsafe executable unexpectedly accepted');
  } catch (error) {
    if (error.message !== 'Untrusted binary permissions') throw error;
  }
  const scope = await driver.inspectWorkerInstallation(installation);
  installation.evidence = { scopeDigest: scope.scopeDigest, fixtureDigest: await workerNegativeFixtureDigest(),
    verifiedAt: '2026-10-07T00:00:00Z', evidenceRef: 'fixture:installed-negative-suite',
    cases: Object.fromEntries(Object.keys(workerNegativeFixtureSuite.cases).map(id => [id, 'passed'])) };
  const qualified = await driver.qualifyWorkerInstallation(installation);
  if (qualified.status !== 'ENABLED') throw new Error('Synthetic package installation qualification failed');
  const { scopeDigest, fixtureDigest, verifiedAt, evidenceRef } = qualified;
  profile.installationQualification = { scopeDigest, fixtureDigest, verifiedAt, evidenceRef };
  value.selected.qualificationDigest = scopeDigest;
  return driver.prepareWorkerInvocation(value, { ...qualification, installation });
}
const prepared = await prepareQualified(invocation, profileAdapter);
const preparedMcp = await prepareQualified(mcpInvocation, mcpAdapter);
console.log(JSON.stringify({ name: adapter.getName(), catalog: adapter.catalog(),
  hitlLayers: (await loadHitlLayers(cwd)).layers.length,
  executable: resolveWorkerInstallation(registry, { adapter: 'workerAdapters:fixture' }).executable,
  builtinNames: listProviders().filter(name => name !== metadata.id).sort(),
  prepared: prepared.selected.model, rendered: prepared.shellCommand.includes('env -i'),
  mcpPrepared: preparedMcp.mcp.arguments.selection.model,
}));
`);
    const result = await exec(process.execPath, [path.join(installed, 'probe.mjs'), path.join(root, 'request.json')], {
      cwd: workspace, timeout: 10_000, maxBuffer: 65536,
      env: { ...childTempEnv(), PATH: process.env.PATH, AIWG_RESOLVE_IMPL_FROM: 'dist', AIWG_FAKE_WORKER_CONFIG: fixtureConfig },
    });
    expect(JSON.parse(result.stdout)).toEqual({ name: 'third-fixture', catalog: [{ id: 'synthetic-model', provider: 'synthetic-inference' }], executable: 'fixture-worker',
      hitlLayers: 0,
      builtinNames: ['claude', 'codex', 'deepseek-harness', 'dsh', 'factory', 'muse', 'omp', 'opencode', 'pi'],
      prepared: invocation.selected.model, rendered: true, mcpPrepared: invocation.selected.model });
  }, 120_000);
});
