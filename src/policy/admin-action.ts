// Shared meta-admin consumer: hosts supply the category, exact input digest and affected paths.
import { renewalForDigest } from './renewal-authority.js';
import { effectSession } from '../effects/host.js';
import { checkHitlAuthorization, type HitlCheck } from './hitl-check.js';
import type { HitlAction } from './hitl-types.js';

export interface AdminActionAuthority { grantId?: string; digest?: string }
export async function administrativeAction(projectDir: string, category: string, inputDigest: string,
  resources: string[]): Promise<HitlAction> {
  if (!/^admin\.[a-z][a-z0-9.-]*$/.test(category) || !/^sha256:[a-f0-9]{64}$/.test(inputDigest)) {
    throw new Error('Invalid administrative action descriptor');
  }
  const { readPublicHostContext } = await import('../security/trust-host-read.mjs');
  const { maintenanceContext } = await import('../effects/host-registry/trust-maintenance.js');
  const host = maintenanceContext(projectDir) ?? readPublicHostContext(projectDir);
  const session = await effectSession(projectDir, 'custom');
  const renewal = renewalForDigest(inputDigest);
  return { ...(host ? { projectId: host.project.id } : {}), ...(renewal ? { policyRenewal: renewal.plan.renewal! } : {}), category, repo: session.scope.project, target: `repo:${session.scope.project}`,
    environment: 'local', resources: [...new Set(resources)].sort(), reversible: true, impact: 'medium',
    verb: category.split('.').at(-1)!, inputDigest };
}

/** --authorize resolves existing native-confirmed grants; it never fabricates human confirmation. */
export async function requireAdministrativeAction(projectDir: string, category: string, inputDigest: string,
  resources: string[], authority: AdminActionAuthority = {}): Promise<HitlCheck> {
  if (authority.grantId !== undefined && !authority.grantId.trim()) throw new Error('administrative-grant-missing');
  if (authority.digest !== undefined && authority.digest !== inputDigest) throw new Error('administrative-digest-mismatch');
  const action = await administrativeAction(projectDir, category, inputDigest, resources);
  const checked = await checkHitlAuthorization(projectDir, action, { grantId: authority.grantId });
  if (checked.decision !== 'auto-authorized' || !checked.receipt || (checked.tier !== 'administrative' && checked.tier !== 'break-glass')) {
    const tier = checked.tier === 'break-glass' ? 'break-glass' : 'administrative';
    throw new Error(`${tier === 'break-glass' ? 'Break-glass' : 'Administrative'} authorization escalates: ${checked.reason}. Request a matching ${tier} grant through native MCP confirmation, then use --grant <grantId> (or --authorize DIGEST).`);
  }
  return checked;
}
