// Existing qualified hardware/transit and file-key projects remain unchanged until read-only preflight and explicit consent pass.
import { afterEach, expect, it, vi } from 'vitest';
import { openSync, closeSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createPublicKey } from 'node:crypto';
import { release } from 'node:os';
import { pivQualificationFixture } from '../../fixtures/effects/piv-qualification.js';
import { syntheticHardwareQualification } from '../../fixtures/effects/hardware-qualification.js';
import { testKey } from './helpers.js';
import { qualifyPiv } from '../../../tools/security/piv/qualification-run.mjs';
import { reviewedTools, invalidationGate } from '../../../tools/security/piv/qualification-plan.mjs';
import { saveEvidence } from '../../../tools/security/piv/qualification-evidence.mjs';
import { hardwareResourcesDigest, registeredHardwareTools } from '../../../src/effects/host-registry/hardware-qualification.js';
import { assertTransitQualification, transitResourcesDigest, TRANSIT_QUALIFICATION_OUTCOMES } from '../../../src/effects/host-registry/transit-qualification.js';
import { objectDigest } from '../../../src/effects/host-registry/operation.js';
import { readJevRegistry } from '../../../src/effects/host-registry/store.mjs';
const state = vi.hoisted(() => ({ args: [] as string[] }));
vi.mock('../../../src/effects/hardware-terminal.js', () => ({ hardwareHelperArgs: () => state.args,
  openHardwareTerminal: () => { const fd = openSync('/dev/null', 'r+'); return { fd, pgid: 1, check() {}, watchExit() {}, close() { closeSync(fd); } }; } }));
let fixture: Awaited<ReturnType<typeof pivQualificationFixture>>;
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); fixture?.cleanup(); });
async function existingQualifications() {
  fixture = await pivQualificationFixture(state);
  const hardware: any = { id: 'existing-hardware', kind: 'hardware', toolRef: fixture.f.tool.id, moduleRef: fixture.f.tool.id,
    publicSpkiDer: createPublicKey(testKey('other-hardware')).export({ format: 'der', type: 'spki' }).toString('base64'),
    serial: '87654321', slot: '9c', protocol: 'aiwg-signer.v1', maxMessageBytes: 1024,
    pinPolicy: 'always', touchPolicy: 'always', interaction: 'required', qualification: null, escrowLocations: [] };
  const hex = 'sha256:' + '1'.repeat(64);
  const transit: any = { id: 'existing-transit', kind: 'transit', publicSpkiDer: createPublicKey(testKey('other-transit')).export({ format: 'der', type: 'spki' }).toString('base64'),
    qualification: null, escrowLocations: [], interaction: 'none', origin: 'https://bao.example', caFile: join(fixture.h.home, 'ca.pem'),
    mount: 'transit', key: 'ledger', keyVersion: 1, auth: { method: 'token-file', inputRef: 'synthetic-input', policyEvidence: { digest: hex } } };
  const registry = fixture.h.registry;
  registry.providers.push(hardware, transit); registry.credentialInputs.push({ id: 'synthetic-input', kind: 'private-file', path: join(fixture.h.home, 'synthetic-input') });
  syntheticHardwareQualification(fixture.h.security, registry, hardware);
  const { qualification: _q, ...config } = transit;
  transit.qualification = { digest: saveEvidence(join(fixture.h.security, 'qualification'), {
    schemaVersion: 'aiwg.host-key-qualification.v1', kind: 'transit', providerId: transit.id, providerConfigDigest: objectDigest(config),
    resourcesDigest: transitResourcesDigest(registry), caDigest: hex, runtimeVersion: process.version, kernelVersion: release(),
    clientVersion: 'node-https-v1', serverVersion: 'OpenBao v2.5.0', budgetMs: 8000, measuredMaxMs: 100,
    acceptedAt: new Date(Date.now() - 1000).toISOString(), outcomes: TRANSIT_QUALIFICATION_OUTCOMES.map(id => ({ id, status: 'passed', durationMs: 1, evidenceDigest: hex })),
  }).digest };
  fixture.h.save();
  expect(() => registeredHardwareTools(hardware, registry)).not.toThrow();
  expect(() => assertTransitQualification(transit, registry, hex)).not.toThrow();
  return { hardware, transit, registry, hex };
}
it.each(['decline', 'headless', 'preflight'])('%s protects every existing qualification and leaves registry byte-identical', async mode => {
  const { hardware, transit, registry, hex } = await existingQualifications();
  const before = (await readJevRegistry())!.bytes;
  const confirm = vi.fn(async (_display: string, _expected: string) => { throw new Error('OPERATOR_CONSENT_DECLINED'); });
  fixture.dependencies.interaction.confirm = confirm;
  if (mode === 'headless') fixture.options.interactive = false;
  if (mode === 'preflight') fixture.setFailure('preflight');
  const result = await qualifyPiv(fixture.options, fixture.dependencies);
  expect(result.exitCode).toBe(2); expect((await readJevRegistry())!.bytes.equals(before)).toBe(true);
  expect(readdirSync(fixture.options.workspace)).toEqual([]);
  expect(() => registeredHardwareTools(hardware, registry)).not.toThrow();
  expect(() => assertTransitQualification(transit, registry, hex)).not.toThrow();
  if (mode === 'decline') {
    expect(confirm).toHaveBeenCalledOnce(); expect(confirm.mock.calls[0]).toEqual([expect.stringContaining('existing-hardware (hardware)'), 'invalidate']);
    expect(confirm.mock.calls[0][0]).toContain('existing-transit (transit)');
  } else expect(confirm).not.toHaveBeenCalled();
  if (mode === 'headless') expect(result.report.unmetCriteria).toContain('PIV_QUALIFICATION_WOULD_INVALIDATE');
}, 30_000);
it('validates supplied public descriptors in memory with the registration validator, preserving registry bytes', async () => {
  fixture = await pivQualificationFixture(state, { toolRecords: true });
  const before = (await readJevRegistry())!.bytes;
  const ctx: any = { options: fixture.options };
  expect(await reviewedTools(ctx)).toEqual([fixture.f.tool]);
  expect(ctx.newTools[0].path).toBe(join(fixture.h.staging, 'python-tool.json'));
  expect((await readJevRegistry())!.bytes.equals(before)).toBe(true);
  const descriptor = join(fixture.h.staging, 'python-tool.json');
  const { writeFileSync } = await import('node:fs');
  writeFileSync(descriptor, JSON.stringify({ ...fixture.f.tool, digest: 'sha256:' + 'f'.repeat(64) }), { mode: 0o600 });
  await expect(reviewedTools({ options: fixture.options })).rejects.toThrow();
  expect((await readJevRegistry())!.bytes.equals(before)).toBe(true);
});
it('project-only changes protect transit/plugin/source qualifications while hardware bindings stay broad and unchanged', async () => {
  const { registry } = await existingQualifications();
  const before = structuredClone(registry), after = structuredClone(before);
  after.projects[0].project += '-planned';
  expect(hardwareResourcesDigest(before)).toBe(hardwareResourcesDigest(after));
  const confirm = vi.fn(), ctx: any = { options: { interactive: true }, confirm };
  await invalidationGate(ctx, before, after);
  expect(ctx.invalidatedProviders).toEqual([{ id: 'existing-transit', kind: 'transit' }]);
  before.providers.push({ id: 'plugin', kind: 'plugin', qualification: { digest: 'sha256:' + '2'.repeat(64) } } as any);
  after.providers.push(before.providers.at(-1)!);
  await invalidationGate(ctx, before, after);
  expect(ctx.invalidatedProviders.map((p: any) => p.id)).toEqual(['existing-transit', 'plugin']);
});
it('file keys with no qualified providers require no extra consent', async () => {
  fixture = await pivQualificationFixture(state);
  const before = fixture.h.registry, after = structuredClone(before); after.providers.push({ id: 'planned-file' } as any);
  const ctx: any = { options: {}, confirm: vi.fn() }; await invalidationGate(ctx, before, after);
  expect(ctx.confirm).not.toHaveBeenCalled(); expect(ctx.invalidatedProviders).toEqual([]);
});
it('computes TPM invalidation from its resource manifest and tool closure', async () => {
  const { registry } = await existingQualifications();
  const before = structuredClone(registry);
  before.providers.push({ id: 'tpm', kind: 'tpm-credential', blobPath: join(fixture.h.home, 'encrypted-blob'),
    qualification: { digest: 'sha256:' + '3'.repeat(64) } } as any);
  const after = structuredClone(before); after.projects[0].project += '-authority-change';
  const ctx: any = { options: { interactive: true }, confirm: vi.fn() };
  await invalidationGate(ctx, before, after);
  expect(ctx.invalidatedProviders.map((p: any) => p.id)).not.toContain('tpm');
  after.providers.push({ id: 'new-routine', kind: 'file', path: join(fixture.h.home, 'new-routine') } as any);
  await invalidationGate(ctx, before, after);
  expect(ctx.invalidatedProviders).toContainEqual({ id: 'tpm', kind: 'tpm-credential' });
});
