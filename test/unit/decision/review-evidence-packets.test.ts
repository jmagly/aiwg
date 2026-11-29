// Review packet comparability survives the existing durable writer without changing human quorum.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DecisionReviewService, FileDecisionReviewStore, compareEvidencePackets, reviewEvidencePacketAgreement,
  type ReviewActor, type ReviewScope,
} from '../../../src/decision/review/index.js';

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const digest = `sha256:${'a'.repeat(64)}` as const;
const actor = (id: string): ReviewActor => ({ id, roles: ['reviewer'], authorityContext: 'fixture' });
const scope = (id: string): ReviewScope => ({ tenantId: 'tenant', projectId: 'project', actor: actor(id) });

describe('review evidence packet comparability', () => {
  it.each(['identical', 'different', 'missing'])('flags %s packets through stored per-reviewer records', async mode => {
    const dir = await mkdtemp(join(tmpdir(), 'review-packets-')); directories.push(dir);
    const store = new FileDecisionReviewStore(dir, new Uint8Array(32).fill(7));
    const service = new DecisionReviewService(store, {
      authorize: () => true, eligible: () => true, eligibleApproval: () => true, authorizeAction: () => true,
    }, () => 1000);
    await service.create(scope('requester'), {
      reviewId: 'review', sourceReceipt: { id: 'receipt', digest }, evidencePins: [{ id: 'source', version: '1', digest }],
      policyPins: [], reasonCodes: ['low-confidence'], riskTier: 'medium', presentation: { summary: 'fixture' },
      action: { kind: 'notify' }, rationale: 'review', expiresAtEpochMs: 10000, continuationId: 'continuation', resumeToken: 'fixture', quorum: 3,
    });
    await service.decide(scope('bob'), 'review', 'approve', 'reviewed', { evidencePacketDigest: digest });
    await service.decide(scope('carol'), 'review', 'approve', 'reviewed', mode === 'missing' ? undefined : {
      evidencePacketDigest: mode === 'identical' ? digest : `sha256:${'b'.repeat(64)}`,
    });
    const stored = await service.read(scope('auditor'), 'review');
    expect(stored?.status).toBe('claimed');
    expect(reviewEvidencePacketAgreement(stored!)).toMatchObject({ reviewers: 2, eligible: mode === 'identical',
      flags: mode === 'identical' ? [] : [mode === 'missing' ? 'evidence-packet-missing' : 'evidence-packet-mismatch'] });
    expect(reviewEvidencePacketAgreement(stored!, 0)).toMatchObject({ reviewers: 0, eligible: false });
  });

  it('requires valid receipts and rejects a shared partial packet against the expected complete digest', () => {
    expect(compareEvidencePackets([digest, digest], digest)).toEqual({ eligible: true, flags: [] });
    expect(compareEvidencePackets([digest, digest], `sha256:${'b'.repeat(64)}`)).toEqual({ eligible: false, flags: ['evidence-packet-mismatch'] });
    expect(compareEvidencePackets([undefined, 'malformed'])).toEqual({ eligible: false, flags: ['evidence-packet-missing'] });
  });
});
