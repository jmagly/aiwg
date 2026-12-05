// Verify the prompt discovery hook extends the existing managed settings owner.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { installAiwgHooks, managedClaudeHooks } from '../../../src/extensions/claude-hooks-installer.js';

const frameworkRoot = fileURLToPath(new URL('../../../', import.meta.url));
let projectPath: string;
beforeEach(async () => { projectPath = await mkdtemp(path.join(tmpdir(), 'aiwg-prompt-install-')); });
afterEach(async () => { await rm(projectPath, { recursive: true, force: true }); });

it('deploys and registers prompt discovery idempotently alongside operator hooks', async () => {
  const settingsPath = path.join(projectPath, '.claude/settings.json');
  await mkdir(path.dirname(settingsPath), { recursive: true });
  const operator = { hooks: [{ type: 'command', command: 'echo operator' }] };
  await writeFile(settingsPath, JSON.stringify({ hooks: { UserPromptSubmit: [operator] } }));
  const first = await installAiwgHooks({ projectPath, frameworkRoot });
  expect(first?.registeredEvents).toContain('UserPromptSubmit → aiwg-prompt-discovery');
  expect(await readFile(path.join(projectPath, '.claude/hooks/aiwg-prompt-discovery.cjs'), 'utf8'))
    .toContain('additionalContext');
  const once = await readFile(settingsPath, 'utf8');
  const second = await installAiwgHooks({ projectPath, frameworkRoot });
  expect(second?.registeredEvents).toEqual([]);
  expect(await readFile(settingsPath, 'utf8')).toBe(once);
  const groups = JSON.parse(once).hooks.UserPromptSubmit;
  expect(groups).toContainEqual(operator);
  expect(groups.flatMap((g: { hooks: unknown[] }) => g.hooks)).toContainEqual({
    type: 'command', command: managedClaudeHooks(['aiwg-prompt-discovery.cjs'], projectPath, path.join(frameworkRoot, 'agentic/code/addons/aiwg-hooks/hooks'))[0].command,
    _aiwg_managed: true, _aiwg_id: 'aiwg-prompt-discovery',
  });
  expect(groups).toHaveLength(2);
  const installed = groups.flatMap((g: { hooks: { _aiwg_id?: string; command: string }[] }) => g.hooks)
    .find((hook: { _aiwg_id?: string }) => hook._aiwg_id === 'aiwg-prompt-discovery');
  const loader = /^node -e "(.*)"$/.exec(installed.command);
  expect(loader).not.toBeNull();
  const marker = path.join(projectPath, 'tampered-hook-ran');
  await writeFile(path.join(projectPath, '.claude/hooks/aiwg-prompt-discovery.cjs'),
    `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed');`);
  const rejected = spawnSync(process.execPath, ['-e', loader![1]], {
    cwd: projectPath, encoding: 'utf8', timeout: 10_000,
    env: { ...process.env, CLAUDE_PROJECT_DIR: projectPath },
  });
  expect(rejected.error).toBeUndefined();
  expect(rejected.status).toBe(1);
  expect(rejected.stderr).toContain('AIWG hook changed; redeploy and review');
  expect(existsSync(marker)).toBe(false);
});
