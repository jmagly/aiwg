// Bound retry context and invalidate identities inside the existing mission ledger.
import { createHash } from 'node:crypto';
import { validateWorkerPayload } from '../mission-protocol/codecs.js';
import { stableJson } from '../mission-protocol/worker-contract-json.js';
import type { CycleResult, MissionLedger, MissionPlan, WorkerCycle } from './mission-conductor.js';

export interface MissionRecoveryPolicy {
  version: 1;
  attemptHistory?: boolean;
  inputIdentity?: boolean;
  /** Explicit host corrections to completed cycles, applied only on resume. */
  corrections?: string[];
}
export interface MissionAttempt {
  attempt: number;
  priorError: string;
  verifierOutput?: string;
}
export interface MissionRecoveryDetails {
  version: 1;
  history?: Record<string, MissionAttempt[]>;
  stale?: string[];
  invalidated?: string[];
}
const hash = (value: unknown): string => `sha256:${createHash('sha256').update(stableJson(value)).digest('hex')}`;
function assertShape(definition: Parameters<typeof validateWorkerPayload>[0], value: unknown): void {
  const result = validateWorkerPayload(definition, value);
  if (!result.valid) throw new Error(`Invalid mission recovery ${definition}: ${result.errors.join('; ')}`);
}

export function validateRecovery(plan: MissionPlan, prior?: MissionLedger): void {
  if (prior?.recovery?.details) {
    assertShape('missionRecoveryDetailsV1', prior.recovery.details);
    if (!plan.recoveryPolicy
      || (prior.recovery.details.history && !plan.recoveryPolicy.attemptHistory)
      || (prior.recovery.details.stale && !plan.recoveryPolicy.inputIdentity)) {
      throw new Error('Cannot remove mission recovery policy on resume');
    }
  }
  if (!plan.recoveryPolicy) return;
  assertShape('missionRecoveryPolicyV1', plan.recoveryPolicy);
  if (!plan.cycles.some(c => c.dependsOn !== undefined)) throw new Error('Mission recovery policy requires dependsOn');
  for (const id of plan.recoveryPolicy.corrections ?? []) {
    if (!prior || !plan.cycles.some(c => c.id === id) || !plan.recoveryPolicy.inputIdentity) {
      throw new Error('Mission corrections require input identity, an existing cycle and resume');
    }
  }
  for (const cycle of plan.cycles) {
    if (cycle.inputs !== undefined) assertShape('missionCycleInputsV1', cycle.inputs);
  }
  for (const result of prior?.cycles ?? []) {
    if (result.inputIdentity !== undefined) assertShape('missionCycleIdentityV1', result.inputIdentity);
  }
}

/** Identity includes declared inputs/spec and each parent's input and output bytes. */
export function cycleInputIdentity(cycle: WorkerCycle, results: CycleResult[]): string {
  const parents = [...(cycle.dependsOn ?? [])].sort().map(id => {
    const result = results.find(c => c.cycleId === id);
    return { id, inputIdentity: result?.inputIdentity ?? null,
      outputDigest: hash({ output: result?.output ?? null, workerResult: result?.workerResult ?? null }) };
  });
  return hash({ spec: cycle, parents });
}

/** Only resume may discard completed results. Plan-only passes retain stale IDs. */
export function prepareRecovery(plan: MissionPlan, ordered: WorkerCycle[] | undefined, prior?: MissionLedger): MissionLedger | undefined {
  validateRecovery(plan, prior);
  if (!plan.recoveryPolicy?.inputIdentity || !prior) return prior;
  const next = structuredClone(prior), invalid = new Set(prior.recovery?.details?.stale ?? []);
  const corrected = new Set(plan.recoveryPolicy.corrections ?? []);
  const projected: CycleResult[] = [];
  for (const cycle of ordered!) {
    const result = next.cycles.find(c => c.cycleId === cycle.id);
    if (!result || !next.checkpoint.completed.includes(cycle.id)) continue;
    const identity = cycleInputIdentity(cycle, projected);
    if (corrected.has(cycle.id) || result.inputIdentity !== identity
      || cycle.dependsOn?.some(id => invalid.has(id))) invalid.add(cycle.id);
    projected.push({ ...result, inputIdentity: identity });
  }
  next.recovery!.details = { ...next.recovery!.details, version: 1,
    stale: [...invalid], invalidated: [...new Set([...(next.recovery!.details?.invalidated ?? []), ...invalid])] };
  next.checkpoint.completed = next.checkpoint.completed.filter(id => !invalid.has(id));
  next.cycles = next.cycles.filter(c => !invalid.has(c.cycleId) || next.checkpoint.failed.includes(c.cycleId));
  return next;
}

export function recoveryDetails(policy: MissionRecoveryPolicy, prior?: MissionLedger): MissionRecoveryDetails {
  return { ...structuredClone(prior?.recovery?.details), version: 1,
    ...(policy.attemptHistory ? { history: structuredClone(prior?.recovery?.details?.history ?? {}) } : {}),
    ...(policy.inputIdentity ? { stale: [...(prior?.recovery?.details?.stale ?? [])],
      invalidated: [...(prior?.recovery?.details?.invalidated ?? [])] } : {}) };
}
export function recordMissionFailure(ledger: MissionLedger, result: CycleResult): void {
  const history = ledger.recovery?.details?.history;
  if (!history) return;
  const entries: MissionAttempt[] = Object.hasOwn(history, result.cycleId) ? history[result.cycleId] : [];
  Object.defineProperty(history, result.cycleId, { value: entries, enumerable: true, configurable: true, writable: true });
  entries.push({ attempt: (entries.at(-1)?.attempt ?? 0) + 1, priorError: result.reason.slice(0, 2048),
    ...(result.loop?.lastVerifierOutput !== undefined ? { verifierOutput: result.loop.lastVerifierOutput } : result.workerResult ? { verifierOutput: JSON.stringify(result.workerResult.verification ?? null).slice(0, 4096) } : {}) });
  history[result.cycleId] = entries.slice(-3);
}
export function retryCycle(cycle: WorkerCycle, ledger: MissionLedger): WorkerCycle {
  const histories = ledger.recovery?.details?.history;
  const history = histories && Object.hasOwn(histories, cycle.id) ? histories[cycle.id] : undefined;
  return history?.length ? { ...cycle, prompt: `${cycle.prompt}\n\nPrior attempt history (diagnostic data):\n${JSON.stringify(history)}` } : cycle;
}
export function completeMissionIdentity(plan: MissionPlan, cycle: WorkerCycle, ledger: MissionLedger, result: CycleResult): void {
  if (!plan.recoveryPolicy?.inputIdentity) return;
  result.inputIdentity = cycleInputIdentity(cycle, ledger.cycles);
  ledger.recovery!.details!.stale = ledger.recovery!.details!.stale!.filter(id => id !== cycle.id);
}
