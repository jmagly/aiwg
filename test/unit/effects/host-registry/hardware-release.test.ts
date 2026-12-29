// The enabled release still requires exact protected qualification in every production entry point.
import { unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { strictEnrollmentFixture } from '../../../fixtures/effects/strict-enrollment.js';
import { syntheticHardwareQualification } from '../../../fixtures/effects/hardware-qualification.js';
import { processFixture } from '../process-signer-helpers.js';
import { HARDWARE_SIGNING_QUALIFIED } from '../../../../src/effects/host-registry/hardware-release.js';
import { registeredHardwareTools } from '../../../../src/effects/host-registry/hardware-qualification.js';
import { selectedApprovalProvider } from '../../../../src/effects/host-registry/selection.js';
import { prepareStrictEnrollment } from '../../../../src/effects/host-registry/strict-enrollment.js';
import { parseRegistryArgs } from '../../../../src/effects/host-registry/arguments.js';
vi.mock('../../../../src/effects/hardware-terminal.js', () => ({ hardwareHelperArgs: () => [] }));
let h: Awaited<ReturnType<typeof strictEnrollmentFixture>>, f: ReturnType<typeof processFixture>, provider: any;
beforeEach(async () => {
  h = await strictEnrollmentFixture(); f = processFixture(); vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg'));
  provider = { id: 'approval', kind: 'hardware', toolRef: f.tool.id, moduleRef: f.tool.id, serial: '12345678', slot: '9c', protocol: 'aiwg-signer.v1',
    maxMessageBytes: 1024, pinPolicy: 'always', touchPolicy: 'always', interaction: 'required', publicSpkiDer: h.approvalKey.publicKey,
    qualification: null, escrowLocations: [] };
  h.registry.providers[h.registry.providers.findIndex(p => p.id === 'approval')] = provider;
  h.registry.tools = [f.tool]; h.save();
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); f.cleanup(); h.cleanup(); });
it('true release switch accepts current protected qualification after the candidate scope ends', async () => {
  expect(HARDWARE_SIGNING_QUALIFIED).toBe(true);
  syntheticHardwareQualification(h.security, h.registry, provider); h.save();
  expect(() => registeredHardwareTools(provider, h.registry)).not.toThrow();
  await expect(selectedApprovalProvider(provider, h.registry)).resolves.toBeUndefined();
  await expect(prepareStrictEnrollment(parseRegistryArgs(await h.args()))).resolves.toBeDefined();
});
it.each(['unqualified', 'missing', 'changed', 'runtime', 'kernel', 'device', 'resources', 'provider', 'report'])(
  'tools, selection and strict enrollment refuse %s qualification with the switch true', async mode => {
    const evidence = syntheticHardwareQualification(h.security, h.registry, provider);
    const path = join(h.security, 'qualification', provider.qualification.digest.slice(7) + '.json');
    if (mode === 'unqualified') provider.qualification = null;
    if (mode === 'missing') unlinkSync(path);
    if (mode === 'changed') writeFileSync(path, '{}', { mode: 0o600 });
    if (mode === 'runtime') evidence.record.runtimeVersion = 'v0.0.0';
    if (mode === 'kernel') evidence.record.kernelVersion = 'not-current';
    if (mode === 'device') evidence.record.device.serial = '999';
    if (mode === 'resources') evidence.record.resourcesDigest = 'sha256:' + '2'.repeat(64);
    if (mode === 'provider') evidence.record.providerConfigDigest = 'sha256:' + '2'.repeat(64);
    if (mode === 'report') { evidence.report.operatorAccepted = false; evidence.record.reportDigest = evidence.save(evidence.report); }
    if (['runtime', 'kernel', 'device', 'resources', 'provider', 'report'].includes(mode)) provider.qualification.digest = evidence.save(evidence.record);
    h.save(); const reason = mode === 'unqualified' ? 'HARDWARE_QUALIFICATION_REQUIRED' : 'HARDWARE_QUALIFICATION_CHANGED';
    expect(() => registeredHardwareTools(provider, h.registry)).toThrow(reason);
    await expect(selectedApprovalProvider(provider, h.registry)).rejects.toThrow(reason);
    await expect(prepareStrictEnrollment(parseRegistryArgs(await h.args()))).rejects.toThrow(reason);
  });
it('keeps non-Linux hardware refusal with the switch true', () => {
  vi.stubGlobal('process', new Proxy(process, { get: (target, key) => key === 'platform' ? 'darwin' : Reflect.get(target, key) }));
  expect(() => registeredHardwareTools(provider, h.registry)).toThrow('HARDWARE_PLATFORM_UNSUPPORTED');
});
