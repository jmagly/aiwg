// Hardware records cannot use TPM/plugin evidence and must bind the complete current report/device/resources.
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { release, hostname } from 'node:os';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
import { registeredHardwareTools, HARDWARE_QUALIFICATION_OUTCOMES } from '../../../../src/effects/host-registry/hardware-qualification.js';
import { hardwareResourcesDigest } from '../../../../src/effects/host-registry/hardware-qualification.js';
import { emptyRegistry, objectDigest } from '../../../../src/effects/host-registry/operation.js';
import { digest } from '../../../../src/effects/host-registry/files.mjs';
import { processFixture } from '../process-signer-helpers.js';
vi.mock('node:os', async original => ({ ...await original<typeof import('node:os')>(), hostname: () => 'qualification-host.example' }));
vi.mock('../../../../src/effects/hardware-terminal.js', () => ({ hardwareHelperArgs: () => [] }));
let fixture: ReturnType<typeof processFixture>, restore: () => void, record: any, report: any, provider: any, registry: any;
beforeEach(() => {
  fixture = processFixture(); restore = installHostRegistryUnitAccount(fixture.directory, undefined, { allowTmpfs: true });
  provider = { ...fixture.record(), kind: 'hardware', moduleRef: fixture.tool.id, serial: '12345678', slot: '9c', pinPolicy: 'always', touchPolicy: 'always', interaction: 'required' }; delete provider.args;
  registry = emptyRegistry(); registry.providers = [provider]; registry.tools = [fixture.tool];
  const device = { serial: provider.serial, slot: provider.slot, model: 'YubiKey 5 NFC', firmware: '5.7.1', algorithm: 'ed25519',
    pinPolicy: 'always', touchPolicy: 'always', capability: 'measured' };
  const { qualification: _qualification, ...configuration } = provider;
  const now = new Date(Date.now() - 1000).toISOString(), hex = `sha256:${'1'.repeat(64)}`;
  report = { schemaVersion: 'aiwg.piv-qualification-report.v1', startedAt: now, endedAt: now, operator: 'fixture', host: hostname().split('.')[0],
    environment: { runtime: process.version, kernel: release(), os: 'linux', packageDigest: hex, sourceDigest: hex, tools: [] }, device,
    digests: { root: hex, body: hex, spki: digest(Buffer.from(provider.publicSpkiDer, 'base64')), approval: hex, bundle: hex },
    phases: HARDWARE_QUALIFICATION_OUTCOMES.map(id => ({ id, status: 'passed', argv: [], exitCode: 0, reason: 'FIXTURE', durationMs: 1, newGrants: 0, committedGrantIds: [] })),
    counts: { nativeCaptures: 1, pinPrompts: 1, touches: 1, routinePrompts: 0 }, protectedFiles: [], maxAuditPairMs: 1, vectors: [], unmetCriteria: [], unqualifiedVendorBehaviours: [], operatorAccepted: true, independentCheck: false };
  record = { schemaVersion: 'aiwg.host-key-qualification.v1', kind: 'hardware', providerId: provider.id, providerConfigDigest: objectDigest(configuration),
    resourcesDigest: hardwareResourcesDigest(registry), runtimeVersion: process.version, kernelVersion: release(), protocol: 'aiwg-signer.v1',
    budgetMs: 90000, measuredMaxMs: 100, acceptedAt: now, device: structuredClone(device), reportDigest: hex,
    outcomes: HARDWARE_QUALIFICATION_OUTCOMES.map(id => ({ id, status: 'passed', durationMs: 1, evidenceDigest: hex })) };
});
afterEach(() => { restore(); fixture.cleanup(); });
function saveFile(value: unknown) {
  const bytes = Buffer.from(JSON.stringify(value)); const id = digest(bytes);
  const directory = join(fixture.directory, '.config/aiwg/security/qualification'); mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(join(directory, `${id.slice(7)}.json`), bytes, { mode: 0o600 }); return id;
}
function save() { record.reportDigest = saveFile(report); record.outcomes.forEach((o: any) => { o.evidenceDigest = record.reportDigest; }); provider.qualification = { digest: saveFile(record) }; }
it('refuses missing qualification, accepts current protected hardware evidence with measured 5.7.1', () => {
  expect(() => registeredHardwareTools(provider, registry)).toThrow('QUALIFICATION_REQUIRED'); save();
  expect(registeredHardwareTools(provider, registry)).toEqual({ tool: fixture.tool, module: fixture.tool });
});
it.each(['kind', 'providerId', 'providerConfigDigest', 'resourcesDigest', 'runtimeVersion', 'kernelVersion', 'protocol', 'reportDigest', 'acceptedAt'])(
  'refuses stale %s evidence', field => { save(); record[field] = ['providerConfigDigest', 'resourcesDigest', 'reportDigest'].includes(field) ? `sha256:${'2'.repeat(64)}` : field === 'runtimeVersion' ? 'v0.0.0' : 'stale'; provider.qualification.digest = saveFile(record); expect(() => registeredHardwareTools(provider, registry)).toThrow('QUALIFICATION_CHANGED'); });
it.each(['serial', 'slot', 'pinPolicy', 'touchPolicy', 'algorithm', 'capability'])(
  'refuses mismatched measured %s', field => { record.device[field] = 'invalid'; save(); expect(() => registeredHardwareTools(provider, registry)).toThrow('QUALIFICATION_CHANGED'); });
it.each(['extra', 'missing', 'duplicate', 'failed', 'budget', 'future', 'unaccepted', 'unmet', 'routine-prompt', 'phase-failed', 'phase-missing', 'report-device', 'consistent-runtime', 'consistent-kernel', 'unqualified-vendor', 'no-native', 'no-pin', 'no-touch', 'spki-digest'])(
  'refuses %s hardware evidence', mode => {
    if (mode === 'unqualified-vendor') report.unqualifiedVendorBehaviours.push('internal vendor PIN cache');
    if (mode === 'no-native') report.counts.nativeCaptures = 0;
    if (mode === 'no-pin') report.counts.pinPrompts = 0;
    if (mode === 'no-touch') report.counts.touches = 0;
    if (mode === 'spki-digest') report.digests.spki = `sha256:${'2'.repeat(64)}`;
    if (mode === 'extra') record.extra = true;
    if (mode === 'missing') record.outcomes.pop();
    if (mode === 'duplicate') record.outcomes[0] = record.outcomes[1];
    if (mode === 'failed') record.outcomes[0].status = 'failed';
    if (mode === 'budget') record.measuredMaxMs = 90001;
    if (mode === 'future') record.acceptedAt = new Date(Date.now() + 60000).toISOString();
    if (mode === 'unaccepted') report.operatorAccepted = false;
    if (mode === 'unmet') report.unmetCriteria.push('cancel');
    if (mode === 'routine-prompt') report.counts.routinePrompts = 1;
    if (mode === 'phase-failed') report.phases[0].status = 'failed';
    if (mode === 'phase-missing') report.phases.pop();
    if (mode === 'report-device') report.device.serial = '999';
    if (mode === 'consistent-runtime') record.runtimeVersion = report.environment.runtime = 'v0.0.0';
    if (mode === 'consistent-kernel') record.kernelVersion = report.environment.kernel = 'not-current';
    save(); expect(() => registeredHardwareTools(provider, registry)).toThrow('QUALIFICATION_CHANGED');
  });
it.each(['pinPolicy', 'touchPolicy', 'interaction'])('refuses provider %s mismatch before qualification', field => {
  provider[field] = 'invalid'; save(); expect(() => registeredHardwareTools(provider, registry)).toThrow('POLICY_MISMATCH');
});

it('binds qualification to this short hostname', () => {
  report.host = hostname().split('.')[0] + '-other'; save(); expect(() => registeredHardwareTools(provider, registry)).toThrow('QUALIFICATION_CHANGED');
});
it.each(['late', 'deadline', 'before-ended'])('rejects acceptance %s', mode => {
  if (mode === 'deadline') report.startedAt = new Date(Date.parse(record.acceptedAt) - 3_600_000).toISOString();
  else if (mode === 'late') report.startedAt = new Date(Date.parse(record.acceptedAt) - 3_600_001).toISOString();
  else record.acceptedAt = new Date(Date.parse(report.endedAt) - 1).toISOString();
  save(); expect(() => registeredHardwareTools(provider, registry)).toThrow('QUALIFICATION_CHANGED');
});
it('missing qualification directory still reports changed evidence', () => {
  save(); rmSync(join(fixture.directory, '.config/aiwg/security/qualification'), { recursive: true });
  expect(() => registeredHardwareTools(provider, registry)).toThrow('HARDWARE_QUALIFICATION_CHANGED');
});
it.each(['acceptedAt', 'startedAt', 'endedAt'])('refuses unparseable leap-second %s instead of bypassing the acceptance window', field => {
  if (field === 'acceptedAt') record.acceptedAt = '2016-12-31T23:59:60Z';
  else report[field] = '2016-12-31T23:59:60Z';
  save(); expect(() => registeredHardwareTools(provider, registry)).toThrow('HARDWARE_QUALIFICATION_CHANGED');
});

it('accepts the short hostname and refuses the full DNS hostname', () => {
  report.host = hostname(); save(); expect(() => registeredHardwareTools(provider, registry)).toThrow('HARDWARE_QUALIFICATION_CHANGED');
  report.host = hostname().split('.')[0]; save(); expect(() => registeredHardwareTools(provider, registry)).not.toThrow();
});
