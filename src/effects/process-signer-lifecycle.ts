// Track signer groups and terminal readers through cancellation, leader exit and host shutdown.
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { signalChild } from '../process/signal-child.mjs';
const groups = new Map<number, () => void>();
function killGroup(pid: number, signal: NodeJS.Signals): void {
  try { process.kill(-pid, signal); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') { /* Never expose OS diagnostics. */ }
  }
}
const shutdown = () => { for (const cleanup of groups.values()) { try { cleanup(); } catch { /* Continue restoring other operations. */ } } };
const terminated = (signal: NodeJS.Signals) => {
  shutdown();
  for (const [name, handler] of signalHandlers) process.removeListener(name, handler);
  // Re-raise for the default action only; a host listener already received this same signal.
  if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
};
const signalHandlers = (['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGQUIT'] as const)
  .map(signal => [signal, () => terminated(signal)] as const);
export function trackSignerGroup(child: ChildProcessWithoutNullStreams, reapTimeoutMs = 900, cleanup?: () => void, terminalReader = false) {
  const pid = child.pid;
  if (!pid) throw new Error('PROCESS_SIGNER_UNAVAILABLE');
  if (!groups.size) {
    process.on('exit', shutdown);
    for (const [signal, handler] of signalHandlers) process.on(signal, handler);
  }
  const kill = (signal: NodeJS.Signals) => {
    killGroup(pid, signal);
    // The hardware terminal reader briefly joins the terminal owner's group.
    if (terminalReader) { try { signalChild(child, signal); } catch { /* Already reaped. */ } }
  };
  groups.set(pid, () => { kill('SIGKILL'); cleanup?.(); });
  let closed = false;
  const close = new Promise<void>(resolve => child.once('close', () => { closed = true; resolve(); }));
  const forget = () => {
    groups.delete(pid);
    if (!groups.size) {
      process.removeListener('exit', shutdown);
      for (const [signal, handler] of signalHandlers) process.removeListener(signal, handler);
    }
  };
  return { close, forget, killGroup: () => kill('SIGKILL'),
    async stop(cooperate: () => void): Promise<void> {
      // Timers remain referenced: shutdown always completes and reaps the leader.
      cooperate();
      await new Promise(resolve => setTimeout(resolve, 250));
      kill('SIGTERM');
      await new Promise(resolve => setTimeout(resolve, 750));
      kill('SIGKILL'); // Also when the leader exited with stdout still held by descendants.
      let reapTimer: ReturnType<typeof setTimeout> | undefined;
      try { if (!closed) await Promise.race([close, new Promise(resolve => { reapTimer = setTimeout(resolve, Math.min(900, reapTimeoutMs)); })]); }
      finally { clearTimeout(reapTimer); }
      child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy();
      forget();
    } };
}
