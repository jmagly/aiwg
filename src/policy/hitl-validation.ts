// Shared schema validators compile once through the existing effect schema mechanism.
import { isEffectSchemaValid } from '../effects/schema.js';
import type { HitlAction, HitlReceipt } from './hitl-schema-types.js';

// Compile during module initialization so resolution itself performs no file I/O.
isEffectSchemaValid('hitlPolicy', undefined);

export function validateHitlPolicy(value: unknown): string[] {
  if (value === undefined || isEffectSchemaValid('hitlPolicy', value)) return [];
  // Never echo supplied values, which may contain credentials or injected text.
  return ['authorization.hitl: invalid bounded policy (scope, categories, expiry or unknown fields)'];
}
export function validHitlAction(value: unknown): value is HitlAction {
  return isEffectSchemaValid('hitlAction', value);
}
export function validHitlReceipt(value: unknown): value is HitlReceipt {
  return isEffectSchemaValid('hitlReceipt', value);
}
/** Legacy v1 bytes omit tier; normalization never changes the signed artifact. */
export function readHitlReceipt(value: unknown): HitlReceipt & { tier: NonNullable<HitlReceipt['tier']> } {
  if (!validHitlReceipt(value)) throw new Error('Invalid HITL receipt');
  return { ...value, tier: value.tier ?? 'standard' };
}
