// Execute a pinned source helper without a shell, inherited environment or unbounded descendants.
import { spawn } from 'node:child_process';
import { sourceFailure } from './key-source-errors.js';
export interface SourceCommand {
  executable: string; args: string[]; env: NodeJS.ProcessEnv; stdin?: Buffer;
  signal: AbortSignal; timeoutMs: number; maxBytes?: number;
}
export async function runSourceCommand(command: SourceCommand): Promise<Buffer> {
  if (command.signal.aborted) throw sourceFailure('cancelled');
  return new Promise((resolve, reject) => {
    const child = spawn(command.executable, command.args, { shell: false, detached: true, cwd: '/',
      env: command.env, stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    let size = 0, error: ReturnType<typeof sourceFailure> | undefined, killing: ReturnType<typeof setTimeout> | undefined;
    const kill = (signal: NodeJS.Signals) => { try { if (child.pid) process.kill(-child.pid, signal); } catch { /* Already reaped. */ } };
    const stop = (reason: Parameters<typeof sourceFailure>[0]) => {
      error ??= sourceFailure(reason); kill('SIGTERM');
      killing ??= setTimeout(() => kill('SIGKILL'), 1000);
    };
    const abort = () => stop('cancelled');
    const timer = setTimeout(() => stop('timed-out'), Math.max(1, command.timeoutMs));
    command.signal.addEventListener('abort', abort, { once: true });
    if (command.signal.aborted) abort();
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > (command.maxBytes ?? 16384)) stop('oversized'); else chunks.push(chunk);
    });
    // Stderr is counted and discarded; vendor messages never establish absence or enter errors.
    child.stderr.on('data', (chunk: Buffer) => { size += chunk.length; if (size > (command.maxBytes ?? 16384)) stop('oversized'); });
    child.once('error', () => { error ??= sourceFailure('tool-unavailable'); });
    child.stdin.on('error', () => { /* Exit classification occurs after close. */ });
    child.once('close', code => {
      clearTimeout(timer); clearTimeout(killing); kill('SIGKILL');
      command.signal.removeEventListener('abort', abort);
      if (error || code !== 0) { for (const chunk of chunks) chunk.fill(0); reject(error ?? sourceFailure('manager-refused')); }
      else { const output = Buffer.concat(chunks); for (const chunk of chunks) chunk.fill(0); resolve(output); }
    });
    child.stdin.end(command.stdin);
  });
}
