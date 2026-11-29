// Validates optional exact-effect obligations in existing HITL receipt artifacts.
import { effectId } from './identity.js';
import { assertDigestOnly } from './redaction.js';
import { isEffectSchemaValid } from './schema.js';
import { usageError } from './errors.js';
import type { EffectContext, EffectScope, EffectSubsystem } from './types.js';

export interface DecisionEffectBinding {
  schema: 'aiwg.effect.decision-binding.v1';
  subsystem: EffectSubsystem;
  kind: string;
  target: string;
  context: EffectContext;
  payloadDigest: string;
  scopeEndedAt?: string;
  releasedAt?: string;
  expiresAt?: string;
}

export function assertDecisionEffectBinding(value: unknown): asserts value is DecisionEffectBinding {
  if (!isEffectSchemaValid('decisionBinding', value)) throw usageError('Invalid decision effect binding', 'decision-binding-invalid');
  assertDigestOnly(value);
  // Also enforce the canonical identity restrictions used by effect intent/record.
  decisionEffectId(value as DecisionEffectBinding, { tenant: 'local', project: 'validation', subsystem: 'custom' });
}

export function decisionEffectId(binding: DecisionEffectBinding, scope: EffectScope): string {
  return effectId({ scope: { ...scope, subsystem: binding.subsystem },
    kind: binding.kind, target: binding.target, context: binding.context });
}
