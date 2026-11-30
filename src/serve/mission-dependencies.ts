// Order declared mission dependencies and retain selective recovery in the existing ledger.
import { validateWorkerPayload } from '../mission-protocol/codecs.js';
import type { WorkerEffectiveHealth } from '../mission-protocol/types.js';
import type { CycleResult, MissionLedger, MissionPlan, WorkerCycle } from './mission-conductor.js';
import { recoveryDetails, recordMissionFailure, retryCycle, type MissionRecoveryPolicy, type MissionRecoveryDetails } from './mission-recovery.js';
import { copyFailureModes, type FailureModeLabel } from './failure-modes.js';

/** Host evidence from prepareWorkerRetry; worker claims never authorize a retry. */
export interface MissionRetryEvidence {
  failureModes?: FailureModeLabel[];
  cycleId: string;
  previousAttemptId: string;
  taskBindingDigest: string;
  termination: 'confirmed';
  health: WorkerEffectiveHealth;
}
export type AuthorizeMissionRetry = (cycle: WorkerCycle, failed: CycleResult) =>
  MissionRetryEvidence | null | Promise<MissionRetryEvidence | null>;
export interface MissionRecovery {
  details?: MissionRecoveryDetails;
  dependencies: Record<string, string[]>;
  cuts: Array<{ failed: string[]; blocked: string[]; preserved: string[] }>;
  retried: string[];
  attempts: MissionRetryEvidence[];
}

export function declaredDependencies(plan: MissionPlan, prior?: MissionLedger): WorkerCycle[] | undefined {
  if (!plan.cycles.some(cycle => cycle.dependsOn !== undefined)) {
    if (prior?.recovery) throw new Error('Cannot remove dependencies when resuming a mission');
    return undefined;
  }
  const byId = new Map(plan.cycles.map(cycle => [cycle.id, cycle]));
  if (byId.size !== plan.cycles.length) throw new Error('Dependency cycle IDs must be unique');
  const visiting = new Set<string>(), visited = new Set<string>(), ordered: WorkerCycle[] = [];
  const visit = (cycle: WorkerCycle): void => {
    if (visiting.has(cycle.id)) throw new Error(`Dependency cycle at ${cycle.id}`);
    if (visited.has(cycle.id)) return;
    visiting.add(cycle.id);
    if (cycle.dependsOn !== undefined && (!Array.isArray(cycle.dependsOn)
      || new Set(cycle.dependsOn).size !== cycle.dependsOn.length)) throw new Error(`Invalid dependencies for ${cycle.id}`);
    for (const id of cycle.dependsOn ?? []) {
      const parent = byId.get(id);
      if (!parent) throw new Error(`Unknown dependency ${id} for ${cycle.id}`);
      visit(parent);
    }
    visiting.delete(cycle.id); visited.add(cycle.id); ordered.push(cycle);
  };
  plan.cycles.forEach(visit);
  if (prior) {
    const dependencies = Object.fromEntries(plan.cycles.map(c => [c.id, c.dependsOn ?? []]));
    if (prior.missionId !== plan.missionId || !prior.recovery
      || JSON.stringify(prior.recovery.dependencies) !== JSON.stringify(dependencies)) {
      throw new Error('Resume requires the same mission dependency declaration');
    }
    const complete = new Set(prior.checkpoint.completed);
    for (const cycle of ordered) {
      if (complete.has(cycle.id) && (!(prior.cycles.some(c => c.cycleId === cycle.id))
        || cycle.dependsOn?.some(id => !complete.has(id)))) throw new Error('Inconsistent dependency checkpoint');
    }
  }
  return ordered;
}

export class MissionDependencies {
  readonly retryEvidence = new Map<string, MissionRetryEvidence>();
  constructor(private ordered: WorkerCycle[], private ledger: MissionLedger,
    private prior?: MissionLedger, private authorize?: AuthorizeMissionRetry, declaration = ordered, policy?: MissionRecoveryPolicy) {
    ledger.recovery = { dependencies: Object.fromEntries(declaration.map(c => [c.id, c.dependsOn ?? []])),
      cuts: structuredClone(prior?.recovery?.cuts ?? []), retried: [...(prior?.recovery?.retried ?? [])], attempts: structuredClone(prior?.recovery?.attempts ?? []) };
    if (policy) {
      ledger.recovery.details = recoveryDetails(policy, prior);
      for (const result of prior?.cycles ?? []) {
        const history = ledger.recovery.details.history;
        if (prior?.checkpoint.failed.includes(result.cycleId) && !(history && Object.hasOwn(history, result.cycleId))) {
          recordMissionFailure(ledger, result);
        }
      }
    }
    ledger.checkpoint.blocked = []; ledger.checkpoint.preserved = [];
  }
  private cut(): void {
    const failed = new Set(this.ledger.checkpoint.failed), blocked = new Set<string>();
    for (const cycle of this.ordered) {
      if (cycle.dependsOn?.some(id => failed.has(id) || blocked.has(id))) blocked.add(cycle.id);
    }
    this.ledger.checkpoint.blocked = [...blocked];
    this.ledger.checkpoint.preserved = [...this.ledger.checkpoint.completed];
    const cuts = this.ledger.recovery!.cuts;
    const cut = { failed: [...failed], blocked: [...blocked], preserved: [...this.ledger.checkpoint.completed] };
    if (JSON.stringify(cuts.at(-1)) !== JSON.stringify(cut)) cuts.push(cut);
  }
  private async retry(cycle: WorkerCycle, failed?: CycleResult): Promise<boolean> {
    const recovery = this.ledger.recovery!;
    if (!failed || !this.authorize || recovery.retried.includes(cycle.id)) return false;
    let evidence: MissionRetryEvidence | null;
    try { evidence = await this.authorize(retryCycle(cycle, this.ledger), failed); }
    catch (error) {
      this.ledger.activityLog.push(`cycle ${cycle.id} retry refused: ${String(error)}`); return false;
    }
    if (!evidence || evidence.cycleId !== cycle.id || evidence.termination !== 'confirmed'
      || typeof evidence.previousAttemptId !== 'string' || !evidence.previousAttemptId || !/^sha256:[a-f0-9]{64}$/.test(evidence.taskBindingDigest)
      || !validateWorkerPayload('workerEffectiveHealth', evidence.health).valid) return false;
    const labels = copyFailureModes(evidence.failureModes === undefined ? failed.failureModes : evidence.failureModes);
    if (labels !== undefined) evidence = { ...evidence, failureModes: labels };
    recovery.retried.push(cycle.id);
    recovery.attempts.push(structuredClone(evidence));
    this.retryEvidence.set(cycle.id, structuredClone(evidence));
    this.ledger.checkpoint.failed = this.ledger.checkpoint.failed.filter(id => id !== cycle.id);
    this.ledger.cycles = this.ledger.cycles.filter(c => c.cycleId !== cycle.id);
    this.ledger.activityLog.push(`cycle ${cycle.id} retry authorized after ${evidence.previousAttemptId}`);
    return true;
  }
  append(ordered: WorkerCycle[], declaration: WorkerCycle[]): void {
    this.ordered = ordered;
    this.ledger.recovery!.dependencies = Object.fromEntries(declaration.map(c => [c.id, c.dependsOn ?? []]));
  }
  async *schedule(remainingOnly = false): AsyncGenerator<WorkerCycle> {
    const ledger = this.ledger;
    // First drain independent work; prior failures need the same owned-stop gate as fresh failures.
    for (const cycle of this.ordered) {
      if (remainingOnly && (ledger.cycles.some(c => c.cycleId === cycle.id)
        || ledger.checkpoint.completed.includes(cycle.id))) continue;
      if (this.prior?.checkpoint.failed.includes(cycle.id)) {
        const failed = this.prior.cycles.find(c => c.cycleId === cycle.id);
        if (failed) {
          ledger.cycles.push(structuredClone(failed));
          if (failed.loop) ledger.totalCost += failed.cost;
        }
        ledger.checkpoint.failed.push(cycle.id);
        continue;
      }
      if (this.prior?.checkpoint.completed.includes(cycle.id)
        || (cycle.dependsOn ?? []).every(id => ledger.checkpoint.completed.includes(id))) yield cycle;
    }
    this.cut();
    const refused = new Set<string>();
    for (;;) {
      let progressed = false;
      for (const cycle of this.ordered) {
        if (!ledger.checkpoint.failed.includes(cycle.id) || refused.has(cycle.id)) continue;
        refused.add(cycle.id);
        if (await this.retry(cycle, ledger.cycles.find(c => c.cycleId === cycle.id))) {
          yield cycle;
          progressed = true;
          this.cut();
        }
      }
      // Successful retries release descendants in dependency order, including diamond joins.
      for (const cycle of this.ordered) {
        if (ledger.checkpoint.completed.includes(cycle.id) || ledger.checkpoint.failed.includes(cycle.id)
          || ledger.cycles.some(c => c.cycleId === cycle.id)) continue;
        if ((cycle.dependsOn ?? []).every(id => ledger.checkpoint.completed.includes(id))) {
          yield cycle;
          progressed = true;
        }
      }
      this.cut();
      if (!progressed) break;
    }
  }
}
