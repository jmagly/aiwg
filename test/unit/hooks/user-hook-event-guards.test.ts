// Per-event user loaders defer only to a managed project copy, in either install order.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { installAiwgHooks, managedClaudeHooks } from '../../../src/extensions/claude-hooks-installer.js';
import { diagnoseWorkspaceContext } from '../../../src/smiths/context-pipeline/workspace-doctor.js';
import { managedMuseHooks } from '../../../src/extensions/muse-managed-hooks.js';
import { userHookDeferral } from '../../../src/extensions/verified-hook-command.js';

const events = [
  ['PermissionRequest', 'aiwg-permissions', ''], ['SessionStart', 'aiwg-session', ''],
  ['UserPromptSubmit', 'aiwg-prompt-discovery', ''], ['SubagentStart', 'aiwg-trace', 'start'],
  ['SubagentStop', 'aiwg-trace', 'stop'],
];
let root: string, home: string, project: string, source: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'aiwg-hook-events-'));
  home = path.join(root, 'home'); project = path.join(root, 'project');
  source = path.join(root, 'agentic/code/addons/aiwg-hooks/hooks');
  await fs.mkdir(source, { recursive: true });
  await fs.mkdir(project);
  for (const id of new Set(events.map(([, id]) => id))) {
    await fs.writeFile(path.join(source, `${id}.cjs`), `process.stdout.write('${id}:'+process.argv.slice(2).join(','));`);
  }
  vi.stubEnv('HOME', home); vi.stubEnv('USERPROFILE', home);
  vi.spyOn(os, 'homedir').mockReturnValue(home);
});
afterEach(async () => { vi.unstubAllEnvs(); vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true }); });

async function settings(target: string) {
  return JSON.parse(await fs.readFile(path.join(target, '.claude/settings.json'), 'utf8'));
}
async function writeSettings(target: string, doc: any) {
  await fs.mkdir(path.join(target, '.claude'), { recursive: true });
  await fs.writeFile(path.join(target, '.claude/settings.json'), JSON.stringify(doc));
}
function run(command: string, cwd = project, projectEnv = project, provider = 'CLAUDE') {
  const result = spawnSync(command, { shell: true, cwd, input: '{}', encoding: 'utf8', timeout: 10_000,
    env: { ...process.env, [`${provider}_PROJECT_DIR`]: projectEnv } });
  expect(result.error).toBeUndefined(); expect(result.status).toBe(0); expect(result.stderr).toBe('');
  return result.stdout;
}
async function install(scope: 'user' | 'project') {
  await installAiwgHooks({ frameworkRoot: root, projectPath: scope === 'user' ? home : project, scope });
}

it.each(events.flatMap(([event, id, arg]) => [false, true].map(projectFirst => ({ event, id, arg, projectFirst }))))(
  '$event defers per event (project first: $projectFirst)', async ({ event, id, arg, projectFirst }) => {
    for (const scope of projectFirst ? ['project', 'user'] as const : ['user', 'project'] as const) await install(scope);
    const userCommand = (await settings(home)).hooks[event][0].hooks[0].command;
    const doc = await settings(project);
    expect(run(userCommand)).toBe('');
    expect(run(userCommand, project, '')).toBe(''); // cwd fallback
    expect(run(userCommand, root)).toBe(''); // explicit project takes precedence
    expect(run(doc.hooks[event][0].hooks[0].command)).toBe(`${id}:${arg}`);
    // Leave every other event registered, including the other aiwg-trace action.
    delete doc.hooks[event];
    await writeSettings(project, doc);
    expect(run(userCommand)).toBe(`${id}:${arg}`);
    expect(run(userCommand, home, home)).toBe(`${id}:${arg}`); // home isn't a separate project
    doc.hooks[event] = (await settings(home)).hooks[event];
    await writeSettings(project, doc);
    await fs.rm(path.join(home, `.claude/hooks/${id}.cjs`));
    expect(run(userCommand)).toBe(''); // defer before touching even a missing user script
  });

it.each(events)('%s keeps the fallback for absent, malformed and operator-only project hooks', async (event, id, arg) => {
  await install('user');
  const command = (await settings(home)).hooks[event][0].hooks[0].command;
  expect(run(command)).toBe(`${id}:${arg}`);
  await fs.mkdir(path.join(project, '.claude'));
  await fs.writeFile(path.join(project, '.claude/settings.json'), '{');
  expect(run(command)).toBe(`${id}:${arg}`);
  for (const entry of [
    { type: 'command', command: 'echo operator' },
    { type: 'command', command: 'echo operator', _aiwg_id: id },
    { type: 'command', command: 'echo other', _aiwg_managed: true, _aiwg_id: 'other' },
    { type: 'prompt', command: 'echo operator', _aiwg_managed: true, _aiwg_id: id },
    { type: 'command', command: '', _aiwg_managed: true, _aiwg_id: id },
  ]) {
    await writeSettings(project, { hooks: { [event]: [null, {}, { hooks: [null, entry] }] } });
    expect(run(command)).toBe(`${id}:${arg}`);
    expect((await diagnoseWorkspaceContext(project)).filter(d => d.code === 'duplicate-aiwg-hook')).toEqual([]);
  }
});

it('doctor reports every non-deferring Claude event, once per event, and clears on redeploy', async () => {
  await install('project'); await install('user');
  const user = await settings(home);
  for (const hook of managedClaudeHooks(await fs.readdir(source))) {
    const old = { ...user.hooks[hook.event][0].hooks[0] };
    old.command = old.command.replace(/try\{const project=.+?catch\{\}/, '');
    user.hooks[hook.event].push({ hooks: [old] });
  }
  await writeSettings(home, user);
  const warnings = (await diagnoseWorkspaceContext(project)).filter(d => d.code === 'duplicate-aiwg-hook');
  expect(warnings).toHaveLength(events.length);
  for (const [event, id] of events) expect(warnings).toContainEqual(expect.objectContaining({
    severity: 'warning', message: expect.stringContaining(`${event} (${id})`),
  }));
  expect((await diagnoseWorkspaceContext(home)).filter(d => d.code === 'duplicate-aiwg-hook')).toEqual([]);
  await install('user');
  expect((await diagnoseWorkspaceContext(project)).filter(d => d.code === 'duplicate-aiwg-hook')).toEqual([]);
});

async function installMuse(target: string, scope: 'user' | 'project') {
  const bytes = await fs.readFile(path.join(source, 'aiwg-prompt-discovery.cjs'));
  const hooks = managedMuseHooks(target, bytes, scope).filter(hook => hook.event === 'UserPromptSubmit');
  await fs.mkdir(path.join(target, '.muse/hooks'), { recursive: true });
  await fs.writeFile(path.join(target, '.muse/hooks/aiwg-prompt-discovery.cjs'), bytes);
  await fs.writeFile(path.join(target, '.muse/hooks.json'), JSON.stringify({ hooks: { UserPromptSubmit: [hooks[0].group] } }));
  await fs.writeFile(path.join(target, '.muse/.aiwg-hooks.json'), JSON.stringify({ version: 1, hooks }));
  return hooks[0].group.hooks[0].command;
}

it.each([false, true])('Muse shared prompt loader defers to recorded project hooks (project first: %s)', async projectFirst => {
  let command = '';
  for (const scope of projectFirst ? ['project', 'user'] as const : ['user', 'project'] as const) {
    const installed = await installMuse(scope === 'user' ? home : project, scope);
    if (scope === 'user') command = installed;
  }
  expect(run(command, project, project, 'MUSE')).toBe('');
  expect(run(command, project, '', 'MUSE')).toBe('');
  // The exact previous user loader is still diagnosable through Muse's ownership sidecar.
  const old = command.replace(userHookDeferral('.muse/hooks/aiwg-prompt-discovery.cjs'), '');
  const oldHooks = { event: 'UserPromptSubmit', id: 'aiwg-prompt-discovery', group: { hooks: [{ type: 'command', command: old }] } };
  await fs.writeFile(path.join(home, '.muse/hooks.json'), JSON.stringify({ hooks: { UserPromptSubmit: [oldHooks.group] } }));
  await fs.writeFile(path.join(home, '.muse/.aiwg-hooks.json'), JSON.stringify({ version: 1, hooks: [oldHooks] }));
  expect((await diagnoseWorkspaceContext(project)).filter(d => d.code === 'duplicate-aiwg-hook')).toHaveLength(1);
  await fs.rm(path.join(project, '.muse/.aiwg-hooks.json'));
  expect(run(command, project, project, 'MUSE')).toBe('aiwg-prompt-discovery:');
  expect((await diagnoseWorkspaceContext(project)).filter(d => d.code === 'duplicate-aiwg-hook')).toEqual([]);
});
