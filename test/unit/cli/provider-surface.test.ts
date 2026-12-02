import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listProviderDefinitions } from '../../../src/providers/provider-definitions.js';
import { detectClaudeSurface, resolveActiveProvider } from '../../../src/cli/provider-resolution.js';
import { emptyConfig, writeAiwgConfig } from '../../../src/config/aiwg-config.js';
import { maybeAppendCommandLog, readCommandLogReport } from '../../../src/cli/command-log.js';
import { maybeAppendSkillUsage, readSkillUsageReport } from '../../../src/cli/skill-usage.js';
import { stewardHandler } from '../../../src/cli/handlers/steward.js';
import { runtimeInfoHandler } from '../../../src/cli/handlers/runtime-info.js';
import type { HandlerContext } from '../../../src/cli/handlers/types.js';

vi.mock('../../../src/smiths/toolsmith/runtime-discovery.mjs', () => ({
  RuntimeDiscovery: class {
    async getSummary() {
      return {
        environment: { os: 'Linux' }, resources: {}, toolCounts: {}, totalTools: 0,
      };
    }
  },
}));

let cwd: string;
beforeEach(async () => {
  cwd = await mkdtemp(path.join(tmpdir(), 'aiwg-surface-'));
  for (const provider of listProviderDefinitions()) {
    for (const key of provider.detection.env) vi.stubEnv(key, undefined);
  }
  for (const key of ['AIWG_PROVIDER', 'CLAUDECODE_PROVIDER', 'AIWG_TEST_PROCESS_PROVIDER']) {
    vi.stubEnv(key, undefined);
  }
  vi.stubEnv('AIWG_DISABLE_PROCESS_PROVIDER_DETECTION', '1');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(cwd, { recursive: true, force: true });
});

describe('Claude runtime surface evidence', () => {
  it.each([
    [{}, null],
    [{ CLAUDECODE: '1' }, null],
    [{ CLAUDE_CODE_ENTRYPOINT: '' }, null],
    [{ CLAUDE_CODE_ENTRYPOINT: 'cli' }, 'cli'],
    [{ CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }, 'desktop'],
    [{ CLAUDE_CODE_DESKTOP_APP_VERSION: '2.2553.1' }, 'desktop'],
    [{ CLAUDE_CODE_HOST_SESSION_ID: 'local_recorded-session' }, null],
    [{ CLAUDE_CODE_HOST_SESSION_ID: 'cloud_unverified-format' }, null],
    [{ CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_DESKTOP_APP_VERSION: '2.2553.1' }, null],
    [{ CLAUDE_CODE_ENTRYPOINT: 'unknown', CLAUDE_CODE_DESKTOP_APP_VERSION: '2.2553.1' }, null],
    [{ CLAUDE_CODE_ENTRYPOINT: 'web' }, null],
    [{ CLAUDE_CODE_ENTRYPOINT: 'ssh' }, null],
    [{ CLAUDE_CODE_ENTRYPOINT: 'wsl' }, null],
    [{ CLAUDE_CODE_ENTRYPOINT: 'cloud' }, null],
    [{ CLAUDE_CODE_ENTRYPOINT: 'claude-desktop', CLAUDE_CODE_DESKTOP_APP_VERSION: '2.2553.1', CLAUDE_CODE_HOST_SESSION_ID: 'local_recorded-session' }, 'desktop'],
  ] as const)('classifies %j as %s', (env, expected) => {
    expect(detectClaudeSurface(env)).toBe(expected);
  });

  it('never reads ambient process.env instead of the supplied environment', () => {
    vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', 'claude-desktop');
    expect(detectClaudeSurface({})).toBeNull();
    expect(detectClaudeSurface({ CLAUDE_CODE_ENTRYPOINT: 'cli' })).toBe('cli');
  });

  it.each(['CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_DESKTOP_APP_VERSION'])('resolves Claude using %s', async (key) => {
    const resolution = await resolveActiveProvider({ cwd, env: { [key]: key.endsWith('ENTRYPOINT') ? 'claude-desktop' : '2.2553.1' }, detectProcess: false });
    expect(resolution).toMatchObject({ provider: 'claude', surface: 'desktop', source: 'runtime-env' });
  });

  it('keeps provider identity with conflicting surface evidence', async () => {
    expect(await resolveActiveProvider({ cwd, env: { CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_DESKTOP_APP_VERSION: '2.2553.1' }, detectProcess: false }))
      .toMatchObject({ provider: 'claude', surface: null });
  });

  it('does not attach a Claude surface to another provider', async () => {
    expect(await resolveActiveProvider({ cwd, explicitProvider: 'codex', env: { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }, detectProcess: false }))
      .toMatchObject({ provider: 'codex', surface: null });
  });

  it('does not infer a surface from configuration, deployment, defaults or ancestry', async () => {
    for (const config of [
      { ...emptyConfig(), providers: ['claude'] },
      { ...emptyConfig(), installed: { test: { version: '1', source: 'bundled', deployedTo: { claude: { agents: 0, commands: 0, skills: 0, rules: 0 } } } } },
    ]) {
      await writeAiwgConfig(cwd, config);
      expect((await resolveActiveProvider({ cwd, env: {}, detectProcess: false })).surface).toBeNull();
    }
    await writeAiwgConfig(cwd, emptyConfig());
    expect((await resolveActiveProvider({ cwd, env: {}, defaultProvider: 'claude', detectProcess: false })).surface).toBeNull();
    expect((await resolveActiveProvider({ cwd, env: { AIWG_TEST_PROCESS_PROVIDER: 'claude' } })).surface).toBeNull();
    expect((await resolveActiveProvider({ cwd, env: {}, detectProcess: false })).surface).toBeNull();
  });
});

describe('surface reporting', () => {
  it.each([{ args: [] }, { args: ['--provider', 'claude'] }])('reports canonical identity in steward capabilities %j', async ({ args }) => {
    vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', 'claude-desktop');
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    const result = await stewardHandler.execute({ args: ['capabilities', ...args], cwd } as HandlerContext);
    expect(result.exitCode).toBe(0);
    expect(output.mock.calls.flat().join('\n')).toMatch(/provider: claude; surface: desktop/i);
  });

  it.each([false, true])('reports runtime identity with JSON=%s', async (json) => {
    vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', 'claude-desktop');
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    const result = await runtimeInfoHandler.execute({ args: json ? ['--json'] : [], cwd } as HandlerContext);
    expect(result.exitCode).toBe(0);
    if (json) expect(JSON.parse(String(output.mock.calls[0][0]))).toMatchObject({ provider: 'claude', surface: 'desktop' });
    else expect(output.mock.calls.flat().join('\n')).toContain('Provider: claude\nSurface: desktop');
  });

  it.each([
    [{ CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }, 'claude', 'desktop'],
    [{ CLAUDE_CODE_ENTRYPOINT: 'cli' }, 'claude', 'cli'],
    [{ AIWG_PROVIDER: 'claude-code' }, 'claude', null],
    [{ AIWG_PROVIDER: 'codex', CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }, 'codex', null],
  ])('normalizes command and skill telemetry for %j', async (markers, provider, surface) => {
    await writeAiwgConfig(cwd, emptyConfig()); // Project-scoped logs need a project root at cwd.
    const input = { command: 'show', args: ['skill', 'steward'], cwd, frameworkRoot: process.cwd(), durationMs: 1, exitStatus: 0,
      env: { ...markers, AIWG_COMMAND_LOG: 'project', AIWG_SKILL_USAGE: 'project' } };
    await maybeAppendCommandLog(input);
    await maybeAppendSkillUsage(input);
    const report = { cwd, frameworkRoot: process.cwd(), env: {}, scope: 'project' as const };
    expect((await readCommandLogReport(report)).events[0]).toMatchObject({ provider, surface });
    expect((await readSkillUsageReport(report)).events[0]).toMatchObject({ provider, surface });
  });
});
