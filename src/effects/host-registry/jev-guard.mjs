// Shared pre-cache and post-await guard for runtime and direct qualification KV consumers.
import { readJevRegistry } from './store.mjs';
import { assertSigningBoundary } from './environment.mjs';
import { refuse } from './errors.mjs';
export async function guardJevCredential({ origin, role, mount, path }, context) {
  // A hidden account home in a role worker cannot prove registry absence.
  assertSigningBoundary();
  let normalized;
  try { normalized = new URL(origin); } catch { refuse('JEV_GUARD_COORDINATES_INVALID'); }
  if (normalized.protocol !== 'https:' || normalized.username || normalized.password || normalized.search || normalized.hash || normalized.pathname !== '/') refuse('JEV_GUARD_COORDINATES_INVALID');
  if (![mount, ...path.split('/')].every(x => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(x) && x !== '.' && x !== '..')) refuse('JEV_GUARD_COORDINATES_INVALID');
  let view;
  try { view = await readJevRegistry(context); }
  catch (error) {
    if (error?.code) throw error;
    refuse('JEV_REGISTRY_UNREADABLE');
  }
  if (!view) return 'absent';
  for (const tuple of view.registry.jevRefusals) {
    if (tuple.origin !== normalized.origin) continue;
    if ((tuple.kind === 'approle' && tuple.role === role)
      || (tuple.kind === 'kv-path' && tuple.mount === mount && tuple.path === path)) refuse('JEV_SIGNING_CREDENTIAL_REFUSED');
  }
  return view.digest;
}
