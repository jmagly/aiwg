// Public offline qualification and refresh exercise only a fake Cursor executable.
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { doctorWorkerCliFixture } from '../../helpers/doctor-worker-cli.js';
import { writeExecutable } from '../../helpers/write-executable.js';

const roots: string[] = [];
beforeEach(() => {
  for (const name of ['CURSOR_API_KEY', 'DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR']) vi.stubEnv(name, undefined);
});
afterEach(async () => { vi.unstubAllEnvs(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

async function fixture(model = 'gpt-5.3-codex-high', failed = false, limits = true, version = '2026.11.13-eacade1') {
  const f = await doctorWorkerCliFixture();
  roots.push(f.root);
  const binary = path.join(f.root, 'fake-bin/cursor-agent');
  const calls = path.join(f.root, 'cursor-calls.jsonl');
  const auth = path.join(f.root, 'cursor-auth.json');
  const environments = path.join(f.root, 'cursor-environments.jsonl');
  await writeFile(auth, JSON.stringify({ mode: 'logged-in' }));
  // The parser suite covers the entire capture; these exact first rows cover dispatch.
  const capture = (await readFile(new URL('../../fixtures/providers/cursor/list-models.txt', import.meta.url), 'utf8'))
    .split('\n').slice(0, 14).join('\n');
  const listing = path.join(f.root, 'cursor-models.txt');
  await writeFile(listing, capture);
  await writeExecutable(binary, `#!${process.execPath}
import { appendFileSync, readFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + '\\n');
if (process.argv.slice(2).join(' ') === '--version') console.log(${JSON.stringify(version)});
else if (process.argv.slice(2).join(' ') === '--list-models') {
  if (${failed}) { console.error('Not logged in; token=synthetic-secret'); process.exit(1); }
  console.log(readFileSync(${JSON.stringify(listing)}, 'utf8'));
} else if (process.argv[2] === 'status' || process.argv[2] === '-p') {
  appendFileSync(${JSON.stringify(environments)}, JSON.stringify({ operation: process.argv[2], env: process.env, cwd: process.cwd() }) + '\\n');
  const { mode } = JSON.parse(readFileSync(${JSON.stringify(auth)}, 'utf8'));
  if (mode === 'failed') { console.error('token=synthetic-private-status'); process.exit(1); }
  if (mode === 'unknown') { console.log('synthetic-private-status'); process.exit(0); }
  const desktop = ['DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR'].every(name => process.env[name]);
  if (mode === 'desktop' && !desktop || mode === 'logged-out') {
    console.log('Not logged in; synthetic-private-status');
    if (process.argv[2] === '-p') process.exit(1);
  }
  else if (process.env.CURSOR_API_KEY) console.log('Authenticated via API key');
  else console.log('✓ Logged in as synthetic-account');
} else process.exit(90);
`);
  await symlink(binary, path.join(f.root, 'fake-bin/cursor'));
  const configFile = path.join(f.project, '.aiwg/aiwg.config');
  const config = JSON.parse(await readFile(configFile, 'utf8'));
  config.providers = ['cursor'];
  config.parallelism.clis = { cursor: { adapter: 'providers:cursor', executable: binary,
    accountScope: 'synthetic-account', quotaScope: 'synthetic-quota',
    ...(limits ? { modelLimits: { [model]: { contextTokens: 200000, maxOutputTokens: 16000 } } } : {}) } };
  config.parallelism.groups.workers.members[0] = { id: 'primary', cli: 'cursor', model, roles: ['coding'] };
  await writeFile(configFile, JSON.stringify(config));
  await writeFile(path.join(f.project, 'models.json'), JSON.stringify({ defaults: { workerSelection: {
    roleGuidance: { coding: { groups: ['workers'], tier: 'standard', initialEffort: 'high', effortLadder: ['high'] } },
    guards: { denySelfDelegation: false }, dataPolicy: { allowUnknown: true },
  } } }));
  return { ...f, calls, listing, auth, environments };
}

it('caches listed Cursor observations, approves the exact configured model, and resolves a launchable route', async () => {
  const f = await fixture();
  const refresh = await f.run(['models', 'refresh', '--provider', 'cursor', '--json']);
  expect(refresh.code, refresh.stdout + refresh.stderr).toBe(0);
  expect(Buffer.byteLength(refresh.stdout)).toBeLessThan(16 * 1024);
  const cacheFile = path.join(f.root, '.cache/aiwg/model-catalog.v1.json');
  expect(JSON.parse(refresh.stdout)).toMatchObject({ cachePath: cacheFile,
    providers: expect.arrayContaining([{ provider: 'cursor', modelCount: 12 }]) });
  const cache = JSON.parse(await readFile(cacheFile, 'utf8'));
  expect(cache.discovery.providers.cursor.models).toContainEqual(expect.objectContaining({
    id: 'gpt-5.3-codex-high', apiModelId: 'gpt-5.3-codex-high', llmProvider: 'cursor',
    worker: expect.objectContaining({ runtimeVersion: '2026.11.13-eacade1', accountScope: 'synthetic-account', contextTokens: 200000, maxOutputTokens: 16000 }),
  }));
  expect(cache.discovery.instances['cursor:synthetic-account']).toBeDefined();
  const result = await f.run(['doctor', '--probe-workers', '--qualify', '--cli', 'cursor', '--yes', '--json']);
  expect(result.code, result.stdout + result.stderr).toBe(0);
  const report = JSON.parse(result.stdout).qualification;
  expect(report).toMatchObject({ status: 'recorded', results: [{ cli: 'cursor', status: 'qualified',
    models: ['gpt-5.3-codex-high'], invocationChecks: [{ effort: 'high', status: 'passed' }] }] });
  expect(report.results[0].warning).toBeUndefined();
  const resolved = await f.resolve();
  expect(resolved.code, resolved.stdout + resolved.stderr).toBe(0);
  const invocation = JSON.parse(resolved.stdout).invocation;
  expect(invocation).toMatchObject({ readiness: 'launchable', selected: { model: 'gpt-5.3-codex-high' } });
  expect(invocation.argv[invocation.argv.indexOf('--model') + 1]).toBe('gpt-5.3-codex-high');
  const calls = (await readFile(f.calls, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  expect(calls.every(args => ['--version', '--list-models', 'status'].includes(args.join(' ')))).toBe(true);
  expect(calls.filter(args => args[0] === '--list-models')).toHaveLength(2);
  const configFile = path.join(f.project, '.aiwg/aiwg.config');
  const config = JSON.parse(await readFile(configFile, 'utf8'));
  config.parallelism.clis.cursor.modelLimits['gpt-5.3-codex-high'].contextTokens = 100000;
  await writeFile(configFile, JSON.stringify(config));
  const changed = await f.resolve();
  expect(changed.code, changed.stdout + changed.stderr).not.toBe(0);
  delete config.parallelism.clis.cursor.modelLimits;
  await writeFile(configFile, JSON.stringify(config));
  const removed = await f.resolve();
  expect(removed.code, removed.stdout + removed.stderr).not.toBe(0);
});

it.each(['2026.11.17-f532c45', '2026.11.19-f005e9d', '2026.11.19-0001234'])(
  '#4306 qualifies and resolves a newer Cursor build: %s', async version => {
    const f = await fixture(undefined, false, true, version);
    const result = await f.run(['doctor', '--probe-workers', '--qualify', '--cli', 'cursor', '--yes', '--json']);
    expect(result.code, result.stdout + result.stderr).toBe(0);
    const payload = JSON.parse(result.stdout);
    expect(payload.workers[0]).toMatchObject({ version, ready: true, inRange: true });
    expect(payload.workers[0].warning).toContain('newer than tested');
    expect(payload.workers[0].warning).toContain('aiwg doctor --probe-workers --qualify --cli cursor --yes');
    expect(payload.qualification).toMatchObject({ status: 'recorded', results: [{ cli: 'cursor', status: 'qualified' }] });
    const resolved = await f.resolve();
    expect(resolved.code, resolved.stdout + resolved.stderr).toBe(0);
    expect(JSON.parse(resolved.stdout).invocation).toMatchObject({ readiness: 'launchable' });
  });

it.each(['absent-model', 'auto', 'failed-list'] as const)('does not approve %s even with a matching older cached row', async state => {
  const model = state === 'failed-list' ? 'gpt-5.3-codex-high' : state;
  const f = await fixture(model, state === 'failed-list');
  await mkdir(path.join(f.root, '.cache/aiwg'), { recursive: true });
  await writeFile(path.join(f.root, '.cache/aiwg/model-catalog.v1.json'), JSON.stringify({ discovery: { providers: {
    cursor: { models: [{ id: model, apiModelId: model, llmProvider: 'cursor',
      worker: { availability: 'accessible', runtimeVersion: '2026.11.13-eacade1', accountScope: 'synthetic-account' } }] },
  } } }));
  const result = await f.run(['doctor', '--probe-workers', '--qualify', '--cli', 'cursor', '--yes', '--json']);
  const report = JSON.parse(result.stdout).qualification;
  expect(report).toMatchObject({ status: 'partial', results: [{ cli: 'cursor', status: 'partial', models: [], invocationChecks: [],
    warning: expect.stringContaining(`No exact current model observations for ${model}`) }] });
  expect(report.results[0].warning).toContain('aiwg doctor --probe-workers --qualify --cli cursor --yes');
  expect(report.results[0].warning).toContain('--list-models');
  expect(report.results[0].warning).not.toContain('Refresh model discovery before qualifying again');
  if (state === 'failed-list') {
    expect(report.results[0].warning).toContain('Cursor model discovery failed: Not logged in');
    expect(report.results[0].warning).toContain('[REDACTED]');
  }
  const receipts = await readFile(path.join(f.config, 'worker-installations.json'), 'utf8');
  expect(receipts).not.toContain('synthetic-secret');
  expect(JSON.stringify(report)).not.toContain('synthetic-secret');
  const store = JSON.parse(receipts);
  expect(store.registrations.find(record => record.cli === 'cursor').modelObservations.models).toEqual([]);
});

it.each(['missing', 'stale'] as const)('#4374 recovers changed Cursor selectors with %s cached observations', async state => {
  const model = 'grok-4.7-high';
  const f = await fixture(model, false, true, '2026.11.19-f005e9d');
  if (state === 'stale') {
    const observedAt = new Date(Date.now() - 169 * 3600_000).toISOString();
    await mkdir(path.join(f.root, '.cache/aiwg'), { recursive: true });
    await writeFile(path.join(f.root, '.cache/aiwg/model-catalog.v1.json'), JSON.stringify({ discovery: { providers: {
      cursor: { observedAt, runtimeVersion: '2026.11.13-eacade1', models: [{ id: model, apiModelId: model,
        llmProvider: 'cursor', worker: { observedAt, runtimeVersion: '2026.11.13-eacade1',
          accountScope: 'synthetic-account', availability: 'accessible' } }] },
    } } }));
  }
  const unavailable = await f.run(['doctor', '--probe-workers', '--qualify', '--cli', 'cursor', '--yes', '--json']);
  expect(unavailable.code).toBe(1);
  expect(JSON.parse(unavailable.stdout).qualification.results[0]).toMatchObject({ status: 'partial', models: [], invocationChecks: [] });

  // The account's list changes from older selectors to Grok 4.7. Do not reuse
  // a stale catalog. The exact doctor command must refresh observations itself;
  // the refresh-and-qualify sequence is exercised separately above.
  await writeFile(f.listing, 'Available models\ngrok-4.7-high - Grok 4.7 High\ngrok-4.7-low - Grok 4.7 Low\n');
  const qualified = await f.run(['doctor', '--probe-workers', '--qualify', '--cli', 'cursor', '--yes', '--json']);
  expect(qualified.code, qualified.stdout + qualified.stderr).toBe(0);
  expect(JSON.parse(qualified.stdout).qualification.results[0]).toMatchObject({ status: 'qualified', models: [model],
    invocationChecks: [{ model, status: 'passed' }] });
  const resolved = await f.resolve();
  expect(resolved.code, resolved.stdout + resolved.stderr).toBe(0);
  expect(JSON.parse(resolved.stdout).invocation).toMatchObject({ readiness: 'launchable', selected: { model } });
  const store = JSON.parse(await readFile(path.join(f.config, 'worker-installations.json'), 'utf8'));
  expect(store.registrations.find(record => record.cli === 'cursor').modelObservations.models[0].worker)
    .toMatchObject({ runtimeVersion: '2026.11.19-f005e9d', accountScope: 'synthetic-account' });
});

it('#4374 does not qualify a CLI with no enabled model/role invocation checks', async () => {
  const f = await fixture();
  const file = path.join(f.project, '.aiwg/aiwg.config');
  const config = JSON.parse(await readFile(file, 'utf8'));
  config.parallelism.groups.workers.members[0].enabled = false;
  await writeFile(file, JSON.stringify(config));
  const result = await f.run(['doctor', '--probe-workers', '--qualify', '--cli', 'cursor', '--yes', '--json']);
  expect(result.code, result.stdout + result.stderr).toBe(1);
  expect(JSON.parse(result.stdout).qualification).toMatchObject({ status: 'partial', results: [{ status: 'partial',
    models: [], invocationChecks: [], warning: expect.stringContaining('parallelism.groups') }] });
});

it('refuses resolution when a listed and approved selector lacks context limits and names the operator key', async () => {
  const f = await fixture('gpt-5.3-codex-high', false, false);
  const qualified = await f.run(['doctor', '--probe-workers', '--qualify', '--cli', 'cursor', '--yes', '--json']);
  expect(qualified.code, qualified.stdout + qualified.stderr).toBe(0);
  expect(JSON.parse(qualified.stdout).qualification.results[0].models).toEqual(['gpt-5.3-codex-high']);
  const resolved = await f.resolve();
  expect(resolved.code).not.toBe(0);
  expect(resolved.stdout + resolved.stderr).toContain('parallelism.clis.cursor.modelLimits');
  expect(resolved.stdout + resolved.stderr).toContain('gpt-5.3-codex-high');
  expect(resolved.stdout + resolved.stderr).toContain('contextTokens');
});


it.each(['desktop', 'headless'] as const)('#4416 probes and launches with only the allowed %s environment', async mode => {
  const desktop = { DISPLAY: ':4416', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/synthetic/bus,guid=abc123', XDG_RUNTIME_DIR: '/synthetic/runtime' };
  for (const [name, value] of Object.entries(desktop)) vi.stubEnv(name, mode === 'desktop' ? value : undefined);
  vi.stubEnv('CURSOR_API_KEY', mode === 'headless' ? 'synthetic-headless-key' : undefined);
  vi.stubEnv('CONDUCTOR_PRIVATE', 'synthetic-private-status');
  vi.stubEnv('USER', 'synthetic-user');
  vi.stubEnv('LANG', 'synthetic-lang');
  const f = await fixture();
  await writeFile(f.auth, JSON.stringify({ mode: mode === 'desktop' ? 'desktop' : 'logged-in' }));
  const result = await f.run(['doctor', '--probe-workers', '--qualify', '--cli', 'cursor', '--yes', '--json']);
  expect(result.code, result.stdout + result.stderr).toBe(0);
  const resolved = await f.resolve();
  expect(resolved.code, resolved.stdout + resolved.stderr).toBe(0);
  const invocation = JSON.parse(resolved.stdout).invocation;
  const expected = ['HOME', 'PATH', ...(mode === 'desktop' ? Object.keys(desktop) : ['CURSOR_API_KEY'])].sort();
  expect([...invocation.envNames].sort()).toEqual(expected);
  for (const value of [...Object.values(desktop), 'synthetic-headless-key', 'synthetic-private-status']) {
    expect(resolved.stdout).not.toContain(value);
    expect(result.stdout).not.toContain(value);
  }
  await symlink('/usr/bin/env', path.join(f.root, 'fake-bin/env'));
  await symlink('/usr/bin/timeout', path.join(f.root, 'fake-bin/timeout'));
  await promisify(execFile)('/bin/sh', ['-c', invocation.shellCommand], { cwd: f.project,
    env: { ...process.env, HOME: f.root, PATH: path.join(f.root, 'fake-bin') } });
  expect(await readFile(invocation.stdoutPath, 'utf8')).toContain(mode === 'desktop' ? 'Logged in as' : 'Authenticated via API key');
  const records = (await readFile(f.environments, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const probe = records.find(record => record.operation === 'status');
  const worker = records.find(record => record.operation === '-p');
  expect(Object.keys(probe.env).sort()).toEqual(expected);
  expect(probe.cwd).toBe(f.project);
  expect(worker.cwd).toBe(probe.cwd);
  // Direct workers also receive AIWG-owned tracking markers, never ambient conductor values.
  for (const name of expected) expect(worker.env[name]).toBe(probe.env[name]);
  expect(Object.keys(worker.env).filter(name => !name.startsWith('AIWG_')).sort()).toEqual(expected);
  for (const name of ['CONDUCTOR_PRIVATE', 'USER', 'LANG', 'XDG_CONFIG_HOME', 'AIWG_CONFIG']) {
    expect(probe.env).not.toHaveProperty(name);
    expect(worker.env).not.toHaveProperty(name);
  }
  if (mode === 'desktop') {
    // #4447: systemd's bus address omits the shell's volatile GUID hint.
    (f.env as NodeJS.ProcessEnv).DBUS_SESSION_BUS_ADDRESS = 'unix:path=/synthetic/bus';
    const unit = await f.resolve();
    expect(unit.code, unit.stdout + unit.stderr).toBe(0);
    expect(JSON.parse(unit.stdout).invocation.readiness).toBe('launchable');
    Object.assign(f.env, desktop);
    const receipts = await readFile(path.join(f.config, 'worker-installations.json'), 'utf8');
    const binding = JSON.parse(receipts).registrations.find(record => record.cli === 'cursor').installation.environmentBindings;
    expect(Object.keys(binding).sort()).toEqual(Object.keys(desktop).sort());
    for (const value of Object.values(desktop)) expect(receipts).not.toContain(value);
    // A changed endpoint wins over generic scope revalidation, without values.
    for (const names of [...Object.keys(desktop).map(name => [name]), Object.keys(desktop)]) {
      for (const name of names) (f.env as NodeJS.ProcessEnv)[name] = name === 'DBUS_SESSION_BUS_ADDRESS'
        ? 'unix:path=/synthetic/changed-bus,guid=abc123' : `${desktop[name as keyof typeof desktop]}-changed`;
      const changed = await f.resolve();
      expect(changed.code).toBe(2);
      const plan = JSON.parse(changed.stdout);
      expect(plan.status).toBe('blocked');
      expect(plan.invocation).toBeUndefined();
      expect(plan.diagnostics).toEqual([{ code: 'OG_ENVIRONMENT_MISMATCH', pointer: '/parallelism/clis',
        message: `Launch environment variables changed since qualification: ${[...names].sort().join(', ')}. `
          + 'Launch with the same environment, or re-qualify from the launch environment '
          + 'with aiwg doctor --probe-workers --qualify.' }]);
      for (const value of [...Object.values(desktop), ...names.map(name => (f.env as NodeJS.ProcessEnv)[name]!)]) {
        expect(changed.stdout + changed.stderr).not.toContain(value);
      }
      Object.assign(f.env, desktop);
    }
    // #4447: qualify in a desktop shell, then resolve from a session-less unit.
    for (const absent of [...Object.keys(desktop).map(name => [name]), Object.keys(desktop)]) {
      for (const name of absent) delete (f.env as NodeJS.ProcessEnv)[name];
      const changed = await f.resolve();
      expect(changed.code).toBe(2);
      const plan = JSON.parse(changed.stdout);
      expect(plan.status).toBe('blocked');
      expect(plan.invocation).toBeUndefined();
      expect(plan.diagnostics).toEqual([{ code: 'OG_ENVIRONMENT_MISMATCH', pointer: '/parallelism/clis',
        message: `Launch environment lacks variables present at worker qualification: ${[...absent].sort().join(', ')}. `
          + 'Launch with the same environment, or re-qualify from the launch environment '
          + 'with aiwg doctor --probe-workers --qualify.' }]);
      for (const value of Object.values(desktop)) expect(changed.stdout + changed.stderr).not.toContain(value);
      Object.assign(f.env, desktop);
    }
    // Restoring the qualified environment retains the original approval.
    expect((await f.resolve()).code).toBe(0);
  }
}, 120_000);

it.each(['desktop', 'logged-out', 'unknown', 'failed'])(
  '#4416 fails qualification when status cannot confirm worker login: %s', async mode => {
    for (const name of ['DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR', 'CURSOR_API_KEY']) vi.stubEnv(name, undefined);
    const f = await fixture();
    await writeFile(f.auth, JSON.stringify({ mode }));
    const result = await f.run(['doctor', '--probe-workers', '--qualify', '--cli', 'cursor', '--yes', '--json']);
    expect(result.code).toBe(1);
    const report = JSON.parse(result.stdout).qualification;
    expect(report).toMatchObject({ status: 'failed', results: [{ cli: 'cursor', status: 'failed',
      message: expect.stringContaining('rendered worker environment') }] });
    expect(report.results[0].message).toContain('cursor-agent status');
    expect(report.results[0].message).toContain('CURSOR_API_KEY');
    expect(report.results[0].message).toContain('DISPLAY, DBUS_SESSION_BUS_ADDRESS and XDG_RUNTIME_DIR');
    expect(result.stdout + result.stderr).not.toContain('synthetic-private-status');
    await expect(readFile(path.join(f.config, 'worker-installations.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await f.resolve()).code).not.toBe(0);
  });
