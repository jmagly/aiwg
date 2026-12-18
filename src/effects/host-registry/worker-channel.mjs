// Identify public worker channels without loading host registry readers or authority state.
import { runtime } from './runtime.mjs';

export function publicWorkerChannel() {
  if (Object.hasOwn(process.env, 'AIWG_ROLE_BOUNDARY')) return true;
  try { runtime.fs.lstatSync('/run/aiwg-role/boundary'); return true; }
  catch (error) { if (error?.code === 'ENOENT') return false; throw error; }
}
