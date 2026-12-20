// TPM qualification consumes the existing TPM-specific host evidence definition.
import { release } from 'node:os';
import { accountPaths } from './files.mjs';
import { objectDigest } from './operation.js';
import { validateShape } from './schema.mjs';
import { sourceResourceManifest } from './source-resources.js';
import { sourceFailure } from '../key-source-errors.js';
import type { TpmSource } from '../key-source-tpm.js';
import type { HostQualification, HostRegistry } from './schema-types.js';
export const TPM_OUTCOMES = ['product-real', 'actual-header', 'authenticated-decrypt', 'wrong-uid', 'wrong-name',
  'host-session', 'user-service', 'broker-policy', 'pcr-policy', 'rotation-loss', 'leak-canaries', 'audit-pair-budget', 'cancel-cleanup'];
export function validateTpmQualification(provider: TpmSource, registry: HostRegistry, value: unknown): HostQualification {
  const record = validateShape<HostQualification>('qualification', value);
  const { qualification: _, ...configuration } = provider;
  const client = registry.tools.find(tool => tool.id === provider.toolRef);
  if (record.providerId !== provider.id || record.providerConfigDigest !== objectDigest(configuration)
    || record.toolClosureDigest !== objectDigest(registry.tools) || record.manifestDigest !== sourceResourceManifest(registry).digest
    || record.runtimeVersion !== process.version || record.kernelVersion !== release() || !client || record.clientVersion !== client.version
    || !/^systemd 259\b/.test(record.clientVersion) || !record.brokerVersion || !/^systemd 259\b/.test(record.brokerVersion)
    || provider.uid !== accountPaths().account.uid || record.uidVerification !== 'authenticated-decrypt'
    || !record.wrongUidRefused || !record.wrongNameRefused || objectDigest(record.parsedProfile) !== objectDigest(provider.parsedProfile)
    || record.budgetMs > 8000 || record.measuredMaxMs > record.budgetMs || Date.parse(record.acceptedAt) > Date.now()
    || new Set(record.outcomes.map(o => o.id)).size !== record.outcomes.length || record.outcomes.some(o => o.status !== 'passed')
    || TPM_OUTCOMES.some(id => !record.outcomes.some(o => o.id === id && o.status === 'passed'))) throw sourceFailure('qualification-required');
  return record;
}
