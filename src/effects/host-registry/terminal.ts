// Foreground account terminal consent; test closures are in-process dependencies, never serialized flags.
import { openSync, closeSync, createReadStream, createWriteStream } from 'node:fs';
import { isatty } from 'node:tty';
import { createInterface } from 'node:readline/promises';
import { finished } from 'node:stream/promises';
import { boundedExecFileSync } from '../../process/bounded-child-process.mjs';
import { assertSigningBoundary } from './environment.mjs';
export interface RegistryInteraction {
  confirm?: (display: string, expected: string) => Promise<void>;
}
export const terminalOS = { open: () => openSync('/dev/tty', 'r+'), close: closeSync, isatty,
  groups: () => String(boundedExecFileSync('/bin/ps', ['-o', 'pgid=,tpgid=', '-p', String(process.pid)], 'quick', { encoding: 'utf8', cwd: '/', env: { LC_ALL: 'C' }, timeout: 5000 })).trim().split(/\s+/) };
export async function terminalConfirm(display: string, expected: string, interaction: RegistryInteraction = {}): Promise<void> {
  assertSigningBoundary();
  if (interaction.confirm) return interaction.confirm(display, expected);
  let fd: number;
  try { fd = terminalOS.open(); } catch { throw new Error('FOREGROUND_TERMINAL_REQUIRED: run the filled command outside a worker in a foreground terminal'); }
  try {
    if (!terminalOS.isatty(fd)) throw new Error('FOREGROUND_TERMINAL_REQUIRED');
    const groups = terminalOS.groups();
    if (groups.length !== 2 || !/^[1-9][0-9]*$/.test(groups[0]) || groups[0] !== groups[1]) throw new Error('FOREGROUND_TERMINAL_REQUIRED');
    // Each stream owns its descriptor; the independently checked fd remains ours.
    const input = createReadStream('/dev/tty');
    const output = createWriteStream('/dev/tty', { flags: 'r+' });
    const prompt = createInterface({ input, output, terminal: true });
    try { if (await prompt.question(`${display}\nType ${expected}: `) !== expected) throw new Error('OPERATOR_CONSENT_DECLINED'); }
    finally {
      prompt.close(); input.destroy();
      const drained = finished(output); output.end(); await drained;
    }
  } finally { terminalOS.close(fd); }
}
