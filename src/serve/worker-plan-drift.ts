// Name changed pin inputs without exposing their configuration or prompt values.
import { qualificationDigest } from '../models/qualification-digest.mjs';
import type { WorkerCommandPlan } from './worker-invocation.js';

export function workerPlanDriftInputs(saved: WorkerCommandPlan, current: WorkerCommandPlan): string[] {
  const changed = Object.keys(current.digests)
    .filter(key => saved.digests[key] !== current.digests[key]);
  if (current.invocation && saved.invocation) {
    const before = saved.invocation, after = { ...current.invocation, expiresAt: before.expiresAt };
    for (const key of Object.keys({ ...before, ...after }) as Array<keyof typeof before>) {
      if (qualificationDigest(before[key] ?? null) !== qualificationDigest(after[key] ?? null)) changed.push(`invocation.${key}`);
    }
    if (Date.parse(before.expiresAt) > Date.parse(current.invocation.expiresAt)) changed.push('invocation.expiresAt');
  } else changed.push('invocation.readiness');
  return changed;
}
