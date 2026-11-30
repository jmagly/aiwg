// Select successors and measure completion inside the existing Mission conductor.
import { createHash } from 'node:crypto';
import type { ValidateFunction } from 'ajv';
import type { CycleResult, MissionLedger, MissionPlan, WorkerCycle } from '../serve/mission-conductor.js';
import { checkStepValue, compileStepValue, stableJson, StepContractError, validateStepField } from './step-validation.js';
import { declaredDependencies } from '../serve/mission-dependencies.js';
import type { FlowRoutingReport } from './step-contracts.js';

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function pointer(value: unknown, path: string): unknown {
  if (path === '') return value;
  for (const token of path.slice(1).split('/').map(t => t.replace(/~1/g, '/').replace(/~0/g, '~'))) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, token)) return undefined;
    value = (value as Record<string, unknown>)[token];
  }
  return value;
}

export function prepareStepRouting(plan: MissionPlan, prior?: MissionLedger): StepRouting | undefined {
  const opted = plan.flowRouting !== undefined || plan.cycles.some(c =>
    c.contract !== undefined || c.allowed_successors !== undefined || c.terminal_outcome !== undefined);
  if (!opted) {
    if (prior?.flowRouting) throw new StepContractError('FLOW_RESUME_DRIFT', 'Cannot remove step routing on resume');
    return undefined;
  }
  return new StepRouting(plan, prior);
}

export class StepRouting {
  readonly plan: MissionPlan;
  private checks = new Map<string, { inputs: ValidateFunction; outputs: ValidateFunction }>();
  private outputs = new Map<string, unknown>();
  private visited = new Set<string>();
  private passed = new Set<string>();
  private allPassed = true;
  private terminal: 'pending' | 'success' | 'failure' = 'pending';
  private digest: string;
  private prior?: MissionLedger;
  private visit = 0;
  private current?: WorkerCycle;
  private next?: string;
  private inputs?: Record<string, unknown>;
  private error?: StepContractError;

  constructor(plan: MissionPlan, prior?: MissionLedger) {
    this.plan = freeze(structuredClone(plan));
    validateStepField('stepRoutingV1', this.plan.flowRouting);
    const ids = new Set(plan.cycles.map(c => c.id));
    if (ids.size !== plan.cycles.length || !ids.has(this.plan.flowRouting!.entry)) {
      throw new StepContractError('FLOW_CONTRACT_INVALID', 'Duplicate step ID or unknown entry');
    }
    try { declaredDependencies(this.plan); }
    catch (error) { throw new StepContractError('FLOW_CONTRACT_INVALID', String(error)); }
    for (const cycle of this.plan.cycles) {
      validateStepField('stepContractV1', cycle.contract);
      if (!Array.isArray(cycle.allowed_successors)) throw new StepContractError('FLOW_CONTRACT_INVALID', `Missing successors for ${cycle.id}`);
      const targets = new Set<string>();
      for (const edge of cycle.allowed_successors) {
        validateStepField('stepSuccessorV1', edge);
        if (!ids.has(edge.step) || targets.has(edge.step)) throw new StepContractError('FLOW_CONTRACT_INVALID', `Unknown or duplicate successor for ${cycle.id}`);
        targets.add(edge.step);
      }
      if (cycle.terminal_outcome !== undefined && !['success', 'failure'].includes(cycle.terminal_outcome)
        || (cycle.terminal_outcome !== undefined) !== (cycle.allowed_successors.length === 0)) {
        throw new StepContractError('FLOW_CONTRACT_INVALID', `Step ${cycle.id} must declare successors or a terminal outcome`);
      }
      this.checks.set(cycle.id, { inputs: compileStepValue(cycle.contract!.inputs), outputs: compileStepValue(cycle.contract!.outputs) });
    }
    this.digest = `sha256:${createHash('sha256').update(stableJson(this.plan)).digest('hex')}`;
    if (prior) {
      if (prior.missionId !== plan.missionId || prior.flowRouting?.definitionDigest !== this.digest) {
        throw new StepContractError('FLOW_RESUME_DRIFT', 'Resume requires the same frozen step definition');
      }
      this.prior = structuredClone(prior);
    }
    this.next = this.plan.flowRouting!.entry;
  }

  /** Carry only the matching successful visit; a loop can visit an ID more than once. */
  carried(): CycleResult | undefined {
    if (this.error) return undefined;
    const previous = this.prior?.cycles[this.visit];
    if (previous && previous.cycleId !== this.current?.id) throw new StepContractError('FLOW_RESUME_DRIFT', 'Checkpoint visit order does not match frozen routing');
    if (!previous || !this.prior?.checkpoint.completed.includes(previous.cycleId)) return undefined;
    // Revalidate output and recompute routing instead of trusting report booleans.
    this.accept(this.current!, previous.output);
    return structuredClone(previous);
  }

  bind(): Record<string, unknown> {
    if (this.error) throw this.error;
    return structuredClone(this.inputs!);
  }

  accept(cycle: WorkerCycle, output?: string, requestedNext?: string): void {
    let parsed: unknown;
    try { parsed = JSON.parse(output!); }
    catch { throw new StepContractError('FLOW_INVALID_OUTPUT', `Step ${cycle.id} must return JSON`); }
    checkStepValue(this.checks.get(cycle.id)!.outputs, parsed, 'FLOW_INVALID_OUTPUT', cycle.id);
    const matches = cycle.allowed_successors!.filter(edge => !edge.when
      || (pointer(parsed, edge.when.output) !== undefined && stableJson(pointer(parsed, edge.when.output)) === stableJson(edge.when.equals)));
    if (!cycle.terminal_outcome && matches.length !== 1) {
      throw new StepContractError('FLOW_ROUTE_UNRESOLVED', `Step ${cycle.id}: expected one successor, matched ${matches.length}`);
    }
    const next = matches[0]?.step;
    if (requestedNext !== undefined && requestedNext !== next) {
      throw new StepContractError('FLOW_DISALLOWED_TRANSITION', `Step ${cycle.id} requested ${requestedNext}; runtime selected ${next ?? 'terminal'}`);
    }
    this.outputs.set(cycle.id, parsed);
    this.next = next;
  }

  private bindInputs(cycle: WorkerCycle): Record<string, unknown> {
    if (cycle.dependsOn?.some(id => !this.passed.has(id))) {
      throw new StepContractError('FLOW_INVALID_INPUT', `Unpassed prerequisite for ${cycle.id}`);
    }
    if (cycle.inputBindings !== undefined && !Array.isArray(cycle.inputBindings)) {
      throw new StepContractError('FLOW_INVALID_INPUT', `Invalid bindings for ${cycle.id}`);
    }
    const inputs: Record<string, unknown> = Object.create(null);
    for (const binding of cycle.inputBindings ?? []) {
      if (typeof binding.name !== 'string' || Object.hasOwn(inputs, binding.name)
        || (Object.hasOwn(binding, 'value') === (binding.from !== undefined))) {
        throw new StepContractError('FLOW_INVALID_INPUT', `Invalid binding for ${cycle.id}`);
      }
      if (binding.from !== undefined) {
        const dot = binding.from.indexOf('.'), step = binding.from.slice(0, dot), field = binding.from.slice(dot + 1);
        const source = this.outputs.get(step);
        if (dot < 1 || !source || typeof source !== 'object' || !Object.hasOwn(source, field)) {
          throw new StepContractError('FLOW_INVALID_INPUT', `Unavailable binding ${binding.from} for ${cycle.id}`);
        }
        inputs[binding.name] = (source as Record<string, unknown>)[field];
      } else inputs[binding.name] = structuredClone(binding.value);
    }
    checkStepValue(this.checks.get(cycle.id)!.inputs, inputs, 'FLOW_INVALID_INPUT', cycle.id);
    return inputs;
  }

  async *schedule(ledger: MissionLedger): AsyncGenerator<WorkerCycle> {
    while (this.next) {
      const cycle = this.plan.cycles.find(c => c.id === this.next)!;
      this.current = cycle;
      this.error = undefined;
      try {
        if (this.visit >= this.plan.flowRouting!.maxTransitions) throw new StepContractError('FLOW_TRANSITION_LIMIT', `Step ${cycle.id}: transition budget exhausted`);
        this.inputs = this.bindInputs(cycle);
      } catch (error) { this.error = error as StepContractError; }
      const count = ledger.cycles.length;
      yield cycle;
      const result = ledger.cycles.at(-1);
      if (ledger.cycles.length === count || ledger.executionMode === 'plan-only') break;
      this.visited.add(cycle.id);
      if (!result || ledger.checkpoint.failed.includes(cycle.id)) {
        this.allPassed = false; this.terminal = 'failure'; break;
      }
      this.passed.add(cycle.id);
      this.visit++;
      if (cycle.terminal_outcome) { this.terminal = cycle.terminal_outcome; break; }
    }
    ledger.checkpoint.completed = [...new Set(ledger.checkpoint.completed)];
    ledger.flowRouting = this.report();
  }

  report(): FlowRoutingReport {
    const required = this.plan.cycles.filter(c => c.contract!.required !== false);
    const visited = required.filter(c => this.visited.has(c.id)).length;
    return { version: 1, definitionDigest: this.digest, completion: {
      terminalOutcome: this.terminal,
      requiredStepCoverage: { visited, total: required.length, ratio: required.length ? visited / required.length : 1 },
      strictCompletion: this.terminal === 'success' && this.allPassed && required.every(c => this.passed.has(c.id)),
    } };
  }
}
