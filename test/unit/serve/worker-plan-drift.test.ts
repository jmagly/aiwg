// Drift diagnostics identify digest inputs without publishing their values.
import { expect, it } from 'vitest';
import { workerPlanDriftInputs } from '../../../src/serve/worker-plan-drift.js';
import type { WorkerCommandPlan } from '../../../src/serve/worker-invocation.js';

const plan = () => ({ digests: { configDigest: 'old', catalogDigest: 'catalog' }, invocation: {
  expiresAt: '2026-12-01T12:00:00Z', briefDigest: 'private-prompt-digest', argv: ['private-argument'],
} }) as WorkerCommandPlan;

it('T-OG-04 names changed config and catalog digests for blocked plans', () => {
  const before = plan(), after = plan();
  after.digests.configDigest = 'new'; after.digests.catalogDigest = 'new-catalog'; delete after.invocation;
  expect(workerPlanDriftInputs(before, after)).toEqual(['configDigest', 'catalogDigest', 'invocation.readiness']);
});

it('T-OG-04 names exact invocation fields and shortened expiry without their values', () => {
  const before = plan(), after = plan();
  after.invocation!.briefDigest = 'changed'; after.invocation!.argv = ['changed'];
  after.invocation!.expiresAt = '2026-12-01T11:00:00Z';
  expect(workerPlanDriftInputs(before, after)).toEqual(['invocation.briefDigest', 'invocation.argv', 'invocation.expiresAt']);
});

it('T-OG-04 ignores resolution clock extension and equivalent optional fields', () => {
  const before = plan(), after = plan();
  after.invocation!.expiresAt = '2026-12-01T13:00:00Z';
  after.invocation!.artifacts = undefined;
  expect(workerPlanDriftInputs(before, after)).toEqual([]);
});
