// Host transit evidence is distinct from TPM evidence and binds current resources and runtime.
import { beforeEach, afterEach, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir, release } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
import { assertTransitQualification, transitResourcesDigest, TRANSIT_QUALIFICATION_OUTCOMES } from '../../../../src/effects/host-registry/transit-qualification.js';
import { emptyRegistry, objectDigest } from '../../../../src/effects/host-registry/operation.js';
import { digest } from '../../../../src/effects/host-registry/files.mjs';
import type { TransitProvider } from '../../../../src/effects/transit-signer.js';
import type { HostTransitQualification } from '../../../../src/effects/host-registry/schema-types.js';
let home: string, restore: () => void, provider: TransitProvider, record: HostTransitQualification;
const caDigest = `sha256:${'1'.repeat(64)}`;
const registry = emptyRegistry();
beforeEach(() => {
  Object.assign(registry, emptyRegistry());
  home = mkdtempSync(join(tmpdir(), 'transit-qualification-')); restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  provider = { id: 'transit', kind: 'transit', publicSpkiDer: generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    qualification: null, escrowLocations: [], interaction: 'none', origin: 'https://bao.example', caFile: join(home, 'ca.pem'), mount: 'transit', key: 'ledger', keyVersion: 1,
    auth: { method: 'token-file', inputRef: 'token', policyEvidence: { digest: caDigest } } };
  registry.providers = [provider]; registry.credentialInputs = [{ id: 'token', kind: 'private-file', path: join(home, 'token') }];
  const { qualification: _qualification, ...config } = provider;
  record = { schemaVersion: 'aiwg.host-key-qualification.v1', kind: 'transit', providerId: 'transit', providerConfigDigest: objectDigest(config),
    resourcesDigest: transitResourcesDigest(registry, provider), caDigest, runtimeVersion: process.version, kernelVersion: release(), clientVersion: 'node-https-v1',
    serverVersion: 'OpenBao v2.5.0', budgetMs: 8000, measuredMaxMs: 1200, acceptedAt: new Date(Date.now() - 1000).toISOString(),
    outcomes: TRANSIT_QUALIFICATION_OUTCOMES.map(id => ({ id, status: 'passed', durationMs: 1, evidenceDigest: caDigest })) };
});
afterEach(() => { restore(); rmSync(home, { recursive: true, force: true }); });
function save(value: unknown = record) {
  const bytes = Buffer.from(JSON.stringify(value));
  provider.qualification = { digest: digest(bytes) };
  const directory = join(home, '.config/aiwg/security/qualification'); mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, `${provider.qualification.digest.slice(7)}.json`); writeFileSync(file, bytes, { mode: 0o600 });
  return file;
}
it('refuses providers without accepted qualification', () => { expect(() => assertTransitQualification(provider, registry, caDigest)).toThrow('TRANSIT_QUALIFICATION_REQUIRED'); });
it('accepts closed transit evidence without fabricating TPM fields', () => { save(); expect(() => assertTransitQualification(provider, registry, caDigest)).not.toThrow(); });
it.each(['providerId', 'providerConfigDigest', 'resourcesDigest', 'caDigest', 'runtimeVersion', 'kernelVersion', 'clientVersion', 'serverVersion'])('refuses stale %s', field => {
  (record as any)[field] = field.endsWith('Digest') ? `sha256:${'2'.repeat(64)}` : 'stale'; save();
  expect(() => assertTransitQualification(provider, registry, caDigest)).toThrow('TRANSIT_QUALIFICATION_CHANGED');
});
it.each(['missing', 'failed', 'duplicate', 'budget', 'future', 'unknown'])('refuses %s qualification', mode => {
  if (mode === 'missing') record.outcomes.pop();
  if (mode === 'failed') record.outcomes[0].status = 'failed';
  if (mode === 'duplicate') record.outcomes.push({ ...record.outcomes[0] });
  if (mode === 'budget') record.measuredMaxMs = 8001;
  if (mode === 'future') record.acceptedAt = new Date(Date.now() + 60_000).toISOString();
  if (mode === 'unknown') (record as any).parsedProfile = null;
  save(); expect(() => assertTransitQualification(provider, registry, caDigest)).toThrow();
});
it('refuses changed input coordinates even with the same provider', () => {
  save(); registry.credentialInputs[0] = { id: 'token', kind: 'private-file', path: join(home, 'other') };
  expect(() => assertTransitQualification(provider, registry, caDigest)).toThrow('TRANSIT_QUALIFICATION_CHANGED');
});
it('checks the evidence content digest before parsing', () => {
  const file = save(); writeFileSync(file, '{}'); expect(() => assertTransitQualification(provider, registry, caDigest)).toThrow('TRANSIT_QUALIFICATION_CHANGED');
});
it('does not inspect an unrelated native credential tool when validating transit', () => {
  save();
  registry.credentialInputs.push({ id: 'unrelated-native', kind: 'native', service: 'aiwg.effect-signing.inputs', account: 'input/unrelated-native', toolRef: 'unavailable' });
  expect(() => assertTransitQualification(provider, registry, caDigest)).not.toThrow();
});
