// Resolve shipped implementation owners for the operator phase drivers.
import { importImpl } from '../../_resolve-impl.mjs';
export const impl = name => importImpl(import.meta.url, name);
export const passed = reason => ({ status: 'passed', reason, exitCode: 0 });
export const notRun = reason => ({ status: 'not-run', reason, exitCode: null });
export function requireCase(condition, reason) { if (!condition) throw Object.assign(new Error(reason), { pivReason: reason }); }
