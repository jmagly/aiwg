// Content-addressed process qualification uses the existing host evidence directory.
import { join } from 'node:path';
import { release } from 'node:os';
import { accountPaths, checkedAncestors, checkedFile, digest } from './files.mjs';
import { objectDigest } from './operation.js';
import { transitResourcesDigest } from './transit-qualification.js';
import { validateShape } from './schema.mjs';
import type { HostProcessQualification, HostRegistry } from './schema-types.js';
import type { PluginProvider } from '../process-signer.js';
import { assertProcessSignerTool } from '../process-signer-tool.js';
import { parseSignerLine, closedSignerObject as closed } from '../process-signer-wire.js';
export const PROCESS_QUALIFICATION_OUTCOMES = Object.freeze(['exact-bytes', 'strict-wire', 'process-tree-cleanup',
  'secret-isolation', 'tool-closure', 'audit-pair-budget']);
export function registeredProcessTool(provider: PluginProvider, registry: HostRegistry) {
  if (process.platform !== 'linux') throw new Error('PROCESS_SIGNER_PLATFORM_UNSUPPORTED');
  if (provider.interaction !== 'none') throw new Error('PROCESS_SIGNER_INTERACTION_REQUIRED');
  const tool = registry.tools.find(tool => tool.id === provider.toolRef);
  if (!tool) throw new Error('PROCESS_SIGNER_TOOL_MISSING');
  assertProcessSignerTool(tool);
  if (!provider.qualification) throw new Error('PROCESS_SIGNER_QUALIFICATION_REQUIRED');
  const paths = accountPaths(), directory = join(paths.security, 'qualification');
  const recheck = checkedAncestors(directory, paths.account.uid);
  const bytes = checkedFile(join(directory, `${provider.qualification.digest.slice(7)}.json`), paths.account.uid, 65536);
  if (digest(bytes) !== provider.qualification.digest) throw new Error('PROCESS_SIGNER_QUALIFICATION_CHANGED');
  let record: HostProcessQualification;
  try { record = validateShape<HostProcessQualification>('processQualification', parseSignerLine(bytes)); }
  catch { throw new Error('PROCESS_SIGNER_QUALIFICATION_CHANGED'); }
  const { qualification: _qualification, ...configuration } = provider;
  if (!closed(record, ['schemaVersion', 'kind', 'providerId', 'providerConfigDigest', 'resourcesDigest', 'runtimeVersion',
    'kernelVersion', 'protocol', 'budgetMs', 'measuredMaxMs', 'acceptedAt', 'outcomes'])
    || record.schemaVersion !== 'aiwg.host-key-qualification.v1' || record.kind !== 'plugin' || record.providerId !== provider.id
    || record.providerConfigDigest !== objectDigest(configuration) || record.resourcesDigest !== transitResourcesDigest(registry)
    || record.runtimeVersion !== process.version || record.kernelVersion !== release() || record.protocol !== 'aiwg-signer.v1'
    || !Number.isSafeInteger(record.budgetMs) || record.budgetMs < 1 || record.budgetMs > 8000
    || !Number.isSafeInteger(record.measuredMaxMs) || record.measuredMaxMs < 1 || record.measuredMaxMs > record.budgetMs
    || typeof record.acceptedAt !== 'string' || !Number.isFinite(Date.parse(record.acceptedAt)) || Date.parse(record.acceptedAt) > Date.now()
    || !Array.isArray(record.outcomes) || record.outcomes.length !== PROCESS_QUALIFICATION_OUTCOMES.length
    || PROCESS_QUALIFICATION_OUTCOMES.some(id => !record.outcomes.some((outcome: any) => closed(outcome, ['id', 'status', 'durationMs', 'evidenceDigest'])
      && outcome.id === id && outcome.status === 'passed'))) throw new Error('PROCESS_SIGNER_QUALIFICATION_CHANGED');
  recheck(); return tool;
}
