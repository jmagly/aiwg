// Opened-directory identity: local filesystem UUID, inode and nanosecond birth time, never st_dev alone.
import { assertLinuxVolumeUnambiguous, assertMacOsVolumeUnambiguous } from './volume-ambiguity.mjs';
import { accountContext } from './account-context.mjs';
import { resolve, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { runtime } from './runtime.mjs';
import { refuse } from './errors.mjs';
const unescapeMount = s => s.replace(/\\([0-7]{3})/g, (_, n) => String.fromCharCode(parseInt(n, 8)));
function linuxDevice(dev) {
  const major = ((dev >> 8n) & 0xfffn) | ((dev >> 32n) & 0xfffff000n);
  const minor = (dev & 0xffn) | ((dev >> 12n) & 0xffffff00n);
  return `${major}:${minor}`;
}
export function linuxVolume(path, opened, context) {
  const fs = runtime.fs;
  let mapping;
  try { mapping = fs.readFileSync('/proc/self/uid_map', 'utf8').trim().split(/\s+/); }
  catch { refuse('REGISTRY_USER_NAMESPACE', "The registry can't be checked inside a user namespace"); }
  if (mapping.join(' ') !== '0 0 4294967295') refuse('REGISTRY_USER_NAMESPACE', "The registry can't be checked inside a user namespace");
  const mounts = fs.readFileSync('/proc/self/mountinfo', 'utf8').trim().split('\n').map(line => {
    const [head, tail] = line.split(' - ');
    const fields = head.split(' '), info = tail?.split(' ');
    return { device: fields[2], root: unescapeMount(fields[3]), mount: unescapeMount(fields[4]), options: fields[5], kind: info?.[0] };
  });
  const candidates = mounts.filter(m => path === m.mount || path.startsWith(m.mount === '/' ? '/' : m.mount + '/')).sort((a, b) => b.mount.length - a.mount.length);
  const best = candidates[0];
  if (best?.kind === 'btrfs') refuse('FS_BTRFS_SUBVOLUME_UNSUPPORTED');
  if (!best || mounts.filter(x => x.mount === best.mount).length !== 1 || best.device !== linuxDevice(opened.dev)) refuse('FS_IDENTITY_UNAVAILABLE');
  const refused = { tmpfs: 'FS_TMPFS_UNSUPPORTED', btrfs: 'FS_BTRFS_SUBVOLUME_UNSUPPORTED', overlay: 'FS_OVERLAY_UNSUPPORTED', nfs: 'FS_NETWORK_UNSUPPORTED', nfs4: 'FS_NETWORK_UNSUPPORTED', cifs: 'FS_NETWORK_UNSUPPORTED', smb3: 'FS_NETWORK_UNSUPPORTED' };
  if (best.kind === 'tmpfs' && context?.allowTmpfs === true) {
    const id = createHash('sha256').update(`test-tmpfs:${best.device}`).digest('hex').slice(0, 32);
    return { filesystemUuid: `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`, filesystemProfile: 'linux-ext4-v1' };
  }
  if (refused[best.kind]) refuse(refused[best.kind]);
  if (!['ext4', 'xfs'].includes(best.kind) || best.options.split(',').includes('ro')) refuse('FS_PROFILE_UNSUPPORTED');
  const dataPath = `/run/udev/data/b${best.device}`;
  let metadata;
  try { metadata = fs.lstatSync(dataPath); } catch { refuse('FS_IDENTITY_UNAVAILABLE'); }
  if (!metadata.isFile() || metadata.uid !== 0 || (metadata.mode & 0o022) || metadata.size > 65536) refuse('FS_IDENTITY_UNAVAILABLE');
  const data = fs.readFileSync(dataPath, 'utf8');
  const uuids = [...data.matchAll(/^E:ID_FS_UUID=([a-fA-F0-9-]+)$/gm)].map(x => x[1]);
  if (uuids.length !== 1 || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(uuids[0])) refuse('FS_IDENTITY_UNAVAILABLE');
  assertLinuxVolumeUnambiguous(mounts, best, uuids[0]);
  const link = `/dev/disk/by-uuid/${uuids[0]}`;
  const linkStat = fs.lstatSync(link);
  if (!linkStat.isSymbolicLink() || linkStat.uid !== 0) refuse('FS_IDENTITY_UNAVAILABLE');
  const target = fs.readlinkSync(link);
  // udev's bMAJOR:MINOR record names this UUID link; never open/stat its block target.
  const names = [...data.matchAll(/^S:disk\/by-uuid\/([^\n]+)$/gm)].map(x => x[1]);
  const normalized = new URL(target, `file://${link}`).pathname;
  const devices = [...data.matchAll(/^E:DEVNAME=(\/dev\/[^\n]+)$/gm)].map(x => x[1]);
  // udev databases normally omit DEVNAME; join their bMAJOR:MINOR to the kernel sysfs name.
  if (!devices.length) {
    const sys = `/sys/dev/block/${best.device}`, stat = fs.lstatSync(sys);
    if (!stat.isSymbolicLink() || stat.uid !== 0) refuse('FS_IDENTITY_UNAVAILABLE');
    const target = fs.readlinkSync(sys), name = basename(target);
    if (!/^[A-Za-z0-9][A-Za-z0-9_.!-]*$/.test(name) || /[\u0000-\u001f]/.test(target)) refuse('FS_IDENTITY_UNAVAILABLE');
    devices.push(`/dev/${name}`);
  }
  if (devices.length !== 1 || resolve(devices[0]) !== normalized) refuse('FS_IDENTITY_UNAVAILABLE');
  if (names.length !== 1 || names[0] !== uuids[0] || !normalized.startsWith('/dev/') || /[\u0000-\u001f]/.test(target)) refuse('FS_IDENTITY_UNAVAILABLE');
  return { filesystemUuid: uuids[0].toLowerCase(), filesystemProfile: `linux-${best.kind}-v1` };
}
// APFS parsing deliberately refuses unsupported plist forms instead of accepting a partial device join.
function plistScalars(xml) {
  if (xml.length > 1024 * 1024 || /<!ENTITY|<data>|<array>|<real>/.test(xml)) refuse('FS_APFS_IDENTITY_UNAVAILABLE');
  const out = Object.create(null);
  for (const item of xml.matchAll(/<key>([^<]+)<\/key>\s*(?:<string>([^<]*)<\/string>|<integer>([0-9]+)<\/integer>|<(true|false)\s*\/>)/g)) {
    if (Object.hasOwn(out, item[1])) refuse('FS_APFS_IDENTITY_UNAVAILABLE');
    out[item[1]] = item[2] ?? item[3] ?? (item[4] === 'true');
  }
  return out;
}
export function macOsVolume(path, opened) {
  let mounts, info;
  try {
    const options = { encoding: 'utf8', cwd: '/', env: { LC_ALL: 'C' } };
    mounts = runtime.exec('/sbin/mount', [], options);
    info = plistScalars(runtime.exec('/usr/sbin/diskutil', ['info', '-plist', path], options));
  } catch { refuse('FS_APFS_IDENTITY_UNAVAILABLE'); }
  if (info.FilesystemType !== 'apfs' || info.ReadOnlyVolume !== false || info.DeviceLocation !== 'Internal'
    || info.APFSVolumeSnapshot === true || !/^disk\d+s\d+$/.test(info.DeviceIdentifier ?? '')
    || info.DeviceNode !== `/dev/${info.DeviceIdentifier}` || !info.MountPoint
    || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(info.VolumeUUID ?? '')) refuse('FS_APFS_IDENTITY_UNAVAILABLE');
  const records = mounts.trim().split('\n').filter(line => line.startsWith(`${info.DeviceNode} on `));
  if (records.length !== 1 || !records[0].startsWith(`${info.DeviceNode} on ${info.MountPoint} (apfs,`)
    || /read-only|snapshot|nobrowse.*snapshot/.test(records[0])) refuse('FS_APFS_IDENTITY_UNAVAILABLE');
  assertMacOsVolumeUnambiguous(mounts, info);
  const mount = runtime.fs.statSync(info.MountPoint, { bigint: true });
  if (mount.dev !== opened.dev) refuse('FS_APFS_IDENTITY_UNAVAILABLE');
  return { filesystemUuid: info.VolumeUUID.toLowerCase(), filesystemProfile: 'macos-apfs-v1' };
}
export function directoryIdentity(path, context) {
  context = accountContext(context);
  const fs = runtime.fs;
  const actual = fs.realpathSync(path);
  const fd = fs.openSync(actual, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try {
    const before = fs.fstatSync(fd, { bigint: true });
    if (!before.isDirectory() || before.ino <= 0n || before.birthtimeNs <= 0n) refuse('FS_IDENTITY_UNAVAILABLE');
    let volume;
    if (runtime.volume) volume = runtime.volume(actual, before);
    else if (runtime.platform() === 'linux') volume = linuxVolume(actual, before, context);
    else if (runtime.platform() === 'darwin') volume = macOsVolume(actual, before);
    else refuse('FS_PROFILE_UNSUPPORTED');
    const after = fs.fstatSync(fd, { bigint: true }), named = fs.lstatSync(actual, { bigint: true });
    if ([after, named].some(st => st.dev !== before.dev || st.ino !== before.ino || st.birthtimeNs !== before.birthtimeNs || !st.isDirectory())) refuse('FS_IDENTITY_CHANGED');
    return { path: actual, ...volume, inode: before.ino.toString(), birthtimeNs: before.birthtimeNs.toString() };
  } finally { fs.closeSync(fd); }
}
export function projectIdentity({ workspace, gitDir = null, artifactRoot }, context) {
  return { workspace: directoryIdentity(workspace, context), gitDir: gitDir === null ? null : directoryIdentity(gitDir, context), artifactRoot: directoryIdentity(artifactRoot, context) };
}
export function sameDirectoryIdentity(a, b) {
  return ['path', 'filesystemUuid', 'filesystemProfile', 'inode', 'birthtimeNs'].every(key => a[key] === b[key]);
}

export function sameFilesystemIdentity(a, b) {
  return ['filesystemUuid', 'filesystemProfile', 'inode', 'birthtimeNs'].every(key => a[key] === b[key]);
}
