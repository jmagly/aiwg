import { retirementConsumers } from './retirement-authority.js';
import { oldRebindLayers } from './rebind-config.js';
import { resolveFrozenRenewal } from '../../policy/renewal-authority.js';
import { readFrozenPlan } from './frozen-plan.js';
import { bootstrapCurrentTrustRoot } from './current-root.js';
// Recovery verifies the original consumed receipts and old frozen authority without creating or consuming another receipt.
import { join } from 'node:path';
import { openEffectLedger } from '../ledger.js';
import { verifyLedger } from '../verify.js';
import { readAllSegments } from '../reader.js';
import { AUTHORIZATION_GRANT_KIND, readAuthorizationGrant } from '../authorization-grant.js';
import { grantDelegationFailure } from '../authorization-trust.js';
import { resolveHitlAuthorization, hitlDigest, hitlPolicyVersion } from '../../policy/hitl.js';
import { AUTHORIZATION_USE_KIND, type DurableAuthorization } from '../../policy/hitl-durable.js';
import { sha256 } from '../../security/artifact-trust.js';
import { parsePublicJson } from '../../security/trust-public-io.js';
import { readHitlReceipt } from '../../policy/hitl-validation.js';
import { normalizeCustodianLabel } from '../../security/custodian-label.js';
import { accountPaths, checkedFile, digest } from './files.mjs';
import { hostAction, categoryResources } from './administrative.js';
import { hostGrantFailure } from './grant-policy.js';
import type { HostJournal, HostRegistry } from './schema-types.js';
import type { HitlLayer } from '../../policy/hitl-types.js';
export async function recheckOriginalReceipts(journal: HostJournal, before: HostRegistry): Promise<void> {
  if (journal.authorization.method !== 'administrative' && journal.operation !== 'retire') return;
  const consumers = retirementConsumers(journal.plan, before);
  if (journal.operation === 'retire' && (consumers.length === 0) !== (journal.authorization.method === 'terminal')) throw new Error('RETIREMENT_AUTHORIZATION_METHOD_MISMATCH');
  if (journal.authorization.method !== 'administrative') return;
  const renewal = journal.operation === 'policy-renew' ? readFrozenPlan(journal.authorization.planDigest) : null;
  const paths = accountPaths(), now = new Date().toISOString(), seen = new Set<string>();
  for (const project of consumers) {
    const affected = journal.plan.affectedProjects.find(p => p.projectId === project.id)!;
    if (!project?.acceptedRoot) throw new Error('RECOVERY_OLD_AUTHORITY_MISSING');
    const rootBytes = checkedFile(join(paths.security, 'roots', `${project.acceptedRoot.rootSha256}.json`), paths.account.uid, 32 * 1024 * 1024);
    const root = bootstrapCurrentTrustRoot(rootBytes, project.acceptedRoot.rootSha256, 'accepted', now).root;
    const location = journal.operation === 'rebind' ? readFrozenPlan(journal.authorization.planDigest).after.projects.find(p => p.id === project.id)! : project;
    const layers: HitlLayer[] = journal.operation === 'rebind' ? oldRebindLayers(project, location) : project.ceilingPreimages.flatMap(source => {
      if (!source.sourcePath.endsWith('/.aiwg/aiwg.config')) return [];
      const bytes = checkedFile(join(paths.security, 'policies', `${source.digest.slice(7)}.json`), paths.account.uid);
      if (digest(bytes) !== source.digest) throw new Error('RECOVERY_POLICY_SNAPSHOT_INVALID');
      const config = parsePublicJson(bytes) as { authorization?: { hitl?: HitlLayer['policy'] } };
      return [{ source: source.sourcePath, policy: config.authorization?.hitl }];
    });
    const ledger = openEffectLedger({ projectDir: location.workspace.path, scope: { tenant: project.tenant, project: project.project, subsystem: 'custom' }, writer: 'cli' });
    if (!(await verifyLedger(ledger)).ok) throw new Error('RECOVERY_AUTHORIZATION_LEDGER_INVALID');
    const segments = await readAllSegments(ledger.paths());
    const records = segments.flatMap(segment => segment.lines.flatMap(line => line.decoded ? [line.decoded] : []));
    const snapshot: DurableAuthorization = { grants: [], failures: [], workspaces: [...new Set([location.workspace.path,
      ...layers.map(layer => layer.source.slice(0, -'/.aiwg/aiwg.config'.length))])].sort(), uses: {}, digestUses: {},
      principalGroups: Object.fromEntries(root.signed.identities.map(identity => [identity.id, normalizeCustodianLabel(identity.independenceGroup)])) };
    for (const decoded of records) {
      const p = decoded.statement.predicate;
      if (p.phase === 'tombstone' && [AUTHORIZATION_USE_KIND, AUTHORIZATION_GRANT_KIND].includes(p.kind)) throw new Error('RECOVERY_AUTHORIZATION_HISTORY_UNAVAILABLE');
      if (p.phase !== 'intent') continue;
      if (p.kind === AUTHORIZATION_GRANT_KIND && p.authorizationGrant) {
        const keyId = decoded.line.envelope.signatures[0].keyid;
        if (!hostGrantFailure(project, p.authorizationGrant, keyId, p.recordedAt)
          && !grantDelegationFailure(root, p.authorizationGrant, keyId, p.recordedAt, now)) snapshot.grants.push({ grant: readAuthorizationGrant(p.authorizationGrant), effectId: p.effectId, recordHash: decoded.line.recordHash });
      }
      if (p.kind === AUTHORIZATION_USE_KIND && !journal.authorization.receiptEffectIds.includes(String(p.context?.receiptEffectId))) {
        const grant = String(p.context?.grantEffectId), action = String(p.context?.actionDigest);
        snapshot.uses[grant] = (snapshot.uses[grant] ?? 0) + 1;
        snapshot.digestUses![action] = (snapshot.digestUses![action] ?? 0) + 1;
        const useDigest = p.context?.actionUseDigest;
        if (typeof useDigest === 'string' && useDigest !== action) snapshot.digestUses![useDigest] = (snapshot.digestUses![useDigest] ?? 0) + 1;
      }
    }
    // Match the live reader's candidate order, including threshold approvals sharing one action use.
    snapshot.grants.sort((a, b) => a.effectId.localeCompare(b.effectId));
    for (const category of affected.categories) {
      const action = { ...hostAction(project, category, journal.authorization.planDigest, categoryResources(category, affected.resources)), ...(renewal ? { policyRenewal: renewal.plan.renewal! } : {}) };
      const context = { layers, now, durableAuthorization: snapshot };
      const resolution = renewal ? resolveFrozenRenewal(action, context, renewal) : resolveHitlAuthorization(action, context);
      if (resolution.decision !== 'auto-authorized') throw new Error(`RECOVERY_OLD_AUTHORITY_REFUSED: ${resolution.reason}`);
      let matched = false;
      for (const effectId of journal.authorization.receiptEffectIds) {
        const decoded = records.find(record => record.statement.predicate.effectId === effectId && record.statement.predicate.phase === 'intent');
        if (!decoded) continue;
        const p = decoded.statement.predicate;
        const file = join(location.artifactRoot.path, 'effects/authorization', `${p.payloadDigest.slice(7)}.json`);
        if (p.kind !== 'file.digest' || p.target !== `file:${file}@${p.payloadDigest}`) continue;
        const provider = before.providers.find(provider => provider.id === project.routine.custom?.providerRef);
        if (!provider || decoded.line.envelope.signatures[0].keyid !== `sha256:${sha256(Buffer.from(provider.publicSpkiDer, 'base64'))}`) throw new Error('RECOVERY_RECEIPT_SIGNER_MISMATCH');
        const bytes = checkedFile(file, paths.account.uid);
        if (digest(bytes) !== p.payloadDigest) throw new Error('RECOVERY_RECEIPT_DIGEST_MISMATCH');
        const receipt = readHitlReceipt(parsePublicJson(bytes));
        if (receipt.action?.descriptorDigest !== hitlDigest(action)) continue;
        if (renewal && (receipt.evaluatedAtDigest !== hitlDigest(p.recordedAt) || Date.parse(receipt.expiresAt ?? '') !== Math.min(Date.parse(p.recordedAt) + 120_000,
          ...snapshot.grants.filter(g => receipt.authorizationGrants?.some(link => link.effectId === g.effectId)).map(g => Date.parse(g.grant.expiresAt)))
          || Date.parse(resolution.expiresAt ?? '') < Date.parse(receipt.expiresAt ?? ''))) throw new Error('RECOVERY_RENEWAL_RECEIPT_DEADLINE_MISMATCH');
        if (receipt.action.inputDigest !== journal.authorization.planDigest || receipt.policyVersion !== hitlPolicyVersion(layers)
          || receipt.decision !== 'auto-authorized' || Date.parse(now) >= Date.parse(receipt.expiresAt ?? '')
          || !Number.isFinite(Date.parse(receipt.expiresAt ?? '')) || Date.parse(p.recordedAt) > Date.parse(now)
          || hitlDigest(receipt.authorizationGrants) !== hitlDigest(resolution.authorizationGrants)) throw new Error('RECOVERY_RECEIPT_REFUSED');
        if (!records.some(record => record.statement.predicate.kind === AUTHORIZATION_USE_KIND && record.statement.predicate.phase === 'intent'
          && record.statement.predicate.context?.receiptEffectId === effectId)) throw new Error('RECOVERY_RECEIPT_NOT_CONSUMED');
        matched = true; seen.add(effectId); break;
      }
      if (!matched) throw new Error('RECOVERY_MATCHING_RECEIPT_REQUIRED');
    }
  }
  if (seen.size !== journal.authorization.receiptEffectIds.length) throw new Error('RECOVERY_RECEIPT_SCOPE_MISMATCH');
}
