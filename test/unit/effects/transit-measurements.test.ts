// Each qualification outcome has a real synthetic-TLS pass and an independent failure.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { performance } from 'node:perf_hooks';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { transitHttpsFixture } from '../../fixtures/effects/transit-https.js';
import { enableTransitQualificationFixture } from '../../fixtures/effects/transit-qualification.js';
import { transitSignerProvider, TRANSIT_UNSAFE_ENV } from '../../../src/effects/transit-signer.js';
import { withCapturePreparation } from '../../../src/policy/authorization-prepare-context.js';
import { measureTransit, type MeasurementFactory } from '../../../src/effects/transit-measurements.js';
let f: Awaited<ReturnType<typeof transitHttpsFixture>>;
beforeEach(async () => {
  for (const key of TRANSIT_UNSAFE_ENV) vi.stubEnv(key, undefined);
  f = await transitHttpsFixture(); enableTransitQualificationFixture(f);
});
afterEach(async () => { await f.close(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
function factory(fault = ''): MeasurementFactory {
  let count = 0;
  return options => {
    count++;
    const hooks = { ...options.hooks };
    if (fault === 'cancel') delete hooks.dispatched;
    const provider = transitSignerProvider(f.provider, { env: {}, readCa: async () => fault === 'tls' ? f.ca : options.wrongCa ?? f.ca,
      readInput: f.readInput, measurement: hooks, operationTimeoutMs: 8000, loadTimeoutMs: 2000, signTimeoutMs: 1500 });
    if (fault === 'budget' && count >= 8) return { ...provider, load: async () => { throw new Error('synthetic budget expiry'); } };
    return provider;
  };
}
it('measures all seven outcomes through the runtime TLS client, exact boundary bytes and owned cleanup', async () => {
  const report = await measureTransit(factory());
  expect(report.outcomes).toHaveLength(7); expect(report.outcomes.every(o => o.status === 'passed'), JSON.stringify(report)).toBe(true);
  expect(report.serverVersion).toBe('OpenBao v2.7.3'); expect(report.measuredMaxMs).toBeGreaterThan(0); expect(report.measuredMaxMs).toBeLessThanOrEqual(8000);
  expect(f.inputs.some(bytes => bytes.length === 1024 * 1024)).toBe(true);
  expect(f.operations.filter(path => path.endsWith('/login'))).toHaveLength(9);
  expect(f.operations.filter(path => path.endsWith('/revoke-self'))).toHaveLength(9);
  expect(f.signBodies.some(body => body.key_version === 2)).toBe(true);
});
it.each([
  ['identity', 'openbao-real-offline'], ['exact', 'exact-bytes'], ['acl', 'jev-acl-denied'],
  ['version', 'pinned-version'], ['tls', 'tls-ca'], ['cancel', 'cancel'], ['budget', 'audit-pair-budget'],
])('fails %s independently and keeps sanitized refusal codes', async (fault, id) => {
  enableTransitQualificationFixture(f, fault);
  if (fault === 'exact') f.state.signature = { signature: `vault:v1:${Buffer.alloc(64).toString('base64')}`, key_version: 1 };
  if (fault === 'version') {
    const intercept = f.state.intercept;
    f.state.intercept = (path, response) => {
      if (path.includes('/sign/')) { response.writeHead(200).end(JSON.stringify({ data: { signature: `vault:v2:${Buffer.alloc(64).toString('base64')}` } })); return true; }
      return intercept(path, response);
    };
  }
  const report = await measureTransit(factory(fault));
  expect(report.outcomes.find(o => o.id === id)?.status, JSON.stringify(report)).toBe('failed');
  expect(report.outcomes.every(o => /^[A-Z][A-Z0-9_]+$/.test(o.reason))).toBe(true);
  expect(JSON.stringify(report)).not.toContain('synthetic-owned-token');
});
it('fails cancelled-owned cleanup when revoke is denied', async () => {
  const original = f.state.intercept;
  f.state.intercept = (path, response) => { if (path.endsWith('revoke-self')) { response.writeHead(403).end('{}'); return true; } return original(path, response); };
  expect((await measureTransit(factory())).outcomes.find(o => o.id === 'cancel')?.status).toBe('failed');
});
it('leaves borrowed tokens unrevoked during cancellation and qualification', async () => {
  f.provider.auth = { method: 'token-file', inputRef: 'token', policyEvidence: { digest: `sha256:${'1'.repeat(64)}` } };
  expect((await measureTransit(factory())).outcomes.every(o => o.status === 'passed')).toBe(true);
  expect(f.operations.some(op => /login|revoke/.test(op))).toBe(false);
});
it.each(['min_decryption_version', 'min_available_version'])('fails unsafe pinned %s metadata', async field => {
  f.state.metadata[field] = 2;
  expect((await measureTransit(factory())).outcomes.find(o => o.id === 'openbao-real-offline')?.status).toBe('failed');
  expect(f.signBodies).toHaveLength(0);
});
it('measurement modules import no alternate HTTP client', () => {
  for (const file of ['src/effects/transit-measurements.ts', 'src/effects/transit-measurement-probes.ts',
    'tools/security/qualify-transit.mjs', 'tools/security/transit/run.mjs']) {
    expect(readFileSync(file, 'utf8')).not.toMatch(/(?:from|import\()\s*['"](?:node:)?(?:https?|tls|net)|\bfetch\(/);
  }
  expect(readFileSync('src/effects/transit-signer.ts', 'utf8')).toContain('signingOpenBaoTransport(provider.origin, ca)');
});
it('keeps the measurement-only registered client confined to the foreground qualification runner', () => {
  const references = ['src', 'tools'].flatMap(root => readdirSync(resolve(root), { recursive: true, withFileTypes: true })
    .filter(file => file.isFile() && /\.(ts|mjs)$/.test(file.name)).map(file => join(file.parentPath, file.name)))
    .filter(path => readFileSync(path, 'utf8').includes('unqualifiedTransitMeasurementProvider'));
  expect(references.sort()).toEqual(['src/effects/registered-transit.ts', 'tools/security/transit/run.mjs'].map(path => join(process.cwd(), path)).sort());
});

it('fails an actually measured audit pair above the 8000 ms budget', async () => {
  let clock = 0; vi.spyOn(performance, 'now').mockImplementation(() => { clock += 9000; return clock; });
  const report = await measureTransit(factory());
  expect(report.measuredMaxMs).toBeGreaterThan(report.budgetMs);
  expect(report.outcomes.find(o => o.id === 'audit-pair-budget')?.status).toBe('failed');
});
it('records OpenBao 2.7.3 future-version 500 only alongside a successful pinned signature', async () => {
  // The wire fixture's version check normally returns 400. Replace only that
  // response while retaining its real TLS and Ed25519 positive control.
  const base = factory();
  const wrapped: MeasurementFactory = options => {
    if (options.hooks?.probe === 'version') {
      const prior = f.state.intercept;
      f.state.intercept = (path, response) => {
        if (path.includes('/sign/') && !f.signBodies.some(body => body.key_version === 2)) {
          // First sign in this phase is the deliberate future-version request.
          f.signBodies.push({ key_version: 2 }); response.writeHead(500).end('{}'); return true;
        }
        return prior(path, response);
      };
    }
    return base(options);
  };
  const report = await measureTransit(wrapped);
  expect(report.observations.versionRefusalStatus).toBe(500);
  expect(report.outcomes.find(o => o.id === 'pinned-version')?.status).toBe('passed');
});

it('qualification version probes retain the runtime capture-signing boundary', async () => {
  await expect(withCapturePreparation('/synthetic', {} as any, () =>
    factory()({ hooks: { probe: 'version' } }).load())).rejects.toMatchObject({ reason: 'transit-configuration' });
  expect(f.operations.some(op => op.includes('/sign/'))).toBe(false);
});
