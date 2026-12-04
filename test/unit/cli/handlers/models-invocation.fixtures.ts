import { copyNode } from '../../../helpers/copy-node.js';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { vi } from 'vitest';
import { createModelsHandler } from '../../../../src/cli/handlers/models.js';
import type { WorkerInvocationDriver } from '../../../../src/serve/worker-invocation.js';
import { requiredWorkerControls } from '../../../../src/models/provider-policy.js';
import { ProviderAdapter, workerNegativeFixtureDigest, workerNegativeFixtureSuite } from '../../../../tools/ralph-external/lib/provider-adapter.mjs';
import { McpServerRegistry, workerServerDigest } from '../../../../src/mcp/registry.js';
import { workerResolutionFixture } from '../../../fixtures/worker-resolution.js';
import { workerInputSchema } from '../../../fixtures/ralph-worker-protocol.mjs';

export const roots: string[] = [];
const digest = (v: unknown) => `sha256:${createHash('sha256').update(JSON.stringify(v)).digest('hex')}`;

export async function fixture(provider = 'codex', transport: 'shell' | 'mcp' = 'shell', explicitProfile = false) {
  const f = workerResolutionFixture();
  const root = await mkdtemp(path.join(os.tmpdir(), 'aiwg-direct-')); roots.push(root);
  const payload = `--leading 'double" 雪\n$(touch ${root}/injected); \`echo danger\` = value`;
  const brief = path.join(root, "brief '雪\n.md");
  const workdir = path.join(root, 'work tree'); await mkdir(workdir);
  await writeFile(brief, payload);
  await mkdir(path.join(root, '.aiwg'));
  await writeFile(path.join(root, '.aiwg/aiwg.config'), JSON.stringify(f.snapshot.config));
  await writeFile(path.join(root, 'models.json'), JSON.stringify({ defaults: { workerSelection: f.projectPolicy } }));
  const adapter = f.snapshot.registry.providers.codex.workerAdapter!;
  adapter.id = provider;
  if (f.snapshot.registry.providers[provider]) f.snapshot.registry.providers[provider].workerAdapter = adapter;
  else {
    f.snapshot.registry.workerAdapters = { [provider]: adapter };
    f.snapshot.config.parallelism!.clis = { [provider]: { adapter: `workerAdapters:${provider}`, accountScope: 'synthetic', quotaScope: 'fixture' } };
  }
  f.snapshot.config.parallelism!.groups!.workers.members.forEach(m => { m.cli = provider; });
  f.snapshot.config.parallelism!.groups!.workers.execution = { transport };
  if (provider !== 'codex') delete f.snapshot.registry.providers.codex.workerAdapter;
  const binding = f.snapshot.installations.codex;
  binding.boundary = { kind: 'os', identity: 'fixture:enforcing-boundary', digest: digest('boundary'), controls: ['sandbox'] };
  f.snapshot.installations = { [provider]: binding };
  const discovery = f.snapshot.catalog.discovery!.instances!.codex;
  discovery.provider = provider;
  discovery.models.forEach(row => { row.worker!.cliId = provider; });
  f.snapshot.catalog.discovery!.instances = { [provider]: discovery };
  const profile = adapter.invocationProfiles![binding.profile];
  if (explicitProfile) {
    adapter.invocationProfiles = { 'direct-shell': profile };
    binding.profile = 'direct-shell';
    f.snapshot.config.parallelism!.clis = { [provider]: {
      adapter: `providers:${provider}`, accountScope: binding.accountScope, quotaScope: 'fixture',
      invocationProfile: 'direct-shell',
    } };
  }
  profile.transport = transport;
  profile.envAllowlist = ['AIWG_FAKE_WORKER_CONFIG'];
  const inputSchema = structuredClone(workerInputSchema);
  const outputSchema = { type: 'object' };
  if (transport === 'mcp') {
    profile.mcp = { serverRef: 'fixture-server', tool: 'fixture-worker', inputSchemaDigest: digest(inputSchema),
      outputSchemaDigest: digest(outputSchema), sessionIsolation: 'per-call', cancel: 'uncertain' };
    binding.mcp = profile.mcp;
  }
  const buildInvocation = vi.fn(async (input: Parameters<WorkerInvocationDriver['buildInvocation']>[0]) => transport === 'shell' ? {
    argv: [process.execPath, path.resolve('test/fixtures/ralph-worker-cli.mjs'), '--model', input.selected.model,
      '--effort', input.selected.effort.value!, '--sandbox', input.permissions.sandbox!, '--approval', input.permissions.approval!,
      '--final-output', input.finalPath, '--', payload], stdin: 'brief-text' as const, envNames: profile.envAllowlist,
  } : { mcp: { serverRef: profile.mcp!.serverRef, tool: profile.mcp!.tool, inputSchemaDigest: profile.mcp!.inputSchemaDigest, outputSchemaDigest: profile.mcp!.outputSchemaDigest, sessionIsolation: profile.mcp!.sessionIsolation, arguments: { invocationId: 'fixture-task', workspace: input.cwd,
    selection: { provider: input.selected.inferenceProvider, model: input.selected.model, effort: input.selected.effort.value },
    brief: input.brief }, timeoutSeconds: input.limits.wallSeconds } });
  const drivers: Record<string, WorkerInvocationDriver> = { [provider]: { qualification: {
    adapter, adapterId: provider, cliVersion: '1.0.0', boundary: binding.boundary,
    ...(transport === 'mcp' ? { mcp: binding.mcp, mcpSchemas: { input: inputSchema, output: outputSchema } } : {}),
  }, buildInvocation, mcpRegistry: { get: async name => ({ name, type: 'stdio', command: 'fixture-only' }) },
    mcpProfile: { servers: ['fixture-server'] } } };
  const request = { role: 'coding' as const, group: 'workers', task: 'implementation', brief, workdir,
    final_output: path.join(root, "final '雪\n.json"), transport };
  const handler = createModelsHandler({ load: async () => ({ snapshot: f.snapshot, drivers }), now: () => f.request.now });
  const call = async (format = 'json', extra: string[] = []) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const args = ['resolve', ...Object.entries(request).map(([k, v]) => `--${k.replace('_', '-')}=${v}`),
      ...(format === 'alias' ? ['--json'] : [`--format=${format}`]), ...extra];
    const result = await handler.execute({ args, rawArgs: ['models', ...args], cwd: root, frameworkRoot: process.cwd() });
    const stdout = String(log.mock.calls.at(-1)?.[0] ?? '');
    const stderr = String(err.mock.calls.at(-1)?.[0] ?? '');
    const output = stdout || stderr; log.mockRestore(); err.mockRestore();
    return { result, output, stdout, stderr, plan: format === 'shell' && result.exitCode === 0 && transport === 'shell' ? null : JSON.parse(output) };
  };
  await writeFile(path.join(root, '.aiwg/aiwg.config'), JSON.stringify(f.snapshot.config));
  return { ...f, now: f.request.now, root, payload, request, drivers, adapter, binding, profile, call, buildInvocation };
}

/** Exercise the real #2885 inspector/recheck with frozen synthetic host evidence. */
export async function installedFixture(transport: 'shell' | 'mcp' = 'shell', provider = 'codex', explicitProfile = false) {
  const f = await fixture('codex', transport, explicitProfile);
  const initial = (await f.call()).plan;
  if (provider !== 'codex') {
    f.adapter.id = provider;
    if (f.snapshot.registry.providers[provider]) f.snapshot.registry.providers[provider].workerAdapter = f.adapter;
    else {
      f.snapshot.registry.workerAdapters = { [provider]: f.adapter };
      f.snapshot.config.parallelism!.clis = { [provider]: { adapter: `workerAdapters:${provider}`, accountScope: 'synthetic', quotaScope: 'fixture' } };
    }
    delete f.snapshot.registry.providers.codex.workerAdapter;
    f.snapshot.config.parallelism!.groups!.workers.members.forEach(member => { member.cli = provider; });
    f.snapshot.installations = { [provider]: f.binding };
    const discovery = f.snapshot.catalog.discovery!.instances!.codex;
    discovery.provider = provider; discovery.models.forEach(row => { row.worker!.cliId = provider; });
    f.snapshot.catalog.discovery!.instances = { [provider]: discovery };
    f.drivers[provider] = f.drivers.codex; delete f.drivers.codex;
    f.drivers[provider].qualification.adapterId = provider;
  }
  vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src');
  const installationRoot = path.join(f.root, 'installed');
  await mkdir(installationRoot, { mode: 0o755 });
  const executable = await copyNode(installationRoot);
  const source = 'export const interfaceVersion = 1; export function register(factory) {}';
  await writeFile(path.join(installationRoot, 'driver.mjs'), source, { mode: 0o644 });
  await writeFile(path.join(installationRoot, 'package.json'), JSON.stringify({ name: 'fixture-driver', version: '1.0.0', type: 'module' }), { mode: 0o644 });
  const cli = path.join(installationRoot, 'ralph-worker-cli.mjs');
  const protocol = path.join(installationRoot, 'ralph-worker-protocol.mjs');
  for (const filename of [cli, protocol]) await writeFile(filename, await readFile(path.resolve('test/fixtures', path.basename(filename))), { mode: 0o644 });
  class InstalledAdapter extends ProviderAdapter {
    getName() { return provider; }
    buildWorkerArgs(input: any, _profile: unknown, permissions: any) { return [cli, '--model', input.selected.model, '--effort', input.selected.effort.value,
      '--sandbox', permissions.sandbox, '--approval', permissions.approval, '--final-output', input.finalPath]; }
  }
  const owner = new InstalledAdapter();
  const permissions = initial.selected.permissions;
  const controls = requiredWorkerControls({ policy: initial.policy, permissions, effort: initial.selected.effort });
  f.binding.boundary!.controls = controls;
  for (const control of Object.values(f.profile.controls)) Object.assign(control, { support: 'external', mapping: 'synthetic host boundary' });
  f.profile.envAllowlist = []; f.adapter.invocation.envAllowlist = [];
  f.adapter.invocation.stdin = 'closed';
  f.adapter.invocation.versionArgv = [cli, '--qualification-version'];
  const registry = new McpServerRegistry(path.join(f.root, 'registry'));
  let serverDigest: string | undefined;
  if (transport === 'mcp') {
    await registry.add({ name: f.profile.mcp!.serverRef, type: 'stdio', command: executable, args: [cli], cwd: f.request.workdir });
    serverDigest = workerServerDigest((await registry.get(f.profile.mcp!.serverRef))!);
    f.drivers[provider].mcpRegistry = registry;
  }
  const installation: any = { adapter: f.adapter, profile: f.binding.profile, cliVersion: '1.0.0',
    policy: initial.policy, permissions, effort: initial.selected.effort, requiredControls: controls,
    executable, cwd: f.request.workdir, workerWritableRoots: [f.request.workdir],
    inputRoots: [f.root], outputRoots: [f.root], boundary: f.binding.boundary,
    effectiveConfigDigest: digest(initial.policy), accountScope: f.binding.accountScope, runtimeFiles: [cli, protocol],
    environment: {}, mcp: f.profile.mcp, mcpServerDigest: serverDigest,
    modules: [{ reference: f.adapter.runtimeDriver, packageRoot: installationRoot, packageName: 'fixture-driver',
      packageVersion: '1.0.0', modulePath: 'driver.mjs', interfaceVersion: 1,
      sha256: `sha256:${createHash('sha256').update(source).digest('hex')}`, adapterIds: [provider], platforms: ['linux'] }] };
  const scope = await owner.inspectWorkerInstallation(installation);
  f.profile.installationQualification = { scopeDigest: scope.scopeDigest, fixtureDigest: await workerNegativeFixtureDigest(),
    verifiedAt: f.now!, evidenceRef: 'fixture:host-negative-evidence' };
  installation.evidence = { ...f.profile.installationQualification,
    cases: Object.fromEntries(Object.keys(workerNegativeFixtureSuite.cases).map(name => [name, 'passed'])) };
  f.drivers[provider].qualification.installation = installation;
  f.drivers[provider].prepareWorkerInvocation = owner.prepareWorkerInvocation.bind(owner);
  if (transport === 'shell') f.drivers[provider].buildInvocation = async input => ({
    argv: [executable, ...owner.buildWorkerArgs(input, f.profile, input.permissions)], stdin: 'closed', envNames: [] });
  if (transport === 'mcp') await registry.recordWorkerQualification(f.profile.mcp!.serverRef, {
    adapter: f.adapter, profile: f.binding.profile, cliVersion: '1.0.0', requiredControls: controls,
    policy: initial.policy, permissions, effort: initial.selected.effort, boundary: f.binding.boundary,
    authorizedServerDigest: serverDigest!, mcp: f.profile.mcp!, installationQualification: {
      ...f.profile.installationQualification, status: 'ENABLED', platform: 'linux', cliVersion: '1.0.0', serverDigest,
    },
  });
  return { ...f, owner, installation, installationRoot, registry };
}

