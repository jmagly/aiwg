// Recheck the protected registry and qualified tool around each plugin lifecycle.
import { readPublicHostContext } from '../security/trust-host-read.mjs';
import { maintenanceContext } from './host-registry/trust-maintenance.js';
import { signingPreflight } from './host-registry/environment.mjs';
import { canonicalJson } from '../security/artifact-trust.js';
import { registeredProcessTool } from './host-registry/process-qualification.js';
import { processSignerProvider, type PluginProvider } from './process-signer.js';
import type { Session } from './host.js';
export function registeredProcessProvider(provider: PluginProvider, session: Session, generation: string) {
  const context = () => {
    signingPreflight(session.env);
    const view = maintenanceContext(session.projectDir) ?? readPublicHostContext(session.projectDir, true);
    if (!view || view.digest !== generation || !view.registry.providers.some(p => canonicalJson(p) === canonicalJson(provider))) throw new Error('HOST_REGISTRY_CHANGED');
    return view;
  };
  const tool = registeredProcessTool(provider, context().registry);
  return processSignerProvider(provider, { tool, operationTimeoutMs: 8000,
    async preflight() {
      const { selectedProvider } = await import('./host-registry/selection.js');
      const selected = await selectedProvider(session, true);
      if (selected.generation !== generation || selected.provider.id !== provider.id) throw new Error('HOST_REGISTRY_CHANGED');
      registeredProcessTool(provider, context().registry);
    } });
}
