// Types for opt-in step contracts on the existing playbook and conductor surfaces.
export interface StepRoutingV1 {
  version: 1;
  entry: string;
  maxTransitions: number;
}
export interface StepContractV1 {
  version: 1;
  inputs: Record<string, unknown>;
  outputs: Record<string, unknown>;
  required?: boolean;
}
export interface StepSuccessorV1 {
  step: string;
  when?: { output: string; equals: unknown };
}
export interface StepInputBinding {
  name: string;
  value?: unknown;
  from?: string;
}
export interface ContractedStep {
  loop?: import('../serve/mission-loop.js').MissionLoopV1;
  contract?: StepContractV1;
  allowed_successors?: StepSuccessorV1[];
  terminal_outcome?: 'success' | 'failure';
  /** Bindings to upstream step outputs; named apart from WorkerCycle.inputs (#4588 identity inputs). */
  inputBindings?: StepInputBinding[];
}
export interface FlowCompletion {
  terminalOutcome: 'success' | 'failure' | 'pending';
  requiredStepCoverage: { visited: number; total: number; ratio: number };
  strictCompletion: boolean;
}
export interface FlowRoutingReport {
  version: 1;
  definitionDigest: string;
  completion: FlowCompletion;
}
