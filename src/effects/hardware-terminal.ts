// Open the controlling terminal and ask the pinned POSIX helper to verify its foreground group.
import { openSync, closeSync, constants, fstatSync, statSync } from 'node:fs';
import { isatty } from 'node:tty';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { processSignerEnvironment } from './process-signer-tool.js';
import type { HostTool } from './host-registry/schema-types.js';
export function hardwareHelperArgs(tool: HostTool, module: HostTool): string[] {
  const helper = tool.dependencies.filter(d => d.path.endsWith('/piv-signer.py'));
  const ykman = tool.dependencies.filter(d => d.path.endsWith('/ykman'));
  if (helper.length !== 1 || ykman.length !== 1 || !/\/libykcs11\.so(?:\.[0-9]+)*$/.test(module.path)) throw new Error('HARDWARE_TOOL_CLOSURE_REQUIRED');
  for (const name of ['piv-terminal.py', 'piv-pkcs11.py']) if (tool.dependencies.filter(d => d.path === join(dirname(helper[0].path), name)).length !== 1) throw new Error('HARDWARE_TOOL_CLOSURE_REQUIRED');
  return ['-I', '-B', '-S', helper[0].path, module.path, ykman[0].path];
}
export function openHardwareTerminal(tool: HostTool, args: string[]): { fd: number; pgid: number; check(): void; watchExit(): void; close(restoreState?: boolean): void } {
  const helper = args[0] === '-I' ? args[3] : args[0];
  let fd: number | undefined;
  try {
    fd = openSync('/dev/tty', constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NOCTTY);
    const opened = fstatSync(fd), tty = statSync('/dev/tty');
    if (!opened.isCharacterDevice() || opened.rdev !== tty.rdev || !isatty(fd)) throw new Error();
    // This probe measures the terminal-owning AIWG group; the helper remains in this session.
    const checked = spawnSync(tool.path, ['-I', '-B', '-S', helper, '--check-terminal'], { cwd: '/', env: processSignerEnvironment(),
      stdio: ['ignore', 'pipe', 'pipe', fd], timeout: 2000, killSignal: 'SIGKILL', maxBuffer: 1024 });
    if (checked.error || checked.status !== 0 || checked.signal || !checked.stdout.length || checked.stderr.length) throw new Error();
    const saved = checked.stdout, { pgid } = JSON.parse(saved.toString('utf8'));
    if (!Number.isSafeInteger(pgid) || pgid <= 0) throw new Error();
    let closed = false;
    const restore = () => {
      if (closed) return; closed = true; process.removeListener('exit', restore);
      const result = spawnSync(tool.path, ['-I', '-B', '-S', helper, '--restore-terminal'], { cwd: '/', env: processSignerEnvironment(),
        input: saved, stdio: ['pipe', 'pipe', 'pipe', fd!], timeout: 500, killSignal: 'SIGKILL', maxBuffer: 1024 });
      closeSync(fd!);
      if (result.error || result.status !== 0 || result.signal) throw new Error('HARDWARE_TERMINAL_RESTORE_FAILED');
    };
    return { fd, pgid, watchExit() { if (!closed) process.once('exit', restore); }, check() {
      const verified = spawnSync(tool.path, ['-I', '-B', '-S', helper, '--check-terminal'], { cwd: '/', env: processSignerEnvironment(),
        stdio: ['ignore', 'pipe', 'pipe', fd!], timeout: 2000, killSignal: 'SIGKILL', maxBuffer: 1024 });
      if (verified.error || verified.status !== 0 || verified.signal || !verified.stdout.length || verified.stderr.length) throw new Error('HARDWARE_FOREGROUND_TERMINAL_REQUIRED');
    }, close(restoreState = true) {
      if (restoreState) restore();
      else if (!closed) { closed = true; process.removeListener('exit', restore); closeSync(fd!); }
    } };
  } catch { if (fd !== undefined) closeSync(fd); throw new Error('HARDWARE_FOREGROUND_TERMINAL_REQUIRED'); }
}
