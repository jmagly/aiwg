import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { deployClaudeDesktop } from '../../../src/providers/claude-desktop-deploy.js';
import { desktopTasks, LAUNCH_ID } from '../../../src/providers/claude-desktop.js';
import { inspectClaudeDesktopSettings } from '../../../src/providers/claude-desktop-settings.js';
import { captureDeploymentOutputs, recordDeploymentOutputs } from '../../../src/providers/deployment-ownership.mjs';
import { verifyClaudeDesktop } from '../../../src/cli/services/claude-desktop-verification.js';
import { deployDesktopSurfaces } from '../../../tools/agents/providers/claude-desktop-deploy.mjs';
import { cleanProviders } from '../../../tools/cli/clean-providers.mjs';

let root: string, home: string, launch: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'aiwg-desktop-'));
  home = path.join(root, 'home');
  launch = path.join(root, '.claude/launch.json');
  await mkdir(path.dirname(launch), { recursive: true });
  await mkdir(home);
  for (const key of ['CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_DESKTOP_APP_VERSION', 'AIWG_CLAUDE_SURFACE', 'CLAUDE_CONFIG_DIR']) vi.stubEnv(key, '');
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  await writeFile(path.join(root, 'package.json'), '{"scripts":{"dev":"vite --port 4321"}}');
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });
const desktop = () => vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', 'claude-desktop');
const json = async () => JSON.parse(await readFile(launch, 'utf8'));

it.each(['', 'cli', 'ssh', 'unknown'])('leaves non-Desktop surface %s byte-identical', async entrypoint => {
  vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', entrypoint);
  const bytes = '{"operator":"unchanged"}\n';
  await writeFile(launch, bytes);
  expect(await deployClaudeDesktop(root)).toBeNull();
  expect(await readFile(launch, 'utf8')).toBe(bytes);
  expect(existsSync(path.join(home, '.claude'))).toBe(false);
});

it('does not write for contradictory signals, dry run or user scope', async () => {
  vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', 'cli');
  vi.stubEnv('CLAUDE_CODE_DESKTOP_APP_VERSION', 'fixture');
  expect(await deployClaudeDesktop(root)).toBeNull();
  desktop();
  expect((await deployClaudeDesktop(root, { dryRun: true }))?.writtenFiles).toEqual([]);
  expect(await deployClaudeDesktop(root, { scope: 'user' })).toBeNull();
  expect(await deployClaudeDesktop(root, { userScope: true })).toBeNull();
  expect(existsSync(launch)).toBe(false);
  expect(existsSync(path.join(home, '.claude'))).toBe(false);
});

it('never publishes Desktop state during provider preparation', async () => {
  desktop();
  await deployDesktopSurfaces(root, { staging: true });
  expect(existsSync(launch)).toBe(false);
  expect(existsSync(path.join(home, '.claude'))).toBe(false);
});

it('generates idempotent preview and four isolated tasks with explicit opt-in and config override', async () => {
  vi.stubEnv('AIWG_CLAUDE_SURFACE', 'desktop');
  const override = path.join(home, 'custom-claude');
  vi.stubEnv('CLAUDE_CONFIG_DIR', override);
  const result = await deployClaudeDesktop(root);
  expect(result?.writtenFiles).toHaveLength(5);
  expect(result?.support).toBe('degraded');
  for (const setting of ['schedule', 'folder', 'model', 'enabled state']) expect(result?.manualStep).toContain(setting);
  expect(await json()).toMatchObject({ autoVerify: false, configurations: [{ runtimeExecutable: 'npm',
    runtimeArgs: ['run', 'dev'], port: 4321, cwd: root, autoPort: true, _aiwg_managed: true, _aiwg_id: LAUNCH_ID }] });
  for (const task of desktopTasks(root)) {
    expect(task.file.startsWith(override)).toBe(true);
    const content = await readFile(task.file, 'utf8');
    expect(content).toBe(task.content);
    expect(content).toContain(`Project folder: ${JSON.stringify(root)}\n`);
  }
  expect(existsSync(path.join(home, '.claude'))).toBe(false);
  expect((await deployClaudeDesktop(root))?.writtenFiles).toEqual([]);
  expect(desktopTasks(path.join(root, 'other'))[0].name).not.toBe(desktopTasks(root)[0].name);
});

it('refreshes only marked preview entries, preserves operator fields and autoVerify', async () => {
  desktop();
  await deployClaudeDesktop(root);
  const doc = await json();
  const operator = { name: 'operator', runtimeExecutable: 'custom', runtimeArgs: ['--mine'], env: { KEEP: 'value' } };
  doc.configurations.unshift(operator);
  doc.configurations[1].runtimeExecutable = 'stale';
  doc.autoVerify = true;
  doc.custom = { keep: 1 };
  await writeFile(launch, JSON.stringify(doc));
  await deployClaudeDesktop(root);
  expect((await json()).configurations).toEqual([operator, expect.objectContaining({ runtimeExecutable: 'npm' })]);
  expect(await json()).toMatchObject({ autoVerify: true, custom: { keep: 1 } });
});

it.each(['{broken', 'null', '[]', '{"configurations":{}}', '{"configurations":[{"name":"operator"}]}'])('preserves invalid/unmanaged launch bytes: %s', async bytes => {
  desktop();
  await writeFile(launch, bytes);
  const result = await deployClaudeDesktop(root);
  expect(await readFile(launch, 'utf8')).toBe(bytes);
  expect(result?.diagnostics.join(' ')).toMatch(/left untouched/);
});

it('preserves an unmarked entry colliding with the managed name/id', async () => {
  desktop();
  const operator = { name: 'AIWG project preview', _aiwg_id: LAUNCH_ID, runtimeExecutable: 'mine' };
  await writeFile(launch, JSON.stringify({ _aiwg_managed: true, _aiwg_id: LAUNCH_ID, configurations: [operator] }));
  expect((await deployClaudeDesktop(root))?.diagnostics.join(' ')).toContain('conflicting');
  expect((await json()).configurations).toEqual([operator]);
});

it.each(['operator prompt', '---\nname: mine\n_aiwg_managed: true\n---\nprompt', '---\ninvalid: [\n---\nprompt'])('does not clobber a task: %s', async bytes => {
  desktop();
  const task = desktopTasks(root)[0];
  await mkdir(path.dirname(task.file), { recursive: true });
  await writeFile(task.file, bytes);
  expect((await deployClaudeDesktop(root))?.diagnostics.join(' ')).toContain('unmanaged scheduled task');
  expect(await readFile(task.file, 'utf8')).toBe(bytes);
});

it('keeps worktree include policy operator-owned and handles projects without preview scripts', async () => {
  desktop();
  await rm(path.join(root, 'package.json'));
  await writeFile(path.join(root, '.worktreeinclude'), 'my-private-pattern\n');
  const result = await deployClaudeDesktop(root);
  expect((await json()).configurations).toEqual([]);
  expect(result?.diagnostics.join(' ')).toContain('no package.json');
  expect(await readFile(path.join(root, '.worktreeinclude'), 'utf8')).toBe('my-private-pattern\n');
});

it('refuses symlink destinations without changing targets', async () => {
  desktop();
  const outside = path.join(home, 'operator');
  await writeFile(outside, 'private-value');
  await symlink(outside, launch);
  await symlink(home, path.join(home, '.claude'));
  const result = await deployClaudeDesktop(root);
  expect(result?.writtenFiles).toEqual([]);
  expect(await readFile(outside, 'utf8')).toBe('private-value');
});

it('never claims launch files, task files or nested worktrees in whole-file deployment receipts', async () => {
  desktop();
  const trees = path.join(root, '.claude/worktrees/session');
  await mkdir(trees, { recursive: true });
  await writeFile(path.join(trees, 'operator.md'), 'keep');
  const before = captureDeploymentOutputs([path.join(root, '.claude')]);
  await deployClaudeDesktop(root);
  const after = captureDeploymentOutputs([path.join(root, '.claude')]);
  expect([...after.keys()].some(file => file.includes('worktrees') || file === launch)).toBe(false);
  recordDeploymentOutputs(before, [path.join(root, '.claude')], { target: root, provider: 'claude', mode: 'all' });
  expect(existsSync(path.join(root, '.claude/.aiwg-manifest.json'))).toBe(false);
});

it('preserves deployed Desktop prompts, preview entries and session state through provider cleanup', async () => {
  desktop();
  await deployClaudeDesktop(root);
  const before = await readFile(launch, 'utf8');
  const worktree = path.join(root, '.claude/worktrees/session');
  await mkdir(worktree, { recursive: true });
  await writeFile(path.join(worktree, 'state'), 'session state');
  await writeFile(path.join(root, '.worktreeinclude'), 'operator include');
  await cleanProviders(root);
  expect(await readFile(launch, 'utf8')).toBe(before);
  for (const task of desktopTasks(root)) expect(await readFile(task.file, 'utf8')).toBe(task.content);
  expect(await readFile(path.join(worktree, 'state'), 'utf8')).toBe('session state');
  expect(await readFile(path.join(root, '.worktreeinclude'), 'utf8')).toBe('operator include');
});

it('verifies tasks as degraded, including a missing/unmanaged task and all UI settings', async () => {
  desktop();
  await deployClaudeDesktop(root);
  await writeFile(desktopTasks(root)[0].file, 'operator');
  const finding = (await verifyClaudeDesktop(root)).find(item => item.id === 'desktop-scheduled-tasks');
  expect(finding?.evidence).toMatchObject({ support: 'degraded', deployed: 3, expected: 4 });
  for (const setting of ['schedule', 'folder', 'model', 'enabled state']) expect(finding?.remediation).toContain(setting);
});

it('reads effective policy without disclosing values or changing any settings', async () => {
  const managedFile = path.join(home, 'managed-settings.json');
  const settings = { disableDesktopLocalSessions: true, browserExternalPageTools: 'secret-browser-policy',
    disableBrowserExternalNavigation: true, managedMcpServers: { secret: { env: { TOKEN: 'secret-token-value' } } } };
  const bytes = JSON.stringify(settings);
  await writeFile(managedFile, bytes);
  const report = await inspectClaudeDesktopSettings(root, process.env, managedFile);
  expect(report.controls.map(control => control.key).sort()).toEqual(Object.keys(settings).sort());
  expect(JSON.stringify(report)).not.toContain('secret');
  expect(await readFile(managedFile, 'utf8')).toBe(bytes);
  await writeFile(managedFile, '{"secret-token-value": invalid');
  expect(JSON.stringify(await inspectClaudeDesktopSettings(root, process.env, managedFile))).not.toContain('secret');
});

it('applies managed overrides and honours CLAUDE_CONFIG_DIR for user policy', async () => {
  const config = path.join(home, 'override');
  vi.stubEnv('CLAUDE_CONFIG_DIR', config);
  await mkdir(config);
  await writeFile(path.join(config, 'settings.json'), '{"disableDesktopLocalSessions":true}');
  const managedFile = path.join(home, 'managed-settings.json');
  await writeFile(managedFile, '{"disableDesktopLocalSessions":false}');
  expect((await inspectClaudeDesktopSettings(root, process.env, managedFile)).controls).toEqual([]);
  await rm(managedFile);
  expect((await inspectClaudeDesktopSettings(root, process.env, managedFile)).controls[0]).toMatchObject({ key: 'disableDesktopLocalSessions', source: 'user' });
});
