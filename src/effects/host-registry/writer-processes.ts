// Inventory same-account Linux writers from proc identity and start times, without exposing argv secrets.
import { boundedExecFileSync } from '../../process/bounded-child-process.mjs';
import { readFileSync, readdirSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { aiwgCommand, processWriterCandidate } from './writer-commands.js';
import { basename } from 'node:path';
import { nodeExecutable, resolveWriterRuntime, type Capture } from './writer-runtime.js';
import type { HostPlan } from './schema-types.js';
export type WriterRow = NonNullable<HostPlan['strictActivation']>['inventory'][number];
// Linux proc starttime uses the account host clock tick rate, independent of scheduler CONFIG_HZ.
export const writerInventoryOS = {
  platform: () => process.platform,
  pids: () => readdirSync('/proc'),
  owner: (pid: string) => statSync(`/proc/${pid}`).uid,
  cwd: (pid: string) => readlinkSync(`/proc/${pid}/cwd`),
  executable: (pid: string) => realpathSync(`/proc/${pid}/exe`),
  argv: (pid: string) => {
    const bytes = readFileSync(`/proc/${pid}/cmdline`);
    if (bytes.length > 1024 * 1024) throw new Error('oversize process identity');
    return bytes.toString('utf8').split('\0').filter(Boolean);
  },
  environment: (pid: string) => {
    const bytes = readFileSync(`/proc/${pid}/environ`);
    if (bytes.length > 1024 * 1024) throw new Error('oversize process identity');
    // Only runtime selectors leave this function; neither full env nor argv is reported or persisted.
    return Object.fromEntries(bytes.toString('utf8').split('\0').flatMap(pair => {
      const at = pair.indexOf('='); return ['PATH', 'AIWG_CONFIG', 'AIWG_ROOT', 'HOME'].includes(pair.slice(0, at)) ? [[pair.slice(0, at), pair.slice(at + 1)]] : [];
    }));
  },
  started: (pid: string) => {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
    const hz = Number(boundedExecFileSync('/usr/bin/getconf', ['CLK_TCK'], 'quick', { encoding: 'utf8', timeout: 5000, env: {} }).trim());
    const boot = /^btime (\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'));
    if (!boot || !Number.isFinite(ticks) || !Number.isSafeInteger(hz) || hz <= 0) throw new Error('unknown process start');
    return Number(boot[1]) * 1000 + ticks * 1000 / hz;
  },
};
export async function liveWriterInventory(uid: number, home: string, root: string, version: string, installedAt: number, capture: Capture): Promise<WriterRow[]> {
  const unavailable = (pid = ''): never => { throw new Error(`STRICT_WRITER_PROCESS_INVENTORY_UNAVAILABLE: ${pid ? `pid ${pid}` : 'Linux proc inventory required'}`); };
  if (writerInventoryOS.platform() !== 'linux') return unavailable();
  let pids: string[];
  try { pids = writerInventoryOS.pids(); } catch { return unavailable(); }
  if (pids.length > 10000) return unavailable();
  const rows: WriterRow[] = [];
  for (const pid of pids.sort((a, b) => Number(a) - Number(b))) {
    if (!/^\d+$/.test(pid) || Number(pid) === process.pid) continue;
    try {
      if (writerInventoryOS.owner(pid) !== uid) continue;
      const args = writerInventoryOS.argv(pid);
      if (!args.length) continue; // A kernel thread or zombie has no user-space writer.
      // Cmdline establishes candidacy before exe, flags, cwd or environment can fail.
      if (!processWriterCandidate(args, () => writerInventoryOS.cwd(pid))) continue;
      const executable = writerInventoryOS.executable(pid);
      if (!nodeExecutable(executable)) {
        // A non-Node supervisor (flock, env, sh, timeout) that names AIWG later in its argv is not the
        // writer: the Node child it starts is its own PID and is inventoried there. Only a non-Node
        // process whose main program is AIWG itself is an unknown writer runtime and refuses.
        if (basename(args[0] ?? '') === 'aiwg' || /^(?:bun(?:-debug)?|deno|node.*|qjs|quickjs|jsc|js)(?:\.exe)?$/.test(basename(executable))
          && processWriterCandidate(['node', args[1] ?? ''], () => writerInventoryOS.cwd(pid))) return unavailable(pid);
        continue;
      }
      const command = aiwgCommand(['node', ...args.slice(1)], `pid ${pid}`, capture, () => writerInventoryOS.cwd(pid));
      if (!command) continue;
      const cwd = writerInventoryOS.cwd(pid), env = writerInventoryOS.environment(pid);
      const script = command.hook && env.AIWG_ROOT ? `${env.AIWG_ROOT}/bin/aiwg.mjs` : command.script;
      const runtime = await resolveWriterRuntime(script, command.launcher, cwd, env, home, capture, `pid ${pid}`, !!command.hook);
      if (!runtime) continue;
      const started = writerInventoryOS.started(pid);
      if (!Number.isFinite(started) || started <= 0 || started > Date.now()) return unavailable(pid);
      const reason = runtime.runtime !== root || runtime.version !== version ? 'STRICT_WRITER_VERSION_UNSUPPORTED'
        : started < Math.max(installedAt, runtime.installedAt) ? 'STRICT_WRITER_STARTED_BEFORE_INSTALL' : null;
      rows.push({ entry: `pid ${pid}`, runtime: runtime.runtime, version: runtime.version, pid: Number(pid),
        command: command.launcher ? args[2] === 'mcp' && args[3] === 'serve' ? 'aiwg mcp serve' : 'aiwg runtime' : 'aiwg worker/server', state: reason ? 'restart-needed' : 'current', reason, startedAt: new Date(started).toISOString() });
    } catch (error) {
      if (['ENOENT', 'ESRCH', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) {
        // A missing script or clock helper is not evidence that this writer exited.
        try { writerInventoryOS.owner(pid); if (!writerInventoryOS.argv(pid).length) continue; }
        catch (after) {
          if (['ENOENT', 'ESRCH', 'ENOTDIR'].includes((after as NodeJS.ErrnoException).code ?? '')) continue;
        }
      }
      return unavailable(pid);
    }
  }
  return rows;
}
export function assertWritersReady(rows: WriterRow[]): void {
  const pending = rows.filter(row => row.state !== 'current');
  const unsupported = pending.some(row => row.pid === null && row.reason === 'STRICT_WRITER_VERSION_UNSUPPORTED');
  if (pending.length) throw new Error(`${unsupported ? 'STRICT_WRITER_VERSION_UNSUPPORTED' : 'STRICT_WRITER_RESTART_REQUIRED'}: ${JSON.stringify(pending)}`);
}
