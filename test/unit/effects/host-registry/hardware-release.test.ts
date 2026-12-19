// Release gates refuse synthetic attestations; only exact in-process qualification candidates can proceed.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as approvalSources from '../../../../src/effects/approval-signer.js';
import { strictEnrollmentFixture } from '../../../fixtures/effects/strict-enrollment.js';
import { HARDWARE_SIGNING_QUALIFIED, assertHardwareRelease } from '../../../../src/effects/host-registry/hardware-release.js';
import * as qualification from '../../../../src/effects/host-registry/hardware-qualification.js';
import { hardwareBootstrapOS, withHardwareCandidate } from '../../../../src/effects/host-registry/hardware-bootstrap.js';
import { selectedApprovalProvider } from '../../../../src/effects/host-registry/selection.js';
import { prepareStrictEnrollment } from '../../../../src/effects/host-registry/strict-enrollment.js';
import { parseRegistryArgs } from '../../../../src/effects/host-registry/arguments.js';
vi.mock('../../../../src/effects/approval-signer.js', () => ({ assertApprovalSource: vi.fn() }));
let h: Awaited<ReturnType<typeof strictEnrollmentFixture>>, provider: any;
beforeEach(async () => {
  h = await strictEnrollmentFixture();
  const publicFixture = JSON.parse(readFileSync('test/fixtures/host-registry/schema/valid-strict-hardware.json', 'utf8'));
  provider = { ...publicFixture.providers.find((p: any) => p.kind === 'hardware'), id: 'approval', publicSpkiDer: h.approvalKey.publicKey };
  h.registry.providers[h.registry.providers.findIndex(p => p.id === 'approval')] = provider;
  h.registry.tools.push(...publicFixture.tools); h.save(); vi.clearAllMocks();
});
afterEach(() => { vi.restoreAllMocks(); h.cleanup(); });
it('false release switch refuses production tools even with a self-attested qualification', () => {
  expect(HARDWARE_SIGNING_QUALIFIED).toBe(false);
  expect(() => qualification.registeredHardwareTools(provider, h.registry)).toThrow('HARDWARE_SIGNING_NOT_QUALIFIED');
});
it('selection has its own release guard before tool resolution', async () => {
  const tools = vi.spyOn(qualification, 'registeredHardwareTools').mockReturnValue({} as any);
  await expect(selectedApprovalProvider(provider, h.registry)).rejects.toThrow('HARDWARE_SIGNING_NOT_QUALIFIED');
  expect(tools).not.toHaveBeenCalled();
});
it('enrollment has its own release guard before approval capability checks', async () => {
  const args = parseRegistryArgs(await h.args());
  await expect(prepareStrictEnrollment(args)).rejects.toThrow('HARDWARE_SIGNING_NOT_QUALIFIED');
  expect(approvalSources.assertApprovalSource).not.toHaveBeenCalled();
});
it('exact candidate scope permits qualification and revokes after the run', async () => {
  vi.spyOn(hardwareBootstrapOS, 'fixtureOnly').mockImplementation(() => {});
  provider.qualification = null;
  await withHardwareCandidate(h.registry, provider, async () => {
    expect(() => assertHardwareRelease(provider, h.registry)).not.toThrow();
    expect(() => assertHardwareRelease({ ...provider, qualification: { digest: 'sha256:' + '2'.repeat(64) } }, h.registry)).not.toThrow();
  });
  expect(() => assertHardwareRelease(provider, h.registry)).toThrow('HARDWARE_SIGNING_NOT_QUALIFIED');
});
