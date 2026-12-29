// Process-incarnation locks with conservative, rename-and-reread abandoned-owner recovery.
import { join, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { runtime } from './runtime.mjs';
import { refuse } from './errors.mjs';
import { checkedAncestors, checkedFile, same, missing, fsyncDirectory, assertDarwinAcl } from './files.mjs';
import { parseProtectedJson } from './json.mjs';

function incarnation(pid) {
  if (runtime.platform() === 'linux') {
    const stat = runtime.fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const boundary = stat.lastIndexOf(') ');
    if (boundary < 0 || !stat.startsWith(`${pid} (`)) throw new Error('Unknown process identity');
    const startTime = stat.slice(boundary + 2).split(' ')[19];
    const bootId = runtime.fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
    if (!/^[0-9]+$/.test(startTime ?? '') || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(bootId)) throw new Error('Unknown process identity');
    return { startTime, bootId };
  }
  if (runtime.platform() === 'darwin') {
    const startTime = runtime.exec('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', cwd: '/', env: { LC_ALL: 'C' } }).trim();
    if (!/^[A-Za-z]{3} [A-Za-z]{3}\s+\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/.test(startTime)) throw new Error('Unknown process identity');
    return { startTime, bootId: null };
  }
  throw new Error('Unsupported process identity');
}
function ownerRecord(owner) {
  if (!owner || Object.keys(owner).sort().join(',') !== 'bootId,host,pid,startTime'
    || !Number.isSafeInteger(owner.pid) || owner.pid <= 0 || typeof owner.host !== 'string'
    || typeof owner.startTime !== 'string' || !(owner.bootId === null || typeof owner.bootId === 'string')) throw new Error('Unknown lock owner');
  if (runtime.platform() === 'linux' && (!/^[0-9]+$/.test(owner.startTime)
    || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(owner.bootId ?? ''))) throw new Error('Unknown Linux incarnation');
  if (runtime.platform() === 'darwin' && (owner.bootId !== null
    || !/^[A-Za-z]{3} [A-Za-z]{3}\s+\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/.test(owner.startTime))) throw new Error('Unknown macOS incarnation');
  return owner;
}
function isAbandoned(owner) {
  if (owner.host !== runtime.hostname()) throw new Error('Different host');
  if (runtime.platform() === 'linux' && runtime.fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() !== owner.bootId) return true;
  try { runtime.probeProcess(owner.pid); }
  catch (error) { if (error.code === 'ESRCH') return true; throw error; }
  const actual = incarnation(owner.pid);
  if (actual.startTime !== owner.startTime || actual.bootId !== owner.bootId) return true;
  if (runtime.platform() === 'linux') {
    const stat = runtime.fs.readFileSync(`/proc/${owner.pid}/stat`, 'utf8'), boundary = stat.lastIndexOf(') ');
    if (boundary < 0 || !stat.startsWith(`${owner.pid} (`)) throw new Error('Unknown process identity');
    // A zombie has exited and can never perform a device operation, even before its parent reaps it.
    return ['Z', 'X'].includes(stat.slice(boundary + 2).split(' ')[0]);
  }
  return false;
}
function lockFailure(paths, pid, code = 'REGISTRY_LOCK_UNCERTAIN') {
  refuse(code, `Lock file ${paths.lock}, pid ${pid ?? 'unknown'}; cannot establish exclusive ownership`);
}
// Only the lock protocol may transiently have two names, and both must prove the same private inode.
function readLockBytes(paths) {
  const fs = runtime.fs, linked = fs.lstatSync(paths.lock);
  if (linked.nlink === 1) return { bytes: checkedFile(paths.lock, paths.account.uid, 4096, true), linked };
  if (linked.nlink !== 2 || !linked.isFile() || linked.uid !== paths.account.uid || (linked.mode & 0o7777) !== 0o600 || linked.size > 4096) throw new Error('Uncertain linked lock');
  const candidates = fs.readdirSync(paths.security).filter(name => name.startsWith(`${basename(paths.lock)}.candidate-`));
  if (candidates.length > 256) throw new Error('Uncertain linked lock');
  const matches = candidates.map(name => join(paths.security, name)).filter(path => same(linked, fs.lstatSync(path)));
  if (matches.length !== 1) throw new Error('Uncertain linked lock');
  const candidatePath = matches[0]; assertDarwinAcl(paths.lock); assertDarwinAcl(candidatePath);
  const fd = fs.openSync(paths.lock, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    if (!same(linked, fs.fstatSync(fd))) throw new Error('Linked lock changed');
    const bytes = Buffer.alloc(4097); let size = 0;
    while (size < bytes.length) { const n = fs.readSync(fd, bytes, size, bytes.length - size, null); if (!n) break; size += n; }
    const after = fs.fstatSync(fd);
    if (size !== linked.size || size > 4096 || !same(linked, after) || linked.mtimeMs !== after.mtimeMs || linked.ctimeMs !== after.ctimeMs
      || !same(linked, fs.lstatSync(paths.lock)) || !same(linked, fs.lstatSync(candidatePath))) throw new Error('Linked lock changed');
    return { bytes: bytes.subarray(0, size), candidatePath, linked };
  } finally { fs.closeSync(fd); }
}
function recover(paths) {
  const fs = runtime.fs;
  let owner, observedPid, moved = false;
  try {
    const { bytes, candidatePath, linked } = readLockBytes(paths);
    const candidate = parseProtectedJson(bytes);
    if (Number.isSafeInteger(candidate?.pid) && candidate.pid > 0) observedPid = candidate.pid;
    owner = ownerRecord(candidate);
    if (!isAbandoned(owner)) return owner;
    // SIGKILL can leave both names after exclusive publication; remove only the proven same-inode candidate.
    if (candidatePath) {
      if (!same(linked, fs.lstatSync(paths.lock)) || !same(linked, fs.lstatSync(candidatePath))) throw new Error('Linked lock changed');
      fs.unlinkSync(candidatePath); fsyncDirectory(paths.security);
    }
    const before = fs.lstatSync(paths.lock);
    // Verify the exact observed preimage immediately before moving it.
    if (!checkedFile(paths.lock, paths.account.uid, 4096, true).equals(bytes)) throw new Error('Lock changed');
    const retired = `${paths.lock}.abandoned-${randomUUID()}`;
    fs.renameSync(paths.lock, retired);
    moved = true;
    // A contender must never mistake a replacement lock for the dead owner's file.
    if (!same(before, fs.lstatSync(retired)) || !checkedFile(retired, paths.account.uid, 4096, true).equals(bytes)) {
      // Restore without overwriting another owner. Preserve the moved file on any doubt.
      try { fs.linkSync(retired, paths.lock); fs.unlinkSync(retired); } catch { /* keep evidence */ }
      throw new Error('Lock changed during takeover');
    }
    fs.unlinkSync(retired);
    fsyncDirectory(paths.security);
    return null;
  } catch (error) {
    if (!moved && missing(error) && !fs.existsSync(paths.lock)) return null; // Released; retry exclusive creation.
    lockFailure(paths, owner?.pid ?? observedPid);
  }
}
export async function withRegistryLock(paths, callback) {
  const fs = runtime.fs;
  const recheck = checkedAncestors(paths.security, paths.account.uid, paths.security);
  const deadline = Date.now() + 5000;
  // Create and fsync the owner record before the exclusive name becomes visible.
  const temporary = `${paths.lock}.candidate-${randomUUID()}`;
  let record;
  try { record = { pid: runtime.pid(), host: runtime.hostname(), ...incarnation(runtime.pid()) }; }
  catch { lockFailure(paths, runtime.pid()); }
  const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(record) + '\n'); fs.fsyncSync(fd);
    for (;;) {
      recheck();
      try { fs.linkSync(temporary, paths.lock); break; }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const owner = recover(paths);
        if (!owner) continue;
        if (Date.now() >= deadline) lockFailure(paths, owner.pid, 'REGISTRY_LOCK_TIMEOUT');
        await pause(20);
      }
    }
  } catch (error) { fs.closeSync(fd); throw error; }
  finally { fs.unlinkSync(temporary); }
  const owner = fs.fstatSync(fd);
  const check = () => {
    recheck();
    try { if (same(owner, fs.lstatSync(paths.lock))) return; } catch { /* refuse */ }
    lockFailure(paths, runtime.pid(), 'REGISTRY_LOCK_LOST');
  };
  try {
    if (owner.uid !== paths.account.uid || owner.nlink !== 1 || (owner.mode & 0o7777) !== 0o600) refuse('REGISTRY_FILE_UNSAFE');
    checkedFile(paths.lock, paths.account.uid, 4096, true);
    fsyncDirectory(paths.security);
    check();
    const held = fs.fstatSync(fd, { bigint: true });
    return await callback(check, { path: paths.lock, dev: String(held.dev), inode: String(held.ino) });
  } finally {
    fs.closeSync(fd);
    check();
    fs.unlinkSync(paths.lock);
    fsyncDirectory(paths.security);
  }
}

// Synchronous device leases reuse the registry's process-incarnation and conservative recovery protocol.
export function acquireOwnerLock(paths) {
  const fs = runtime.fs, recheck = checkedAncestors(paths.security, paths.account.uid, paths.security);
  const temporary = `${paths.lock}.candidate-${randomUUID()}`;
  const record = pid => Buffer.from((JSON.stringify({ pid, host: runtime.hostname(), ...incarnation(pid) }) + '\n').padEnd(4096, ' '));
  const fd = fs.openSync(temporary, fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  let published = false;
  try {
    fs.writeFileSync(fd, record(runtime.pid())); fs.fsyncSync(fd);
    for (let attempt = 0; attempt < 8; attempt++) {
      recheck();
      try { fs.linkSync(temporary, paths.lock); published = true; break; }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        if (recover(paths)) throw new Error('HARDWARE_DEVICE_BUSY');
      }
    }
    if (!published) throw new Error('HARDWARE_DEVICE_BUSY');
  } catch (error) { fs.closeSync(fd); throw error; }
  finally { fs.unlinkSync(temporary); }
  const owner = fs.fstatSync(fd);
  let released = false;
  return { fd, owned() {
    try { return !released && same(owner, fs.lstatSync(paths.lock)); } catch { return false; }
  }, transfer(pid) {
    recheck();
    if (released || !same(owner, fs.lstatSync(paths.lock))) throw new Error('HARDWARE_LOCK_CHANGED');
    const bytes = record(pid);
    if (fs.writeSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) throw new Error('HARDWARE_LOCK_UNAVAILABLE');
    fs.fsyncSync(fd);
  }, release() {
    if (released) return;
    recheck();
    try {
      let current;
      try { current = fs.lstatSync(paths.lock); } catch (error) { if (!missing(error)) throw error; }
      // The checked helper can release this same lease while the host is stopped.
      if (current) {
        if (!same(owner, current) || !current.isFile() || current.uid !== paths.account.uid
          || current.nlink !== 1 || (current.mode & 0o7777) !== 0o600) throw new Error('HARDWARE_LOCK_CHANGED');
        fs.unlinkSync(paths.lock); fsyncDirectory(paths.security);
      }
    } finally { released = true; fs.closeSync(fd); }
  } };
}
