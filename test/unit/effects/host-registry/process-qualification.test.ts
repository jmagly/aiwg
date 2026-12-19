// Process qualification is closed, content-bound and separate from TPM or transit evidence.
import { beforeEach, afterEach, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { release } from 'node:os';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
import { registeredProcessTool, PROCESS_QUALIFICATION_OUTCOMES } from '../../../../src/effects/host-registry/process-qualification.js';
import { transitResourcesDigest } from '../../../../src/effects/host-registry/transit-qualification.js';
import { emptyRegistry, objectDigest } from '../../../../src/effects/host-registry/operation.js';
import { digest } from '../../../../src/effects/host-registry/files.mjs';
import { processFixture } from '../process-signer-helpers.js';
let fixture: ReturnType<typeof processFixture>, restore: () => void, record: any;
const registry = emptyRegistry();
let provider: ReturnType<ReturnType<typeof processFixture>['record']>;
beforeEach(() => {
  fixture = processFixture(); restore = installHostRegistryUnitAccount(fixture.directory, undefined, { allowTmpfs: true });
  provider = fixture.record(); registry.providers = [provider]; registry.tools = [fixture.tool];
  const { qualification: _qualification, ...configuration } = provider;
  record = { schemaVersion: 'aiwg.host-key-qualification.v1', kind: 'plugin', providerId: provider.id, providerConfigDigest: objectDigest(configuration),
    resourcesDigest: transitResourcesDigest(registry), runtimeVersion: process.version, kernelVersion: release(), protocol: 'aiwg-signer.v1',
    budgetMs: 8000, measuredMaxMs: 100, acceptedAt: new Date(Date.now() - 1000).toISOString(),
    outcomes: PROCESS_QUALIFICATION_OUTCOMES.map(id => ({ id, status: 'passed', durationMs: 1, evidenceDigest: `sha256:${'1'.repeat(64)}` })) };
});
afterEach(() => { restore(); fixture.cleanup(); });
function save() {
  const bytes = Buffer.from(JSON.stringify(record)); provider.qualification = { digest: digest(bytes) };
  const directory = join(fixture.directory, '.config/aiwg/security/qualification'); mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, `${provider.qualification.digest.slice(7)}.json`); writeFileSync(path, bytes, { mode: 0o600 }); return path;
}
it('refuses missing qualification and accepts current protected evidence', () => {
  expect(() => registeredProcessTool(provider, registry)).toThrow('QUALIFICATION_REQUIRED'); save();
  expect(registeredProcessTool(provider, registry)).toEqual(fixture.tool);
});
it.each(['providerId', 'providerConfigDigest', 'resourcesDigest', 'runtimeVersion', 'kernelVersion', 'protocol', 'acceptedAt'])(
  'refuses stale %s', field => { record[field] = 'stale'; save(); expect(() => registeredProcessTool(provider, registry)).toThrow('QUALIFICATION_CHANGED'); });
it.each(['extra', 'missing', 'duplicate', 'failed', 'budget', 'negative', 'future', 'content'])(
  'refuses %s evidence', mode => {
    if (mode === 'extra') record.extra = true;
    if (mode === 'missing') record.outcomes.pop();
    if (mode === 'duplicate') record.outcomes[0] = record.outcomes[1];
    if (mode === 'failed') record.outcomes[0].status = 'failed';
    if (mode === 'budget') record.measuredMaxMs = 8001;
    if (mode === 'negative') record.measuredMaxMs = -1;
    if (mode === 'future') record.acceptedAt = new Date(Date.now() + 60000).toISOString();
    const path = save(); if (mode === 'content') writeFileSync(path, '{}');
    expect(() => registeredProcessTool(provider, registry)).toThrow('QUALIFICATION_CHANGED');
  });
