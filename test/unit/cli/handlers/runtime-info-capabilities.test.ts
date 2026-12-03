import { afterEach, describe, expect, it, vi } from 'vitest';
import { runtimeInfoHandler } from '../../../../src/cli/handlers/runtime-info.js';

vi.mock('../../../../src/cli/provider-resolution.js', () => ({
  resolveActiveProvider: vi.fn(async () => ({ provider: 'claude', surface: 'desktop', source: 'runtime-env' })),
  isSessionProviderResolution: () => true,
}));
vi.mock('../../../../src/smiths/toolsmith/runtime-discovery.mjs', () => ({
  RuntimeDiscovery: class {
    async getSummary() {
      return { environment: { os: 'fixture' }, resources: {}, toolCounts: {}, totalTools: 0 };
    }
  },
}));

const context = { cwd: '/nonexistent/fixture', rawArgs: [], frameworkRoot: '/nonexistent' };
afterEach(() => vi.restoreAllMocks());

async function run(args: string[]) {
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  const result = await runtimeInfoHandler.execute({ ...context, args });
  expect(result.exitCode).toBe(0);
  return output.mock.calls.map(([line]) => String(line)).join('\n');
}

describe('runtime-info capability surfaces (#2629)', () => {
  it('shows separate CLI and Desktop rows with new feature columns', async () => {
    const output = await run(['--capabilities']);
    expect(output).toMatch(/Claude Code\s+\|/);
    expect(output).toMatch(/Claude Desktop\s+\|/);
    expect(output).toContain('cross_session_messaging');
  });

  it('keeps base JSON and exposes resolved surface rows separately', async () => {
    const output = JSON.parse(await run(['--capabilities', '--json']));
    expect(output.providers['claude-code'].native_features.artifacts).toBe(false);
    expect(output.providers).not.toHaveProperty('claude-desktop');
    expect(output.resolved_rows['claude-code/claude-desktop'].native_features.artifacts).toBe(true);
  });

  it('uses the shared runtime surface for provider-specific text and JSON', async () => {
    const output = JSON.parse(await run(['--capabilities', '--provider', 'claude', '--json']));
    expect(output).toMatchObject({ provider: 'claude', surface: 'desktop', display_name: 'Claude Desktop', daemon_tier: 'scheduled' });
    const text = await run(['--capabilities', '--provider', 'claude']);
    expect(text).toContain('Provider: Claude Desktop');
    expect(text).toContain('ReportFindings');
    expect(text).toContain('unverified');
    expect(text).toContain('minimum_interval_minutes');
  });

  it('includes surface support in both feature output formats', async () => {
    const output = JSON.parse(await run(['--feature', 'browser_preview', '--json']));
    expect(output.providers['claude-code']).toMatchObject({ native: false, emulation: null });
    expect(output.providers['claude-code/claude-desktop']).toMatchObject({ native: true });
    expect(await run(['--feature', 'browser_preview'])).toMatch(/Claude Desktop\s+NATIVE/);
  });

  it('reports the scheduling constraints in the default runtime summary', async () => {
    const output = await run([]);
    expect(output).toContain('Backend:  session_loop, desktop_local, cloud_routine (provider scheduling contracts)');
    expect(output).toContain('Scheduling/session_loop:');
    expect(output).toContain('Scheduling/desktop_local: Desktop local scheduled task; lifetime=app; minimum=1 min; app-open=true; awake=true; survives-machine-off=false; missed=one-catch-up');
    expect(output).toContain('Scheduling/cloud_routine: Cloud routine; lifetime=cloud; minimum=60 min; app-open=false; awake=false; survives-machine-off=true');
    expect(output).toContain('triggers=schedule,api,github-event');
  });
});
