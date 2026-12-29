// Hardware qualification is content-bound to this device, tool closure and current host configuration.
import { assertHardwareRelease } from './hardware-release.js';
import { join } from 'node:path';
import { release, hostname } from 'node:os';
import { hardwareCandidateActive } from './hardware-bootstrap.js';
import { hardwareCaseSatisfied } from './hardware-qualification-policy.js';
import { accountPaths, checkedAncestors, checkedFile, digest } from './files.mjs';
import { objectDigest } from './operation.js';

import { validateShape } from './schema.mjs';
import { parseSignerLine } from '../process-signer-wire.js';
import { assertProcessSignerTool } from '../process-signer-tool.js';
import { hardwareHelperArgs } from '../hardware-terminal.js';
import type { HardwareProvider } from '../process-signer.js';
import type { HostHardwareQualification, HostHardwareReport, HostRegistry } from './schema-types.js';
export const HARDWARE_QUALIFICATION_OUTCOMES = Object.freeze(['preflight', 'offline-root', 'strict-enrollment', 'native-approval',
  'offline-bundle', 'boundary-vectors', 'routine-separation', 'cancel', 'remove', 'deadline', 'wire-faults',
  'wrong-pin-once', 'successor', 'historical-verification', 'lost-quorum']);
// Project enrollment changes authority, not the device capability or pinned executable closure.
// Live authority/configuration remains checked by the ordinary host resolver and transaction.
export function hardwareResourcesDigest(registry: HostRegistry): string {
  return objectDigest({ tools: registry.tools, credentialInputs: registry.credentialInputs,
    providers: registry.providers.map(({ qualification: _qualification, ...provider }) => provider),
    jevRefusals: registry.jevRefusals, tombstones: registry.tombstones });
}
export function registeredHardwareTools(provider: HardwareProvider, registry: HostRegistry) {
  assertHardwareRelease(provider, registry);
  if (process.platform !== 'linux') throw new Error('HARDWARE_PLATFORM_UNSUPPORTED');
  if (provider.interaction !== 'required' || provider.pinPolicy !== 'always' || provider.touchPolicy !== 'always') throw new Error('HARDWARE_POLICY_MISMATCH');
  const tool = registry.tools.find(t => t.id === provider.toolRef), module = registry.tools.find(t => t.id === provider.moduleRef);
  if (!tool || !module) throw new Error('HARDWARE_TOOL_MISSING');
  assertProcessSignerTool(tool); assertProcessSignerTool(module, '/', false); hardwareHelperArgs(tool, module);
  if (hardwareCandidateActive(provider, registry)) return { tool, module };
  if (!provider.qualification) throw new Error('HARDWARE_QUALIFICATION_REQUIRED');
  const paths = accountPaths(), directory = join(paths.security, 'qualification');
  const read = (id: string) => {
    const bytes = checkedFile(join(directory, `${id.slice(7)}.json`), paths.account.uid, 65536);
    if (digest(bytes) !== id) throw new Error('HARDWARE_QUALIFICATION_CHANGED');
    return parseSignerLine(bytes);
  };
  try {
    const recheck = checkedAncestors(directory, paths.account.uid);
    const record = validateShape<HostHardwareQualification>('hardwareQualification', read(provider.qualification.digest));
    const report = validateShape<HostHardwareReport>('hardwareReport', read(record.reportDigest));
    const started = Date.parse(report.startedAt), ended = Date.parse(report.endedAt), accepted = Date.parse(record.acceptedAt);
    const { qualification: _qualification, ...configuration } = provider;
    if (record.providerId !== provider.id || record.providerConfigDigest !== objectDigest(configuration)
      || record.resourcesDigest !== hardwareResourcesDigest(registry) || record.runtimeVersion !== process.version
      || record.kernelVersion !== release() || record.protocol !== provider.protocol || record.measuredMaxMs > record.budgetMs
      || Date.parse(record.acceptedAt) > Date.now() || record.device.serial !== provider.serial || record.device.slot !== provider.slot
      || record.device.pinPolicy !== provider.pinPolicy || record.device.touchPolicy !== provider.touchPolicy
      || !report.operatorAccepted || report.unmetCriteria.length || report.unqualifiedVendorBehaviours.length || objectDigest(report.device) !== objectDigest(record.device)
      || report.environment.runtime !== record.runtimeVersion || report.environment.kernel !== record.kernelVersion
      || report.host !== hostname().split('.')[0] || ![started, ended, accepted].every(Number.isFinite)
      || accepted - started >= 3_600_000 || ended > accepted || started > ended
      || record.outcomes.length !== HARDWARE_QUALIFICATION_OUTCOMES.length || report.phases.length !== HARDWARE_QUALIFICATION_OUTCOMES.length
      || HARDWARE_QUALIFICATION_OUTCOMES.some(id => record.outcomes.filter(o => o.id === id).length !== 1
        || report.phases.filter(o => o.id === id).length !== 1 || !hardwareCaseSatisfied(report.phases.find(o => o.id === id)!)
        || record.outcomes.find(o => o.id === id)!.status !== report.phases.find(o => o.id === id)!.status)
      || report.digests.spki !== digest(Buffer.from(provider.publicSpkiDer, 'base64'))
      || record.outcomes.some(o => o.evidenceDigest !== record.reportDigest)
      || report.counts.nativeCaptures < 1 || report.counts.pinPrompts < 1 || report.counts.touches < 1
      || report.counts.routinePrompts !== 0) throw new Error();
    recheck(); return { tool, module };
  } catch { throw new Error('HARDWARE_QUALIFICATION_CHANGED'); }
}
