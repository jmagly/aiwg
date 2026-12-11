// Presents the same read-only authorization health snapshot in status probes and doctor checks.
import { importImpl } from '../_resolve-impl.mjs';
export async function readAuthorizationHealth(projectDir) {
  try {
    const { authorizationHealth } = await importImpl(import.meta.url, 'policy/authorization-operations.js');
    return await authorizationHealth(projectDir);
  } catch {
    return { active: 0, expiringSoon: 0, unverifiable: null, index: 'unknown',
      failures: [{ reason: 'authorization-health-unavailable' }] };
  }
}
export async function checkAuthorizationHealth(projectDir, check) {
  const report = await readAuthorizationHealth(projectDir);
  const warning = report.failures.length || report.expiringSoon || report.unreviewedBreakGlass || ['drift', 'missing', 'unknown'].includes(report.index);
  check('authorization-grants', warning ? 'warn' : 'ok',
    `${report.active} active, ${report.expiringSoon} expiring-soon, ${report.unverifiable ?? 'unknown'} unverifiable; index ${report.index}`
    + (report.unreviewedBreakGlass ? `; ${report.unreviewedBreakGlass} unreviewed break-glass — aiwg config authorization break-glass review <id> --outcome accepted|remediated|rejected --note NOTE` : '')
    + (report.failures.length ? `; ${report.failures.length} verification failure(s)` : '')
    + (warning ? ' — inspect with "aiwg config authorization list" and "aiwg config authorization verify"' : ''));
  return report;
}

export async function appendAuthorizationStatus(projectDir, status) {
  const report = await readAuthorizationHealth(projectDir);
  status.authorization = report;
  if (report.failures.length) status.health.issues.push({ severity: 'warning',
    message: 'Authorization verification unavailable; break-glass review state is unverified',
    action: 'aiwg config authorization verify' });
  if (report.unreviewedBreakGlass) status.health.issues.push({ severity: 'warning',
    message: `${report.unreviewedBreakGlass} unreviewed break-glass grant(s)`,
    action: 'aiwg config authorization break-glass review <id> --outcome accepted|remediated|rejected --note NOTE' });
}
