// Track detached groups through leader exit, cancellation and host shutdown.
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
const groups = new Set<number>();
function killGroup(pid: number, signal: NodeJS.Signals): void {
  try { process.kill(-pid, signal); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') { /* Never expose OS diagnostics. */ }
  }
}
const shutdown = () => { for (const pid of groups) killGroup(pid, 'SIGKILL'); };
const terminated = (signal: NodeJS.Signals) => {
  shutdown();
  for (const [name, handler] of signalHandlers) process.removeListener(name, handler);
  // Re-raise for the default action only; a host listener already received this same signal.
  if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
};
const signalHandlers = (['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGQUIT'] as const)
  .map(signal => [signal, () => terminated(signal)] as const);
export function trackSignerGroup(child: ChildProcessWithoutNullStreams) {
  const pid = child.pid;
  if (!pid) throw new Error('PROCESS_SIGNER_UNAVAILABLE');
  if (!groups.size) {
    process.on('exit', shutdown);
    for (const [signal, handler] of signalHandlers) process.on(signal, handler);
  }
  groups.add(pid);
  let closed = false;
  const close = new Promise<void>(resolve => child.once('close', () => { closed = true; resolve(); }));
  const forget = () => {
    groups.delete(pid);
    if (!groups.size) {
      process.removeListener('exit', shutdown);
      for (const [signal, handler] of signalHandlers) process.removeListener(signal, handler);
    }
  };
  return { close, forget, killGroup: () => killGroup(pid, 'SIGKILL'),
    async stop(cooperate: () => void): Promise<void> {
      // Timers remain referenced: shutdown always completes and reaps the leader.
      cooperate();
      await new Promise(resolve => setTimeout(resolve, 250));
      killGroup(pid, 'SIGTERM');
      await new Promise(resolve => setTimeout(resolve, 750));
      killGroup(pid, 'SIGKILL'); // Also when the leader exited with stdout still held by descendants.
      let reapTimer: ReturnType<typeof setTimeout> | undefined;
      try { if (!closed) await Promise.race([close, new Promise(resolve => { reapTimer = setTimeout(resolve, 900); })]); }
      finally { clearTimeout(reapTimer); }
      child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy();
      forget();
    } };
}
