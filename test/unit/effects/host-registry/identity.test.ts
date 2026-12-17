import { accountContext } from '../../../../src/effects/host-registry/account-context.mjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { runtime } from '../../../../src/effects/host-registry/runtime.mjs';
import { IDENTITY_KINDS, realVolumeKind } from '../../../helpers/real-volume-kind.mjs';
import { directoryIdentity, sameDirectoryIdentity, macOsVolume } from '../../../../src/effects/host-registry/identity.mjs';
let root: string, originalFs: typeof runtime.fs, platform: typeof runtime.platform, exec: typeof runtime.exec, volume: typeof runtime.volume;
const uuid = '12345678-1234-4234-8234-123456789abc';
beforeEach(() => { root = fs.mkdtempSync(join(tmpdir(), 'registry-identity-')); originalFs = runtime.fs; platform = runtime.platform; exec = runtime.exec; runtime.platform = () => 'linux'; volume = runtime.volume; runtime.volume = undefined; });
afterEach(() => { runtime.fs = originalFs; runtime.platform = platform; runtime.exec = exec; runtime.volume = volume; fs.rmSync(root, { recursive: true, force: true }); });
function syntheticExt4(kind = 'ext4') {
  const st = fs.statSync(root, { bigint: true });
  const dev = `${((st.dev >> 8n) & 0xfffn) | ((st.dev >> 32n) & 0xfffff000n)}:${(st.dev & 0xffn) | ((st.dev >> 12n) & 0xffffff00n)}`;
  const udev = `/run/udev/data/b${dev}`;
  runtime.fs = { ...originalFs,
    readdirSync(path: string, ...args: any[]) { return path === '/run/udev/data' ? [`b${dev}`] : originalFs.readdirSync(path, ...args); },
    readFileSync(path: string, ...args: any[]) {
      if (path === '/proc/self/mountinfo') return `1 0 ${dev} / ${root} rw - ${kind} /dev/fixture rw\n`;
      if (path === udev) return `E:ID_FS_UUID=${uuid}\nS:disk/by-uuid/${uuid}\nE:DEVNAME=/dev/fixture\n`;
      return originalFs.readFileSync(path, ...args);
    },
    lstatSync(path: string, ...args: any[]) {
      if (path === udev) return { isFile: () => true, uid: 0, mode: 0o644, size: 100 };
      if (path === `/dev/disk/by-uuid/${uuid}`) return { isSymbolicLink: () => true, uid: 0 };
      return originalFs.lstatSync(path, ...args);
    },
    readlinkSync(path: string, ...args: any[]) { return path.startsWith('/dev/disk/by-uuid/') ? '../../fixture' : originalFs.readlinkSync(path, ...args); },
  };
}
// Container CI roots are overlayfs, which the product refuses; hosts must produce a real identity.
function realRefusesOverlay() {
  const kind = realVolumeKind(root);
  if (kind === 'overlay') {
    expect(() => directoryIdentity(root, { ...accountContext(), allowTmpfs: true })).toThrow('FS_OVERLAY_UNSUPPORTED');
    return true;
  }
  expect(IDENTITY_KINDS).toContain(kind);
  return false;
}
describe('opened directory identities (unit OS metadata seam)', () => {
  it('binds actual inode/birth time and detects delete/recreate', () => {
    syntheticExt4();
    const directory = join(root, 'workspace'); fs.mkdirSync(directory);
    const before = directoryIdentity(directory);
    expect(before).toMatchObject({ filesystemProfile: 'linux-ext4-v1', filesystemUuid: uuid });
    expect(BigInt(before.inode)).toBeGreaterThan(0n);
    expect(BigInt(before.birthtimeNs)).toBeGreaterThan(0n);
    fs.rmdirSync(directory); fs.mkdirSync(directory);
    expect(sameDirectoryIdentity(before, directoryIdentity(directory))).toBe(false);
  });
  it('uses real inode/birthtime on a temporary volume (tmpfs identity is explicitly synthetic)', () => {
    // Keep the real ext4 path when available; explicitly permit a synthetic identity on tmpfs.
    runtime.fs = originalFs;
    if (realRefusesOverlay()) return;
    const before = directoryIdentity(root, { ...accountContext(), allowTmpfs: true });
    expect(before.filesystemProfile).toBe('linux-ext4-v1');
    const child = join(root, 'replacement'); fs.mkdirSync(child); const initial = directoryIdentity(child, { ...accountContext(), allowTmpfs: true });
    fs.rmdirSync(child); fs.mkdirSync(child);
    expect(sameDirectoryIdentity(initial, directoryIdentity(child, { ...accountContext(), allowTmpfs: true }))).toBe(false);
  });
  it('checks the same identity outside a namespace on the normal account without registry access', () => {
    expect(userInfo().uid).toBe(process.getuid());
    expect(fs.readFileSync('/proc/self/uid_map', 'utf8').trim().split(/\s+/).join(' ')).toBe('0 0 4294967295');
    runtime.fs = fs;
    if (realRefusesOverlay()) return;
    const identity = directoryIdentity(root, { ...accountContext(), allowTmpfs: true });
    expect(identity.filesystemProfile).toBe('linux-ext4-v1');
    expect(identity.filesystemUuid).toMatch(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
    expect(BigInt(identity.inode)).toBe(fs.statSync(root, { bigint: true }).ino);
    expect(BigInt(identity.birthtimeNs)).toBeGreaterThan(0n);
  });
  it('permits workspace symlink spelling but records canonical path', () => {
    syntheticExt4(); fs.mkdirSync(join(root, 'actual')); fs.symlinkSync(join(root, 'actual'), join(root, 'alias'));
    expect(directoryIdentity(join(root, 'alias')).path).toBe(join(root, 'actual'));
  });
  it.each([['tmpfs', 'FS_TMPFS_UNSUPPORTED'], ['btrfs', 'FS_BTRFS_SUBVOLUME_UNSUPPORTED'], ['overlay', 'FS_OVERLAY_UNSUPPORTED'], ['nfs', 'FS_NETWORK_UNSUPPORTED'], ['cifs', 'FS_NETWORK_UNSUPPORTED'], ['zfs', 'FS_PROFILE_UNSUPPORTED']])('refuses %s', (kind, code) => {
    syntheticExt4(kind);
    expect(() => directoryIdentity(root, { ...accountContext(), allowTmpfs: false })).toThrow(code);
  });
  it('allows synthetic tmpfs identity only with explicit in-process test permission', () => {
    syntheticExt4('tmpfs');
    const temporary = { ...accountContext(), allowTmpfs: true };
    expect(() => directoryIdentity(root, { ...temporary, allowTmpfs: false })).toThrow('FS_TMPFS_UNSUPPORTED');
    const before = directoryIdentity(root, temporary);
    expect(before.inode).toBe(fs.statSync(root, { bigint: true }).ino.toString());
    expect(before.filesystemUuid).toMatch(/^[a-f0-9-]{36}$/);
  });
  it('refuses zero birthtime without falling back to dev/inode', () => {
    syntheticExt4(); const previous = runtime.fs;
    runtime.fs = { ...previous, fstatSync(fd: number, options: any) { const st = previous.fstatSync(fd, options); return new Proxy(st, { get: (o, k) => k === 'birthtimeNs' ? 0n : typeof o[k] === 'function' ? o[k].bind(o) : o[k] }); } };
    expect(() => directoryIdentity(root)).toThrow('FS_IDENTITY_UNAVAILABLE');
  });
  it('refuses actually missing udev evidence', () => {
    syntheticExt4(); const previous = runtime.fs;
    runtime.fs = { ...previous, lstatSync(path: string, ...args: any[]) {
      if (path.startsWith('/run/udev/data/')) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return previous.lstatSync(path, ...args);
    } };
    expect(() => directoryIdentity(root)).toThrow('FS_IDENTITY_UNAVAILABLE');
  });
  it('refuses a redirected by-uuid target and an unmounted block clone', () => {
    syntheticExt4(); const previous = runtime.fs;
    runtime.fs = { ...previous, readlinkSync: () => '../../wrong-device' };
    expect(() => directoryIdentity(root)).toThrow('FS_IDENTITY_UNAVAILABLE');
    runtime.fs = { ...previous, readdirSync: () => ['b7:7'], lstatSync(path: string, ...args: any[]) {
      if (path === '/run/udev/data/b7:7') return { isFile: () => true, uid: 0, mode: 0o644, size: 100 };
      return previous.lstatSync(path, ...args);
    }, readFileSync(path: string, ...args: any[]) {
      if (path === '/run/udev/data/b7:7') return `E:ID_FS_UUID=${uuid}\n`;
      return previous.readFileSync(path, ...args);
    } };
    expect(() => directoryIdentity(root)).toThrow('FS_IDENTITY_UNAVAILABLE');
  });
  it('checks mounted APFS device join using st_dev (including visible /Users firmlink spelling)', () => {
    const device = fs.statSync(root, { bigint: true }).dev;
    runtime.platform = () => 'darwin';
    const xml = `<?xml version="1.0"?><plist><dict><key>FilesystemType</key><string>apfs</string><key>ReadOnlyVolume</key><false/><key>DeviceLocation</key><string>Internal</string><key>DeviceIdentifier</key><string>disk3s5</string><key>DeviceNode</key><string>/dev/disk3s5</string><key>MountPoint</key><string>/System/Volumes/Data</string><key>VolumeUUID</key><string>${uuid}</string></dict></plist>`;
    runtime.exec = (file: string) => file === '/sbin/mount' ? '/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled)\n' : xml;
    runtime.fs = { ...originalFs, statSync: () => ({ dev: device }) };
    expect(macOsVolume('/Users/fixture/work', { dev: device })).toMatchObject({ filesystemUuid: uuid, filesystemProfile: 'macos-apfs-v1' });
    expect(() => macOsVolume('/Users/fixture/work', { dev: device + 1n })).toThrow('FS_APFS_IDENTITY_UNAVAILABLE');
  });
  it('refuses a bind/subvolume root and a mounted cloned filesystem UUID', () => {
    syntheticExt4(); const previous = runtime.fs;
    const mount = previous.readFileSync('/proc/self/mountinfo', 'utf8');
    runtime.fs = { ...previous, readFileSync(path: string, ...args: any[]) {
      if (path === '/proc/self/mountinfo') return mount.replace(' / ', ' /subtree ');
      return previous.readFileSync(path, ...args);
    } };
    expect(() => directoryIdentity(root)).toThrow('FS_IDENTITY_UNAVAILABLE');
    runtime.fs = { ...previous, readFileSync(path: string, ...args: any[]) {
      if (path === '/proc/self/mountinfo') return mount + '2 0 7:7 / /cloned-volume rw - ext4 /dev/clone rw\n';
      if (path === '/run/udev/data/b7:7') return 'E:ID_FS_UUID=' + uuid + '\n';
      return previous.readFileSync(path, ...args);
    }, lstatSync(path: string, ...args: any[]) {
      if (path === '/run/udev/data/b7:7') return { isFile: () => true, uid: 0, mode: 0o644, size: 100 };
      return previous.lstatSync(path, ...args);
    } };
    expect(() => directoryIdentity(root)).toThrow('FS_IDENTITY_UNAVAILABLE');
  });
  it.each(['snapshot', 'cloned-uuid'])('refuses APFS %s ambiguity', mode => {
    const xml = '<plist><dict><key>FilesystemType</key><string>apfs</string><key>ReadOnlyVolume</key><false/><key>DeviceLocation</key><string>Internal</string><key>DeviceIdentifier</key><string>disk3s5</string><key>DeviceNode</key><string>/dev/disk3s5</string><key>MountPoint</key><string>' + root + '</string><key>VolumeUUID</key><string>' + uuid + '</string>' + (mode === 'snapshot' ? '<key>APFSVolumeSnapshot</key><true/>' : '') + '</dict></plist>';
    runtime.exec = (file: string) => file === '/sbin/mount' ? '/dev/disk3s5 on ' + root + ' (apfs, local)\n' + (mode === 'cloned-uuid' ? '/dev/disk7s2 on /another (apfs, local)\n' : '') : xml;
    expect(() => macOsVolume(root, fs.statSync(root, { bigint: true }))).toThrow('FS_APFS_IDENTITY_UNAVAILABLE');
  });

});
it('A4 joins a udev bMAJOR:MINOR record without DEVNAME through kernel sysfs metadata', () => {
  syntheticExt4(); const previous = runtime.fs;
  runtime.fs = { ...previous,
    lstatSync(path: string, ...args: any[]) { return path.startsWith('/sys/dev/block/') ? { isSymbolicLink: () => true, uid: 0 } : previous.lstatSync(path, ...args); },
    readFileSync(path: string, ...args: any[]) { const value = previous.readFileSync(path, ...args); return path.startsWith('/run/udev/data/') ? String(value).replace('E:DEVNAME=/dev/fixture\n', '') : value; },
    readlinkSync(path: string, ...args: any[]) { return path.startsWith('/sys/dev/block/') ? '../../devices/virtual/block/fixture' : previous.readlinkSync(path, ...args); },
  };
  expect(directoryIdentity(root).filesystemUuid).toBe(uuid);
  runtime.fs = { ...runtime.fs, readlinkSync(path: string, ...args: any[]) { return path.startsWith('/sys/dev/block/') ? '../../devices/virtual/block/redirected' : previous.readlinkSync(path, ...args); } };
  expect(() => directoryIdentity(root)).toThrow('FS_IDENTITY_UNAVAILABLE');
});
