// Administrative decisions use protected policy snapshots after validating live source assertions.
import { acceptedPolicyLayers } from '../effects/host-registry/administrative.js';
import { maintenanceContext } from '../effects/host-registry/trust-maintenance.js';
import { readPublicHostContext } from '../security/trust-host-read.mjs';
import type { HitlLayer } from './hitl-types.js';
export async function acceptedActionLayers(workspace: string, fallback: HitlLayer[]): Promise<HitlLayer[]> {
  const context = maintenanceContext(workspace) ?? readPublicHostContext(workspace);
  return context ? acceptedPolicyLayers(context.project) : fallback;
}
