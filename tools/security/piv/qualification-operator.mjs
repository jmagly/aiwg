// Native forms and public evidence review use the existing foreground terminal owner.
import { impl, requireCase } from './qualification-api.mjs';
export async function operatorContext(dependencies = {}) {
  const terminal = await impl('effects/host-registry/terminal.js');
  const interaction = dependencies.interaction ?? {};
  return { interaction,
    ask: label => terminal.terminalPrompt(label, interaction),
    confirm: (display, expected) => terminal.terminalConfirm(display, expected, interaction),
    // A mistyped observation re-asks (up to three attempts) instead of ending a long hardware run.
    // Spaces around the comma are accepted; the invalid value is never echoed.
    async counts(label) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        const value = await terminal.terminalPrompt(`${label}: enter observed PIN prompt count,touch count, for example 1,1: `, interaction);
        const match = /^[ \t]*([0-9]{1,2})[ \t]*,[ \t]*([0-9]{1,2})[ \t]*$/.exec(value);
        if (match) return { pinPrompts: Number(match[1]), touches: Number(match[2]) };
        if (attempt < 3) process.stderr.write('Not understood. Type two numbers separated by a comma, for example 1,1.\n');
      }
      requireCase(false, 'PIV_COUNTS_INVALID');
    },
  };
}
