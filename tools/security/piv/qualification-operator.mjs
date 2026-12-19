// Native forms and public evidence review use the existing foreground terminal owner.
import { impl, requireCase } from './qualification-api.mjs';
export async function operatorContext(dependencies = {}) {
  const terminal = await impl('effects/host-registry/terminal.js');
  const interaction = dependencies.interaction ?? {};
  return { interaction,
    ask: label => terminal.terminalPrompt(label, interaction),
    confirm: (display, expected) => terminal.terminalConfirm(display, expected, interaction),
    async counts(label) {
      const value = await terminal.terminalPrompt(`${label}: enter observed PIN prompt count,touch count (numbers only): `, interaction);
      requireCase(/^[0-9]{1,2},[0-9]{1,2}$/.test(value) && value === value.trim(), 'PIV_COUNTS_INVALID');
      const [pinPrompts, touches] = value.split(',').map(Number); return { pinPrompts, touches };
    },
  };
}
