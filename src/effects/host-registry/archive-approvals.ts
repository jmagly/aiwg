import { archivedHistory } from './archive-history.js';
// Verify and retain old public approval identities separately from the bounded registry document.
import { join } from 'node:path';
import { openEffectLedger } from '../ledger.js';
import { verifyLedger } from '../verify.js';
import { readAllSegments, readKeyring } from '../reader.js';
import { assertKeyring } from '../keyring.js';
import { AUTHORIZATION_GRANT_KIND } from '../authorization-grant.js';
import { canonicalJson, publicKeyFingerprint } from '../../security/artifact-trust.js';
import { projectAiwgPath, projectControlPath } from '../../config/project-artifacts.js';
import { optionalPublic } from './inventory.js';
import type { HostProject, HostPlan, HostArchivedApprovals } from './schema-types.js';
import { objectDigest } from './operation.js';
import type { MutationFile } from './operation.js';
import { byteDigest } from './inventory.js';
export async function captureArchivedApprovals(project: HostProject, plan: HostPlan, files: MutationFile[], captured: Map<string, Buffer | null>): Promise<() => Promise<void>> {
  const archive = project.archivedTrust[0]; if (!archive) return async () => {};
  const reapprovals: Extract<HostPlan['reapprovalRequired'][number], { grantId: string }>[] = [];
  const result: HostArchivedApprovals = { schemaVersion: 'aiwg.host-archived-approvals.v1', entries: [] };
  const ledger = openEffectLedger({ projectDir: project.workspace.path, scope: { tenant: project.tenant, project: project.project, subsystem: 'custom' }, writer: 'cli' });
  const ring = await readKeyring(ledger.paths());
  const segments = await readAllSegments(ledger.paths());
  const snapshotDigest = objectDigest(segments);
  if (!ring && segments.some(segment => segment.lines.length)) throw new Error('ARCHIVE_APPROVAL_HISTORY_UNAVAILABLE');
  if (ring) {
    assertKeyring(ring, ledger.scope);
    if (!(await verifyLedger(ledger)).ok) throw new Error('ARCHIVE_APPROVAL_HISTORY_UNAVAILABLE');
    const revoked = new Set(segments.flatMap(segment => segment.lines.flatMap(line => {
      const grant = line.decoded?.statement.predicate.authorizationGrant;
      return grant ? [grant.revokes, grant.supersedes].filter(Boolean) : [];
    })));
    for (const segment of segments) {
      const path = join(ledger.paths().segments, `${segment.writer}.jsonl`);
      captured.set(path, optionalPublic(path));
      for (const line of segment.lines) {
        const predicate = line.decoded?.statement.predicate, grant = predicate?.authorizationGrant;
        if (!grant || predicate?.phase !== 'intent' || predicate.kind !== AUTHORIZATION_GRANT_KIND) continue;
        const key = ring.keys.find(key => key.keyid === line.decoded!.line.envelope.signatures[0].keyid);
        if (!key) throw new Error('ARCHIVE_APPROVAL_KEY_UNAVAILABLE');
        const v2 = grant.apiVersion !== 'authorization-grant.aiwg.io/v1';
        const approval = grant.apiVersion === 'authorization-grant.aiwg.io/v3'
          ? [...project.approvals, ...project.retiredApprovals].find(tuple => tuple.principal === grant.signer.principal
            && tuple.tier === grant.tier && tuple.delegationIds.includes(grant.delegationRef)
            && `sha256:${publicKeyFingerprint(tuple.publicSpkiDer)}` === grant.keyId) : undefined;
        if (grant.apiVersion === 'authorization-grant.aiwg.io/v3' && !approval) throw new Error('ARCHIVE_APPROVAL_KEY_UNAVAILABLE');
        const publicSpkiDer = approval?.publicSpkiDer ?? key.publicKey;
        result.entries.push({ grantId: grant.grantId, effectId: predicate.effectId, writer: segment.writer, principal: v2 ? grant.signer.principal : null,
          tier: v2 ? grant.tier : 'standard', delegationRef: v2 ? grant.delegationRef : null, publicSpkiDer, createdAt: grant.createdAt, recordedAt: predicate.recordedAt });
        if (!archivedHistory(archive).parsed) {
          const keyId = `sha256:${publicKeyFingerprint(publicSpkiDer)}`;
          if (!archivedHistory(archive).blockedSpkis.includes(keyId)) archivedHistory(archive).blockedSpkis.push(keyId);
          if (v2 && !archivedHistory(archive).delegationIds.includes(grant.delegationRef)) archivedHistory(archive).delegationIds.push(grant.delegationRef);
        }
        if (grant.revocation.state === 'active' && !grant.revokes && !revoked.has(grant.grantId)) reapprovals.push({ grantId: grant.grantId, effectId: predicate.effectId, writer: segment.writer, reason: 'root-replaced' });
      }
    }
  }
  plan.reapprovalRequired.push(...reapprovals.sort((a, b) => a.grantId.localeCompare(b.grantId) || a.effectId.localeCompare(b.effectId)));
  const bytes = Buffer.from(canonicalJson(result) + '\n');
  archive.approvalHistoryDigest = byteDigest(bytes);
  files.unshift({ path: projectControlPath(project.workspace.path, 'security/trust-archive', archive.archiveId, 'approval-history.json'), before: null, after: bytes });
  captured.set(projectAiwgPath(project.workspace.path, 'effects/custom/keyring.json'), optionalPublic(projectAiwgPath(project.workspace.path, 'effects/custom/keyring.json')));
  return async () => { if (objectDigest(await readAllSegments(ledger.paths())) !== snapshotDigest) throw new Error('ARCHIVE_APPROVAL_HISTORY_CHANGED'); };
}
