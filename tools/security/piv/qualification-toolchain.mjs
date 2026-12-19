// Choose exactly one reviewed Python/vendor closure from the fixed public registry before executing probes.
import { impl, requireCase } from './qualification-api.mjs';
export async function pinnedToolchain(ctx) {
  const { readJevRegistry } = await impl('effects/host-registry/store.mjs');
  const { hardwareHelperArgs } = await impl('effects/hardware-terminal.js');
  const { assertProcessSignerTool } = await impl('effects/process-signer-tool.js');
  const view = await readJevRegistry(); requireCase(view, 'PIV_ADOPTION_REQUIRED');
  const pairs = view.registry.tools.flatMap(tool => view.registry.tools.flatMap(module => {
    try { return [{ tool, module, args: hardwareHelperArgs(tool, module) }]; } catch { return []; }
  }));
  requireCase(pairs.length === 1, 'PIV_PINNED_TOOL_PAIR_REQUIRED');
  const { tool, module, args } = pairs[0]; assertProcessSignerTool(tool); assertProcessSignerTool(module, '/', false);
  return { python: tool.path, helper: args[3], module: module.path, ykman: args[5] };
}
