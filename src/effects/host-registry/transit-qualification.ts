// Transit-specific qualification stays in the existing content-addressed host evidence store.
import { dirname, join } from 'node:path';
import { release } from 'node:os';
import { accountPaths, checkedAncestors, checkedFile, digest } from './files.mjs';
import { parseProtectedJson } from './json.mjs';
import { validateShape } from './schema.mjs';
import { objectDigest } from './operation.js';
import { assertNativeTool } from './native-tool.js';
import type { HostRegistry, HostTransitQualification } from './schema-types.js';
import type { TransitProvider } from '../transit-signer.js';
export const TRANSIT_QUALIFICATION_OUTCOMES = Object.freeze(['openbao-real-offline', 'exact-bytes', 'jev-acl-denied',
  'pinned-version', 'tls-ca', 'cancel', 'audit-pair-budget']);
export function transitResourcesDigest(registry: HostRegistry): string {
  return objectDigest({ tools: registry.tools, credentialInputs: registry.credentialInputs,
    providers: registry.providers.map(({ qualification: _qualification, ...provider }) => provider),
    projects: registry.projects, jevRefusals: registry.jevRefusals, tombstones: registry.tombstones });
}
export function registeredTransitCa(provider: TransitProvider, registry: HostRegistry): Buffer {
  const paths = accountPaths();
  const recheck = checkedAncestors(dirname(provider.caFile), paths.account.uid);
  const ca = checkedFile(provider.caFile, paths.account.uid, 64 * 1024);
  assertTransitQualification(provider, registry, digest(ca));
  recheck();
  return ca;
}
export function assertTransitQualification(provider: TransitProvider, registry: HostRegistry, caDigest: string): void {
  if (!provider.qualification) throw new Error('TRANSIT_QUALIFICATION_REQUIRED');
  const paths = accountPaths();
  const directory = join(paths.security, 'qualification');
  let recheck: () => void, bytes: Buffer;
  try {
    recheck = checkedAncestors(directory, paths.account.uid);
    bytes = checkedFile(join(directory, `${provider.qualification.digest.slice(7)}.json`), paths.account.uid, 64 * 1024);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('TRANSIT_QUALIFICATION_REQUIRED');
    throw error;
  }
  if (digest(bytes) !== provider.qualification.digest) throw new Error('TRANSIT_QUALIFICATION_CHANGED');
  validateTransitQualification(provider, registry, parseProtectedJson(bytes), caDigest);
  recheck();
}
export function validateTransitQualification(provider: TransitProvider, registry: HostRegistry, value: unknown, caDigest: string): HostTransitQualification {
  const record = validateShape<HostTransitQualification>('transitQualification', value);
  const { qualification: _qualification, ...configuration } = provider;
  if (record.providerId !== provider.id || record.providerConfigDigest !== objectDigest(configuration)
    || record.resourcesDigest !== transitResourcesDigest(registry) || record.caDigest !== caDigest
    || record.runtimeVersion !== process.version || record.kernelVersion !== release() || record.clientVersion !== 'node-https-v1'
    || !/^OpenBao v[0-9]+\.[0-9]+\.[0-9]+(?:[-+].*)?$/.test(record.serverVersion)
    || record.measuredMaxMs > record.budgetMs || Date.parse(record.acceptedAt) > Date.now()
    || new Set(record.outcomes.map(outcome => outcome.id)).size !== record.outcomes.length
    || TRANSIT_QUALIFICATION_OUTCOMES.some(id => !record.outcomes.some(outcome => outcome.id === id && outcome.status === 'passed'))
    || record.outcomes.some(outcome => outcome.status !== 'passed')) throw new Error('TRANSIT_QUALIFICATION_CHANGED');
  for (const input of registry.credentialInputs) if (input.kind === 'native') {
    const tool = registry.tools.find(tool => tool.id === input.toolRef);
    if (!tool) throw new Error('TRANSIT_QUALIFICATION_CHANGED');
    assertNativeTool(tool);
  }
  return record;
}
