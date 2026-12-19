// Load an approval source only after native acceptance; routine selection never imports this owner.
import { dirname } from 'node:path';
import { observeHardwareEvent } from './hardware-observation.js';
import { LedgerSigningKey, parseLedgerPrivateKey, type LedgerSigner } from './keys.js';
import { accountPaths, checkedAncestors, checkedFile } from './host-registry/files.mjs';
import type { HostProvider, HostRegistry } from './host-registry/schema-types.js';
import { registeredHardwareTools } from './host-registry/hardware-qualification.js';
export function assertApprovalSource(provider: HostProvider, registry: HostRegistry): void {
  if (provider.kind === 'hardware') { registeredHardwareTools(provider, registry); return; }
  if (provider.kind !== 'file') throw new Error('APPROVAL_SOURCE_UNSUPPORTED');
}
export async function loadApprovalSigner(provider: HostProvider, workspace: string, generation: string,
  recheck: () => Promise<unknown>, signal?: AbortSignal): Promise<LedgerSigner> {
  if (provider.kind === 'hardware') {
    observeHardwareEvent('approvalLoads');
    const { registeredHardwareProvider } = await import('./registered-hardware.js');
    return registeredHardwareProvider(provider, workspace, generation, recheck).load({ signal });
  }
  if (provider.kind !== 'file') throw new Error('APPROVAL_SOURCE_UNSUPPORTED');
  checkedAncestors(dirname(provider.path), accountPaths().account.uid);
  return new LedgerSigningKey(parseLedgerPrivateKey(checkedFile(provider.path, accountPaths().account.uid, 16384).toString('utf8')));
}
