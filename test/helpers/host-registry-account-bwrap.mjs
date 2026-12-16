// Empty-root account integration harness; no HOME override and no real user directories/sockets/devices.
import { mkdtemp, mkdir, writeFile, rm, realpath, copyFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat } from 'node:fs/promises';
import { projectHostIsolationPackage } from './host-isolation-package.mjs';
import { hostRuntimeBindings } from './host-isolation-runtime.mjs';
const execute = promisify(execFile);
export async function hostIsolationExecutable() {
  for (const directory of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const path = resolve(directory, 'bwrap');
    try { await access(path, constants.X_OK); } catch { continue; }
    const executable = await realpath(path), stat = await lstat(executable);
    if (executable !== '/usr/bin/bwrap' || !stat.isFile() || stat.uid !== 0 || (stat.mode & 0o022)) {
      throw new Error('HOST_ISOLATION_UNAVAILABLE: untrusted bwrap executable; root-owned /usr/bin/bwrap required');
    }
    return executable;
  }
  throw new Error('HOST_ISOLATION_UNAVAILABLE: bwrap missing');
}
export async function assertHostIsolation() {
  const bwrap = await hostIsolationExecutable();
  try {
    await execute(bwrap, ['--unshare-all', '--unshare-user', '--disable-userns', '--die-with-parent',
      ...await hostRuntimeBindings([['/usr/bin/true', '/usr/bin/true']]), '--', '/usr/bin/true'],
    { env: {}, timeout: 10_000, killSignal: 'SIGKILL', maxBuffer: 65536 });
  } catch { throw new Error('HOST_ISOLATION_UNAVAILABLE: user namespaces denied or bubblewrap profile unavailable'); }
  return bwrap;
}
export async function hostRegistryAccountHarness(packageRoot) {
  const bwrap = await assertHostIsolation();
  const scratch = await mkdtemp(join(tmpdir(), 'host-registry-account-'));
  await chmod(scratch, 0o700);
  const sandboxPackage = join(scratch, 'package');
  try { await projectHostIsolationPackage(resolve(packageRoot), sandboxPackage); }
  catch (error) { await rm(scratch, { recursive: true, force: true }); throw error; }
  const uid = process.getuid(), gid = process.getgid();
  for (const dir of ['home', 'work', 'etc']) await mkdir(join(scratch, dir), { mode: 0o700 });
  await writeFile(join(scratch, 'etc/passwd'), `root:x:0:0:root:/root:/bin/false\nfixture:x:${uid}:${gid}:fixture:/fixture-home:/bin/false\n`);
  await writeFile(join(scratch, 'etc/group'), `fixture:x:${gid}:\n`);
  await writeFile(join(scratch, 'etc/nsswitch.conf'), 'passwd: files\ngroup: files\nhosts: files\n');
  await copyFile('/etc/ld.so.cache', join(scratch, 'etc/ld.so.cache'));
  const node = await realpath(process.execPath);
  const args = ['--unshare-all', '--unshare-user', '--die-with-parent', '--new-session', '--disable-userns', '--clearenv',
    ...await hostRuntimeBindings([[node, '/runtime/node'], ['/usr/bin/unshare', '/usr/bin/unshare'], ['/usr/bin/true', '/usr/bin/true']]),
    '--ro-bind', join(scratch, 'etc'), '/etc',
    '--ro-bind', sandboxPackage, '/package',
    '--bind', join(scratch, 'home'), '/fixture-home', '--bind', join(scratch, 'work'), '/workspace',
    '--tmpfs', '/run', '--tmpfs', '/tmp', '--proc', '/proc', '--dev', '/dev',
    '--setenv', 'PATH', '/usr/bin', '--setenv', 'LC_ALL', 'C', '--setenv', 'PWD', '/workspace', '--chdir', '/workspace'];
  // Identity metadata only. /dev remains private; no block device target is exposed.
  for (const path of ['/run/udev/data', '/dev/disk/by-uuid']) {
    try { await realpath(path); args.push('--ro-bind', path, path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const invocation = (source, extraArgs = []) => [bwrap, ...args, '--', '/runtime/node', '--input-type=module', '-e', source, ...extraArgs];
  const binds = args.flatMap((arg, index) => ['--ro-bind', '--bind'].includes(arg) ? [args.slice(index, index + 3)] : []);
  const bindListHash = `sha256:${createHash('sha256').update(JSON.stringify(binds)).digest('hex')}`;
  return { invocation, bindListHash, scratch, package: sandboxPackage, home: join(scratch, 'home'), work: join(scratch, 'work'), argv: [...args],
    run: (source, extraArgs = []) => execute(bwrap, invocation(source, extraArgs).slice(1),
      { env: {}, timeout: 30_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 }),
    cleanup: () => rm(scratch, { recursive: true, force: true }) };
}
