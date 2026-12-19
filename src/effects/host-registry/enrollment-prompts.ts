// Fill only absent public enrollment values through the existing foreground terminal boundary.
import { terminalPrompt, type RegistryInteraction } from './terminal.js';
import type { RegistryArgs } from './arguments.js';
const fields = ['workspace', 'principal', 'tier', 'approval-ref', 'expected-registry-digest'] as const;
export async function fillStrictEnrollmentArgs(args: RegistryArgs, interaction: RegistryInteraction = {}): Promise<void> {
  if (!args.flags.has('enable-strict') || !args.flags.has('interactive')) return;
  const missing: string[] = fields.filter(field => !args.flags.has(field));
  if (!args.delegations.length) missing.push('delegation');
  for (const flag of missing) {
    let value: string;
    try { value = (await terminalPrompt(`Supply --${flag}${flag === 'delegation' ? ' (space-separated IDs)' : ''}: `, interaction)).trim(); }
    catch (error) {
      if (error instanceof Error && error.message.startsWith('FOREGROUND_TERMINAL_REQUIRED')) throw new Error(`Supply --${flag}: a foreground TTY is required to prompt for missing values`);
      throw error;
    }
    if (!value) throw new Error(`Supply --${flag}`);
    if (flag === 'delegation') {
      const ids = value.split(/\s+/);
      if (new Set(ids).size !== ids.length) throw new Error('Duplicate delegation');
      args.delegations.push(...ids);
    } else args.flags.set(flag, value);
  }
}
