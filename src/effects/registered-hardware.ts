// Only a consumed native approval capture may load the registered PIV process adapter.
import { readPublicHostContext } from '../security/trust-host-read.mjs';
import { maintenanceContext } from './host-registry/trust-maintenance.js';
import { signingPreflight } from './host-registry/environment.mjs';
import { canonicalJson } from '../security/artifact-trust.js';
import { registeredHardwareTools } from './host-registry/hardware-qualification.js';
import { processSignerProvider, type HardwareProvider } from './process-signer.js';
export function registeredHardwareProvider(provider: HardwareProvider, workspace: string, generation: string, recheck: () => Promise<unknown>) {
  const context = () => {
    signingPreflight(process.env);
    const view = maintenanceContext(workspace) ?? readPublicHostContext(workspace, true);
    if (!view || view.digest !== generation || !view.registry.providers.some(p => canonicalJson(p) === canonicalJson(provider))
      || !view.project.approvals.some(a => a.providerRef === provider.id && a.mode === 'independent' && a.publicSpkiDer === provider.publicSpkiDer)) throw new Error('HOST_REGISTRY_CHANGED');
    return view;
  };
  const { tool, module } = registeredHardwareTools(provider, context().registry);
  return processSignerProvider(provider, { tool, hardware: { module, lane: 'approval' },
    async preflight() { await recheck(); registeredHardwareTools(provider, context().registry); } });
}
