// Retire only AIWG's unchanged permissions hook, in both deployment scopes and user refresh.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { installAiwgHooks, managedClaudeHooks } from '../../../src/extensions/claude-hooks-installer.js';
import * as ui from '../../../src/cli/ui.js';
import { refreshUserHooks } from '../../../src/cli/handlers/refresh-user-hooks.js';

const frameworkRoot = path.resolve(import.meta.dirname, '../../..');
const original = '#!/usr/bin/env node\n// former AIWG copy\n';
const hash = (bytes: string) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const operator = { type: 'command', command: 'node ./operator.cjs', timeout: 7 };
const entry = { type: 'command', command: 'node .claude/hooks/aiwg-permissions.cjs',
  _aiwg_managed: true, _aiwg_id: 'aiwg-permissions' };
let root: string, target: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'aiwg-hook-retirement-'));
  target = path.join(root, 'target');
  await fs.mkdir(target);
  vi.stubEnv('HOME', target); vi.stubEnv('USERPROFILE', target);
  vi.spyOn(os, 'homedir').mockReturnValue(target);
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await fs.rm(root, { recursive: true, force: true }); });
const script = (extension = 'cjs') => path.join(target, `.claude/hooks/aiwg-permissions.${extension}`);
const settingsFile = () => path.join(target, '.claude/settings.json');
async function readSettings() { return JSON.parse(await fs.readFile(settingsFile(), 'utf8')); }
async function seed(mode: 'unchanged' | 'edited' | 'missing' | 'unowned' = 'unchanged', extension = 'cjs', receipt = 'provider') {
  await fs.mkdir(path.join(target, '.claude/hooks'), { recursive: true });
  if (mode !== 'missing') await fs.writeFile(script(extension), mode === 'edited' ? original + '// operator edit\n' : original);
  const registration = { ...entry, command: `node .claude/hooks/aiwg-permissions.${extension}` };
  await fs.writeFile(settingsFile(), JSON.stringify({ permissions: { allow: ['Read(README.md)'] }, custom: true,
    hooks: { PermissionRequest: [{ matcher: 'Bash', hooks: [registration, operator] }],
      OtherEvent: [{ hooks: [operator] }], EmptyEvent: [{ hooks: [] }] } }));
  if (mode !== 'unowned') {
    const file = receipt === 'project' ? path.join(target, '.aiwg/.aiwg-manifest.json')
      : path.join(target, receipt === 'hook' ? '.claude/hooks' : '.claude', '.aiwg-manifest.json');
    await fs.mkdir(path.dirname(file), { recursive: true });
    const relative = receipt === 'project' ? `.claude/hooks/aiwg-permissions.${extension}`
      : receipt === 'hook' ? `aiwg-permissions.${extension}` : `hooks/aiwg-permissions.${extension}`;
    await fs.writeFile(file, JSON.stringify({ ...(receipt === 'project' ? { scope: 'project' } : {}),
      managed: { [relative]: { hash: hash(original), owners: ['aiwg-hooks'] } } }));
  }
}
async function snapshot(dir = target): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const item of await fs.readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, item.name);
    if (item.isDirectory()) Object.assign(files, await snapshot(file));
    else files[path.relative(target, file)] = await fs.readFile(file, 'utf8');
  }
  return files;
}
async function run(scope: 'project' | 'user' | 'refresh', dryRun = false) {
  if (scope === 'refresh') return refreshUserHooks({ frameworkRoot, provider: 'claude', dryRun, quiet: true });
  return installAiwgHooks({ frameworkRoot, projectPath: target, scope, attribution: false, dryRun });
}

describe.each(['project', 'user', 'refresh'] as const)('%s retirement', scope => {
  it.each(['cjs', 'js'])('removes an unchanged .%s copy and only its AIWG entry, repeatedly', async extension => {
    await seed('unchanged', extension);
    await run(scope);
    await expect(fs.access(script(extension))).rejects.toThrow();
    const doc = await readSettings();
    expect(doc.permissions).toEqual({ allow: ['Read(README.md)'] });
    expect(doc.custom).toBe(true);
    expect(doc.hooks.PermissionRequest).toEqual([{ matcher: 'Bash', hooks: [operator] }]);
    expect(doc.hooks.OtherEvent).toEqual([{ hooks: [operator] }]);
    expect(doc.hooks.EmptyEvent).toEqual([{ hooks: [] }]);
    const once = await fs.readFile(settingsFile(), 'utf8');
    await run(scope);
    expect(await fs.readFile(settingsFile(), 'utf8')).toBe(once);
  });
  it('preserves an edited file and its entry across repeated refreshes, with a plain warning', async () => {
    await seed('edited');
    const warn = vi.spyOn(ui, 'warn').mockImplementation(() => {});
    for (let i = 0; i < 2; i++) {
      const result = await run(scope);
      if (scope === 'refresh') expect(warn).toHaveBeenCalledWith(expect.stringContaining('Kept aiwg-permissions'));
      else expect((result as any).warnings).toContain('Kept aiwg-permissions file and settings entry because they are edited or ownership cannot be verified.');
      expect((await readSettings()).hooks.PermissionRequest[0].hooks).toEqual([entry, operator]);
      expect(await fs.readFile(script(), 'utf8')).toBe(original + '// operator edit\n');
    }
  });
  it('removes a dangling managed entry when the file is missing', async () => {
    await seed('missing');
    await run(scope);
    expect((await readSettings()).hooks.PermissionRequest[0].hooks).toEqual([operator]);
  });
  it('keeps an unverifiable copy and entry', async () => {
    await seed('unowned');
    await run(scope);
    expect(await fs.readFile(script(), 'utf8')).toBe(original);
    expect((await readSettings()).hooks.PermissionRequest[0].hooks).toEqual([entry, operator]);
  });
  it('writes nothing on dry-run, including receipts and backups', async () => {
    await seed();
    const before = await snapshot();
    await run(scope, true);
    expect(await snapshot()).toEqual(before);
  });
  it('keeps files referenced by an operator-owned entry', async () => {
    await seed();
    const doc = await readSettings();
    doc.hooks.PermissionRequest[0].hooks.push({ type: 'command', command: entry.command });
    await fs.writeFile(settingsFile(), JSON.stringify(doc));
    await run(scope);
    expect(await fs.readFile(script(), 'utf8')).toBe(original);
    expect((await readSettings()).hooks.PermissionRequest).toEqual(doc.hooks.PermissionRequest);
  });
});

it.each(['hook', 'project'])('uses existing %s receipts to verify the old copy', async receipt => {
  await seed('unchanged', 'cjs', receipt);
  await run('project');
  await expect(fs.access(script())).rejects.toThrow();
});
it('preserves symlinked hooks even when the destination has the receipt hash', async () => {
  await seed();
  const outside = path.join(root, 'operator.cjs');
  await fs.writeFile(outside, original);
  await fs.unlink(script());
  await fs.symlink(outside, script());
  await run('project');
  expect((await fs.lstat(script())).isSymbolicLink()).toBe(true);
  expect((await readSettings()).hooks.PermissionRequest[0].hooks).toEqual([entry, operator]);
  expect(await fs.readFile(outside, 'utf8')).toBe(original);
});
it('does not delete a file if writing settings fails', async () => {
  await seed();
  const rename = vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('synthetic settings failure'));
  await expect(run('project')).rejects.toThrow('synthetic settings failure');
  rename.mockRestore();
  expect(await fs.readFile(script(), 'utf8')).toBe(original);
  expect((await readSettings()).hooks.PermissionRequest[0].hooks).toEqual([entry, operator]);
});
it('does not ship or register the retired hook even if an old source copy remains', async () => {
  expect(managedClaudeHooks(['aiwg-permissions.cjs'])).toEqual([]);
  const addon = path.join(frameworkRoot, 'agentic/code/addons/aiwg-hooks');
  const plugin = path.join(frameworkRoot, 'agentic/code/plugins/hooks');
  for (const directory of [addon, plugin]) await expect(fs.access(path.join(directory, 'hooks/aiwg-permissions.cjs'))).rejects.toThrow();
  const manifest = JSON.parse(await fs.readFile(path.join(addon, 'manifest.json'), 'utf8'));
  expect(manifest.hooks.some((hook: any) => hook.id === 'aiwg-permissions')).toBe(false);
});
it('keeps a hook referenced by project-local operator settings without changing those settings', async () => {
  await seed();
  const localFile = path.join(target, '.claude/settings.local.json');
  const local = JSON.stringify({ hooks: { PermissionRequest: [{ hooks: [{ type: 'command', command: entry.command }] }] } });
  await fs.writeFile(localFile, local);
  await run('project');
  expect(await fs.readFile(script(), 'utf8')).toBe(original);
  expect(await fs.readFile(localFile, 'utf8')).toBe(local);
  expect((await readSettings()).hooks.PermissionRequest[0].hooks).toEqual([entry, operator]);
});
it('preserves a copy with a corrupt receipt and its entry', async () => {
  await seed();
  await fs.writeFile(path.join(target, '.claude/.aiwg-manifest.json'), '{');
  await run('project');
  expect(await fs.readFile(script(), 'utf8')).toBe(original);
  expect((await readSettings()).hooks.PermissionRequest[0].hooks).toEqual([entry, operator]);
});
it('cleans an old array-shaped registration while preserving other legacy hooks', async () => {
  await seed();
  await fs.writeFile(settingsFile(), JSON.stringify({ hooks: [{ matcher: 'PermissionRequest', hooks: [entry, operator] }] }));
  await run('project');
  await expect(fs.access(script())).rejects.toThrow();
  expect((await readSettings()).hooks.PermissionRequest).toEqual([{ hooks: [operator] }]);
});
