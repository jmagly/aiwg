// Failure-only OS seam proves terminal identity and unsupported POSIX checks refuse before signing.
import { expect, it, vi, beforeEach } from 'vitest';
const state = vi.hoisted(() => ({ character: true, device: 5, tty: true, status: 0 as number | null, signal: null as string | null,
  error: undefined as Error | undefined, stdout: Buffer.from('{"attributes":[0,0,0,0,0,0,[]],"pgid":123}'), stderr: Buffer.alloc(0), closed: 0, calls: [] as string[][] }));
vi.mock('node:fs', () => ({ constants: { O_RDWR: 2, O_NOFOLLOW: 4, O_NOCTTY: 8 },
  openSync: (path: string) => { expect(path).toBe('/dev/tty'); return 37; }, closeSync: () => { state.closed++; },
  fstatSync: () => ({ isCharacterDevice: () => state.character, rdev: state.device }), statSync: () => ({ rdev: 5 }),
}));
vi.mock('node:tty', () => ({ isatty: () => state.tty }));
vi.mock('node:child_process', () => ({ spawnSync: (_: string, args: string[]) => { state.calls.push(args); return ({ status: state.status, signal: state.signal, error: state.error, stdout: state.stdout, stderr: state.stderr }); } }));
import { openHardwareTerminal } from '../../../src/effects/hardware-terminal.js';
beforeEach(() => { state.character = true; state.device = 5; state.tty = true; state.status = 0; state.signal = null;
  state.error = undefined; state.stdout = Buffer.from('{"attributes":[0,0,0,0,0,0,[]],"pgid":123}'); state.stderr = Buffer.alloc(0); state.closed = 0; state.calls = []; });
it.each(['type', 'device', 'isatty', 'unsupported', 'nonzero', 'signal', 'no-state', 'stderr', 'bad-pgid'])(
  'refuses terminal %s and closes the checked descriptor', mode => {
    if (mode === 'type') state.character = false;
    if (mode === 'device') state.device = 7;
    if (mode === 'isatty') state.tty = false;
    if (mode === 'unsupported') state.error = new Error('unsupported');
    if (mode === 'nonzero') state.status = 1;
    if (mode === 'signal') state.signal = 'SIGKILL';
    if (mode === 'no-state') state.stdout = Buffer.alloc(0);
    if (mode === 'bad-pgid') state.stdout = Buffer.from('{"pgid":0}');
    if (mode === 'stderr') state.stderr = Buffer.from('never forward');
    expect(() => openHardwareTerminal({ path: '/pinned/python' } as any, ['/pinned/helper'])).toThrow('HARDWARE_FOREGROUND_TERMINAL_REQUIRED');
    expect(state.closed).toBe(1);
  });

it('pins terminal probes and restoration to Python without site startup', () => {
  const handle = openHardwareTerminal({ path: '/pinned/python' } as any, ['-I', '-B', '-S', '/pinned/helper']);
  handle.check(); handle.close();
  expect(state.calls).toHaveLength(3);
  for (const args of state.calls) expect(args.slice(0, 4)).toEqual(['-I', '-B', '-S', '/pinned/helper']);
});
