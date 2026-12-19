// Scheduled reviews and outcomes are signed effects alongside grants, never a second database.
import { readAllSegments } from '../effects/reader.js';
import { readAuthorizationGrants, type AuthorizationGrantRead, type StoredAuthorizationGrant } from '../effects/authorization-store.js';
import { recordIntent, type EffectLedger } from '../effects/ledger.js';
import { effectSession, openLedger } from '../effects/host.js';
import { grantKeyRevocationFailure, readAuthorizationTrust } from '../effects/authorization-trust.js';
import { publicKeyFingerprint } from '../security/artifact-trust.js';
import type { AuthorizationGrantV2, AuthorizationGrantV3 } from '../effects/authorization-grant.js';
import type { EffectReceipt } from '../effects/ledger.js';
import { ensureLedgerDirectories, withLedgerLock } from '../effects/store.js';
import { hitlDigest } from './hitl.js';

export const BREAK_GLASS_REVIEW_KIND = 'x.aiwg.break-glass-review';
export const BREAK_GLASS_REVIEW_OUTCOME_KIND = 'x.aiwg.break-glass-review-outcome';
export type ReviewOutcome = 'accepted' | 'remediated' | 'rejected';
export interface BreakGlassReview {
  grantId: string; grantEffectId: string; grantRecordHash: string; opensAt: string;
  state: 'scheduled' | 'open' | 'reviewed'; trigger: 'expiry' | 'revocation';
  reviewEffectId?: string;
}

/** The grant's signed reviewRequiredBy is also the recovery schedule if append is interrupted. */
export async function recordBreakGlassReviewSchedule(ledger: EffectLedger, grant: AuthorizationGrantV2 | AuthorizationGrantV3, receipt: EffectReceipt) {
  const context = { grantId: grant.grantId, grantEffectId: receipt.effectId, grantRecordHash: receipt.recordHash,
    opensAt: grant.reviewRequiredBy! };
  return recordIntent(ledger, { kind: BREAK_GLASS_REVIEW_KIND, target: `x-break-glass-review:${grant.grantId}`,
    context, payloadDigest: hitlDigest(context) });
}

/** Read-only time transition: the signed schedule becomes open at expiry without a daemon/key. */
export async function breakGlassReviews(ledger: EffectLedger, read: AuthorizationGrantRead, now = ledger.now()): Promise<BreakGlassReview[]> {
  if (read.failures.length) return [];
  const history = read.reviewGrants ?? read.grants;
  const revoked = new Map<string, string>();
  for (const { grant } of read.grants) {
    for (const id of [grant.revokes, grant.supersedes]) if (id) revoked.set(id, grant.createdAt);
  }
  const emergency = history.filter(e => e.grant.apiVersion !== 'authorization-grant.aiwg.io/v1' && e.grant.tier === 'break-glass' && !e.grant.revokes);
  if (!emergency.length) return [];
  const root = await readAuthorizationTrust(ledger.projectDir, now);
  const activeIds = new Set(read.grants.map(g => g.effectId));
  const reviews: BreakGlassReview[] = emergency.map(entry => {
    const g = entry.grant as AuthorizationGrantV2;
    const retirements = root.signed.revocations.filter(r => (r.keyId === g.keyId || r.identityId === g.signer.principal)
      && Date.parse(r.effectiveAt) <= Date.parse(now)).map(r => Date.parse(r.effectiveAt));
    const delegatedExpiry = root.signed.delegations.find(d => d.id === g.delegationRef)?.expiresAt;
    const retiredAt = new Date(Math.max(Date.parse(g.createdAt), retirements.length ? Math.min(...retirements)
      : delegatedExpiry && Date.parse(delegatedExpiry) <= Date.parse(now) ? Date.parse(delegatedExpiry) : Date.parse(root.signed.issuedAt))).toISOString();
    const revocation = revoked.get(g.grantId) ?? (!activeIds.has(entry.effectId) ? retiredAt
      : g.revocation.state === 'revoked' ? g.revocation.revokedAt : undefined);
    const due = Math.min(Date.parse(g.reviewRequiredBy!), g.expiresAt === 'until-revoked' ? Infinity : Date.parse(g.expiresAt));
    const opensAt = revocation && Date.parse(revocation) < due ? revocation : new Date(due).toISOString();
    return { grantId: g.grantId, grantEffectId: entry.effectId, grantRecordHash: entry.recordHash, opensAt,
      trigger: revocation ? 'revocation' : 'expiry', state: Date.parse(now) >= Date.parse(opensAt) ? 'open' : 'scheduled' };
  });
  if (!reviews.length) return [];
  const segments = await readAllSegments(ledger.paths());
  const tombstones = new Set(segments.flatMap(s => s.lines.flatMap(l => l.decoded?.statement.predicate.phase === 'tombstone'
    ? [l.decoded.statement.predicate.effectId] : [])));
  for (const segment of segments) for (const line of segment.lines) {
    const p = line.decoded?.statement.predicate;
    if (p?.phase !== 'intent' || p.kind !== BREAK_GLASS_REVIEW_OUTCOME_KIND || tombstones.has(p.effectId)) continue;
    const c = p.context;
    if (!c) continue;
    const item = reviews.find(r => r.grantEffectId === c.grantEffectId && r.grantRecordHash === c.grantRecordHash
      && r.grantId === c.grantId && r.state !== 'scheduled');
    const grant = history.find(e => e.effectId === item?.grantEffectId)?.grant;
    const principal = root.signed.identities.find(i => i.id === c.principal && i.kind === 'public-key');
    const keyId = line.decoded!.line.envelope.signatures[0].keyid;
    if (!item || !grant || !principal || principal.kind !== 'public-key'
      || `sha256:${publicKeyFingerprint(principal.publicKey)}` !== keyId || c.keyId !== keyId
      || !['accepted', 'remediated', 'rejected'].includes(String(c.outcome))
      || typeof c.noteDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(c.noteDigest)
      || typeof c.reviewOpenedAt !== 'string' || !Number.isFinite(Date.parse(c.reviewOpenedAt)) || Date.parse(p.recordedAt) < Date.parse(c.reviewOpenedAt)
      || Date.parse(c.reviewOpenedAt) < Date.parse(grant.createdAt) || p.payloadDigest !== hitlDigest(c)
      || grantKeyRevocationFailure(root, grant, keyId, p.recordedAt, now)) continue;
    item.state = 'reviewed'; item.reviewEffectId = p.effectId;
  }
  return reviews;
}

export async function recordBreakGlassReview(project: string, grantId: string, outcome: ReviewOutcome, note: string) {
  if (!['accepted', 'remediated', 'rejected'].includes(outcome) || !note?.trim() || note.length > 4096) {
    throw new Error('break-glass-review-outcome-and-note-required');
  }
  const ledger = openLedger(await effectSession(project, 'custom'));
  await ensureLedgerDirectories(ledger.paths());
  return withLedgerLock(ledger.paths(), 'authorization-index', ledger.lockTimeoutMs, async () => {
    const read = await readAuthorizationGrants(ledger);
    if (read.failures.length) throw new Error('authorization-ledger-invalid');
    const item = (await breakGlassReviews(ledger, read)).find(r => r.grantId === grantId);
    if (!item || item.state !== 'open') throw new Error('break-glass-review-not-open');
    const entry: StoredAuthorizationGrant | undefined = (read.reviewGrants ?? read.grants).find(e => e.effectId === item.grantEffectId);
    const root = await readAuthorizationTrust(project, ledger.now());
    const keyId = (await ledger.signerIdentity()).keyid;
    const principal = root.signed.identities.find(p => p.kind === 'public-key' && `sha256:${publicKeyFingerprint(p.publicKey)}` === keyId);
    if (!entry || !principal || grantKeyRevocationFailure(root, entry.grant, keyId, ledger.now(), ledger.now())) {
      throw new Error('break-glass-review-principal-required');
    }
    const context = { grantId, grantEffectId: item.grantEffectId, grantRecordHash: item.grantRecordHash,
      outcome, reviewOpenedAt: item.opensAt, noteDigest: hitlDigest(note.trim()), principal: principal.id, keyId };
    const receipt = await recordIntent(ledger, { kind: BREAK_GLASS_REVIEW_OUTCOME_KIND,
      target: `x-break-glass-review-outcome:${grantId}`, context, payloadDigest: hitlDigest(context) });
    return { grantId, outcome, state: 'reviewed', receipt: { effectId: receipt.effectId, recordHash: receipt.recordHash } };
  });
}
