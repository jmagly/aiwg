// Refuse bind/subvolume aliases and mounted cloned Linux UUIDs instead of treating them as unique disks.
import { runtime } from './runtime.mjs';
import { refuse } from './errors.mjs';
export function assertLinuxVolumeUnambiguous(mounts, selected, uuid) {
  if (selected.root !== '/') refuse('FS_IDENTITY_UNAVAILABLE', 'Bind/subvolume identity is ambiguous; move to a supported local filesystem');
  if (mounts.filter(m => m.device === selected.device && m.root === '/').length !== 1) refuse('FS_IDENTITY_UNAVAILABLE', 'Whole-volume bind aliases are ambiguous');
  const blockRecords = runtime.fs.readdirSync('/run/udev/data').filter(name => /^b[0-9]+:[0-9]+$/.test(name)).map(name => name.slice(1));
  const others = new Set([...blockRecords.filter(device => device !== selected.device), ...mounts.filter(m => ['ext4', 'xfs'].includes(m.kind) && m.device !== selected.device).map(m => m.device)]);
  if (others.size > 256) refuse('FS_IDENTITY_UNAVAILABLE');
  for (const device of others) {
    if (!/^[0-9]+:[0-9]+$/.test(device)) refuse('FS_IDENTITY_UNAVAILABLE');
    const path = '/run/udev/data/b' + device;
    let stat;
    try { stat = runtime.fs.lstatSync(path); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
    if (!stat.isFile() || stat.uid !== 0 || stat.mode & 0o022 || stat.size > 65536) refuse('FS_IDENTITY_UNAVAILABLE');
    if ([...runtime.fs.readFileSync(path, 'utf8').matchAll(/^E:ID_FS_UUID=([a-fA-F0-9-]+)$/gm)].some(m => m[1].toLowerCase() === uuid.toLowerCase())) {
      refuse('FS_IDENTITY_UNAVAILABLE', 'Cloned filesystem UUID is ambiguous; restore unique OS identity metadata before rebind');
    }
  }
}
export function assertMacOsVolumeUnambiguous(mounts, selected) {
  const devices = new Set(mounts.split('\n').flatMap(line => {
    const match = /^(\/dev\/disk[0-9]+s[0-9]+) on .* \(apfs,/.exec(line);
    return match && match[1] !== selected.DeviceNode ? [match[1]] : [];
  }));
  if (devices.size > 256) refuse('FS_APFS_IDENTITY_UNAVAILABLE');
  for (const device of devices) {
    let xml;
    try { xml = runtime.exec('/usr/sbin/diskutil', ['info', '-plist', device], { encoding: 'utf8', cwd: '/', env: { LC_ALL: 'C' } }); }
    catch { refuse('FS_APFS_IDENTITY_UNAVAILABLE'); }
    const values = [...xml.matchAll(/<key>VolumeUUID<\/key>\s*<string>([a-fA-F0-9-]+)<\/string>/g)];
    if (xml.length > 1024 * 1024 || values.length !== 1 || values[0][1].toLowerCase() === selected.VolumeUUID.toLowerCase()) refuse('FS_APFS_IDENTITY_UNAVAILABLE');
  }
}
