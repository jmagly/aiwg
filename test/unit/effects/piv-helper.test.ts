// Execute the Python helper with fake vendor/terminal siblings; never load a real module or PCSC.
import { beforeEach, afterEach, expect, it } from 'vitest';
import { copyFileSync, mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { childTempEnv } from '../../helpers/child-temp-env.mjs';
let directory: string;
const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.alloc(32, 1)]).toString('base64');
const keyid = `sha256:${createHash('sha256').update(Buffer.from(spki, 'base64')).digest('hex')}`;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'piv-python-'));
  copyFileSync('tools/security/piv/piv-signer.py', join(directory, 'piv-signer.py'));
  writeFileSync(join(directory, 'piv-terminal.py'), `from contextlib import contextmanager
from pathlib import Path
root=Path(__file__).parent
def terminal_identity(): pass
def signals(): pass
def release_lock(_): pass
def require_lock(_): pass
def guard(*_):
 if (root/'background').exists(): raise ValueError('CANCELLED')
@contextmanager
def pin(*_):
 with (root/'pins').open('a') as f: f.write('one\\n')
 yield bytearray(b'fixture')
`);
  writeFileSync(join(directory, 'piv-pkcs11.py'), `from pathlib import Path
root=Path(__file__).parent
class Piv:
 def __init__(self,*args): self.spki=bytes.fromhex('302a300506032b6570032100')+bytes([1])*32
 def sign(self,data,secret,guard):
  guard()
  (root/'signed').write_bytes(data)
  if (root/'error').exists(): raise ValueError((root/'error').read_text())
  return bytes([2])*64
 def close(self): pass
`);
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));
function messages(size = 32, sign: any = {}) {
  return [{ v: 1, id: randomUUID(), op: 'describe', config: { serial: '12345678', slot: '9c', protocol: 'aiwg-signer.v1',
    maxMessageBytes: 1024, pinPolicy: 'always', touchPolicy: 'always', publicSpkiDer: spki, terminalFd: 3, terminalPgid: 1, lockPath: '/fixture.lock', deadlineMs: Date.now() + 90000 } },
  { v: 1, id: randomUUID(), op: 'sign', keyid, bytes: Buffer.alloc(size, 42).toString('base64'), interactionAllowed: true, ...sign }];
}
function run(input: any[]) {
  return spawnSync('/usr/bin/python3', [join(directory, 'piv-signer.py'), '/fake/libykcs11.so', '/fake/ykman'],
    { env: childTempEnv(), encoding: 'utf8', input: input.map(m => typeof m === 'string' ? m : JSON.stringify(m)).join('\n') + '\n', timeout: 3000 });
}
it('describes without PIN, then signs at the exact 1024-byte boundary with one terminal PIN', () => {
  const input = messages(1024), result = run(input), output = result.stdout.trim().split('\n').map(s => JSON.parse(s));
  expect(result.status).toBe(0); expect(result.stderr).toBe('');
  expect(output[0].result).toMatchObject({ publicKey: spki, interaction: 'required', maxMessageBytes: 1024 });
  expect(output[1].result.signature).toBe(Buffer.alloc(64, 2).toString('base64'));
  expect(readFileSync(join(directory, 'pins'), 'utf8')).toBe('one\n'); expect(readFileSync(join(directory, 'signed'))).toEqual(Buffer.alloc(1024, 42));
  expect(result.stdout).not.toContain('fixture');
});
it.each(['CANCELLED', 'PIN_INVALID', 'PIN_LOCKED', 'DEVICE_MISSING', 'TIMEOUT', 'KEY_MISMATCH'])(
  'maps %s without backend text or PIN retry', code => {
    writeFileSync(join(directory, 'error'), code);
    const result = run(messages()); expect(result.status).toBe(1); expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout.trim().split('\n').at(-1)!)).toMatchObject({ ok: false, error: { code } });
    expect(readFileSync(join(directory, 'pins'), 'utf8')).toBe('one\n');
  });
it.each(['oversize', 'interaction', 'key', 'policy', 'unknown-field', 'duplicate', 'invalid-base64', 'bool-version', 'invalid-spki', 'describe-spki', 'pgid-zero', 'pgid-bool', 'relative-lock'])(
  'refuses %s before PIN', mode => {
    const input: any[] = messages(mode === 'oversize' ? 1025 : 32);
    if (mode === 'interaction') input[1].interactionAllowed = false;
    if (mode === 'key') input[1].keyid = 'wrong';
    if (mode === 'policy') input[0].config.touchPolicy = 'cached';
    if (mode === 'unknown-field') input[1].PIN = 'SECRET_CANARY';
    if (mode === 'duplicate') input[0] = JSON.stringify(input[0]).replace('"v":1', '"v":1,"\\u0076":1');
    if (mode === 'invalid-base64') input[1].bytes = 'AAAA=';
    if (mode === 'bool-version') input[0].v = true;
    if (mode === 'pgid-zero') input[0].config.terminalPgid = 0;
    if (mode === 'pgid-bool') input[0].config.terminalPgid = true;
    if (mode === 'relative-lock') input[0].config.lockPath = 'relative';
    if (mode === 'invalid-spki') input[0].config.publicSpkiDer = 'AAAA';
    if (mode === 'describe-spki') input[0].config.publicSpkiDer = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.alloc(32, 3)]).toString('base64');
    const result = run(input); expect(result.status).toBe(1); expect(result.stderr).toBe('');
    expect(existsSync(join(directory, 'pins'))).toBe(false); expect(result.stdout).not.toContain('SECRET_CANARY');
  });
it('rejects a second operation and does not cache PIN or session', () => {
  const input = messages(); const result = run([...input, input[1]]);
  expect(result.status).toBe(1); expect(readFileSync(join(directory, 'pins'), 'utf8')).toBe('one\n');
});
it.each(['type', 'device', 'isatty', 'foreground', 'unsupported'])('native terminal refuses %s without device/PIN access', mode => {
  const path = resolve('tools/security/piv/piv-terminal.py');
  const code = `import importlib.util,os,stat,types
spec=importlib.util.spec_from_file_location('terminal',${JSON.stringify(path)})
m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
mode=${JSON.stringify(mode)}
os.fstat=lambda _:types.SimpleNamespace(st_mode=stat.S_IFREG if mode=='type' else stat.S_IFCHR,st_rdev=6 if mode=='device' else 5)
os.stat=lambda _:types.SimpleNamespace(st_rdev=5)
os.isatty=lambda _:mode!='isatty'
def group(_):
 if mode=='unsupported': raise OSError()
 return os.getpgrp()+1 if mode=='foreground' else os.getpgrp()
os.tcgetpgrp=group
try:
 if mode in ['foreground','unsupported']: m.foreground()
 else: m.terminal_identity()
except (ValueError,OSError): pass
else: raise AssertionError('guard removed')
`;
  const result = spawnSync('/usr/bin/python3', ['-B', '-c', code], { env: childTempEnv(), encoding: 'utf8', timeout: 3000 });
  expect(result.status, result.stderr).toBe(0);
});

it('rechecks terminal ownership between completing PIN entry and login', () => {
  writeFileSync(join(directory, 'background'), 'foreground changed after PIN');
  const result = run(messages()); expect(result.status).toBe(1);
  expect(JSON.parse(result.stdout.trim().split('\n').at(-1)!)).toMatchObject({ error: { code: 'CANCELLED' } });
  expect(existsSync(join(directory, 'signed'))).toBe(false);
});
