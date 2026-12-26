// Keep missing-manager refusals terminal for direct refresh-handler callers as well as the public router.
import { assertInstallationUpdateManager, inspectInstallation, requiresInstallationUpdate } from '../../installation/manager.mjs';
import type { HandlerContext, HandlerResult } from './types.js';

export function refreshInstallationRefusal(ctx: HandlerContext): HandlerResult | undefined {
  if (!requiresInstallationUpdate(['refresh', ...ctx.args])) return;
  try {
    assertInstallationUpdateManager(inspectInstallation({ actualRoot: ctx.frameworkRoot, createIfMissing: false }));
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'AIWG_INSTALLATION_MANAGER_MISSING' || code === 'AIWG_INSTALLATION_INVALID') {
      return { exitCode: code === 'AIWG_INSTALLATION_MANAGER_MISSING' ? 1 : 78,
        message: error instanceof Error ? error.message : String(error) };
    }
    throw error;
  }
  return undefined;
}
