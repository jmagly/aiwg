// The test-only module seam reaches the digest guard without changing release qualification.
import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir, release } from 'node:os';
import { join } from 'node:path';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
import { manager } from '../../../fixtures/effects/key-source-inputs.js';
import { emptyRegistry, objectDigest } from '../../../../src/effects/host-registry/operation.js';
import { transitResourcesDigest } from '../../../../src/effects/host-registry/transit-qualification.js';
import { canonicalBytes } from '../../../../src/effects/host-registry/json.mjs';
import { accountPaths, digest } from '../../../../src/effects/host-registry/files.mjs';
import { assertSourceQualification, SOURCE_OUTCOMES } from '../../../../src/effects/host-registry/source-qualification.js';
vi.mock('../../../../src/effects/host-registry/source-products.js', () => ({ SOURCE_PRODUCT_QUALIFIED: { onepassword: true } }));
let home: string, restore: (() => void) | undefined;
afterEach(() => { restore?.(); if (home) rmSync(home, { recursive: true, force: true }); });
it('Q2 rejects changed qualification bytes even when their evidence remains valid and the product switch is on', () => {
  home = mkdtempSync(join(tmpdir(), 'qualification-digest-')); restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  const provider = manager('onepassword'), registry = emptyRegistry(); registry.providers = [provider];
  const { qualification: _, ...config } = provider;
  const record = { schemaVersion: 'aiwg.host-key-qualification.v1', kind: 'onepassword', providerId: provider.id,
    providerConfigDigest: objectDigest(config), resourcesDigest: transitResourcesDigest(registry), toolClosureDigest: objectDigest(registry.tools),
    runtimeVersion: process.version, kernelVersion: release(), productVersion: 'synthetic-only', productMode: 'service-account', uid: process.getuid!(),
    ipcScope: 'synthetic-only', budgetMs: 8000, measuredMaxMs: 1200, readMaxMs: 800, cleanupMaxMs: 100,
    outcomes: SOURCE_OUTCOMES.map(id => ({ id, status: 'passed', durationMs: 1, evidenceDigest: `sha256:${'1'.repeat(64)}` })), acceptedAt: new Date().toISOString() };
  const bytes = canonicalBytes(record); provider.qualification = { digest: digest(bytes) };
  const directory = join(accountPaths().security, 'qualification'); mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, provider.qualification.digest.slice(7) + '.json');
  writeFileSync(path, bytes, { mode: 0o600 });
  expect(() => assertSourceQualification(provider, registry)).not.toThrow();
  writeFileSync(path, Buffer.concat([bytes, Buffer.from('\n')]));
  expect(() => assertSourceQualification(provider, registry)).toThrow('qualification-required');
});
