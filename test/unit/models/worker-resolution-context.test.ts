// Context and catalog controls split from worker-resolution to keep review units bounded.
import { describe, expect, it } from 'vitest';
import { resolveWorkerPlan } from '../../../src/models/worker-plan.js';
import { workerResolutionFixture } from '../../fixtures/worker-resolution.js';

const resolve = (f: ReturnType<typeof workerResolutionFixture>) => resolveWorkerPlan(f.snapshot, f.request);
const rows = (f: ReturnType<typeof workerResolutionFixture>) => f.snapshot.catalog.discovery!.instances!.codex.models;
const codes = (plan: ReturnType<typeof resolve>) => [...plan.diagnostics, ...plan.exclusions.flatMap(e => e.diagnostics)].map(d => d.code);

describe('catalog digest facts', () => {
  it('ignores only discovery fetchedAt without mutating the catalog', () => {
    const f = workerResolutionFixture();
    const before = structuredClone(f.snapshot.catalog);
    const first = resolve(f);
    expect(f.snapshot.catalog).toEqual(before);
    f.snapshot.catalog.discovery!.fetchedAt = '2099-01-01T00:00:00Z';
    expect(resolve(f).digests).toEqual(first.digests);
  });

  it.each(['efforts', 'availability', 'provider-observedAt', 'worker-observedAt', 'worker-fetchedAt', 'verifiedAt', 'refreshedAt', 'static-role'])(
    'keeps %s pinned even in a cached catalog', fact => {
      const f = workerResolutionFixture();
      const discovery = f.snapshot.catalog.discovery!;
      discovery.source = 'cache'; discovery.upstreamSource = 'native';
      const first = resolve(f).digests;
      const row = rows(f)[0];
      if (fact === 'efforts') row.reasoningEfforts = ['medium'];
      if (fact === 'availability') row.credentialState = 'unavailable';
      if (fact === 'provider-observedAt') discovery.instances!.codex.observedAt = '2099-01-01T00:00:00Z';
      if (fact === 'worker-observedAt') row.worker!.observedAt = '2099-01-01T00:00:00Z';
      if (fact === 'worker-fetchedAt') row.worker!.fetchedAt = '2099-01-01T00:00:00Z';
      if (fact === 'verifiedAt') row.worker!.verifiedAt = '2099-01-01T00:00:00Z';
      if (fact === 'refreshedAt') f.snapshot.catalog.refreshedAt = '2099-01-01';
      if (fact === 'static-role') f.snapshot.catalog.providers.codex = { roles: { coding: { id: 'changed-model' } } };
      expect(resolve(f).digests.catalogDigest).not.toBe(first.catalogDigest);
      f.request.expectedDigests = first;
      expect(resolve(f).status).toBe('blocked');
      expect(codes(resolve(f))).toContain('OG_CONFIG_REFERENCE');
    });
});

describe('Consolidated review regressions for #2883', () => {
  it.each([0, 409, 410, 500])('keeps the context safety floor for supplied margin %s', safetyMargin => {
    const f = workerResolutionFixture();
    f.request.context.safetyMargin = safetyMargin;
    expect(resolve(f).selected?.context.safetyMargin).toBe(Math.max(410, safetyMargin));
    f.request.context.inputTokens = 2287; // Total is 4097 with the required 410-token floor.
    expect(resolve(f).selected).toBeNull();
  });

});

describe('T-OG-01 S1 resolution, synthetic evidence and no side effects', () => {
  it.each(['briefTokens', 'inputTokens', 'toolOutputAllowance', 'reservedOutput', 'safetyMargin'] as const)('R05 bounds context term %s', term => {
    const f = workerResolutionFixture();
    f.request.context[term] = 4097;
    expect(resolve(f).selected).toBeNull();
    f.request.context[term] = -1;
    expect(resolve(f).selected).toBeNull();
  });
  it('checks only the context window when output is unreported, preserving null', () => {
    const f = workerResolutionFixture();
    rows(f).forEach(row => { row.worker!.maxOutputTokens = null; });
    f.request.context = { estimator: 'exact-v1', briefTokens: 1024, inputTokens: 1024, toolOutputAllowance: 614, reservedOutput: 1024 };
    const plan = resolve(f);
    expect(plan.selected?.context).toMatchObject({ total: 4096, fits: true, qualifiedMaxOutputTokens: null });
    expect(plan.selected?.diagnostics).toContainEqual(expect.objectContaining({ blocking: false,
      pointer: '/worker/maxOutputTokens', message: expect.stringContaining('only the context window was checked') }));
    f.request.context.reservedOutput++;
    expect(resolve(f).selected).toBeNull();
    f.request.context.reservedOutput = 1;
    rows(f).forEach(row => { row.worker!.contextTokens = null; });
    expect(resolve(f).selected).toBeNull();
  });

  it('R06 enforces exact context/output boundaries and blocks unknown limits', () => {
    const f = workerResolutionFixture();
    f.request.context.reservedOutput = 1024;
    expect(resolve(f).selected?.context).toMatchObject({ total: 2034, qualifiedMaxOutputTokens: 1024, fits: true });
    f.request.context.reservedOutput++; // Still below the context window: only the output limit is exceeded.
    const outputExceeded = resolve(f);
    expect(outputExceeded.selected).toBeNull();
    expect(outputExceeded.eligible).toEqual([]);
    expect(codes(outputExceeded)).toContain('OG_MODEL_UNAPPROVED');
    f.request.context = { estimator: 'exact-v1', briefTokens: 1024, inputTokens: 1024, toolOutputAllowance: 614, reservedOutput: 1024 };
    expect(resolve(f).selected?.context.total).toBe(4096);
    f.request.context.reservedOutput++;
    expect(resolve(f).selected).toBeNull();
    f.request.context.reservedOutput = 1;
    rows(f).forEach(row => { row.worker!.contextTokens = null; });
    expect(resolve(f).selected).toBeNull();
  });

});
