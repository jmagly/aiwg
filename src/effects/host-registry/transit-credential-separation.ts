// Refuse stored transit input/key collisions before any credential is opened.
import { assertCredentialKeySeparation } from './credential-key-separation.js';
import { transitInputs } from './transit-resources.js';
import { EffectLedgerError } from '../errors.js';
import type { HostRegistry } from './schema-types.js';
import type { TransitProvider } from '../transit-signer.js';

export function assertTransitCredentialKeySeparation(registry: HostRegistry, provider: TransitProvider): void {
  for (const input of transitInputs(registry, provider)) {
    if (input.kind !== 'private-file') continue;
    try { assertCredentialKeySeparation(registry, input); }
    catch (error) {
      // Preserve the existing value-free refusal through the signer's error boundary.
      const code = 'CREDENTIAL_INPUT_SIGNING_KEY_COLLISION';
      if ((error as Error).message === code) throw new EffectLedgerError('integrity', code, code);
      throw error;
    }
  }
}
