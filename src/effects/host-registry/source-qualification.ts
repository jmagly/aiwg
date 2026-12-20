// Dispatch kind-specific evidence in the existing host qualification store; shape never activates a product.
import { dirname, join } from 'node:path';
import { release } from 'node:os';
import { accountPaths, checkedAncestors, checkedFile, digest } from './files.mjs';
import { parseProtectedJson } from './json.mjs';
import { validateShape } from './schema.mjs';
import { objectDigest } from './operation.js';
import { transitResourcesDigest } from './transit-qualification.js';
import { sourceFailure } from '../key-source-errors.js';
import { validateTpmQualification } from './source-tpm-qualification.js';
import type { HostProvider, HostRegistry, HostSourceKvQualification, HostSourceOnepasswordQualification,
  HostSourceBitwardenQualification, HostSourceKeychainQualification, HostQualification } from './schema-types.js';
export type SourceQualification = HostSourceKvQualification | HostSourceOnepasswordQualification | HostSourceBitwardenQualification | HostSourceKeychainQualification | HostQualification;
import { SOURCE_PRODUCT_QUALIFIED } from './source-products.js';
export { SOURCE_PRODUCT_QUALIFIED } from './source-products.js';
export const SOURCE_OUTCOMES = Object.freeze(['product-real', 'uid-isolation', 'ipc-isolation', 'nonprompting',
  'cold-warm-contention', 'cancel-cleanup', 'rotation-loss', 'leak-canaries', 'audit-pair-budget']);
const definitions = { 'vault-kv-v2': 'sourceKvQualification', onepassword: 'sourceOnepasswordQualification',
  bitwarden: 'sourceBitwardenQualification', keychain: 'sourceKeychainQualification' } as const;
export function validateSourceQualification(provider: HostProvider, registry: HostRegistry, value: unknown, caDigest?: string): SourceQualification {
  if (provider.kind === 'onepassword' && provider.session.mode === 'desktop') throw sourceFailure('unsupported-profile');
  if (provider.kind === 'tpm-credential') return validateTpmQualification(provider, registry, value);
  if (!(provider.kind in definitions)) throw sourceFailure('unsupported-profile');
  const record = validateShape<Exclude<SourceQualification, HostQualification>>(definitions[provider.kind as keyof typeof definitions], value);
  const { qualification: _qualification, ...configuration } = provider;
  if (record.kind !== provider.kind || record.providerId !== provider.id || record.providerConfigDigest !== objectDigest(configuration)
    || record.resourcesDigest !== transitResourcesDigest(registry) || record.toolClosureDigest !== objectDigest(registry.tools)
    || record.runtimeVersion !== process.version || record.kernelVersion !== release() || record.uid !== accountPaths().account.uid
    || record.measuredMaxMs > record.budgetMs || Date.parse(record.acceptedAt) > Date.now()
    || new Set(record.outcomes.map(o => o.id)).size !== record.outcomes.length || record.outcomes.some(o => o.status !== 'passed')
    || SOURCE_OUTCOMES.some(id => !record.outcomes.some(o => o.id === id && o.status === 'passed'))
    || provider.kind === 'onepassword' && record.productMode !== provider.session.mode
    || provider.kind === 'bitwarden' && record.productMode !== 'dedicated-account'
    || record.kind === 'vault-kv-v2' && (record.caDigest !== caDigest || !/^(OpenBao|Vault) v[0-9]+\.[0-9]+\.[0-9]+/.test(record.productVersion))) throw sourceFailure('qualification-required');
  return record;
}
export function assertSourceQualification(provider: HostProvider, registry: HostRegistry, caDigest?: string): void {
  if (provider.kind === 'onepassword' && provider.session.mode === 'desktop') throw sourceFailure('unsupported-profile');
  if (!(provider.kind in SOURCE_PRODUCT_QUALIFIED) || !SOURCE_PRODUCT_QUALIFIED[provider.kind as keyof typeof SOURCE_PRODUCT_QUALIFIED]
    || !provider.qualification) throw sourceFailure('qualification-required');
  const paths = accountPaths(), directory = join(paths.security, 'qualification');
  const recheck = checkedAncestors(directory, paths.account.uid);
  const bytes = checkedFile(join(directory, `${provider.qualification.digest.slice(7)}.json`), paths.account.uid, 64 * 1024);
  if (digest(bytes) !== provider.qualification.digest) throw sourceFailure('qualification-required');
  if (provider.kind === 'vault-kv-v2' && !caDigest) {
    const checkCa = checkedAncestors(dirname(provider.caFile), paths.account.uid);
    caDigest = digest(checkedFile(provider.caFile, paths.account.uid, 64 * 1024)); checkCa();
  }
  validateSourceQualification(provider, registry, parseProtectedJson(bytes), caDigest); recheck();
}
