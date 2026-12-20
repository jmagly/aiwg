// TPM evidence is kind-specific, configuration-bound and insufficient to enable an unqualified product.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, release } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, expect, it } from 'vitest';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
import { base } from '../../../fixtures/effects/key-source-inputs.js';
import { emptyRegistry, objectDigest } from '../../../../src/effects/host-registry/operation.js';
import { sourceResourceManifest } from '../../../../src/effects/host-registry/source-resources.js';
import { validateSourceQualification, assertSourceQualification } from '../../../../src/effects/host-registry/source-qualification.js';
import { TPM_OUTCOMES } from '../../../../src/effects/host-registry/source-tpm-qualification.js';
import type { TpmSource } from '../../../../src/effects/key-source-tpm.js';
let home: string, restore: () => void;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'tpm-evidence-')); restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true }); });
afterEach(() => { restore(); rmSync(home, { recursive: true, force: true }); });
function fixture() {
  const provider: TpmSource = { ...base, kind: 'tpm-credential', blobPath: join(home, 'blob.cred'), blobDigest: `sha256:${'1'.repeat(64)}`,
    uid: process.getuid!(), name: 'fixture', toolRef: 'systemd-creds', parsedProfile: { profileId: 'systemd259-user-host-tpm2-pcr7-sha256.v1',
      sealId: 'ef4ac136-79a9-480e-a7db-68897f9f165d', scopeFlags: '7', seal: 'host+tpm2', scope: 'user', pcrBank: 'sha256', pcrMask: '128' } };
  const registry = emptyRegistry(); registry.providers.push(provider);
  registry.tools.push({ id: 'systemd-creds', path: '/usr/bin/systemd-creds', digest: `sha256:${'1'.repeat(64)}`, ownerUid: 0, mode: 493, version: 'systemd 259 (259.9)', dependencies: [] });
  const { qualification: _, ...config } = provider;
  const record = { schemaVersion: 'aiwg.host-key-qualification.v1', providerId: provider.id, providerConfigDigest: objectDigest(config),
    toolClosureDigest: objectDigest(registry.tools), manifestDigest: sourceResourceManifest(registry).digest, runtimeVersion: process.version,
    kernelVersion: release(), brokerVersion: 'systemd 259 (259.9)', clientVersion: 'systemd 259 (259.9)', budgetMs: 8000, measuredMaxMs: 1200,
    uidVerification: 'authenticated-decrypt', wrongUidRefused: true, wrongNameRefused: true, parsedProfile: provider.parsedProfile,
    outcomes: TPM_OUTCOMES.map(id => ({ id, status: 'passed', durationMs: 1, evidenceDigest: `sha256:${'2'.repeat(64)}` })), acceptedAt: new Date().toISOString() };
  return { provider, registry, record };
}
it('dispatches the existing TPM schema and keeps synthetic passed-looking evidence refused', () => {
  const f = fixture(); expect(validateSourceQualification(f.provider, f.registry, f.record)).toEqual(f.record);
  f.provider.qualification = { digest: `sha256:${'2'.repeat(64)}` };
  expect(() => assertSourceQualification(f.provider, f.registry)).toThrow('qualification-required');
});
it.each(['broker', 'no-broker', 'client', 'uid', 'uid-proof', 'name-proof', 'scope', 'profile', 'manifest', 'tools', 'runtime', 'config', 'budget', 'missing', 'failed', 'duplicate', 'future', 'kind'])('refuses %s mismatch', mode => {
  const f = fixture();
  if (mode === 'broker') f.record.brokerVersion = 'systemd 258';
  if (mode === 'no-broker') f.record.brokerVersion = '';
  if (mode === 'client') { f.record.clientVersion = f.registry.tools[0].version = 'systemd 258'; f.record.toolClosureDigest = objectDigest(f.registry.tools); }
  if (mode === 'uid') f.provider.uid++;
  if (mode === 'uid-proof') f.record.wrongUidRefused = false;
  if (mode === 'name-proof') f.record.wrongNameRefused = false;
  if (mode === 'scope') f.record.uidVerification = 'not-applicable';
  if (mode === 'profile') (f.record as any).parsedProfile = null;
  if (mode === 'manifest') f.record.manifestDigest = `sha256:${'3'.repeat(64)}`;
  if (mode === 'tools') f.record.toolClosureDigest = `sha256:${'3'.repeat(64)}`;
  if (mode === 'runtime') f.record.runtimeVersion = 'old';
  if (mode === 'config') f.provider.name = 'changed';
  if (mode === 'budget') f.record.measuredMaxMs = 8001;
  if (mode === 'missing') f.record.outcomes.pop();
  if (mode === 'failed') f.record.outcomes[0].status = 'failed';
  if (mode === 'duplicate') f.record.outcomes.push({ ...f.record.outcomes[0] });
  if (mode === 'future') f.record.acceptedAt = new Date(Date.now() + 10000).toISOString();
  if (mode === 'kind') (f.record as any).kind = 'tpm-credential';
  expect(() => validateSourceQualification(f.provider, f.registry, f.record)).toThrow();
});
it('includes every source, input, manager state and closure dependency in the denial manifest', () => {
  const f = fixture(); f.registry.providers.push({ ...base, id: 'file', kind: 'file', path: join(home, 'another-workspace.key'), access: 'read-only' });
  f.registry.credentialInputs.push({ id: 'token', kind: 'private-file', path: join(home, 'token') });
  f.registry.tools[0].dependencies.push({ path: '/usr/lib/fixture.so', digest: `sha256:${'2'.repeat(64)}` });
  expect(sourceResourceManifest(f.registry).resources).toEqual(expect.arrayContaining([f.provider.blobPath, join(home, 'another-workspace.key'),
    join(home, 'another-workspace.key.next'), join(home, 'token'), '/usr/lib/fixture.so', '/dev/tpmrm0']));
});
