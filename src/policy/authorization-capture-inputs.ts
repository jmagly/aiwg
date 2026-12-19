// Freeze public policy topology as well as bytes, so post-await checks need no further asynchronous read.
import { join } from 'node:path';
import { getConfigPath } from '../config/control-config-path.js';
import { projectAiwgPath } from '../config/project-artifacts.js';
import { optionalPublic } from '../effects/host-registry/inventory.js';
import { digest } from '../effects/host-registry/files.mjs';
import { loadHitlLayers } from './hitl-config.js';
export async function capturePolicyInputs(workspace: string) {
  const inputs = new Map<string, string | null>();
  const loaded = await loadHitlLayers(workspace, { inspectDirectory: async directory => {
    for (const path of [getConfigPath(directory), projectAiwgPath(directory, 'aiwg.config'), join(directory, '.aiwg-location')]) {
      const bytes = optionalPublic(path); inputs.set(path, bytes ? digest(bytes) : null);
    }
  } });
  return { loaded, inputs };
}
export function assertCapturePolicyInputs(inputs: Map<string, string | null>): void {
  for (const [path, expected] of inputs) {
    const bytes = optionalPublic(path);
    if ((bytes ? digest(bytes) : null) !== expected) throw new Error('CAPTURE_INPUT_CHANGED');
  }
}
