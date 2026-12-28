// Refuse stored transit input/key collisions before any credential is opened.
import { assertCredentialKeySeparation } from './credential-key-separation.js';
import { transitInputs } from './transit-resources.js';
import { HostRegistryError } from './errors.mjs';
import { EffectLedgerError } from '../errors.js';
import type { HostRegistry } from './schema-types.js';
import type { TransitProvider } from '../transit-signer.js';

export function assertTransitCredentialKeySeparation(registry: HostRegistry, provider: TransitProvider): void {
  for (const input of transitInputs(registry, provider)) {
    try { assertCredentialKeySeparation(registry, input); }
    catch (error) {
      // Preserve the existing value-free refusal through the signer's error boundary.
      const code = 'CREDENTIAL_INPUT_SIGNING_KEY_COLLISION';
      if (error instanceof HostRegistryError && error.code === code) throw new EffectLedgerError('integrity', code, code);
      throw error;
    }
  }
}
