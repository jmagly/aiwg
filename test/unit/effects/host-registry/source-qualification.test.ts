// T01/T02/T06/T09/T13/T16: fabricated shape evidence cannot activate any product.
import { beforeEach, afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, release } from 'node:os';
import { join } from 'node:path';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
import { manager } from '../../../fixtures/effects/key-source-inputs.js';
import { emptyRegistry, objectDigest } from '../../../../src/effects/host-registry/operation.js';
import { transitResourcesDigest } from '../../../../src/effects/host-registry/transit-qualification.js';
import { assertSourceQualification, validateSourceQualification, SOURCE_OUTCOMES, SOURCE_PRODUCT_QUALIFIED } from '../../../../src/effects/host-registry/source-qualification.js';
let home: string, restore: () => void;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'source-qualification-')); restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true }); });
afterEach(() => { restore(); rmSync(home, { recursive: true, force: true }); });
function fixture(kind: 'onepassword' | 'bitwarden' = 'onepassword') {
  const provider = manager(kind), registry = emptyRegistry(); registry.providers = [provider];
  const { qualification: _, ...config } = provider;
  const record = { schemaVersion: 'aiwg.host-key-qualification.v1', kind, providerId: provider.id,
    providerConfigDigest: objectDigest(config), resourcesDigest: transitResourcesDigest(registry), toolClosureDigest: objectDigest(registry.tools),
    runtimeVersion: process.version, kernelVersion: release(), productVersion: 'synthetic-shape-only', productMode: kind === 'onepassword' ? 'service-account' : 'dedicated-account',
    uid: process.getuid!(), ipcScope: 'synthetic-no-qualification', budgetMs: 8000, measuredMaxMs: 1200, readMaxMs: 800, cleanupMaxMs: 100,
    outcomes: SOURCE_OUTCOMES.map(id => ({ id, status: 'passed', durationMs: 1, evidenceDigest: `sha256:${'1'.repeat(64)}` })), acceptedAt: new Date().toISOString() };
  return { provider, registry, record };
}
it.each(['onepassword', 'bitwarden'] as const)('dispatches the closed %s schema; shape is not live qualification', kind => {
  const f = fixture(kind); expect(validateSourceQualification(f.provider, f.registry, f.record).kind).toBe(kind);
  f.provider.qualification = { digest: `sha256:${'1'.repeat(64)}` };
  expect(() => assertSourceQualification(f.provider, f.registry)).toThrow('qualification-required');
});
it.each(Object.keys(SOURCE_PRODUCT_QUALIFIED))('keeps %s refused without real release evidence', kind => {
  expect(() => assertSourceQualification({ ...manager('onepassword'), kind } as any, emptyRegistry())).toThrow('qualification-required');
});
it.each(['providerId', 'providerConfigDigest', 'resourcesDigest', 'toolClosureDigest', 'runtimeVersion', 'kernelVersion', 'uid', 'kind'])('refuses stale %s', field => {
  const f = fixture(); (f.record as any)[field] = field === 'uid' ? process.getuid!() + 1 : field.endsWith('Digest') ? `sha256:${'2'.repeat(64)}` : 'stale';
  expect(() => validateSourceQualification(f.provider, f.registry, f.record)).toThrow();
});
it.each(['failed', 'extra-failed', 'missing', 'duplicate', 'late', 'slow', 'slow-read', 'unknown'])('refuses %s qualification evidence', mode => {
  const f = fixture();
  if (mode === 'failed') f.record.outcomes[0].status = 'failed';
  if (mode === 'extra-failed') f.record.outcomes.push({ ...f.record.outcomes[0], id: 'extra', status: 'failed' });
  if (mode === 'missing') f.record.outcomes.pop();
  if (mode === 'duplicate') f.record.outcomes.push({ ...f.record.outcomes[0] });
  if (mode === 'late') f.record.acceptedAt = new Date(Date.now() + 10000).toISOString();
  if (mode === 'slow') f.record.measuredMaxMs = 8001;
  if (mode === 'slow-read') f.record.readMaxMs = 2001;
  if (mode === 'unknown') (f.record as any).qualified = true;
  expect(() => validateSourceQualification(f.provider, f.registry, f.record)).toThrow();
});
