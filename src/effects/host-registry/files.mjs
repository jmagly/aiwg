// No-follow bounded private I/O and stable ancestor checks for the fixed account registry.
import { join, dirname, resolve, parse } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { runtime } from './runtime.mjs';
import { accountContext } from './account-context.mjs';
import { refuse } from './errors.mjs';
import { refuseUnsafeAncestor } from './ancestor-refusal.mjs';
export const digest = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
export const missing = error => error?.code === 'ENOENT';
export const same = (a, b) => a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.uid === b.uid && (a.nlink === b.nlink || (a.isDirectory() && b.isDirectory()));
export function accountPaths(context) {
  context = accountContext(context);
  const account = { uid: context.uid, homedir: context.home };
  if (!Number.isSafeInteger(account.uid) || account.uid < 0 || !account.homedir || !account.homedir.startsWith('/')) {
    if (runtime.platform() !== 'win32') refuse('ACCOUNT_IDENTITY_UNAVAILABLE');
  }
  const security = join(account.homedir, '.config/aiwg/security');
  return { context, account, security, registry: join(security, 'key-registry.json'), journal: join(security, 'transaction.json'), lock: join(security, 'key-registry.lock') };
}
export function assertAccount(context) {
  if (runtime.uid() !== runtime.euid()) refuse('ACCOUNT_UID_MISMATCH');
  const paths = accountPaths(context);
  if (runtime.uid() !== paths.account.uid) refuse('ACCOUNT_UID_MISMATCH');
  return paths;
}
export function assertDarwinAcl(path, privatePath = true) {
  if (runtime.platform() !== 'darwin') return;
  const before = runtime.fs.lstatSync(path);
  let text;
  try { text = runtime.exec('/bin/ls', ['-lde', path], { encoding: 'utf8', env: { LC_ALL: 'C' }, cwd: '/' }); }
  catch { refuse('MACOS_ACL_UNAVAILABLE'); }
  if (!same(before, runtime.fs.lstatSync(path))) refuse('REGISTRY_PATH_CHANGED');
  const lines = text.trimEnd().split('\n');
  if (!/^[bcdlps-][rwxStTs-]{9}[@+ ]/.test(lines[0] ?? '')) refuse('MACOS_ACL_UNAVAILABLE');
  const aces = lines.slice(1);
  if (privatePath && (lines[0][10] === '+' || aces.length)) refuse('MACOS_EXTENDED_ACL_UNSUPPORTED');
  if (aces.some(line => !/^\s*\d+: /.test(line) || /\ballow\b.*(?:write|add_|delete|writesecurity|chown)/.test(line))) refuse('MACOS_ANCESTOR_ACL_UNSUPPORTED');
}
export function checkedAncestors(path, uid, privateDirectory, allowRootSticky = false) {
  const full = resolve(path);
  let current = parse(full).root;
  const checks = [];
  let ownerReached = false;
  for (const part of full.slice(current.length).split('/').filter(Boolean)) {
    current = join(current, part);
    const st = runtime.fs.lstatSync(current);
    if (st.isSymbolicLink()) refuse('REGISTRY_SYMLINK');
    const sticky = allowRootSticky && st.uid === 0 && (st.mode & 0o1000);
    if (!st.isDirectory() || ![0, uid].includes(st.uid) || (st.mode & 0o022) && !sticky) refuseUnsafeAncestor(current, st, uid);
    if (allowRootSticky && st.uid !== uid && !sticky && (ownerReached || current === full)) refuseUnsafeAncestor(current, st, uid, true);
    ownerReached ||= st.uid === uid;
    if (current === privateDirectory && (st.uid !== uid || (st.mode & 0o7777) !== 0o700)) refuse('REGISTRY_DIRECTORY_MODE');
    assertDarwinAcl(current, current === privateDirectory);
    checks.push([current, st]);
  }
  return () => { for (const [name, st] of checks) if (!same(st, runtime.fs.lstatSync(name))) refuse('REGISTRY_PATH_CHANGED'); };
}
export function checkedFile(path, uid, maxBytes = 1024 * 1024, writable = false) {
  const valid = st => st.isFile() && st.nlink === 1 && st.uid === uid && (st.mode & 0o7777) === (writable ? 0o600 : (st.mode & 0o200) ? 0o600 : 0o400);
  return readCheckedFile(path, maxBytes, valid, 'REGISTRY_FILE_UNSAFE');
}
export function checkedPolicyFile(path, uid) {
  const valid = st => st.isFile() && st.nlink === 1 && st.uid === uid && !(st.mode & 0o022);
  return readCheckedFile(path, 1024 * 1024, valid, 'UNSAFE_HUMAN_APPROVERS');
}
function readCheckedFile(path, maxBytes, valid, unsafe) {
  const fs = runtime.fs;
  const before = fs.lstatSync(path);
  if (before.isSymbolicLink()) refuse('REGISTRY_SYMLINK');
  if (!valid(before)) refuse(unsafe);
  assertDarwinAcl(path);
  const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const opened = fs.fstatSync(fd);
    if (!valid(opened) || !same(before, opened) || opened.size > maxBytes) refuse(unsafe);
    const buffer = Buffer.alloc(maxBytes + 1);
    let length = 0;
    for (;;) {
      const n = fs.readSync(fd, buffer, length, buffer.length - length, null);
      length += n;
      if (length > maxBytes) refuse('REGISTRY_SIZE_LIMIT');
      if (!n) break;
    }
    const after = fs.fstatSync(fd);
    if (!same(opened, after) || opened.size !== after.size || opened.mtimeMs !== after.mtimeMs || opened.ctimeMs !== after.ctimeMs
      || !same(after, fs.lstatSync(path))) refuse('REGISTRY_PATH_CHANGED');
    return buffer.subarray(0, length);
  } finally { fs.closeSync(fd); }
}
export function fsyncDirectory(path) {
  const fs = runtime.fs;
  const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
export function atomicPublish(path, bytes, uid, privateParent = true, beforeRename) {
  const fs = runtime.fs;
  const parent = dirname(path);
  const recheck = checkedAncestors(parent, uid, privateParent ? parent : undefined);
  try { checkedFile(path, uid, 32 * 1024 * 1024, true); } catch (e) { if (!missing(e)) throw e; }
  const temp = join(parent, `.registry-${randomUUID()}.tmp`);
  const fd = fs.openSync(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try {
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
    const st = fs.fstatSync(fd);
    if (st.uid !== uid || st.nlink !== 1 || (st.mode & 0o7777) !== 0o600 || !same(st, fs.lstatSync(temp))) refuse('REGISTRY_FILE_UNSAFE');
    assertDarwinAcl(temp);
    recheck();
    beforeRename?.();
    fs.renameSync(temp, path);
    fsyncDirectory(parent);
  } finally { fs.closeSync(fd); try { fs.unlinkSync(temp); } catch (e) { if (!missing(e)) throw e; } }
}
