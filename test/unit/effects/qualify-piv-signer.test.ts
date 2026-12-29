// Grammar, headless refusal, measured 5.7.1 capability and secret-free evidence use only fake local tools.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parsePivArguments, qualifyPiv, PIV_HELP } from '../../../tools/security/qualify-piv-signer.mjs';
import { validateShape } from '../../../src/effects/host-registry/schema.mjs';
import { generateKeyPairSync } from 'node:crypto';
import { PHASES } from '../../../tools/security/piv/qualification-run.mjs';
let directory: string;
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'piv-report-')); });
afterEach(() => { rmSync(directory, { recursive: true, force: true }); });
const args = () => ['--workspace', '/fixture/workspace', '--device-serial', '12345678', '--root-slot', '9a', '--approval-slot', '9c',
  '--evidence-dir', directory, '--operator', 'fixture operator', '--interactive'];
it.each(['--pin', '--puk', '--management-key', '--provider', '--slot', '--output', '--algorithm', '--unknown'])(
  'refuses unknown or credential flag %s before device access', flag => expect(() => parsePivArguments([...args(), flag, 'SECRET_CANARY'])).toThrow('PIV_ARGUMENTS_INVALID'));
it.each(['workspace', 'device-serial', 'root-slot', 'approval-slot', 'evidence-dir', 'operator', 'interactive'])(
  'refuses missing %s', name => {
    const input = args(), index = input.indexOf('--' + name); input.splice(index, name === 'interactive' ? 1 : 2);
    expect(() => parsePivArguments(input)).toThrow('PIV_INTERACTIVE_ARGUMENTS_REQUIRED');
  });
it.each(['missing-value', 'relative', 'duplicate', 'same-slot', 'flag-as-value', 'secret-label'])(
  'refuses malformed %s', mode => {
    const input = args();
    if (mode === 'missing-value') input.push('--operator');
    if (mode === 'relative') input[1] = 'relative';
    if (mode === 'duplicate') input.push('--interactive');
    if (mode === 'same-slot') input[7] = '9a';
    if (mode === 'flag-as-value') input[1] = '--invalid';
    if (mode === 'secret-label') input[11] = 'secret\nline';
    expect(() => parsePivArguments(input)).toThrow();
  });
it('help names Linux user setup, dedicated directories, slots and manual operator requirements', () => {
  expect(parsePivArguments(['--help'])).toEqual({ help: true });
  for (const text of ['normal non-root Linux account', 'slot 9a: P-256', 'slot 9c: Ed25519', 'PIN Always, touch Always', '5.7.1', 'libykcs11']) expect(PIV_HELP).toContain(text);
  expect(parsePivArguments([...args(), '--test-wrong-pin-once'])['test-wrong-pin-once']).toBe(true);
});
it('headless refusal happens before device or module access and writes no evidence', async () => {
  const run = vi.fn(), module = vi.fn();
  await expect(qualifyPiv(parsePivArguments(args()), { account: () => ({}), workspace: () => {}, terminal: () => { throw new Error('NO_TTY'); }, run, module })).rejects.toThrow('NO_TTY');
  expect(run).not.toHaveBeenCalled(); expect(module).not.toHaveBeenCalled();
});
it('records no-device preflight as blocked and every following phase not-run with no backend secret', async () => {
  const result = await qualifyPiv(parsePivArguments(args()), { account: () => ({}), workspace: () => {}, terminal: () => {}, run: () => ({ status: 1, stdout: 'SECRET_CANARY_PIN=123456 PUK=87654321' }) });
  expect(result.report.host).toBe(hostname().split('.')[0]);
  expect(result.exitCode).toBe(2); expect(result.report.phases.map((p: any) => p.id)).toEqual(PHASES);
  expect(result.report.phases[0]).toMatchObject({ status: 'blocked', reason: 'DEVICE_MISSING' });
  expect(result.report.phases.slice(1).every((p: any) => p.status === 'not-run')).toBe(true);
  expect(readFileSync(result.path, 'utf8')).not.toMatch(/SECRET_CANARY|123456|87654321/);
  expect(validateShape('hardwareReport', result.report)).toBe(result.report);
});
// Verbatim `ykman piv keys info` output from ykman 5.8.0 on a YubiKey 5 NFC (5.7.1), titan 2026-12-21.
const YKMAN_58_KEYS_INFO = (slot: '9a' | '9c') => slot === '9a'
  ? 'Key slot:               9A (AUTHENTICATION)\nAlgorithm:              ECCP256\nOrigin:                 GENERATED\nPIN required for use:   ALWAYS\nTouch required for use: ALWAYS\n'
  : 'Key slot:               9C (SIGNATURE)\nAlgorithm:              ED25519\nOrigin:                 GENERATED\nPIN required for use:   ALWAYS\nTouch required for use: ALWAYS\n';
it.each([
  ['ykman 5.8 labels', (slot: '9a' | '9c') => YKMAN_58_KEYS_INFO(slot), 'passed'],
  ['older policy labels', (slot: '9a' | '9c') => `Algorithm: ${slot === '9a' ? 'ECCP256' : 'ED25519'}\nPIN policy: ALWAYS\nTouch policy: ALWAYS\n`, 'passed'],
  ['ykman 5.8 PIN ONCE', (slot: '9a' | '9c') => YKMAN_58_KEYS_INFO(slot).replace('PIN required for use:   ALWAYS', 'PIN required for use:   ONCE'), 'blocked'],
  ['ykman 5.8 touch CACHED', (slot: '9a' | '9c') => YKMAN_58_KEYS_INFO(slot).replace('Touch required for use: ALWAYS', 'Touch required for use: CACHED'), 'blocked'],
] as const)('preflight reads real ykman slot metadata: %s', async (_name, keysInfo, status) => {
  const result = await qualifyPiv(parsePivArguments(args()), { account: () => ({}), workspace: () => {}, terminal: () => {}, module: () => '/lib/libykcs11.so', run: (_path: string, argv: string[]) => {
    if (argv.includes('--probe')) return { status: 0, stdout: JSON.stringify({ algorithm: 'ed25519', pinPolicy: 'always', touchPolicy: 'always', publicKey: generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).toString('base64') }) };
    if (argv.includes('keys')) return { status: 0, stdout: keysInfo(argv.at(-1) as '9a' | '9c') };
    return { status: 0, stdout: 'Device type: YubiKey 5 NFC\nSerial number: 31194980\nFirmware version: 5.7.1\n' };
  } });
  expect(result.report.phases[0].status).toBe(status);
  if (status === 'blocked') expect(result.report.phases[0].reason).toBe('ALGORITHM_OR_POLICY_MISMATCH');
});
it('measures 5.7.1 Ed25519 without a firmware threshold; unrun manual cases keep the gate blocked', async () => {
  const calls: string[][] = [];
  const result = await qualifyPiv(parsePivArguments(args()), { account: () => ({}), workspace: () => {}, terminal: () => {}, module: () => '/lib/libykcs11.so', run: (_path: string, argv: string[]) => {
    calls.push(argv);
    if (argv.includes('--probe')) return { status: 0, stdout: JSON.stringify({ algorithm: 'ed25519', pinPolicy: 'always', touchPolicy: 'always', publicKey: generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).toString('base64') }) };
    if (argv.includes('keys')) return { status: 0, stdout: `Algorithm: ${argv.at(-1) === '9a' ? 'ECCP256' : 'ED25519'}\nPIN required for use:   ALWAYS\nTouch required for use: ALWAYS\n` };
    return { status: 0, stdout: 'Device type: YubiKey 5 NFC\nFirmware version: 5.7.1\n' };
  } });
  expect(result.report.phases[0].status).toBe('passed'); expect(result.report.device?.firmware).toBe('5.7.1');
  expect(result.exitCode).toBe(2); expect(result.report.operatorAccepted).toBe(false);
  expect(calls.flat().join(' ')).not.toMatch(/generate|reset|import|verify-pin|sign$/);
});
