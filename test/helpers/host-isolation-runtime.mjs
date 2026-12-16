// Bind only the trusted executables and shared libraries needed by the sandbox lane.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { realpath, lstat } from 'node:fs/promises';
const execute = promisify(execFile);
export async function hostRuntimeBindings(executables) {
  const files = new Map(executables.map(([source, target]) => [target, source]));
  for (const [source] of executables) {
    const { stdout } = await execute('/usr/bin/ldd', [source], {
      env: { PATH: '/usr/bin', LC_ALL: 'C' }, timeout: 5000, maxBuffer: 65536,
    });
    if (/not found/.test(stdout)) throw new Error('HOST_RUNTIME_LIBRARY_UNAVAILABLE');
    for (const path of stdout.match(/\/[^\s()]+/g) ?? []) {
      if (!/^\/(?:usr\/)?lib(?:64)?\//.test(path)) throw new Error('HOST_RUNTIME_LIBRARY_PATH_REFUSED');
      files.set(path, path);
    }
  }
  const args = [];
  for (const [target, source] of files) {
    const resolved = await realpath(source), stat = await lstat(resolved);
    if (!stat.isFile() || ![0, process.getuid()].includes(stat.uid) || (stat.mode & 0o022)) throw new Error('HOST_RUNTIME_FILE_UNTRUSTED');
    args.push('--ro-bind', resolved, target);
  }
  return args;
}
