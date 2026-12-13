// Arguments that resume an update in the newly installed release. Keep this file import-free:
// already-installed releases load it from the next package through deploy-agents.mjs.
const CONTINUE_FLAG = { refresh: '--skip-update', update: '--skip-check' } as const;
// Every spelling of the two commands, including their aliases in the handlers.
const SPELLINGS: Record<string, keyof typeof CONTINUE_FLAG> = {
  refresh: 'refresh', '--refresh': 'refresh', sync: 'refresh', '--sync': 'refresh',
  update: 'update', '--update': 'update', '-update': 'update', upgrade: 'update',
};
const UPDATE_VALUES = new Set(['--channel', '--version', '--manager']);

export type UpdateCommand = keyof typeof CONTINUE_FLAG;

/** Drop the selectors that only choose which version to install. */
export function continuationArgs(command: UpdateCommand, args: string[]): string[] {
  const flag = CONTINUE_FLAG[command];
  const kept: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (UPDATE_VALUES.has(args[index])) index += 1;
    else if (args[index] !== '--offline' && args[index] !== flag) kept.push(args[index]);
  }
  return [command, flag, ...kept];
}

/** The continuation for a CLI argument list, or null when it is not an update. */
export function continuationForCli(argv: string[]): string[] | null {
  const at = argv.findIndex(arg => !arg.startsWith('-') || Object.hasOwn(SPELLINGS, arg));
  if (at < 0 || !Object.hasOwn(SPELLINGS, argv[at])) return null;
  const command = SPELLINGS[argv[at]];
  return continuationArgs(command, [...argv.slice(0, at), ...argv.slice(at + 1)]);
}
