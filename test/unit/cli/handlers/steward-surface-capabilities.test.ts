import { afterEach, describe, expect, it, vi } from 'vitest';
import { stewardHandler } from '../../../../src/cli/handlers/steward.js';

vi.mock('../../../../src/cli/provider-resolution.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../src/cli/provider-resolution.js')>(),
  resolveActiveProvider: async () => ({ provider: 'claude', surface: 'desktop', source: 'runtime-env' }),
}));
afterEach(() => vi.restoreAllMocks());

async function run(args: string[]) {
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  const result = await stewardHandler.execute({ args, rawArgs: [], cwd: '/nonexistent/fixture', frameworkRoot: '/nonexistent' });
  expect(result.exitCode).toBe(0);
  return output.mock.calls.map(([line]) => String(line)).join('\n');
}

describe('steward surface capability consumers (#2629)', () => {
  it('resolves the detected Desktop overlay', async () => {
    const output = await run(['capabilities']);
    expect(output).toContain('Provider: Claude Desktop');
    expect(output).toContain('Daemon:   scheduled');
    expect(output).toContain('artifacts — ✓ native');
  });

  it('resolves the explicit provider with the runtime surface', async () => {
    expect(await run(['capabilities', '--provider', 'claude'])).toContain('Provider: Claude Desktop');
  });

  it('includes overlays in full and single-feature inventories', async () => {
    expect(await run(['capabilities', '--all'])).toContain('claude-code/claude-desktop');
    expect(await run(['capabilities', '--feature', 'browser_preview'])).toMatch(/Claude Desktop.*✓ native/);
  });

  it('routes current-surface feature lookups through the overlay', async () => {
    const output = await run(['find', '--capability', 'artifacts']);
    expect(output).toContain('Provider: Claude Desktop');
    expect(output).toContain('Native support available');
  });
});
