// Evaluate completed mission evidence and append bounded dependency batches in the existing ledger.
import { validateMissionLoops } from './mission-loop.js';
import { createHash } from 'node:crypto';
import { validateWorkerPayload, assertMissionWorkerHandoff } from '../mission-protocol/codecs.js';
import { stableJson } from '../mission-protocol/worker-contract-json.js';
import { declaredDependencies, type MissionDependencies } from './mission-dependencies.js';
import type { CycleResult, MissionLedger, MissionPlan, WorkerCycle } from './mission-conductor.js';

export interface MissionGrowthPolicy {
  version: 1;
  mode: 'evaluate-then-grow';
  maxRounds?: number;
  taskCap: number;
}
export interface MissionGrowthEvidence {
  version: 1;
  cycleId: string;
  resultDigest: string;
  inputIdentity?: string;
}
export interface MissionGrowthDecision {
  version: 1;
  reason: string;
  evidence: MissionGrowthEvidence[];
  cycles: WorkerCycle[];
}
export interface MissionGrowthLedger {
  version: 1;
  maxRounds: number;
  taskCap: number;
  initialCycleIds: string[];
  rounds: number;
  decisions: Array<MissionGrowthDecision & { round: number; disposition: 'appended' | 'complete' | 'budget-exhausted' }>;
  status: 'pending' | 'complete' | 'budget-exhausted' | 'blocked' | 'evaluation-failed';
  report?: string;
}
export interface MissionGrowthEvaluation {
  plan: MissionPlan;
  ledger: MissionLedger;
  evidence: MissionGrowthEvidence[];
}
/** Host-owned evaluation; worker output is evidence, never a plan mutation or authorization. */
export type EvaluateMissionGrowth = (input: MissionGrowthEvaluation) => MissionGrowthDecision | Promise<MissionGrowthDecision>;

function assertShape(definition: Parameters<typeof validateWorkerPayload>[0], value: unknown): void {
  const checked = validateWorkerPayload(definition, value);
  if (!checked.valid) throw new Error(`Invalid mission growth ${definition}: ${checked.errors.join('; ')}`);
}
export function missionGrowthEvidence(result: CycleResult): MissionGrowthEvidence {
  return { version: 1, cycleId: result.cycleId,
    resultDigest: `sha256:${createHash('sha256').update(stableJson(JSON.parse(JSON.stringify(result)))).digest('hex')}`,
    ...(result.inputIdentity ? { inputIdentity: result.inputIdentity } : {}) };
}

/** Rehydrate appended specs before the existing dependency and recovery validators run. */
export function prepareMissionGrowth(plan: MissionPlan, prior?: MissionLedger): MissionPlan {
  if (!plan.growthPolicy) {
    if (prior?.growth) throw new Error('Cannot remove mission growth mode on resume');
    return plan;
  }
  assertShape('missionGrowthPolicyV1', plan.growthPolicy);
  const next = structuredClone(plan);
  const growth = prior?.growth;
  if (prior && !growth) throw new Error('Cannot enable mission growth on a legacy resume');
  if (growth) {
    assertShape('missionGrowthLedgerV1', growth);
    if (growth.maxRounds !== (plan.growthPolicy.maxRounds ?? 3) || growth.taskCap !== plan.growthPolicy.taskCap) {
      throw new Error('Cannot change mission growth budgets on resume');
    }
    const appended = growth.decisions.filter(d => d.disposition === 'appended');
    if (growth.rounds !== appended.length || growth.rounds > growth.maxRounds) throw new Error('Inconsistent mission growth rounds');
    const ids = [...growth.initialCycleIds, ...appended.flatMap(d => d.cycles.map(c => c.id))];
    if (new Set(ids).size !== ids.length || new Set(next.cycles.map(c => c.id)).size !== next.cycles.length
      || (ids.length > growth.taskCap && (growth.status !== 'budget-exhausted' || appended.length > 0))
      || next.cycles.some(c => !ids.includes(c.id))
      || growth.initialCycleIds.some(id => !next.cycles.some(c => c.id === id))) {
      throw new Error('Inconsistent mission growth task declaration');
    }
    const supplied = new Map(next.cycles.map(c => [c.id, c]));
    const saved = new Map(appended.flatMap(d => d.cycles).map(c => [c.id, c]));
    next.cycles = ids.map(id => supplied.get(id) ?? structuredClone(saved.get(id)!));
  }
  if (!next.cycles.length || !next.cycles.every(c => c.dependsOn !== undefined)) {
    throw new Error('Mission growth requires known tasks with explicit dependsOn');
  }
  return next;
}

export class MissionGrowth {
  constructor(private plan: MissionPlan, private ledger: MissionLedger, private evaluate?: EvaluateMissionGrowth,
    prior?: MissionLedger) {
    ledger.growth = prior?.growth ? structuredClone(prior.growth) : {
      version: 1, maxRounds: plan.growthPolicy!.maxRounds ?? 3, taskCap: plan.growthPolicy!.taskCap,
      initialCycleIds: plan.cycles.map(c => c.id), rounds: 0, decisions: [], status: 'pending',
    };
  }
  private stop(status: MissionGrowthLedger['status'], report: string): void {
    this.ledger.growth!.status = status;
    this.ledger.growth!.report = report;
    this.ledger.activityLog.push(`mission growth ${status}: ${report}`);
  }
  async *schedule(dependencies: MissionDependencies, executing: boolean): AsyncGenerator<WorkerCycle> {
    const growth = this.ledger.growth!;
    if (this.plan.cycles.length > growth.taskCap) {
      this.stop('budget-exhausted', `Task cap ${growth.taskCap} exceeded by ${this.plan.cycles.length} known tasks`);
      return;
    }
    // An exhausted ledger never resets its allowance on resume.
    const exhausted = growth.status === 'budget-exhausted';
    yield* dependencies.schedule();
    if (exhausted) return;
    if (!executing) return;
    for (;;) {
      if (this.plan.cycles.some(c => !this.ledger.checkpoint.completed.includes(c.id))) {
        this.stop('blocked', 'Incomplete or failed tasks remain; resolve the existing dependency cut before growth');
        return;
      }
      const evidence = this.ledger.cycles.map(missionGrowthEvidence);
      const latest = growth.decisions.at(-1);
      if (latest?.disposition === 'complete' && latest.evidence.every(ref => evidence.some(e => stableJson(e) === stableJson(ref)))) return;
      if (!this.evaluate) {
        this.stop('evaluation-failed', 'Host evaluateGrowth callback is required to evaluate completed evidence');
        return;
      }
      let decision: MissionGrowthDecision;
      try {
        decision = structuredClone(await this.evaluate(structuredClone({ plan: this.plan, ledger: this.ledger, evidence })));
      } catch (error) {
        this.stop('evaluation-failed', `Host evaluation failed: ${String(error)}`);
        return;
      }
      assertShape('missionGrowthDecisionV1', decision);
      if (new Set(decision.evidence.map(e => e.cycleId)).size !== decision.evidence.length
        || decision.evidence.some(ref => !evidence.some(e => stableJson(e) === stableJson(ref)))) {
        throw new Error('Mission growth decision requires current completed evidence references');
      }
      if (!decision.cycles.length) {
        growth.decisions.push({ ...decision, round: growth.rounds, disposition: 'complete' });
        this.stop('complete', decision.reason);
        return;
      }
      if (growth.rounds >= growth.maxRounds || this.plan.cycles.length + decision.cycles.length > growth.taskCap) {
        growth.decisions.push({ ...decision, round: growth.rounds, disposition: 'budget-exhausted' });
        this.stop('budget-exhausted', `Growth round budget ${growth.rounds}/${growth.maxRounds}; task budget ${this.plan.cycles.length} + ${decision.cycles.length}/${growth.taskCap}: ${decision.reason}`);
        return;
      }
      // Validate the entire proposal atomically, using the existing dependency owner.
      const proposed = { ...this.plan, cycles: [...this.plan.cycles, ...decision.cycles] };
      validateMissionLoops(decision.cycles);
      const ordered = declaredDependencies(proposed)!;
      for (const cycle of decision.cycles) {
        assertMissionWorkerHandoff(cycle, 'mission-conductor');
        if (cycle.graph && !this.plan.graph) throw new Error('Graph-projected growth requires MissionPlan.graph identity');
      }
      this.plan.cycles.push(...decision.cycles);
      dependencies.append(ordered, this.plan.cycles);
      growth.rounds++;
      growth.decisions.push({ ...structuredClone(decision), round: growth.rounds, disposition: 'appended' });
      growth.status = 'pending';
      delete growth.report;
      this.ledger.activityLog.push(`mission growth round ${growth.rounds}: appended ${decision.cycles.map(c => c.id).join(', ')} — ${decision.reason}`);
      yield* dependencies.schedule(true);
    }
  }
}
