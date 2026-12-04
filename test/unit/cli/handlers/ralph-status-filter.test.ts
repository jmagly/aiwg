import { describe, expect, it, vi } from 'vitest';
import type { HandlerContext } from '../../../../src/cli/handlers/types.js';
import { ralphStatusHandler } from '../../../../src/cli/handlers/ralph.js';
import { getLoopStatuses } from '../../../../src/cli/handlers/ralph-launcher.js';

vi.mock('../../../../src/cli/handlers/ralph-launcher.js', async original => ({
  ...await original<typeof import('../../../../src/cli/handlers/ralph-launcher.js')>(),
  getLoopStatuses: vi.fn(),
}));

const context: HandlerContext = {
  args: [], rawArgs: [], cwd: '/synthetic/project', frameworkRoot: '/synthetic/framework',
};

const running = {
  loopId: 'visible-running-loop', pid: 12345, objective: 'Active task',
  completionCriteria: 'done', status: 'running' as const,
  startedAt: '2026-01-01T00:00:00Z', lastUpdate: '2026-01-01T01:00:00Z',
  iteration: 1, maxIterations: 5, outputFile: '/synthetic/active.log',
};

describe('Ralph status filtering', () => {
  it.each(['completed', 'failed', 'aborted'] as const)('hides %s loops until --all is requested', async status => {
    const stopped = { ...running, loopId: 'hidden-stopped-loop', objective: 'Stopped task', status };
    vi.mocked(getLoopStatuses).mockImplementation(() => [{ ...running }, { ...stopped }]);

    const filtered = await ralphStatusHandler.execute(context);
    expect(filtered.exitCode).toBe(0);
    expect(filtered.message).toContain('visible-running-loop');
    expect(filtered.message).not.toContain('hidden-stopped-loop');
    expect(filtered.message).not.toContain('Stopped task');
    expect(filtered.message).toContain('1 completed/failed loops hidden');

    const all = await ralphStatusHandler.execute({ ...context, args: ['--all'] });
    expect(all.exitCode).toBe(0);
    expect(all.message).toContain('visible-running-loop');
    expect(all.message).toContain('hidden-stopped-loop');
    expect(all.message).toContain(status.toUpperCase());
    expect(all.message).not.toContain('loops hidden');
  });

  it('explains how to show history when every loop has stopped', async () => {
    vi.mocked(getLoopStatuses).mockReturnValue([{ ...running, loopId: 'stopped-only', status: 'completed' }]);
    const result = await ralphStatusHandler.execute(context);
    expect(result.exitCode).toBe(0);
    expect(result.message).toBe('No running Agent loops. Use --all to see completed/failed loops.');
    expect(result.message).not.toContain('stopped-only');
  });
});
