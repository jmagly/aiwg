import { importImpl } from '../../_resolve-impl.mjs';

/** Home-level tasks must never be published while a provider plan is staging. */
export async function deployDesktopSurfaces(targetDir, opts) {
  if (opts.staging) return;
  const { deployClaudeDesktop } = await importImpl(import.meta.url, 'providers/claude-desktop-deploy.js');
  const desktop = await deployClaudeDesktop(targetDir, opts);
  if (desktop) {
    for (const diagnostic of desktop.diagnostics) console.warn(`Claude Desktop: ${diagnostic}`);
    if (!opts.quiet) console.log(`Claude Desktop scheduled tasks: support: degraded. ${desktop.manualStep}`);
  }
}
