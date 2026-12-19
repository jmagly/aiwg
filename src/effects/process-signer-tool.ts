// Protected executable/dependency closure and an environment built without parent values.
import { constants, lstatSync, openSync, fstatSync, readFileSync, readSync, closeSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { userInfo } from 'node:os';
import { createHash } from 'node:crypto';
import type { HostTool } from './host-registry/schema-types.js';
const unsafe = (): never => { throw new Error('PROCESS_SIGNER_TOOL_UNSAFE'); };
function ancestors(path: string, uid: number): void {
  for (let parent = path; ; parent = dirname(parent)) {
    const stat = lstatSync(parent);
    if (stat.isSymbolicLink() || !stat.isDirectory() || ![0, uid].includes(stat.uid) || (stat.mode & 0o022) && !(parent !== path && stat.uid === 0 && stat.mode & 0o1000)) unsafe();
    if (parent === dirname(parent)) break;
  }
}
function checkFile(path: string, digest: string, uid: number, owner?: number, mode?: number, executable = false): void {
  if (!isAbsolute(path) || realpathSync(path) !== path) unsafe();
  ancestors(dirname(path), uid);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || ![0, uid].includes(stat.uid) || stat.mode & 0o022 || stat.size > 256 * 1024 * 1024
      || owner !== undefined && stat.uid !== owner || mode !== undefined && (stat.mode & 0o7777) !== mode) unsafe();
    if (executable) {
      // execvp hands any non-native file to /bin/sh, outside the pinned closure: accept ELF only.
      const prefix = Buffer.alloc(4), read = readSync(fd, prefix, 0, 4, 0);
      if (read >= 2 && prefix.subarray(0, 2).toString('latin1') === '#!') throw new Error('PROCESS_SIGNER_TOOL_SHEBANG_REGISTER_INTERPRETER');
      if (read !== 4 || !prefix.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) throw new Error('PROCESS_SIGNER_TOOL_NOT_NATIVE');
    }
    const actual = `sha256:${createHash('sha256').update(readFileSync(fd)).digest('hex')}`;
    if (actual !== digest) throw new Error('PROCESS_SIGNER_TOOL_DIGEST_CHANGED');
    const after = lstatSync(path), opened = fstatSync(fd);
    if (after.isSymbolicLink() || after.ino !== stat.ino || after.dev !== stat.dev
      || opened.ctimeMs !== stat.ctimeMs || opened.mtimeMs !== stat.mtimeMs) unsafe();
  } finally { closeSync(fd); }
}
export function assertProcessSignerTool(tool: HostTool, cwd = '/', executable = true): void {
  try {
    const uid = userInfo().uid;
    if (!isAbsolute(cwd) || realpathSync(cwd) !== cwd) unsafe();
    ancestors(cwd, uid);
    checkFile(tool.path, tool.digest, uid, tool.ownerUid, tool.mode, executable);
    if (executable && !(lstatSync(tool.path).mode & 0o111)) unsafe();
    for (const dependency of tool.dependencies) checkFile(dependency.path, dependency.digest, uid);
  } catch (error) {
    if (error instanceof Error && /^PROCESS_SIGNER_TOOL_(DIGEST_CHANGED|SHEBANG_REGISTER_INTERPRETER|NOT_NATIVE)$/.test(error.message)) throw error;
    unsafe();
  }
}
export function processSignerEnvironment(): NodeJS.ProcessEnv {
  return { HOME: userInfo().homedir, LC_ALL: 'C' };
}
