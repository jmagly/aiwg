// Reject ambiguous operations before dispatch and keep the conductor result to one line.
import { afterEach, describe, expect, it, vi } from 'vitest';
const owners = vi.hoisted(() => ({ prepareDispatchTree: vi.fn(), removeDispatchTree: vi.fn() }));
vi.mock('../../../tools/ralph-external/lib/worker-tree-dispatch.mjs', () => owners);
import { runWorkerTreeCli } from '../../../tools/ralph-external/lib/worker-tree-cli.mjs';
afterEach(() => { vi.resetAllMocks(); vi.restoreAllMocks(); });

describe('T-OG-04 preparation CLI contract', () => {
  it.each([
    [], ['--unknown', 'value'], ['--prepare-worker-tree'], ['--prepare-worker-tree', '--base'],
    ['--prepare-worker-tree', '/tree', '--prepare-worker-tree', '/other'],
    ['--prepare-worker-tree', '/tree', '--remove-worker-tree', '/tree'],
    ['--prepare-worker-tree', '/tree'], ['--prepare-worker-tree', '/tree', '--branch', 'writer'],
    ['--remove-worker-tree', '/tree', '--base', 'main'],
    ['--remove-worker-tree', '/tree', '--branch', 'writer'],
  ].map(args => [args]))('blocks invalid request %j', async args => {
    const print = vi.fn();
    expect(await runWorkerTreeCli(args, print)).toBe(1);
    expect(print).toHaveBeenCalledTimes(1);
    expect(print.mock.calls[0][0]).toMatch(/^blocked /);
    expect(owners.prepareDispatchTree).not.toHaveBeenCalled();
    expect(owners.removeDispatchTree).not.toHaveBeenCalled();
  });
  it.each([true, false])('renders a ready result with unchanged=%s', async unchanged => {
    owners.prepareDispatchTree.mockResolvedValue({ tree: '/tree with spaces', repo: '/member repo', base: 'a'.repeat(40), unchanged });
    const print = vi.fn();
    expect(await runWorkerTreeCli(['--prepare-worker-tree', '/tree with spaces', '--branch', 'writer',
      '--base', 'origin/main', '--from', '/control', '--repo', '/member repo'], print)).toBe(0);
    expect(owners.prepareDispatchTree).toHaveBeenCalledWith({ target: '/tree with spaces', branch: 'writer', base: 'origin/main', from: '/control', repo: '/member repo' });
    expect(print).toHaveBeenCalledWith(`ready "/tree with spaces" repo "/member repo" base ${'a'.repeat(40)}${unchanged ? ' unchanged' : ''}`);
  });
  it('renders removal and collapses error newlines', async () => {
    const print = vi.fn();
    owners.removeDispatchTree.mockResolvedValue({ tree: '/tree', unchanged: false });
    expect(await runWorkerTreeCli(['--remove-worker-tree', '/tree'], print)).toBe(0);
    expect(print).toHaveBeenLastCalledWith('removed "/tree"');
    owners.removeDispatchTree.mockRejectedValue(new Error('drift\r\nkeep content'));
    expect(await runWorkerTreeCli(['--remove-worker-tree', '/tree'], print)).toBe(1);
    expect(print).toHaveBeenLastCalledWith('blocked drift keep content');
  });
  it('routes preparation before loop initialization and preserves existing status routing', async () => {
    const { main } = await import('../../../tools/ralph-external/index.mjs');
    const previous = process.exitCode;
    const print = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await main(['--prepare-worker-tree']);
      expect(process.exitCode).toBe(1);
      expect(print).toHaveBeenCalledWith(expect.stringContaining('blocked'));
      owners.removeDispatchTree.mockResolvedValue({ tree: '/tree', unchanged: true });
      await main(['--remove-worker-tree', '/tree']);
      expect(process.exitCode).toBe(0);
      await main(['--workers', '--unknown']);
      expect(process.exitCode).toBe(1);
    } finally { process.exitCode = previous; }
  });
});
