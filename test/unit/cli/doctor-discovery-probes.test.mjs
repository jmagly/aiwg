// Verify concurrent discovery ordering, bounded process lifetime and output contracts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { discoveryChild } from '../../helpers/doctor-discovery-child.mjs';

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn }));
const { runDiscoveryProbes } = await import('../../../tools/cli/doctor-discovery-probes.mjs');

const command = { file: 'aiwg', prefix: [], via: 'path' };
const probes = ['discover', 'show', 'index', 'runtime-info'].map(name => ({ args: [name] }));
beforeEach(() => { spawn.mockImplementation(() => discoveryChild()); });
afterEach(() => vi.useRealTimers());

describe('discovery probe runner', () => {
  it('launches all four before any finish and retains input order after reverse completion', async () => {
    const children = [];
    spawn.mockImplementation(() => {
      const child = discoveryChild({ autoFinish: false });
      children.push(child);
      return child;
    });
    const running = runDiscoveryProbes(probes, command);
    try {
      expect(spawn).toHaveBeenCalledTimes(4);
      expect(spawn.mock.calls.map(([, args]) => args)).toEqual(probes.map(probe => probe.args));
      for (let index = 3; index >= 0; index--) {
        children[index].stderr.end(`failure ${index}\nignored line`);
        children[index].emit('close', index + 1);
      }
      expect(await running).toEqual(probes.map((_, index) => ({
        ok: false, detail: `exit=${index + 1} failure ${index}`, notOnPath: false,
      })));
    } finally {
      spawn.mockImplementation(() => discoveryChild());
      children.forEach(child => child.finish());
      await running;
    }
  });

  it.each([25, 30_000])('kills a never-exiting probe at %i ms and settles without close', async timeoutMs => {
    vi.useFakeTimers();
    const child = discoveryChild({ autoFinish: false });
    const kill = vi.spyOn(child, 'kill');
    const unref = vi.spyOn(child, 'unref');
    spawn.mockReturnValue(child);
    let settled = false;
    const running = runDiscoveryProbes([probes[0]], command, timeoutMs === 30_000 ? {} : { timeoutMs })
      .then(result => { settled = true; return result; });
    await vi.advanceTimersByTimeAsync(timeoutMs - 1);
    expect(kill).not.toHaveBeenCalled();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
    expect(unref).toHaveBeenCalledOnce();
    expect(child.stdout.destroyed).toBe(true);
    expect(child.stderr.destroyed).toBe(true);
    expect(await running).toEqual([{ ok: false, detail: 'spawn failed: ETIMEDOUT', notOnPath: false }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('captures UTF-8 streams, ignores stdin and clears its timer on success', async () => {
    vi.useFakeTimers();
    const child = discoveryChild({ autoFinish: false });
    spawn.mockReturnValue(child);
    const running = runDiscoveryProbes([{ args: ['show'], expectStdout: 'café' }], command);
    expect(spawn.mock.calls[0][2].stdio).toEqual(['ignore', 'pipe', 'pipe']);
    expect(child.stdout.readableEncoding).toBe('utf8');
    expect(child.stderr.readableEncoding).toBe('utf8');
    const bytes = Buffer.from('café');
    child.stdout.write(bytes.subarray(0, 4));
    child.stdout.end(bytes.subarray(4));
    child.emit('close', 0);
    expect(await running).toEqual([{ ok: true }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['stdout', 'stderr'])('kills and reports excessive %s buffering', async stream => {
    const child = discoveryChild({ autoFinish: false });
    const kill = vi.spyOn(child, 'kill');
    spawn.mockReturnValue(child);
    const running = runDiscoveryProbes([probes[0]], command, { maxBuffer: 8 });
    child[stream].write('ééééé'); // Ten UTF-8 bytes.
    expect(await running).toEqual([{ ok: false, detail: 'spawn failed: ENOBUFS', notOnPath: false }]);
    expect(kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
  });

  it.each(['path', 'entrypoint', 'package', 'aiwg-bin'])('limits ENOENT PATH guidance to resolution via %s', async via => {
    spawn.mockImplementation(() => discoveryChild({ error: Object.assign(new Error('missing'), { code: 'ENOENT' }) }));
    const [result] = await runDiscoveryProbes([probes[0]], { ...command, via });
    expect(result).toEqual({ ok: false, notOnPath: via === 'path', detail: via === 'path'
      ? 'aiwg not on PATH (spawn ENOENT) — add the npm global bin to PATH or invoke doctor via the install entrypoint'
      : 'spawn failed: ENOENT' });
  });

  it.each([
    { status: 2, stderr: '  first line\nsecond line', detail: 'exit=2 first line' },
    { status: null, detail: 'exit=? no stderr' },
  ])('retains exit failure details: $detail', async ({ detail, ...reply }) => {
    spawn.mockImplementation(() => discoveryChild(reply));
    expect(await runDiscoveryProbes([probes[0]], command)).toEqual([{ ok: false, detail, notOnPath: false }]);
  });

  it('reports a synchronous spawn exception', async () => {
    spawn.mockImplementation(() => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); });
    expect(await runDiscoveryProbes([probes[0]], command))
      .toEqual([{ ok: false, detail: 'denied' }]);
  });

  it.each([
    { expectStdout: 'marker', detail: "stdout missing expected marker 'marker'" },
    { validateStdout: () => 'invalid response', detail: 'invalid response' },
    { validateStdout: () => { throw new Error('invalid JSON'); }, detail: 'invalid JSON' },
  ])('retains stdout validation failure: $detail', async ({ detail, ...validation }) => {
    expect(await runDiscoveryProbes([{ ...probes[0], ...validation }], command))
      .toEqual([{ ok: false, detail }]);
  });
});
