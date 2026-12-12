// Signal the command below bwrap's PID-1 reaper, rather than killing bwrap.
import { readFileSync } from 'node:fs';
import { constants } from 'node:os';
function identity(pid) {
  const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1).split(' ');
  return { parent: Number(fields[1]), start: fields[19] };
}
export function roleSignalForwarder(child, { read = path => readFileSync(path, 'utf8'), identify = identity,
  kill = (pid, signal) => process.kill(pid, signal) } = {}) {
  let root;
  try { root = identify(child.pid); } catch { /* failed spawn */ }
  return signal => {
    if (!root || child.exitCode !== null || child.signalCode !== null) return false;
    try {
      if (identify(child.pid).start !== root.start) return false;
      const oneChild = pid => {
        const ids = read(`/proc/${pid}/task/${pid}/children`).trim().split(/\s+/).map(Number);
        if (ids.length !== 1 || !Number.isSafeInteger(ids[0]) || ids[0] <= 0 || identify(ids[0]).parent !== pid) throw new Error('Unsettled role child');
        return ids[0];
      };
      const reaper = oneChild(child.pid), command = oneChild(reaper), pinned = identify(command);
      if (identify(command).start !== pinned.start || identify(command).parent !== reaper) return false;
      kill(command, signal); return true;
    } catch { return false; }
  };
}
export function roleExitStatus(payload) {
  if (!payload || Object.keys(payload).join() !== 'roleProcessExit') return undefined;
  const status = payload.roleProcessExit;
  if (!status || Object.keys(status).sort().join() !== 'code,signal') return undefined;
  if (status.signal === null && Number.isInteger(status.code) && status.code >= 0 && status.code <= 255) return status;
  if (status.code === null && Object.hasOwn(constants.signals, status.signal)) return status;
  return undefined;
}
export const roleSignalExitCode = signal => 128 + constants.signals[signal];
