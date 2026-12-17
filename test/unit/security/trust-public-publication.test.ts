// Authoring enforces private parent rules; public verification state permits shared staging modes.
import * as fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { publishPublicFile } from '../../../src/security/trust-public-io.js';
import { createPublicState, updatePublicState } from '../../../src/security/trust-public-state.js';
import { runtime } from '../../../src/effects/host-registry/runtime.mjs';
import { bootstrapTrustRoot, sha256 } from '../../../src/security/artifact-trust.js';
import { legacyTrust } from '../../fixtures/effects/authorization-trust-legacy.js';

let home: string;
beforeEach(() => { home = fs.mkdtempSync(join(tmpdir(), 'public-publication-')); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(home, { recursive: true, force: true }); });
const output = () => join(home, 'out.json');
const state = () => { const f = legacyTrust('ed25519'); return bootstrapTrustRoot(f.bytes, sha256(f.bytes)).state; };

it('refuses a symlink followed by .. before checking or opening a different publication parent', () => {
  const unsafe = join(home, 'unsafe'), user = join(home, 'user');
  fs.mkdirSync(unsafe); fs.chmodSync(unsafe, 0o777); fs.mkdirSync(join(unsafe, 'child'));
  fs.mkdirSync(user, { mode: 0o700 }); fs.symlinkSync(join(unsafe, 'child'), join(user, 'link'));
  const raw = `${user}/link/../out.json`;
  expect(() => publishPublicFile(raw, Buffer.from('public'))).toThrow('Unsafe public output parent');
  expect(fs.existsSync(join(unsafe, 'out.json'))).toBe(false);
  expect(fs.existsSync(join(user, 'out.json'))).toBe(false);
});

it.each([0o775, 0o777])('authoring refuses writable parent mode %s', mode => {
  fs.chmodSync(home, mode);
  expect(() => publishPublicFile(output(), Buffer.from('public'))).toThrow('Unsafe public output parent');
  expect(fs.existsSync(output())).toBe(false);
});
it('public state creation and update archive work in 0775 staging directories', () => {
  fs.chmodSync(home, 0o775);
  createPublicState(output(), state());
  const archive = join(home, 'archive'); fs.mkdirSync(archive); fs.chmodSync(archive, 0o775);
  const before = fs.readFileSync(output());
  updatePublicState(output(), state(), archive, false);
  expect(fs.readFileSync(join(archive, `${sha256(before)}-artifact-trust-state.json`))).toEqual(before);
  expect(fs.statSync(output()).mode & 0o777).toBe(0o600);
});
it.each(['symlink', 'hardlink', 'noncanonical'] as const)('public state refuses %s targets', kind => {
  const original = join(home, 'original.json'); fs.writeFileSync(original, 'unchanged');
  let target = output();
  if (kind === 'symlink') fs.symlinkSync(original, target);
  if (kind === 'hardlink') fs.linkSync(original, target);
  if (kind === 'noncanonical') target = `${home}/../${home.split('/').at(-1)}/out.json`;
  expect(() => createPublicState(target, state())).toThrow();
  expect(fs.readFileSync(original, 'utf8')).toBe('unchanged');
});

// Synthetic ownership makes these tests exercise the non-root account rules even in root CI.
function ownership(mode: 'root-sticky' | 'user-sticky' | 'root-below-user') {
  const uid = 12345; vi.spyOn(process, 'getuid').mockReturnValue(uid);
  const lstat = runtime.fs.lstatSync;
  vi.spyOn(runtime.fs, 'lstatSync').mockImplementation((path, ...options) => {
    const st = lstat(path, ...options), name = String(path);
    return new Proxy(st, { get(target, key) {
      if (key === 'uid') return name === home ? uid : name === join(home, 'child') && mode === 'user-sticky' ? uid : 0;
      if (key === 'mode' && name === join(home, 'child')) return (target.mode & ~0o7777) | (mode === 'root-below-user' ? 0o755 : 0o1777);
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
    } });
  });
}
it.each(['root-sticky', 'user-sticky', 'root-below-user'] as const)('publication ownership: %s', kind => {
  fs.mkdirSync(join(home, 'child')); ownership(kind);
  const file = join(home, 'child', 'public');
  if (kind === 'root-sticky') {
    publishPublicFile(file, Buffer.from('public'));
    expect(fs.readFileSync(file, 'utf8')).toBe('public'); expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  } else {
    expect(() => publishPublicFile(file, Buffer.from('public'))).toThrow('Unsafe public output parent');
    expect(fs.existsSync(file)).toBe(false);
  }
});

it('removes the partial publication when the Public output parent changed recheck fails', () => {
  const lstat = runtime.fs.lstatSync; let observations = 0;
  vi.spyOn(runtime.fs, 'lstatSync').mockImplementation((path, ...options) => {
    const st = lstat(path, ...options);
    if (String(path) === home && ++observations === 3) fs.chmodSync(home, 0o755);
    return String(path) === home ? lstat(path, ...options) : st;
  });
  expect(() => publishPublicFile(output(), Buffer.from('public'))).toThrow('Public output parent changed');
  expect(observations).toBe(3); expect(fs.existsSync(output())).toBe(false);
});

it('public state resolves a symlinked parent for creation, update and archive', () => {
  const real = join(home, 'real'), alias = join(home, 'alias'); fs.mkdirSync(real); fs.symlinkSync(real, alias);
  const target = join(alias, 'state.json'); createPublicState(target, state());
  const before = fs.readFileSync(join(real, 'state.json'));
  const archive = join(alias, 'archive'); fs.mkdirSync(archive);
  const detail = updatePublicState(target, state(), archive, false);
  expect(detail!.stateFile).toBe(join(real, 'state.json'));
  expect(fs.readFileSync(join(real, 'archive', `${sha256(before)}-artifact-trust-state.json`))).toEqual(before);
});
it('public state refuses a ..-after-symlink path before it can escape into an unchecked parent', () => {
  const unsafe = join(home, 'unsafe'), user = join(home, 'user');
  fs.mkdirSync(unsafe); fs.chmodSync(unsafe, 0o777); fs.mkdirSync(join(unsafe, 'child')); fs.mkdirSync(user);
  fs.symlinkSync(join(unsafe, 'child'), join(user, 'link'));
  expect(() => createPublicState(`${user}/link/../state.json`, state())).toThrow('Unsafe public output parent');
  expect(fs.existsSync(join(unsafe, 'state.json'))).toBe(false); expect(fs.existsSync(join(user, 'state.json'))).toBe(false);
});
it('public state refuses a 0777 non-sticky parent', () => {
  fs.chmodSync(home, 0o777);
  expect(() => createPublicState(output(), state())).toThrow('Unsafe public output parent');
  expect(fs.existsSync(output())).toBe(false);
});
it.each(['foreign', 'root-sticky'] as const)('public state parent ownership: %s', kind => {
  const lstat = runtime.fs.lstatSync;
  vi.spyOn(runtime.fs, 'lstatSync').mockImplementation((path, ...options) => {
    const stat = lstat(path, ...options);
    if (String(path) !== home) return stat;
    return new Proxy(stat, { get(target, key) {
      if (key === 'uid') return kind === 'foreign' ? process.getuid!() + 1 : 0;
      if (key === 'mode') return (target.mode & ~0o7777) | (kind === 'foreign' ? 0o755 : 0o1777);
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
    } });
  });
  if (kind === 'foreign') {
    expect(() => createPublicState(output(), state())).toThrow('Unsafe public output parent');
    expect(fs.existsSync(output())).toBe(false);
  } else { createPublicState(output(), state()); expect(fs.statSync(output()).isFile()).toBe(true); }
});
it('state publication detects a hardlink added after its exclusive open', () => {
  const fstat = runtime.fs.fstatSync, alias = join(home, 'hardlink.json'); let linked = false;
  vi.spyOn(runtime.fs, 'fstatSync').mockImplementation((fd, ...options) => {
    if (!linked) { fs.linkSync(output(), alias); linked = true; }
    return fstat(fd, ...options);
  });
  expect(() => createPublicState(output(), state())).toThrow('Public output changed');
  expect(linked).toBe(true); expect(fs.existsSync(output())).toBe(false);
  expect(fs.existsSync(alias)).toBe(true);
});

it('public state refuses a parent swapped between the final check and rename', () => {
  const parent = join(home, 'staging'), displaced = join(home, 'displaced'), archive = join(home, 'archive');
  fs.mkdirSync(parent); fs.mkdirSync(archive);
  const target = join(parent, 'state.json'), original = state(); createPublicState(target, original);
  const before = fs.readFileSync(target), next = { ...original, trustedTime: '2026-12-18T00:00:00Z' };
  const rename = runtime.fs.renameSync;
  vi.spyOn(runtime.fs, 'renameSync').mockImplementation((from, to) => {
    // Move the temporary too: rename still succeeds but targets a different parent inode.
    fs.renameSync(parent, displaced); fs.mkdirSync(parent);
    fs.renameSync(String(from).replace(parent, displaced), from);
    fs.writeFileSync(target, before, { mode: 0o600 });
    return rename(from, to);
  });
  expect(() => updatePublicState(target, next, archive, false)).toThrow('Public output parent changed');
  expect(fs.readFileSync(join(displaced, 'state.json'))).toEqual(before);
});
it.each(['inode', 'bytes'] as const)('public state refuses a rename whose target has different %s', kind => {
  const archive = join(home, 'archive'); fs.mkdirSync(archive); createPublicState(output(), state());
  const rename = runtime.fs.renameSync;
  vi.spyOn(runtime.fs, 'renameSync').mockImplementation((from, to) => {
    rename(from, to);
    if (kind === 'inode') { const bytes = fs.readFileSync(to); fs.renameSync(to, join(home, 'displaced')); fs.writeFileSync(to, bytes, { mode: 0o600 }); }
    else fs.appendFileSync(to, ' ');
  });
  expect(() => updatePublicState(output(), state(), archive, false)).toThrow('Public output changed');
});
it('public state checks parent safety before rename and leaves the old target intact', () => {
  const archive = join(home, 'archive'); fs.mkdirSync(archive); createPublicState(output(), state());
  const before = fs.readFileSync(output()), fstat = runtime.fs.fstatSync;
  let observations = 0;
  vi.spyOn(runtime.fs, 'fstatSync').mockImplementation((fd, ...options) => {
    const stat = fstat(fd, ...options);
    // Archive publication is first; change safety after the temporary's own parent recheck.
    if (++observations === 2) fs.chmodSync(home, 0o777);
    return stat;
  });
  const rename = vi.spyOn(runtime.fs, 'renameSync');
  expect(() => updatePublicState(output(), { ...state(), trustedTime: '2026-12-18T00:00:00Z' }, archive, false)).toThrow('Unsafe public output parent');
  expect(rename).not.toHaveBeenCalled(); expect(fs.readFileSync(output())).toEqual(before);
});
