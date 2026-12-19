// Verify complete signed history before deriving the exact strict-activation reapproval list.
import { historicalAdminEligible, historicalStandardEligible } from './strict-eligibility.js';
import { refreshDurableAuthorization } from '../../policy/hitl-durable-store.js';
import { exactWorkspaceTargets, layeredWorkspaces } from '../../policy/authorization-workspaces.js';
import { readAcceptedAuthorizationGrants } from '../authorization-store.js';
import { openEffectLedger } from '../ledger.js';
import { readAllSegments, readKeyring } from '../reader.js';
import { verifyLedger } from '../verify.js';
import { assertKeyring } from '../keyring.js';
import { grantDelegationFailure } from '../authorization-trust.js';
import { AUTHORIZATION_GRANT_KIND, type AuthorizationGrant } from '../authorization-grant.js';
import { hostGrantFailure } from './grant-policy.js';
import { acceptedSnapshots } from './trust-maintenance.js';
import { objectDigest } from './operation.js';
import { SUBSYSTEMS } from './arguments.js';
import type { HostPlan, HostProject, HostProvider, HostReapproval } from './schema-types.js';
import type { ArtifactTrustRoot } from '../../security/artifact-trust.js';
import { acceptedPolicyLayers, categoryResources, hostAction } from './administrative.js';
import { AUTHORIZATION_USE_KIND } from '../../policy/hitl-durable.js';
import type { EffectKeyring } from '../types.js';

export async function strictHistory(before: HostProject, after: HostProject, nextRoot: ArtifactTrustRoot, at: string, providers: HostProvider[], plan?: HostPlan, requireOperationUses = false) {
  const oldRoot = acceptedSnapshots(before, at).root;
  const rows: Extract<HostReapproval, { grantId: string }>[] = [];
  const layers = await acceptedPolicyLayers(before);
  const workspaces = layeredWorkspaces(before.workspace.path, layers);
  const snapshots: unknown[] = [], eligible: unknown[] = [], writers = new Set<string>();
  const observed: Array<{ ledger: ReturnType<typeof openEffectLedger>; segmentsDigest: string; ringDigest: string }> = [];
  const preimages: string[] = [];
  for (const subsystem of SUBSYSTEMS) {
    const ledger = openEffectLedger({ projectDir: before.workspace.path, scope: { tenant: before.tenant, project: before.project, subsystem }, writer: 'cli', clock: () => Date.parse(at) });
    const first = await readAllSegments(ledger.paths());
    const stored = await readKeyring(ledger.paths());
    let ring: EffectKeyring | null = null;
    if (stored !== null) { assertKeyring(stored, ledger.scope); ring = stored; }
    if (!ring && first.length) throw new Error('STRICT_APPROVAL_HISTORY_UNAVAILABLE');
    if (ring && !(await verifyLedger(ledger)).ok) throw new Error('STRICT_APPROVAL_HISTORY_UNAVAILABLE');
    const provider = providers.find(provider => provider.id === before.routine[subsystem]?.providerRef);
    if (ring && (!provider || !ring.keys.some(key => key.publicKey === provider.publicSpkiDer))) throw new Error('STRICT_APPROVAL_HISTORY_UNTRUSTED');
    const segments = await readAllSegments(ledger.paths());
    if (objectDigest(first) !== objectDigest(segments)) throw new Error('STRICT_APPROVAL_HISTORY_CHANGED');
    observed.push({ ledger, segmentsDigest: objectDigest(segments), ringDigest: objectDigest(ring) });
    snapshots.push({ subsystem, ring });
    preimages.push(ledger.paths().keyring);
    for (const segment of segments) writers.add(segment.writer);
    const records = segments.flatMap(segment => segment.lines.flatMap(line => line.decoded ? [{ writer: segment.writer, ...line.decoded }] : []));
    // Use the live reader's grant filtering and use-count/history classification, including tombstones.
    const context = await refreshDurableAuthorization(ledger, { layers, now: at }, () => readAcceptedAuthorizationGrants(ledger, before));
    const snapshot = context.durableAuthorization!;
    if (snapshot.failures.length) throw new Error('STRICT_APPROVAL_HISTORY_UNAVAILABLE');
    const { uses, digestUses = {}, usageUnavailable } = snapshot;
    const authorized = records.filter(record => snapshot.grants.some(entry => entry.effectId === record.statement.predicate.effectId)
      && record.statement.predicate.phase === 'intent');
    const tombstones = records.filter(record => record.statement.predicate.phase === 'tombstone');
    const missingGrants = [...new Set(tombstones.filter(record => record.statement.predicate.kind === AUTHORIZATION_GRANT_KIND).map(record => record.statement.predicate.effectId))];
    const missingUses = [...new Set(records.filter(record => record.statement.predicate.kind === AUTHORIZATION_USE_KIND
      && (record.statement.predicate.phase === 'tombstone' || record.statement.predicate.phase === 'intent'
        && typeof record.statement.predicate.context?.grantEffectId !== 'string')).map(record => record.statement.predicate.effectId))];
    for (const record of authorized) {
      const p = record.statement.predicate, grant = p.authorizationGrant!, keyId = record.line.envelope.signatures[0].keyid;
      if (grant.revokes || grant.revocation.state !== 'active'
        || Date.parse(grant.createdAt) > Date.parse(at) || grant.expiresAt !== 'until-revoked' && Date.parse(grant.expiresAt) <= Date.parse(at)
        || hostGrantFailure(before, grant, keyId, p.recordedAt)) continue;
      if (plan && operationGrant(before, grant, plan, workspaces)) {
        // Threshold approvals share one action use; only the primary has an effect-specific use.
        const category = grant.scope.categories[0], action = hostAction(before, category, objectDigest(plan), categoryResources(category, plan.resources));
        if (snapshot.historyUnavailable) throw new Error(`STRICT_APPROVAL_HISTORY_UNAVAILABLE: unavailable effects ${missingGrants.join(", ")}; affected effect ${p.effectId}`);
        if (requireOperationUses && (usageUnavailable || (digestUses[objectDigest(action)] ?? 0) !== 1)) throw new Error('STRICT_OPERATION_GRANT_NOT_CONSUMED');
        continue;
      }
      if (grant.constraints.conditions.length || grant.constraints.maxUses !== undefined && (uses[p.effectId] ?? 0) >= grant.constraints.maxUses
        || !exactWorkspaceTargets(grant.scope.targets, workspaces)) continue;
      const entry = snapshot.grants.find(entry => entry.effectId === p.effectId)!;
      const classify = (candidate: typeof context) => grant.apiVersion === 'authorization-grant.aiwg.io/v1' || grant.tier === 'standard'
        ? historicalStandardEligible(entry, candidate) : historicalAdminEligible(entry, candidate);
      const uncertain = snapshot.historyUnavailable || usageUnavailable && (grant.constraints.maxUses !== undefined
        || grant.apiVersion !== 'authorization-grant.aiwg.io/v1' && grant.tier !== 'standard');
      if (uncertain && classify({ ...context, durableAuthorization: { ...snapshot, historyUnavailable: false, usageUnavailable: false } })) {
        throw new Error(`STRICT_APPROVAL_HISTORY_UNAVAILABLE: unavailable effects ${[...missingGrants, ...missingUses].join(', ')}; affected effect ${p.effectId}`);
      }
      const reason = reapprovalReason(after, nextRoot, grant, keyId, p.recordedAt, at);
      if (grant.apiVersion !== 'authorization-grant.aiwg.io/v1' && grant.scope.resources.some(resource => resource.startsWith('role:'))
        && objectDigest(oldRoot.signed.delegations.find(d => d.id === grant.delegationRef)?.authorizationScope ?? null)
          !== objectDigest(nextRoot.signed.delegations.find(d => d.id === grant.delegationRef)?.authorizationScope ?? null)) {
        throw new Error('STRICT_APPROVAL_ELIGIBILITY_UNAVAILABLE: canonical role evidence is required');
      }
      // Unchanged strict role evidence retains attempt-1 behavior; changed/legacy evidence uses the live resolver.
      if (reason && !classify(context)) continue;
      eligible.push({ subsystem, writer: record.writer, grantId: grant.grantId, effectId: p.effectId, recordHash: record.line.recordHash });
      if (reason) rows.push({ grantId: grant.grantId, effectId: p.effectId, writer: record.writer, reason });
    }
  }
  const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
  rows.sort((a, b) => compare(a.grantId, b.grantId) || compare(a.effectId, b.effectId) || compare(a.writer, b.writer) || compare(a.reason, b.reason));
  for (const entry of observed) {
    if (!(await verifyLedger(entry.ledger)).ok || objectDigest(await readAllSegments(entry.ledger.paths())) !== entry.segmentsDigest
      || objectDigest(await readKeyring(entry.ledger.paths())) !== entry.ringDigest) throw new Error('STRICT_APPROVAL_HISTORY_CHANGED');
  }
  eligible.sort((a, b) => compare(objectDigest(a), objectDigest(b)));
  return { rows, writers: [...writers].sort(), digest: objectDigest({ acceptedRoot: before.acceptedRoot, snapshots, eligible }), preimages };
}
function operationGrant(project: HostProject, grant: AuthorizationGrant, plan: HostPlan, workspaces: string[]): boolean {
  if (grant.apiVersion === 'authorization-grant.aiwg.io/v1' || grant.tier !== 'administrative' || grant.actionDigest !== objectDigest(plan)
    || grant.constraints.maxUses !== 1 || grant.constraints.conditions.length || Date.parse(grant.createdAt) < Date.parse(plan.createdAt)
    || grant.scope.categories.length !== 1 || !plan.categories.includes(grant.scope.categories[0]) || grant.scope.verbs.join() !== 'write'
    || grant.scope.environments.join() !== 'local') return false;
  return objectDigest([...grant.scope.resources].sort()) === objectDigest(categoryResources(grant.scope.categories[0], plan.resources).sort())
    && objectDigest([...grant.scope.targets].sort()) === objectDigest([`repo:${project.project}`, ...workspaces.map(path => `workspace:${path}`)].sort());
}
function reapprovalReason(project: HostProject, root: ArtifactTrustRoot, grant: AuthorizationGrant, keyId: string, recordedAt: string, at: string): Extract<HostReapproval, { grantId: string }>['reason'] | null {
  if (grant.apiVersion !== 'authorization-grant.aiwg.io/v3') return 'legacy-format';
  const failure = hostGrantFailure(project, grant, keyId, recordedAt);
  if (failure) return failure.includes('key') ? 'approval-key-replaced' : 'assignment-rebound';
  return grantDelegationFailure(root, grant, keyId, recordedAt, at) ? 'root-replaced' : null;
}
