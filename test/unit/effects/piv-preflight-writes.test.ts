// Existing qualified hardware/transit and file-key projects remain unchanged until read-only preflight and explicit consent pass.
import { afterEach, expect, it, vi } from 'vitest';
import { openSync, closeSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPublicKey } from 'node:crypto';
import { release } from 'node:os';
import { pivQualificationFixture } from '../../fixtures/effects/piv-qualification.js';
import { syntheticHardwareQualification } from '../../fixtures/effects/hardware-qualification.js';
import { testKey } from './helpers.js';
import { qualifyPiv } from '../../../tools/security/piv/qualification-run.mjs';
import { reviewedTools, invalidationGate, guardQualificationWrite } from '../../../tools/security/piv/qualification-plan.mjs';
import { preflight } from '../../../tools/security/piv/phase-preflight.mjs';
import { recoveryMessage } from '../../../tools/security/piv/qualification-recovery.mjs';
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
    resourcesDigest: transitResourcesDigest(registry, transit), caDigest: hex, runtimeVersion: process.version, kernelVersion: release(),
    clientVersion: 'node-https-v1', serverVersion: 'OpenBao v2.5.0', budgetMs: 8000, measuredMaxMs: 100,
    acceptedAt: new Date(Date.now() - 1000).toISOString(), outcomes: TRANSIT_QUALIFICATION_OUTCOMES.map(id => ({ id, status: 'passed', durationMs: 1, evidenceDigest: hex })),
  }).digest };
  fixture.h.save();
  expect(() => registeredHardwareTools(hardware, registry)).not.toThrow();
  expect(() => assertTransitQualification(transit, registry, hex)).not.toThrow();
  return { hardware, transit, registry, hex };
}
// In-memory only: route the other enrolled project's job to transit so that project's changes fall in transit's closure (#5110).
const bindTransit = (registry: any) => { registry.projects[0].routine.job = { providerRef: 'existing-transit' }; };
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
    // Transit binds only its own signing closure (#5110); PIV writes outside it leave the qualification valid.
    expect(confirm.mock.calls[0][0]).not.toContain('existing-transit');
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
it('project-only changes invalidate transit only when it signs for that project, plugin/source stay registry-wide, hardware is unchanged', async () => {
  const { registry } = await existingQualifications();
  const before = structuredClone(registry), after = structuredClone(before);
  after.projects[0].project += '-planned';
  expect(hardwareResourcesDigest(before)).toBe(hardwareResourcesDigest(after));
  const confirm = vi.fn(), ctx: any = { options: { interactive: true }, confirm };
  await invalidationGate(ctx, before, after);
  expect(ctx.invalidatedProviders).toEqual([]);
  before.providers.push({ id: 'plugin', kind: 'plugin', qualification: { digest: 'sha256:' + '2'.repeat(64) } } as any);
  after.providers.push(before.providers.at(-1)!);
  await invalidationGate(ctx, before, after);
  expect(ctx.invalidatedProviders.map((p: any) => p.id)).toEqual(['plugin']);
  before.projects[0].routine.job = after.projects[0].routine.job = { providerRef: 'existing-transit' };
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
it.each(['digest', 'owner', 'mode', 'path'])('D01 rejects an unregistered descriptor with wrong %s before executing preflight', async fault => {
  fixture = await pivQualificationFixture(state, { toolRecords: true });
  const tool = { ...fixture.f.tool };
  if (fault === 'digest') tool.digest = 'sha256:' + 'f'.repeat(64);
  if (fault === 'owner') tool.ownerUid += 1;
  if (fault === 'mode') tool.mode = 0o777;
  if (fault === 'path') tool.path += '-missing';
  writeFileSync(join(fixture.h.staging, 'python-tool.json'), JSON.stringify(tool), { mode: 0o600 });
  const execute = vi.fn();
  await expect(preflight({ options: fixture.options, report: {}, dependencies: {}, execute })).rejects.toThrow();
  expect(execute).not.toHaveBeenCalled();
});
it.each(['new-provider', 'replacement-record'])('D02 refuses %s outside the frozen invalidation consent before a later write', async mode => {
  const { registry } = await existingQualifications(); bindTransit(registry); const before = structuredClone(registry), after = structuredClone(registry);
  after.projects[0].project += '-planned';
  const ctx: any = { options: { interactive: true }, confirm: vi.fn() };
  await invalidationGate(ctx, before, after);
  const live = structuredClone(before);
  if (mode === 'new-provider') {
    live.providers.push({ ...live.providers.find(p => p.kind === 'transit')!, id: 'new-consumer' });
    live.projects[0].routine.review = { providerRef: 'new-consumer' };
  }
  else live.providers.find(p => p.kind === 'transit')!.qualification = { digest: 'sha256:' + '9'.repeat(64) };
  const next = structuredClone(live); next.projects[0].project += '-write';
  const recheck = vi.fn(), prepared = { view: { registry: live }, registry: next, recheck };
  await expect(guardQualificationWrite(ctx, prepared)).rejects.toThrow('PIV_INVALIDATION_SET_GREW');
  expect(recheck).not.toHaveBeenCalled(); expect(ctx.confirm).toHaveBeenCalledOnce();
});
it('D02 rechecks each guarded write and permits the originally consented set', async () => {
  const { registry } = await existingQualifications(); bindTransit(registry); const after = structuredClone(registry); after.projects[0].project += '-planned';
  const ctx: any = { options: { interactive: true }, confirm: vi.fn() };
  await invalidationGate(ctx, registry, after);
  const recheck = vi.fn(), prepared = await guardQualificationWrite(ctx, { view: { registry }, registry: after, recheck });
  await prepared.recheck(); expect(recheck).toHaveBeenCalledOnce();
});
// The blocking path (a provider in the write's closure gains a replacement qualification) is covered by the D02 guard tests above.
it('D02 a concurrent replacement of an unrelated transit qualification after root installation does not block strict enrollment (#5110)', async () => {
  await existingQualifications();
  const replaced = 'sha256:' + '9'.repeat(64);
  const dependencies = { ...fixture.dependencies, phaseFinished: (_phase: any) => {} };
  // phaseFinished is synchronous; install the concurrent public fixture before the next phase reads its view.
  dependencies.phaseFinished = (phase: any) => {
    if (phase.id !== 'offline-root' || phase.status !== 'passed') return;
    const live = JSON.parse(readFileSync(fixture.h.registryFile, 'utf8'));
    live.providers.find((p: any) => p.id === 'existing-transit').qualification = { digest: replaced };
    Object.assign(fixture.h.registry, live); fixture.h.save();
  };
  const result = await qualifyPiv(fixture.options, dependencies);
  expect(result.exitCode).toBe(0);
  expect(result.report.phases.find((p: any) => p.id === 'strict-enrollment')).toMatchObject({ status: 'passed' });
  expect((await readJevRegistry())!.registry.providers.find(p => p.id === 'existing-transit')!.qualification).toEqual({ digest: replaced });
}, 60_000);
it('D04 names restoration and the lack of a hardware tool repin command', () => {
  const message = recoveryMessage('PIV_TOOL_REPIN_REQUIRED');
  for (const text of ['Python', 'ykman', 'libykcs11', 'no in-place repin', 'only repins the OS native credential tool']) expect(message).toContain(text);
});
it('D03 terminal-only requalification refuses a grant-required consumer before any bootstrap write', async () => {
  const { hardware, registry } = await existingQualifications();
  hardware.serial = fixture.options['device-serial']; hardware.publicSpkiDer = fixture.f.record().publicSpkiDer;
  syntheticHardwareQualification(fixture.h.security, registry, hardware);
  registry.projects[0].adminPolicy = 'grant-required';
  registry.projects[0].approvals = [{ principal: 'production-operator', tier: 'standard', providerRef: hardware.id,
    publicSpkiDer: hardware.publicSpkiDer, mode: 'independent', delegationIds: ['production-delegation'] }];
  fixture.h.save();
  const before = (await readJevRegistry())!.bytes;
  const result = await qualifyPiv(fixture.options, fixture.dependencies);
  expect(result.exitCode).toBe(2); expect(result.report.unmetCriteria).toContain('PIV_ADMINISTRATIVE_GRANT_REQUIRED');
  expect((await readJevRegistry())!.bytes.equals(before)).toBe(true); expect(readdirSync(fixture.options.workspace)).toEqual([]);
  expect(recoveryMessage('PIV_ADMINISTRATIVE_GRANT_REQUIRED')).toContain('aiwg effect keys register administrative grant step');
});
it('R04 an affected hardware consumer requiring grants refuses before consent or the first bootstrap creation', async () => {
  const { hardware, registry } = await existingQualifications();
  registry.projects[0].adminPolicy = 'grant-required';
  registry.projects[0].approvals = [{ principal: 'production-operator', tier: 'standard', providerRef: hardware.id,
    publicSpkiDer: hardware.publicSpkiDer, mode: 'independent', delegationIds: ['production-delegation'] }];
  fixture.h.save();
  const before = (await readJevRegistry())!.bytes, runStarted = vi.fn(), confirm = vi.fn();
  const result = await qualifyPiv(fixture.options, { ...fixture.dependencies, runStarted, interaction: { ...fixture.dependencies.interaction, confirm } });
  expect(result.report.unmetCriteria).toContain('PIV_ADMINISTRATIVE_GRANT_REQUIRED');
  expect(runStarted).not.toHaveBeenCalled(); expect(confirm).not.toHaveBeenCalled();
  expect((await readJevRegistry())!.bytes).toEqual(before); expect(readdirSync(fixture.options.workspace)).toEqual([]);
  expect(readdirSync(fixture.h.staging).filter(name => name.startsWith('run-'))).toEqual([]);
});
