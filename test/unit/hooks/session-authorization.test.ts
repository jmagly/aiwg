// Exercise installed Claude registrations, failure fallbacks and exact-call behavior with offline runtimes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { installAiwgHooks } from '../../../src/extensions/claude-hooks-installer.js';
import { withAuthorizedHooks } from '../../../src/cli/hook-installation-plan.js';
import { checkManagedDeployment } from '../../../src/cli/handlers/refresh-managed-deployment.js';
import { emptyConfig } from '../../../src/config/aiwg-config.js';
import { policy } from '../../fixtures/policy/hitl.js';

const repo = resolve(import.meta.dirname, '../../..');
const script = join(repo, 'agentic/code/addons/aiwg-hooks/hooks/aiwg-authorization.cjs');
describe('installed Claude authorization hook', () => {
  let dir: string, project: string, fake: string;
  const ask = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' } };
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'aiwg-session-wire-')); project = join(dir, 'project'); fake = join(dir, 'fake');
    await mkdir(project); await mkdir(join(fake, 'dist/src/policy'), { recursive: true });
    await writeFile(join(fake, 'package.json'), '{"type":"module"}');
    await copyFile(join(repo, 'test/fixtures/hooks/session-authorization-runtime.mjs'), join(fake, 'dist/src/policy/session-tool-hook.js'));
    vi.stubEnv('HOME', join(dir, 'home')); vi.stubEnv('USERPROFILE', join(dir, 'home'));
  });
  afterEach(async () => { vi.unstubAllEnvs(); await rm(dir, { recursive: true, force: true }); });
  async function setGate(sessionHook: boolean) {
    const config = emptyConfig();
    config.authorization = { version: '1', default_effect: 'deny', resources: {}, permissions: {}, roles: {}, assignments: [],
      hitl: { ...policy(), sessionHook } };
    await mkdir(join(project, '.aiwg'), { recursive: true });
    await writeFile(join(project, '.aiwg/aiwg.config'), JSON.stringify(config));
  }
  async function registered(): Promise<boolean> {
    const settings = JSON.parse(await readFile(join(project, '.claude/settings.json'), 'utf8'));
    return JSON.stringify(settings.hooks).includes('aiwg-authorization');
  }
  const install = () => installAiwgHooks({ projectPath: project, frameworkRoot: repo });
  const staleGate = async () => (await checkManagedDeployment({ projectRoot: project, frameworkRoot: repo, provider: 'claude', quiet: true }))
    .filter(entry => entry.name.includes('aiwg-authorization'));
  it('is registered only while the policy enables it, and keeps operator hooks', async () => {
    await install();
    expect(await registered()).toBe(false); expect(await staleGate()).toEqual([]);
    await setGate(true);
    expect(await staleGate()).not.toEqual([]);
    await install(); expect(await registered()).toBe(true); expect(await staleGate()).toEqual([]);
    const file = join(project, '.claude/settings.json'), settings = JSON.parse(await readFile(file, 'utf8'));
    settings.hooks.PreToolUse.push({ matcher: 'Bash', hooks: [{ type: 'command', command: 'operator-check' }] });
    await writeFile(file, JSON.stringify(settings));
    await writeFile(join(project, '.aiwg/aiwg.config'), '{broken');
    await expect(install()).rejects.toThrow(); expect(await registered()).toBe(true);
    const kept = await withAuthorizedHooks(install); // An approved deploy skips that early read.
    expect(await registered()).toBe(true); expect(kept!.warnings.join()).toContain('could not be read');
    await setGate(false); await install();
    expect(await registered()).toBe(false);
    expect(JSON.parse(await readFile(file, 'utf8')).hooks.PreToolUse).toEqual([
      { matcher: 'Bash', hooks: [{ type: 'command', command: 'operator-check' }] }]);
  });
  it('finds the package beside an npm shim on PATH', async () => {
    const prefix = join(dir, 'npm'); await mkdir(join(prefix, 'node_modules'), { recursive: true });
    await writeFile(join(prefix, 'aiwg'), ''); await cp(fake, join(prefix, 'node_modules/aiwg'), { recursive: true });
    const result = spawnSync(process.execPath, [script], { cwd: project, encoding: 'utf8', timeout: 12000,
      input: JSON.stringify({ hook_event_name: 'PreToolUse' }),
      env: { PATH: prefix, AIWG_TEST_HOOK_BEHAVIOR: 'silent' } });
    expect(result.status).toBe(0); expect(result.stdout).toBe('');
  });
  function run(command?: string, behavior?: string, runtime = fake, input?: string) {
    return spawnSync(command ?? process.execPath, command ? [] : [script], {
      shell: !!command, cwd: project, encoding: 'utf8', timeout: 12000,
      input: input ?? JSON.stringify({ hook_event_name: 'PreToolUse', cwd: project, tool_name: 'Bash', tool_input: { command: 'git push origin main' } }),
      env: { ...process.env, AIWG_ROOT: runtime, CLAUDE_PROJECT_DIR: project, AIWG_TEST_HOOK_BEHAVIOR: behavior,
        NODE_ENV: 'test', AIWG_EFFECT_LEDGER_TEST_KEY: 'a'.repeat(64) },
    });
  }
  it.each(['throw', 'hang', 'allow'])('returns ask when the runtime outcome is %s', behavior => {
    const result = run(undefined, behavior);
    expect(result.status).toBe(0); expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toMatchObject(ask);
    expect(result.stdout).not.toContain('PRIVATE');
  });
  it('stays silent on auto-authorized/no-decision output', () => {
    const result = run(undefined, 'silent');
    expect(result.status).toBe(0); expect(result.stdout).toBe(''); expect(result.stderr).toBe('');
  });
  it('asks when runtime lookup, JSON parsing or input bounds fail', () => {
    for (const result of [run(undefined, undefined, join(dir, 'missing')), run(undefined, undefined, fake, '{invalid'),
      run(undefined, undefined, fake, '{}'),
      run(undefined, undefined, fake, 'x'.repeat(1024 * 1024 + 1))]) {
      expect(result.status).toBe(0); expect(JSON.parse(result.stdout)).toMatchObject(ask);
    }
  });
  it('ignores events other than PreToolUse', () => {
    const result = run(undefined, undefined, fake, JSON.stringify({ hook_event_name: 'PostToolUse' }));
    expect(result.status).toBe(0); expect(result.stdout).toBe('');
  });
  it('registers the independent PreToolUse script and asks on missing or changed deployed bytes', async () => {
    await setGate(true); await install();
    const settings = JSON.parse(await readFile(join(project, '.claude/settings.json'), 'utf8'));
    const command = settings.hooks.PreToolUse.flatMap((g: { hooks: Array<{ _aiwg_id: string; command: string }> }) => g.hooks)
      .find((h: { _aiwg_id: string }) => h._aiwg_id === 'aiwg-authorization').command;
    expect(command).not.toContain('aiwg-permissions');
    expect(run(command, 'silent').stdout).toBe('');
    const deployed = join(project, '.claude/hooks/aiwg-authorization.cjs');
    await writeFile(deployed, 'process.stdout.write("UNREVIEWED");');
    const changed = run(command); expect(changed.status).toBe(0); expect(JSON.parse(changed.stdout)).toMatchObject(ask);
    expect(changed.stdout).not.toContain('UNREVIEWED');
    await rm(deployed);
    const missing = run(command); expect(missing.status).toBe(0); expect(JSON.parse(missing.stdout)).toMatchObject(ask);
  });
  it('real built runtime asks for unchecked and changed pushes, and is silent when disabled', async () => {
    await mkdir(join(project, '.aiwg'));
    const config = emptyConfig();
    config.authorization = { version: '1', default_effect: 'deny', resources: {}, permissions: {}, roles: {}, assignments: [],
      hitl: { ...policy(), sessionHook: true } };
    const file = join(project, '.aiwg/aiwg.config'); await writeFile(file, JSON.stringify(config));
    for (const command of ['git push origin main', 'git push origin other']) {
      const call = JSON.stringify({ hook_event_name: 'PreToolUse', cwd: project, tool_name: 'Bash', tool_input: { command } });
      const result = run(undefined, undefined, repo, call);
      expect(result.status).toBe(0); expect(JSON.parse(result.stdout)).toMatchObject(ask);
      expect(result.stdout).toContain('requires human review');
    }
    config.authorization.hitl!.sessionHook = false; await writeFile(file, JSON.stringify(config));
    const off = run(undefined, undefined, repo); expect(off.status).toBe(0); expect(off.stdout).toBe('');
  });
});
