// Private launch leftovers carry process start time, never environment values.
import { readFileSync, unlinkSync, readdirSync, lstatSync, rmSync } from 'node:fs';
import { join } from 'node:path';
const pending = new Map();
const start = pid => {
  try { return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1).split(' ')[19]; }
  catch { return undefined; }
};
export function discardRoleArguments(path) {
  const timer = pending.get(path);
  clearTimeout(timer); pending.delete(path);
  if (path) { try { unlinkSync(path); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
}
export function leaseRoleArguments(path) {
  clearTimeout(pending.get(path));
  // Covers a prepared launch whose bootstrap is never reached. The launch must
  // start within a minute or fail closed and be prepared again.
  pending.set(path, setTimeout(() => { try { discardRoleArguments(path); } catch { /* exit/next launch retries */ } }, 60000).unref());
}
export function roleArgumentLifecycle(launch) {
  return function launchIsolatedWorker(options = {}) {
    return options.roleProperties ? withRoleArgumentCleanup(options.roleProperties, () => launch(options)) : launch(options);
  };
}
export function withRoleArgumentCleanup(boundary, launch) {
  const finish = result => {
    if (result?.child) {
      const clean = () => discardRoleArguments(boundary.argumentPath);
      result.child.once('error', clean); result.child.once('close', clean);
    } else if (!result?.launched) discardRoleArguments(boundary.argumentPath);
    return result;
  };
  try {
    const result = launch();
    return result?.then ? result.then(finish, error => { discardRoleArguments(boundary.argumentPath); throw error; }) : finish(result);
  } catch (error) { discardRoleArguments(boundary.argumentPath); throw error; }
}
process.once('exit', () => { for (const path of pending.keys()) { try { discardRoleArguments(path); } catch { /* host killed or inaccessible */ } } });
export function roleLaunchPrefix(parent) {
  // A killed host cannot clean sockets. Reap only directories owned by this uid
  // with a dead/reused PID, without following links or deleting live launches.
  for (const name of readdirSync(parent).slice(0, 4096)) {
    const match = /^aiwg-role-host-(\d+)-(\d+)-/.exec(name);
    if (!match || start(match[1]) === match[2]) continue;
    const path = join(parent, name);
    try {
      const info = lstatSync(path);
      if (info.isDirectory() && !info.isSymbolicLink() && info.uid === process.getuid()) rmSync(path, { recursive: true, force: true });
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return join(parent, `aiwg-role-host-${process.pid}-${start(process.pid)}-`);
}
