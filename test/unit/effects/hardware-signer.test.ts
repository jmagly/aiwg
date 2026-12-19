// Hardware uses the process state machine; all device, terminal and lock operations are synthetic.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openSync, closeSync, existsSync, copyFileSync, chmodSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { processFixture, fileDigest } from './process-signer-helpers.js';
import { processSignerProvider, type HardwareProvider } from '../../../src/effects/process-signer.js';
import { signVerifiedBytes } from '../../../src/effects/keys.js';
const state = vi.hoisted(() => ({ mode: 'good', busy: false, terminal: '', closes: 0, locks: 0, args: [] as string[], background: false, leaseReleased: false, restoreRequested: true }));
vi.mock('../../../src/effects/hardware-terminal.js', () => ({
  hardwareHelperArgs: () => state.args,
  openHardwareTerminal: () => {
    if (state.terminal) throw new Error(state.terminal);
    const fd = openSync('/dev/null', 'r+'); return { fd, pgid: 1, check() { if (state.background) throw new Error('HARDWARE_FOREGROUND_TERMINAL_REQUIRED'); }, watchExit() {}, close(restoreState = true) { state.restoreRequested = restoreState; state.closes++; closeSync(fd); } };
  },
}));
vi.mock('../../../src/effects/hardware-lock.js', () => ({ acquireHardwareLock: () => {
  if (state.busy) throw new Error('HARDWARE_DEVICE_BUSY'); state.locks++; return Object.assign(() => { state.locks--; }, { transfer() {}, owned: () => !state.leaseReleased });
} }));
let fixture: ReturnType<typeof processFixture>;
let hardware: HardwareProvider;
let tool: ReturnType<typeof processFixture>['tool'];
function provider(overrides: any = {}, options: any = {}) {
  return processSignerProvider({ ...hardware, ...overrides }, { tool, hardware: { module: tool, lane: 'approval' }, ...options });
}
beforeEach(() => {
  state.background = false; state.leaseReleased = false; state.restoreRequested = true; fixture = processFixture(); tool = fixture.tool; state.busy = false; state.terminal = ''; state.closes = 0; state.locks = 0;
  const wrapper = join(dirname(fixture.fixture), 'piv-signer.mjs');
  copyFileSync('test/fixtures/effects/piv-signer.mjs', wrapper);
  chmodSync(wrapper, 0o600);
  tool.dependencies.push({ path: wrapper, digest: fileDigest(wrapper) });
  state.args = [wrapper, ...fixture.record().args.slice(1)];
  hardware = { id: 'piv', kind: 'hardware', toolRef: tool.id, moduleRef: tool.id, serial: '12345678', slot: '9c',
    protocol: 'aiwg-signer.v1', maxMessageBytes: 1024, pinPolicy: 'always', touchPolicy: 'always', interaction: 'required',
    publicSpkiDer: fixture.record().publicSpkiDer, qualification: null, escrowLocations: [] };
});
afterEach(() => { vi.restoreAllMocks(); fixture.cleanup(); });
it('signs exact raw bytes once, completes cleanly, and releases the terminal and lock', async () => {
  const signer = await provider().load();
  expect(signer.interaction).toBe('required'); expect(state.locks).toBe(1);
  await signVerifiedBytes(signer, Buffer.alloc(1024, 42), signer);
  expect(state.locks).toBe(0); expect(state.closes).toBe(1);
  await expect(signer.sign(Buffer.from('again'))).rejects.toThrow('STATE'); await signer.dispose();
});
it.each(['CANCELLED', 'PIN_INVALID', 'PIN_LOCKED', 'DEVICE_MISSING', 'TIMEOUT', 'KEY_MISMATCH'])(
  'refuses %s with no sign/PIN dispatch, replay or leaked output', async code => {
    state.args = [state.args[0], ...fixture.record(`error-${code}`).args.slice(1)];
    await expect(provider().load()).rejects.toThrow(code);
    expect(existsSync(join(fixture.directory, 'dispatched'))).toBe(false); expect(state.locks).toBe(0);
  });
it.each(['POLICY_MISMATCH', 'APPROVAL_LANE_REQUIRED'])('checks %s before opening a terminal', async reason => {
  const input = reason === 'POLICY_MISMATCH' ? provider({ pinPolicy: 'once' }) : provider({}, { hardware: undefined });
  await expect(input.load().then(async signer => { await signer.dispose(); return signer; })).rejects.toThrow(reason); expect(state.closes).toBe(0); expect(state.locks).toBe(0);
});
it.each(['touchPolicy', 'interaction', 'serial', 'slot'])('refuses invalid public %s before launch', async field => {
  await expect(provider({ [field]: 'invalid' }).load().then(async signer => { await signer.dispose(); return signer; })).rejects.toThrow('POLICY_MISMATCH');
  expect(state.closes).toBe(0);
});
it.each(['no tty', 'not foreground', 'unsupported check'])('refuses %s and releases the device lock', async reason => {
  state.terminal = `HARDWARE_FOREGROUND_TERMINAL_REQUIRED: ${reason}`;
  await expect(provider().load()).rejects.toThrow('HARDWARE_FOREGROUND_TERMINAL_REQUIRED'); expect(state.locks).toBe(0);
});
it('refuses a busy device without opening a terminal or queueing', async () => {
  state.busy = true; await expect(provider().load()).rejects.toThrow('HARDWARE_DEVICE_BUSY'); expect(state.closes).toBe(0);
});
it('refuses oversize PAE before sign or PIN dispatch', async () => {
  const signer = await provider().load();
  await expect(signer.sign(Buffer.alloc(1025))).rejects.toThrow('MESSAGE_TOO_LARGE');
  expect(existsSync(join(fixture.directory, 'dispatched'))).toBe(false); expect(state.locks).toBe(0);
});
it.each(['wrong-signature', 'extra-output', 'nonzero', 'bad-utf8', 'duplicate', 'raise-cap', 'sign-keyid', 'stderr-overflow'])(
  'refuses hardware %s through the common verified protocol path', async mode => {
    state.args = [state.args[0], ...fixture.record(mode).args.slice(1)];
    await expect((async () => { const signer = await provider().load(); try { await signVerifiedBytes(signer, Buffer.from('compact PAE'), signer); } finally { await signer.dispose(); } })()).rejects.toBeDefined();
    expect(state.locks).toBe(0);
  });
it('discards late results on cancel and uses bounded group cleanup', async () => {
  state.args = [state.args[0], ...fixture.record('late').args.slice(1)]; const abort = new AbortController();
  const signer = await provider().load(); const result = signer.sign(Buffer.from('PAE'), { signal: abort.signal });
  setTimeout(() => abort.abort(), 50); await expect(result).rejects.toThrow('CANCELLED');
  await signer.dispose(); expect(state.locks).toBe(0);
});

it('H17 rechecks foreground after describe and before sign dispatch', async () => {
  const signer = await provider().load(); state.background = true;
  try { await expect(signer.sign(Buffer.from('PAE'))).rejects.toThrow('HARDWARE_FOREGROUND_TERMINAL_REQUIRED'); }
  finally { await signer.dispose(); }
  expect(existsSync(join(fixture.directory, 'dispatched'))).toBe(false); expect(state.locks).toBe(0);
});

it('does not restore an old terminal snapshot after the helper released its lease', async () => {
  const signer = await provider().load(); state.leaseReleased = true;
  await signer.dispose(); expect(state.restoreRequested).toBe(false);
});

it('refuses a lost lease before sign dispatch', async () => {
  const signer = await provider().load(); state.leaseReleased = true;
  try { await expect(signer.sign(Buffer.from('PAE'))).rejects.toThrow('CANCELLED'); }
  finally { await signer.dispose(); }
  expect(existsSync(join(fixture.directory, 'dispatched'))).toBe(false); expect(state.locks).toBe(0);
});
