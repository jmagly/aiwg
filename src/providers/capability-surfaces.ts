/** Deterministic capability overlays. Provider identity and deployment stay separate. */
import type { CapabilityMatrix, ProviderCapabilities } from './capability-types.js';

export const DESKTOP_FEATURE_KEYS = [
  'artifacts', 'browser_preview', 'computer_use', 'cross_session_messaging',
  'worktree_isolation', 'pr_ci_monitor', 'remote_execution',
] as const;

export interface CapabilityEvidence {
  status: 'supported' | 'unverified' | 'unsupported';
  sources: string[];
  notes?: string;
}

export interface SchedulingBackend extends CapabilityEvidence {
  mechanism: string;
  minimum_interval_minutes?: number;
  lifetime: 'session' | 'app' | 'cloud';
  requires_app_open: boolean;
  requires_machine_awake: boolean;
  survives_machine_off: boolean;
  missed_runs: 'one-catch-up' | 'none' | 'unverified';
  triggers: string[];
}

type PartialTree<T> = T extends unknown[] ? T : T extends object
  ? { [K in keyof T]?: PartialTree<T[K]> } : T;

export type SurfaceCapabilityOverlay = PartialTree<Omit<ProviderCapabilities, 'surfaces' | 'aliases'>> & {
  runtime_surface: string;
};

/** New vocabulary defaults to unsupported; no old key is rewritten. */
export function normalizeCapabilityDefaults(matrix: CapabilityMatrix): CapabilityMatrix {
  for (const caps of Object.values(matrix.providers)) {
    for (const key of DESKTOP_FEATURE_KEYS) {
      caps.native_features[key] ??= false;
      caps.emulation[key] ??= null;
    }
  }
  return matrix;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Objects merge by key; arrays/scalars/null replace. Neither input is mutated. */
function merge(base: Record<string, unknown>, overlay: Record<string, unknown>): Record<string, unknown> {
  const result = structuredClone(base);
  for (const [key, value] of Object.entries(overlay)) {
    if (value === undefined) continue;
    result[key] = isRecord(value) && isRecord(result[key])
      ? merge(result[key], value) : structuredClone(value);
  }
  return result;
}

/**
 * Exact surface id wins over runtime name. Ambiguous or unknown runtime names
 * fall back to the base, never to an arbitrary first overlay. Null means base.
 */
export function resolveCapabilitySurface(
  base: ProviderCapabilities, surface?: string | null,
): ProviderCapabilities {
  if (!surface) return base;
  const overlays = base.surfaces ?? {};
  const matches = Object.values(overlays).filter(row => row.runtime_surface === surface);
  const selected = Object.hasOwn(overlays, surface) ? overlays[surface]
    : matches.length === 1 ? matches[0] : undefined;
  if (!selected) return base;
  const { runtime_surface: _runtime, ...overlay } = selected;
  const { surfaces: _surfaces, ...values } = base;
  return merge(values as unknown as Record<string, unknown>, overlay) as unknown as ProviderCapabilities;
}

/** Base rows retain order; surface rows follow their base, sorted by id. */
export function capabilityRows(matrix: CapabilityMatrix): Record<string, ProviderCapabilities> {
  const rows: Record<string, ProviderCapabilities> = {};
  for (const [id, caps] of Object.entries(matrix.providers)) {
    rows[id] = caps;
    for (const surface of Object.keys(caps.surfaces ?? {}).sort()) {
      rows[`${id}/${surface}`] = resolveCapabilitySurface(caps, surface);
    }
  }
  return rows;
}
