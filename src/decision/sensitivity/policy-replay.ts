import { applyTargetAcceptance } from '../acceptance.js';
import { composeRuleset } from '../compose.js';
import { artifactDigest, artifactPin, validateBinding, validateRuleset } from '../validate.js';
import type { AdapterObservation, DecisionBinding, DecisionAnswer, DecisionDefinition, DecisionResult, DecisionRuleset, ExecutionTarget, RulesetResult } from '../types.js';
import { sensitivityDigest } from './contract.js';
import { applyChanges } from './changes.js';
import type { SensitivityChange } from './types.js';

export function replayArtifacts(sourceRuleset: DecisionRuleset, sourceBinding: DecisionBinding, changes: readonly SensitivityChange[]): {
  ruleset: DecisionRuleset; binding: DecisionBinding;
} {
  const artifacts = { ruleset: structuredClone(sourceRuleset), binding: structuredClone(sourceBinding) };
  applyChanges(artifacts, changes);
  validateRuleset(artifacts.ruleset);
  if (artifactDigest(artifacts.ruleset) !== artifacts.binding.spec.ruleset.digest) {
    artifacts.binding.spec.ruleset = artifactPin(artifacts.ruleset);
  }
  validateBinding(artifacts.binding, artifacts.ruleset);
  return artifacts;
}

export function replayPolicy(
  source: RulesetResult,
  sourceBinding: DecisionBinding,
  ruleset: DecisionRuleset,
  binding: DecisionBinding,
  definitions: Readonly<Record<string, DecisionDefinition>>,
  input: unknown,
  variantId: string,
): { result: RulesetResult; unreplayable: boolean } {
  let unreplayable = false;
  const evaluations = Object.fromEntries(Object.entries(source.spec.evaluations).map(([alias, result]) => {
    const targets = binding.spec.evaluations[alias]?.targets ?? [];
    const index = replayTargetIndex(result, sourceBinding.spec.evaluations[alias]?.targets ?? []);
    const sourceTarget = index === null ? undefined : sourceBinding.spec.evaluations[alias]?.targets[index];
    const target = index === null ? undefined : targets[index];
    const definition = definitions[result.spec.decision.id];
    const replayed = sourceTarget && target ? replayAcceptance(result, sourceTarget, target, definition) : structuredClone(result);
    // Stored evidence says nothing about a different executor: any change of target identity is unreplayable.
    if (!sameTargetIdentities(sourceBinding.spec.evaluations[alias]?.targets ?? [], targets)) unreplayable = true;
    // A newly failed acceptance that the binding would route to a later target depends on that
    // target's unobserved outcome.
    if (index !== null && result.spec.status === 'success' && replayed.spec.status !== 'success'
      && index < targets.length - 1 && binding.spec.evaluations[alias]!.fallbackOn.includes(replayed.spec.reason)) unreplayable = true;
    return [alias, replayed];
  }));
  const composition = composeRuleset(ruleset, input, evaluations);
  const rulesetPin = artifactPin(ruleset);
  const bindingPin = artifactPin(binding);
  return { unreplayable, result: {
    ...source,
    metadata: { id: `${source.metadata.id}-${variantId}`, version: source.metadata.version, description: source.metadata.description },
    spec: {
      ...source.spec,
      ruleset: rulesetPin,
      binding: bindingPin,
      status: composition.status,
      reason: composition.reason,
      ...(composition.outcome !== undefined ? { outcome: composition.outcome } : {}),
      matchedRules: composition.matchedRules,
      evaluations,
    },
  } };
}

function sameTargetIdentities(left: readonly ExecutionTarget[], right: readonly ExecutionTarget[]): boolean {
  const identity = (target: ExecutionTarget) => sensitivityDigest({
    adapter: target.adapter, adapterVersion: target.adapterVersion, model: target.model,
    subagent: target.subagent ?? null, credentialRef: target.credentialRef ?? null,
  });
  return left.length === right.length && left.every((target, index) => identity(target) === identity(right[index]!));
}

// Changing a target other than the one that produced the stored result, when that target was
// attempted and abstained, or changing fallback routing, depends on an outcome never observed.
export function dependsOnUnobservedOutcome(changes: readonly SensitivityChange[], sourceBinding: DecisionBinding, source: RulesetResult): boolean {
  for (const change of changes) {
    const parts = change.path.split('/').slice(1).map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'));
    if (parts[0] !== 'binding' || parts[1] !== 'spec' || parts[2] !== 'evaluations' || parts[3] === undefined) continue;
    const result = source.spec.evaluations[parts[3]];
    const targets = sourceBinding.spec.evaluations[parts[3]]?.targets ?? [];
    if (!result) continue;
    if (parts[4] === 'fallbackOn') return true;
    if (parts[4] !== 'targets' || parts[5] === undefined) continue;
    const replayIndex = replayTargetIndex(result, targets);
    if (replayIndex === null) return true;
    const changed = Number(parts[5]);
    if (changed === replayIndex) continue;
    const target = targets[changed];
    if (target && result.spec.attempts.some(attempt => attempt.status === 'abstained' && attempt.adapter === target.adapter
      && attempt.adapterVersion === target.adapterVersion && attempt.requestedModel === target.model)) return true;
  }
  return false;
}

// The stored result came from the final attempt (the final successful one when it was accepted), so
// its adapter, adapter version and requested model select the target whose acceptance is replayed.
// An ambiguous or unmatched attempt keeps the stored result rather than guessing a target.
function replayTargetIndex(result: DecisionResult, targets: readonly ExecutionTarget[]): number | null {
  const attempts = result.spec.attempts;
  const attempt = result.spec.status === 'success'
    ? [...attempts].reverse().find(item => item.status === 'success') : attempts.at(-1);
  if (!attempt) return null;
  const matches = targets.flatMap((target, index) => target.adapter === attempt.adapter
    && target.adapterVersion === attempt.adapterVersion && target.model === attempt.requestedModel ? [index] : []);
  return matches.length === 1 ? matches[0]! : null;
}

function replayAcceptance(
  result: DecisionResult,
  sourceTarget: ExecutionTarget,
  target: ExecutionTarget,
  definition?: DecisionDefinition,
): DecisionResult {
  if (!canReplayAcceptance(result, sourceTarget, definition)) return structuredClone(result);
  const replayed = acceptanceObservation(result, target, definition);
  const spec = {
    ...result.spec,
    status: replayed.status,
    reason: replayed.reason,
    uncertainty: replayed.uncertainty,
    ...(replayed.acceptance ? { acceptance: replayed.acceptance } : {}),
  };
  if (replayed.status === 'success' && replayed.value !== undefined) spec.value = replayed.value;
  else delete spec.value;
  return {
    ...result,
    spec,
  };
}

function acceptanceObservation(result: DecisionResult, target: ExecutionTarget, definition?: DecisionDefinition): AdapterObservation {
  const replayDefinition = definition ?? replayDefinitionFromEvidence(result, target);
  const value = replayValue(result, replayDefinition);
  const observation: AdapterObservation = {
    status: value === undefined ? result.spec.status : 'success',
    reason: value === undefined ? result.spec.reason : 'none',
    ...(value !== undefined ? { value } : {}),
    uncertainty: structuredClone(result.spec.uncertainty),
    actualModel: result.spec.attempts.at(-1)?.actualModel ?? null,
    usage: { inputTokens: null, outputTokens: null, costUsd: null },
    requestId: null,
  };
  return applyTargetAcceptance(replayDefinition, target, observation);
}

// Only an abstention that acceptance produced may be replayed. Primitive-policy acceptance records
// DecisionAcceptanceEvidence, so its absence means the adapter abstained. Confidence-threshold
// acceptance records no evidence, so the abstention must be reproduced by the source target's own
// threshold; one the source threshold would have accepted came from the adapter. An adapter that
// abstains with a confidence below the source threshold is indistinguishable and is replayed.
function canReplayAcceptance(result: DecisionResult, sourceTarget: ExecutionTarget, definition?: DecisionDefinition): boolean {
  if (result.spec.status === 'success') return true;
  if (sourceTarget.acceptance.mode === 'primitive-policy') return result.spec.acceptance !== undefined;
  if (sourceTarget.acceptance.mode !== 'confidence-threshold') return false;
  if (result.spec.reason !== 'low-confidence' && result.spec.reason !== 'missing-confidence'
    && result.spec.reason !== 'confidence-profile-mismatch') return false;
  const reproduced = acceptanceObservation(result, sourceTarget, definition);
  return reproduced.status === result.spec.status && reproduced.reason === result.spec.reason;
}

function replayDefinitionFromEvidence(result: DecisionResult, target: ExecutionTarget): DecisionDefinition {
  let primitive: DecisionAnswer['kind'] | undefined;
  if (target.acceptance.mode === 'primitive-policy') {
    const primitives = [...new Set(target.acceptance.rules.map(rule => rule.primitive))];
    primitive = primitives.length === 1 ? primitives[0] : target.acceptance.requiredOptions ? 'choice' : undefined;
  } else {
    primitive = typeof result.spec.value === 'string' ? 'choice'
      : typeof result.spec.value === 'number' ? 'truth-probability' : undefined;
  }
  if (primitive === 'choice') {
    const keys = [...new Set([...(result.spec.uncertainty?.distribution ? Object.keys(result.spec.uncertainty.distribution) : []),
      ...(typeof result.spec.value === 'string' ? [result.spec.value] : []),
      ...(target.acceptance.mode === 'primitive-policy' ? target.acceptance.requiredOptions ?? [] : [])])];
    return replayDefinitionWithAnswer(result, { kind: 'choice', options: (keys.length ? keys : ['unknown']).map(id => ({ id, description: id })) });
  }
  if (primitive === 'ordinal-score') {
    const levels = Object.keys(result.spec.uncertainty?.distribution ?? {}).sort((a, b) => Number(a) - Number(b));
    return replayDefinitionWithAnswer(result, { kind: 'ordinal-score', levels: levels.length >= 2 ? levels : ['0', '1'] });
  }
  return replayDefinitionWithAnswer(result, { kind: 'truth-probability', trueDescription: 'true', falseDescription: 'false' });
}

function replayDefinitionWithAnswer(result: DecisionResult, answer: DecisionDefinition['spec']['answer']): DecisionDefinition {
  return {
    apiVersion: result.apiVersion,
    kind: 'DecisionDefinition',
    metadata: { id: result.spec.decision.id, version: result.spec.decision.version, description: result.spec.alias },
    spec: { purpose: 'sensitivity replay', inputSchema: {}, question: 'sensitivity replay', answer, requiredCapabilities: [] },
  };
}

function replayValue(result: DecisionResult, definition: DecisionDefinition): string | number | undefined {
  if (result.spec.value !== undefined) return result.spec.value;
  if (definition.spec.answer.kind === 'choice') {
    const distribution = result.spec.uncertainty?.distribution;
    if (!distribution) return undefined;
    return Object.entries(distribution).sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))[0]?.[0];
  }
  if (definition.spec.answer.kind === 'truth-probability') {
    const yes = result.spec.acceptance?.values['yes-probability'];
    if (yes?.provenance === 'provider-value') return yes.value;
    return undefined;
  }
  return result.spec.acceptance?.values['expected-score']?.value;
}

