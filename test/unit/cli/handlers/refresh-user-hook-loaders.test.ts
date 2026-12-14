// Upgrade shipped anchored loaders while retaining backups, ownership and review gates.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { recordManagedCopy } from '../../../helpers/managed-copy-fixture.js';
import { expectedClaudeHookFiles, installAiwgHooks, managedClaudeHooks } from '../../../../src/extensions/claude-hooks-installer.js';
import { managedMuseHooks } from '../../../../src/extensions/muse-managed-hooks.js';
import { refreshUserHooks } from '../../../../src/cli/handlers/refresh-user-hooks.js';

const frameworkRoot = path.resolve(import.meta.dirname, '../../../..');
const source = path.join(frameworkRoot, 'agentic/code/addons/aiwg-hooks/hooks');
let root: string, home: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'aiwg-refresh-loaders-'));
  home = path.join(root, 'home');
  vi.stubEnv('HOME', home); vi.stubEnv('USERPROFILE', home);
  vi.spyOn(os, 'homedir').mockReturnValue(home);
});
afterEach(async () => { vi.unstubAllEnvs(); vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true }); });

async function fixture(provider: string) {
  const directory = path.join(home, `.${provider}`);
  const file = path.join(directory, provider === 'claude' ? 'settings.json' : 'hooks.json');
  let doc;
  if (provider === 'claude') {
    await installAiwgHooks({ frameworkRoot, projectPath: home, scope: 'user' });
    doc = JSON.parse(await fs.readFile(file, 'utf8'));
  } else {
    const bytes = await fs.readFile(path.join(source, 'aiwg-prompt-discovery.cjs'));
    const hooks = managedMuseHooks(home, bytes, 'user').filter(hook => hook.event === 'UserPromptSubmit');
    doc = { hooks: { UserPromptSubmit: [hooks[0].group] } };
    await fs.mkdir(path.join(directory, 'hooks'), { recursive: true });
    await fs.writeFile(path.join(directory, 'hooks/aiwg-prompt-discovery.cjs'), bytes);
  }
  for (const groups of Object.values(doc.hooks) as any[]) {
    // Pre-#4267/#4631 verified commands had this exact template without a guard.
    groups[0].hooks[0].command = groups[0].hooks[0].command.replace(/try\{const project=.+?catch\{\}/, '');
  }
  if (provider === 'muse') await fs.writeFile(path.join(directory, '.aiwg-hooks.json'), JSON.stringify({ version: 1,
    hooks: [{ id: 'aiwg-prompt-discovery', event: 'UserPromptSubmit', group: doc.hooks.UserPromptSubmit[0] }],
  }));
  const original = JSON.stringify(doc);
  await fs.writeFile(file, original);
  return { directory, file, doc, original };
}
const refresh = (provider: string, dryRun = false) => refreshUserHooks({ frameworkRoot, provider, dryRun, quiet: true });

it.each(['claude', 'muse'])('upgrades older anchored %s loaders, backs up and preserves operator entries', async provider => {
  const { directory, file, doc } = await fixture(provider);
  const untouched = [];
  for (const groups of Object.values(doc.hooks) as any[]) {
    const entry = groups[0].hooks[0];
    const operators = [
      { ...entry, command: entry.command + ' && echo operator' },
      { ...entry, type: 'prompt' },
      ...(provider === 'claude' ? [{ type: 'command', command: entry.command }] : []), // no ownership
      { ...entry, command: entry.command.replace('node -e', 'node --no-warnings -e') },
    ];
    untouched.push(operators);
    groups[0].hooks.push(...operators);
  }
  const original = JSON.stringify(doc);
  await fs.writeFile(file, original);
  await refresh(provider);
  const result = JSON.parse(await fs.readFile(file, 'utf8'));
  let index = 0;
  for (const groups of Object.values(result.hooks) as any[]) {
    expect(groups[0].hooks[0].command).toContain(provider === 'claude' ? 'settings.json' : 'hooks.json');
    expect(groups[0].hooks.slice(1)).toEqual(untouched[index++]);
  }
  if (provider === 'claude') {
    for (const hook of managedClaudeHooks(await expectedClaudeHookFiles(home, await fs.readdir(source)), home, source, 'user')) {
      expect(result.hooks[hook.event][0].hooks[0].command).toBe(hook.command);
    }
  } else {
    const receipt = JSON.parse(await fs.readFile(path.join(directory, '.aiwg-hooks.json'), 'utf8'));
    expect(receipt.hooks[0].group.hooks[0]).toEqual(result.hooks.UserPromptSubmit[0].hooks[0]);
    expect(receipt.hooks[0].group.hooks).toHaveLength(1); // don't claim neighboring operator hooks
  }
  const backups = (await fs.readdir(directory)).filter(name => name.startsWith(path.basename(file) + '.bak.'));
  expect(backups).toHaveLength(1);
  expect(await fs.readFile(path.join(directory, backups[0]), 'utf8')).toBe(original);
  const once = await fs.readFile(file, 'utf8');
  await refresh(provider);
  expect(await fs.readFile(file, 'utf8')).toBe(once);
  expect((await fs.readdir(directory)).filter(name => name.includes('.bak.'))).toHaveLength(1);
});

it.each(['claude', 'muse'])('dry-run leaves anchored %s settings and ownership receipts unchanged', async provider => {
  const { directory, file, original } = await fixture(provider);
  const names = await fs.readdir(directory);
  const before = await Promise.all(names.filter(name => name.endsWith('.json')).map(async name =>
    [name, await fs.readFile(path.join(directory, name), 'utf8')]));
  await refresh(provider, true);
  expect(await fs.readFile(file, 'utf8')).toBe(original);
  expect(await fs.readdir(directory)).toEqual(names);
  for (const [name, bytes] of before) expect(await fs.readFile(path.join(directory, name), 'utf8')).toBe(bytes);
});

it('upgrades a previous reviewed digest without accepting edits to the loader body', async () => {
  const { directory, file, doc } = await fixture('claude');
  const script = path.join(directory, 'hooks/aiwg-session.cjs');
  const current = await fs.readFile(path.join(source, 'aiwg-session.cjs'));
  const previous = Buffer.concat([current, Buffer.from('\n// previous reviewed release\n')]);
  await fs.writeFile(script, previous);
  recordManagedCopy(script);
  const previousDigest = createHash('sha256').update(previous).digest('hex');
  doc.hooks.SessionStart[0].hooks[0].command = doc.hooks.SessionStart[0].hooks[0].command
    .replace(/digest\('hex'\)!=='[a-f0-9]{64}'/, `digest('hex')!=='${previousDigest}'`);
  await fs.writeFile(file, JSON.stringify(doc));
  await refresh('claude');
  const result = JSON.parse(await fs.readFile(file, 'utf8'));
  expect(result.hooks.SessionStart[0].hooks[0].command).toContain("hooks?.SessionStart");
  expect(await fs.readFile(script)).toEqual(current);
  const currentDigest = createHash('sha256').update(current).digest('hex');
  expect(result.hooks.SessionStart[0].hooks[0].command).toContain(`digest('hex')!=='${currentDigest}'`);
  const receipt = JSON.parse(await fs.readFile(path.join(directory, 'hooks/.aiwg-manifest.json'), 'utf8'));
  expect(receipt.managed['aiwg-session.cjs'].hash).toBe(`sha256:${currentDigest}`);
});

it('refuses an anchored loader upgrade before backups or writes when scripts have operator edits', async () => {
  const { directory, file, original } = await fixture('claude');
  const script = path.join(directory, 'hooks/aiwg-session.cjs');
  await fs.appendFile(script, '\n// operator change\n');
  const edited = await fs.readFile(script, 'utf8');
  await expect(refresh('claude')).rejects.toThrow('kept (operator-edited)');
  expect(await fs.readFile(file, 'utf8')).toBe(original);
  expect(await fs.readFile(script, 'utf8')).toBe(edited);
  expect((await fs.readdir(directory)).some(name => name.includes('.bak.'))).toBe(false);
});
