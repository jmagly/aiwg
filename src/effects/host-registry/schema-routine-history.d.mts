// Typed facade for enrollment-only public routine history reads.
import type { HostRegistry } from './schema-types.js';
import type { EffectScope } from '../types.js';
export function routineHistorySpkis(registry: Pick<HostRegistry, 'projects'>, validateRing: (ring: unknown, scope: EffectScope) => void): string[];
