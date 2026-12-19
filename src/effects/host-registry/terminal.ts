// Foreground account terminal consent; test closures are in-process dependencies, never serialized flags.
import { openSync, closeSync, createWriteStream } from 'node:fs';
import { isatty, ReadStream } from 'node:tty';
import { createInterface } from 'node:readline/promises';
import { finished } from 'node:stream/promises';
import { boundedExecFileSync } from '../../process/bounded-child-process.mjs';
import { assertSigningBoundary } from './environment.mjs';
export interface RegistryInteraction {
  confirm?: (display: string, expected: string) => Promise<void>;
  prompt?: (label: string) => Promise<string>;
}
export const terminalOS = { open: () => openSync('/dev/tty', 'r+'), close: closeSync, isatty,
  groups: () => String(boundedExecFileSync('/bin/ps', ['-o', 'pgid=,tpgid=', '-p', String(process.pid)], 'quick', { encoding: 'utf8', cwd: '/', env: { LC_ALL: 'C' }, timeout: 5000 })).trim().split(/\s+/) };
export async function terminalConfirm(display: string, expected: string, interaction: RegistryInteraction = {}): Promise<void> {
  assertSigningBoundary();
  if (interaction.confirm) return interaction.confirm(display, expected);
  if (await foregroundQuestion(`${display}\nType ${expected}: `) !== expected) throw new Error('OPERATOR_CONSENT_DECLINED');
}
export async function terminalPrompt(label: string, interaction: RegistryInteraction = {}): Promise<string> {
  assertSigningBoundary();
  if (interaction.prompt) return interaction.prompt(label);
  return foregroundQuestion(label);
}
async function foregroundQuestion(question: string): Promise<string> {
  let fd: number;
  try { fd = terminalOS.open(); } catch { throw new Error('FOREGROUND_TERMINAL_REQUIRED: run the filled command outside a worker in a foreground terminal'); }
  try {
    if (!terminalOS.isatty(fd)) throw new Error('FOREGROUND_TERMINAL_REQUIRED');
    const groups = terminalOS.groups();
    if (groups.length !== 2 || !/^[1-9][0-9]*$/.test(groups[0]) || groups[0] !== groups[1]) throw new Error('FOREGROUND_TERMINAL_REQUIRED');
    // Each stream owns its descriptor; the independently checked fd remains ours.
    // A tty stream uses pollable terminal input; fs streams can leave a blocked read
    // behind after destroy(), consuming the next confirmation's answer.
    const input = new ReadStream(openSync('/dev/tty', 'r'));
    const output = createWriteStream('/dev/tty', { flags: 'r+' });
    const prompt = createInterface({ input, output, terminal: true });
    const restoreMode = () => { if (input.isRaw) input.setRawMode(false); };
    const signals = (['SIGHUP', 'SIGINT', 'SIGTERM'] as const).map(signal => {
      const handler = () => {
        prompt.close();
        process.removeListener(signal, handler); process.kill(process.pid, signal);
      };
      process.on(signal, handler);
      return { signal, handler };
    });
    process.on('exit', restoreMode);
    try { return await prompt.question(question); }
    catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw new Error('OPERATOR_CONSENT_DECLINED');
      throw error;
    } finally {
      for (const { signal, handler } of signals) process.removeListener(signal, handler);
      process.removeListener('exit', restoreMode);
      restoreMode(); prompt.close(); input.destroy();
      const drained = finished(output); output.end(); await drained;
    }
  } finally { terminalOS.close(fd); }
}
