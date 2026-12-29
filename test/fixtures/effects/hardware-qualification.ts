// Synthetic hardware evidence for offline registry tests; this never qualifies a real device.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { release, hostname } from 'node:os';
import { digest } from '../../../src/effects/host-registry/files.mjs';
import { hardwareResourcesDigest, HARDWARE_QUALIFICATION_OUTCOMES } from '../../../src/effects/host-registry/hardware-qualification.js';
import { objectDigest } from '../../../src/effects/host-registry/operation.js';
import type { HostRegistry, HostProvider } from '../../../src/effects/host-registry/schema-types.js';
export function syntheticHardwareQualification(security: string, registry: HostRegistry, provider: HostProvider) {
  if (provider.kind !== 'hardware') throw new Error('hardware fixture required');
  const directory = join(security, 'qualification'); mkdirSync(directory, { recursive: true, mode: 0o700 });
  const save = (value: unknown) => { const bytes = Buffer.from(JSON.stringify(value)), id = digest(bytes);
    writeFileSync(join(directory, `${id.slice(7)}.json`), bytes, { mode: 0o600 }); return id; };
  const now = new Date(Date.now() - 1000).toISOString(), hex = `sha256:${'1'.repeat(64)}`;
  const device = { serial: provider.serial, slot: provider.slot, model: 'YubiKey 5 NFC', firmware: '5.7.1',
    algorithm: 'ed25519', pinPolicy: 'always', touchPolicy: 'always', capability: 'measured' };
  const report = { schemaVersion: 'aiwg.piv-qualification-report.v1', startedAt: now, endedAt: now, operator: 'synthetic fixture', host: hostname().split('.')[0],
    environment: { runtime: process.version, kernel: release(), os: 'linux', packageDigest: hex, sourceDigest: hex, tools: [] }, device,
    digests: { root: hex, body: hex, spki: digest(Buffer.from(provider.publicSpkiDer, 'base64')), approval: hex, bundle: hex },
    phases: HARDWARE_QUALIFICATION_OUTCOMES.map(id => ({ id, status: 'passed', argv: [], exitCode: 0, reason: 'SYNTHETIC_ONLY', durationMs: 1, newGrants: 0, committedGrantIds: [] })),
    counts: { nativeCaptures: 1, pinPrompts: 1, touches: 1, routinePrompts: 0 }, protectedFiles: [], maxAuditPairMs: 1,
    vectors: [], unmetCriteria: [], unqualifiedVendorBehaviours: [], operatorAccepted: true, independentCheck: false };
  const reportDigest = save(report), { qualification: _qualification, ...configuration } = provider;
  const record = { schemaVersion: 'aiwg.host-key-qualification.v1', kind: 'hardware', providerId: provider.id,
    providerConfigDigest: objectDigest(configuration), resourcesDigest: hardwareResourcesDigest(registry), runtimeVersion: process.version,
    kernelVersion: release(), protocol: 'aiwg-signer.v1', budgetMs: 90000, measuredMaxMs: 100, acceptedAt: now, device, reportDigest,
    outcomes: HARDWARE_QUALIFICATION_OUTCOMES.map(id => ({ id, status: 'passed', durationMs: 1, evidenceDigest: reportDigest })) };
  provider.qualification = { digest: save(record) };
  return { record, report, save };
}
