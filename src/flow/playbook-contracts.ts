// Project opted-in playbook steps onto existing conductor worker cycles, preserving host dispatch.
import type { MissionPlan, WorkerCycle } from '../serve/mission-conductor.js';
import type { ContractedStep, StepInputBinding, StepRoutingV1 } from './step-contracts.js';
import { prepareMissionLoops } from '../serve/mission-loop.js';
import { prepareStepRouting } from './step-routing.js';
import { playbookSchema, StepContractError, strictAjv } from './step-validation.js';

export interface ContractedPlaybook {
  apiVersion: string;
  kind: string;
  metadata: { name: string };
  spec: { routing?: StepRoutingV1; steps: Array<ContractedStep & {
    /** Playbook YAML field; projected to the mission cycle's inputBindings. */
    inputs?: StepInputBinding[];
    id: string; depends_on?: string[]; capability?: string; kind?: string; description?: string;
    fanout?: { strategy?: 'parallel' | 'pipeline'; agents: string[]; synthesize: string };
    spec?: Record<string, unknown>;
  }> };
}
export function validateContractedPlaybook(value: unknown): asserts value is ContractedPlaybook {
  const check = strictAjv().compile(playbookSchema());
  if (!check(value)) throw new StepContractError('FLOW_CONTRACT_INVALID', JSON.stringify(check.errors));
}

/** The host resolves capabilities/fanout/gates to its existing worker mechanism. No new executor. */
export function flowPlaybookToMission(value: unknown, bindStep: (step: ContractedPlaybook['spec']['steps'][number]) => WorkerCycle): MissionPlan {
  validateContractedPlaybook(value);
  const looping = value.spec.steps.some(step => step.loop !== undefined);
  if (!value.spec.routing && !looping) throw new StepContractError('FLOW_CONTRACT_REQUIRED', 'Only opted-in playbooks use typed routing');
  const source = structuredClone(value);
  const plan: MissionPlan = {
    missionId: source.metadata.name, goal: source.metadata.name, completionCriterion: 'Declared flow terminal outcome',
    flowRouting: source.spec.routing,
    cycles: source.spec.steps.map(step => ({ ...bindStep(structuredClone(step)), id: step.id,
      ...(step.loop ? { loop: step.loop } : {}), contract: step.contract, allowed_successors: step.allowed_successors, terminal_outcome: step.terminal_outcome,
      inputBindings: step.inputs, ...(step.depends_on !== undefined || looping ? { dependsOn: step.depends_on ?? [] } : {}) })),
  };
  // Resolve references, compile all value schemas, and freeze before any dispatch.
  return prepareStepRouting(plan)?.plan ?? prepareMissionLoops(plan);
}
