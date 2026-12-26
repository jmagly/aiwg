// Bootstrap refusals retain their typed recovery details at the public boundary.
import { expect, it } from 'vitest';
import { WorkerContextBootstrapError } from '../../../src/config/worker-context.js';
import { workerInvocationDiagnostic } from '../../../src/serve/worker-invocation.js';
import { WorkerPolicyError } from '../../../src/models/provider-policy.js';

it('preserves typed signing trust remediation', () => {
  const message = 'Next: aiwg effect keys adopt --workspace /synthetic --interactive';
  const error = new WorkerPolicyError('OG_ADAPTER_UNQUALIFIED', 'qualification required', { rejections: [
    { registration: 0, reason: 'signature-missing' },
    { registration: 1, reason: 'signature-trust-unavailable', reasonCode: 'host-adoption-required', message },
  ] });
  expect(workerInvocationDiagnostic(error, '/request')).toEqual({
    code: 'OG_ADAPTER_UNQUALIFIED', pointer: '/request', message,
  });
});

it('keeps recovery advice for unavailable signing trust without a public typed error', () => {
  const error = new WorkerPolicyError('OG_ADAPTER_UNQUALIFIED', 'private detail', { rejections: [
    { registration: 0, reason: 'signature-trust-unavailable' },
  ] });
  expect(workerInvocationDiagnostic(error, '/request').message).toContain('aiwg effect keys list');
  expect(workerInvocationDiagnostic(error, '/request').message).not.toContain('private detail');
});

it.each([undefined, '/synthetic/worker'])('maps a typed context refusal with workdir %s', workdir => {
  const error = new WorkerContextBootstrapError('Missing kernel rules', 'run aiwg use all --target /synthetic/worker --yes', { workdir });
  const diagnostic = workerInvocationDiagnostic(error, '/request');
  expect(diagnostic).toMatchObject({ code: 'OG_WORKER_CONTEXT_UNAVAILABLE', pointer: '/request/workdir' });
  expect(diagnostic.message).toContain(error.message);
  expect(diagnostic.message).toContain(error.remedy);
  if (workdir) expect(diagnostic.message).toContain(workdir);
});

it('keeps untyped error details private', () => {
  expect(workerInvocationDiagnostic(new Error('private implementation detail'), '/request')).toEqual({
    code: 'OG_CONFIG_REFERENCE', pointer: '/request',
    message: 'Invalid request or configuration reference; check the paths and settings.',
  });
});
