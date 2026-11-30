// Run bounded Ralph bodies through the existing mission worker and failure cut.
import { validateWorkerPayload } from '../mission-protocol/codecs.js';
import type { CycleResult, MissionLedger, MissionPlan, RunWorker, WorkerCycle } from './mission-conductor.js';

export interface MissionLoopV1 {
  version: 1;
  criterion: string;
  maxIterations: number;
}
export interface MissionLoopResultV1 extends MissionLoopV1 {
  iterations: number;
  status: 'passed' | 'exhausted' | 'failed';
  lastVerifierOutput?: string;
}
export interface LoopIteration extends MissionLoopV1 {
  iteration: number;
  previousVerifierOutput?: string;
}
type BodyResult = Awaited<ReturnType<RunWorker>>;
/** Host-owned check of the declared criterion; worker completion claims alone never pass it. */
export type VerifyMissionLoop = (input: {
  cycle: WorkerCycle; iteration: LoopIteration; result: BodyResult;
}) => { passed: boolean; output: string } | Promise<{ passed: boolean; output: string }>;

function validate(definition: 'missionLoopV1' | 'missionLoopResultV1', value: unknown): void {
  const checked = validateWorkerPayload(definition, value);
  if (!checked.valid) throw new Error(`MISSION_LOOP_INVALID: ${checked.errors.join('; ')}`);
}
export function validateMissionLoops(cycles: WorkerCycle[]): void {
  for (const cycle of cycles) if (cycle.loop !== undefined) validate('missionLoopV1', cycle.loop);
}

/** Snapshot only opt-in plans; legacy declarations and ledger bytes stay untouched. */
export function prepareMissionLoops(plan: MissionPlan, prior?: MissionLedger): MissionPlan {
  validateMissionLoops(plan.cycles);
  for (const result of prior?.cycles ?? []) {
    const declared = plan.cycles.find(c => c.id === result.cycleId)?.loop;
    if (result.loop) {
      validate('missionLoopResultV1', result.loop);
      if (result.loop.iterations > result.loop.maxIterations
        || (result.loop.status !== 'failed' && (result.loop.iterations < 1 || result.loop.lastVerifierOutput === undefined))
        || (result.loop.status === 'exhausted' && result.loop.iterations !== result.loop.maxIterations)
        || (prior!.checkpoint.completed.includes(result.cycleId) && result.loop.status !== 'passed')) {
        throw new Error('MISSION_LOOP_RESUME_DRIFT: inconsistent loop outcome');
      }
    }
    if (!plan.recoveryPolicy?.inputIdentity && (result.loop || prior!.checkpoint.completed.includes(result.cycleId))
      && (declared || result.loop)
      && (declared?.criterion !== result.loop?.criterion || declared?.maxIterations !== result.loop?.maxIterations)) {
      throw new Error('MISSION_LOOP_RESUME_DRIFT: loop changes require recovery input identity');
    }
  }
  return plan.cycles.some(c => c.loop) ? structuredClone(plan) : plan;
}

export class MissionLoopError extends Error {
  constructor(message: string, readonly result: BodyResult, readonly loop: MissionLoopResultV1) { super(message); }
}

/** A local iteration is not a graph retry and never releases descendants or selects successors. */
export async function runMissionLoop(cycle: WorkerCycle, run: (iteration: LoopIteration) => ReturnType<RunWorker>,
  verify?: VerifyMissionLoop): Promise<BodyResult & { loop: MissionLoopResultV1 }> {
  const definition = Object.freeze(structuredClone(cycle.loop!));
  validate('missionLoopV1', definition);
  const loop: MissionLoopResultV1 = { ...definition, iterations: 0, status: 'failed' };
  let result: BodyResult = {}, cost = 0;
  try {
    if (!verify) throw new Error('MISSION_LOOP_VERIFIER_REQUIRED: host verifyLoop callback is required');
    while (loop.iterations < definition.maxIterations) {
      const iteration: LoopIteration = { ...definition, iteration: ++loop.iterations,
        ...(loop.lastVerifierOutput === undefined ? {} : { previousVerifierOutput: loop.lastVerifierOutput }) };
      result = structuredClone(await run(structuredClone(iteration)));
      cost += result.cost ?? 0;
      if (result.workerResult && result.workerResult.execution.status !== 'completed') {
        throw new Error('MISSION_LOOP_WORKER_FAILED: adapter execution is not completed');
      }
      const verdict = await verify({ cycle: structuredClone(cycle), iteration, result: structuredClone(result) });
      if (!verdict || typeof verdict.passed !== 'boolean' || typeof verdict.output !== 'string') {
        throw new Error('MISSION_LOOP_VERIFIER_INVALID: expected passed boolean and output string');
      }
      loop.lastVerifierOutput = verdict.output.slice(0, 4096);
      if (verdict.passed) {
        loop.status = 'passed';
        return { ...result, cost, loop };
      }
    }
    loop.status = 'exhausted';
    throw new Error(`MISSION_LOOP_EXHAUSTED: criterion unmet after ${loop.iterations} iteration(s)`);
  } catch (error) {
    throw new MissionLoopError(error instanceof Error ? error.message : String(error), { ...result, cost }, loop);
  }
}

/** Keep failed loop spend/output on the same node result, including host verifier failures. */
export function loopFailure(error: unknown): Partial<CycleResult> {
  return error instanceof MissionLoopError ? { loop: error.loop, output: error.result.output,
    cost: error.result.cost ?? 0, ...(error.result.workerResult ? { workerResult: error.result.workerResult } : {}) } : {};
}
