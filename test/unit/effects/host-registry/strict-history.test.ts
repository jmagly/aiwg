// Retention eligibility follows the live grant/use reader, including its undecidable history guards.
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { strictEnrollmentFixture } from '../../../fixtures/effects/strict-enrollment.js';
import { grantFixture } from '../../../fixtures/effects/build-grant-fixtures.js';
import { recordAuthorizationGrant, readAuthorizationGrants } from '../../../../src/effects/authorization-store.js';
import { recordIntent, recordOutcome } from '../../../../src/effects/ledger.js';
import { verifyLedger } from '../../../../src/effects/verify.js';
import { purgeEffect } from '../../../../src/effects/lifecycle.js';
import { DECISION_LIFECYCLE_SURFACES, DECISION_LIFECYCLE_VERSION, type DecisionLifecyclePolicy } from '../../../../src/decision/lifecycle.js';
import { refreshDurableAuthorization } from '../../../../src/policy/hitl-durable-store.js';
import { AUTHORIZATION_USE_KIND } from '../../../../src/policy/hitl-durable.js';
import { historicalStandardEligible } from '../../../../src/effects/host-registry/strict-eligibility.js';
import { bindHostAcceptance } from '../../../../src/effects/host-registry/host-acceptance.js';
import { runtime } from '../../../../src/effects/host-registry/runtime.mjs';
import { present } from '../helpers.js';
let h: Awaited<ReturnType<typeof strictEnrollmentFixture>>;
const DAY = 86400000;
const lifecycle: DecisionLifecyclePolicy = { version: DECISION_LIFECYCLE_VERSION, surfaces: Object.fromEntries(DECISION_LIFECYCLE_SURFACES.map(name =>
  [name, { classification: 'restricted', accessScopes: ['effect-ledger'], retentionMs: DAY, export: 'denied', deletion: 'tombstone', backup: 'expire-with-primary' }])) as DecisionLifecyclePolicy['surfaces'] };
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  // Two-day retention advances must stay within the synthetic delegation's 2026 window.
  vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
  h = await strictEnrollmentFixture(); vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg'));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); h.cleanup(); });
async function grant(id: string, expiresAt = 'until-revoked', bounded = false, revokes?: string) {
  const value = { ...grantFixture(), grantId: id, createdAt: new Date(Date.now() - 1000).toISOString(), expiresAt,
    constraints: { ...grantFixture().constraints, conditions: [], ...(bounded ? { maxUses: 5 } : {}) },
    scope: { categories: ['repo.read'], targets: ['repo:effects-project', `workspace:${h.workspace}`], resources: ['docs/guide'], environments: ['local'], verbs: ['read'] },
    ...(revokes ? { revokes, revocation: { state: 'revoked' as const, revokedAt: new Date().toISOString(), decisionEventId: `sha256:${'a'.repeat(64)}` } } : {}) };
  if (!bounded) delete value.constraints.maxUses;
  return recordAuthorizationGrant(h.ledger, value);
}
async function complete(receipt: { effectId: string; payloadDigest: string }) {
  await recordOutcome(h.ledger, receipt.effectId, { phase: 'completed', payloadDigest: receipt.payloadDigest,
    verification: present('file.digest', new Date().toISOString()) });
}
async function purge(receipt: { effectId: string; payloadDigest: string }) {
  await complete(receipt); vi.setSystemTime(Date.now() + 2 * DAY);
  expect(await purgeEffect(h.ledger, receipt.effectId, { lifecycle })).toMatchObject({ tombstoned: 2 });
  expect((await verifyLedger(h.ledger)).ok).toBe(true);
}
const snapshot = () => refreshDurableAuthorization(h.ledger, { layers: [], now: new Date().toISOString() });
it.each(['expired', 'active'])('enrolls after purging an %s grant that current readers never count', async state => {
  const receipt = await grant('purged', state === 'expired' ? new Date(Date.now() + DAY).toISOString() : 'until-revoked');
  await purge(receipt);
  expect((await readAuthorizationGrants(h.ledger)).grants).toEqual([]);
  expect((await snapshot()).durableAuthorization).toMatchObject({ historyUnavailable: true, grants: [] });
  const prepared = await h.prepare(); expect(prepared.plan.reapprovalRequired).toEqual([]); await h.enroll(prepared);
});
it('names the purged revocation and surviving grant when the live reader cannot decide revocation history', async () => {
  const surviving = await grant('surviving');
  const revocation = await grant('revoked', 'until-revoked', false, 'surviving'); await purge(revocation);
  const context = await snapshot(), entry = context.durableAuthorization!.grants[0];
  expect(entry.effectId).toBe(surviving.effectId);
  expect(historicalStandardEligible(entry, context)).toBe(false);
  expect(historicalStandardEligible(entry, { ...context, durableAuthorization: { ...context.durableAuthorization!, historyUnavailable: false } })).toBe(true);
  await expect(h.prepare()).rejects.toThrow(`unavailable effects ${revocation.effectId}`);
  await expect(h.prepare()).rejects.toThrow(`affected effect ${surviving.effectId}`);
});
it('does not list a grant revoked by retained history', async () => {
  await grant('surviving'); await grant('revocation', 'until-revoked', false, 'surviving');
  const prepared = await h.prepare(); expect(prepared.plan.reapprovalRequired).toEqual([]); await h.enroll(prepared);
});
it.each([false, true])('follows purged use history for bounded=%s grants', async bounded => {
  const active = await grant('active', 'until-revoked', bounded);
  const use = await recordIntent(h.ledger, { kind: AUTHORIZATION_USE_KIND, target: 'x-authorization-use:old',
    context: { grantEffectId: 'old-effect', actionDigest: `sha256:${'b'.repeat(64)}` }, payloadDigest: `sha256:${'c'.repeat(64)}` });
  await purge(use);
  const context = await snapshot();
  expect(context.durableAuthorization).toMatchObject({ usageUnavailable: true });
  expect(historicalStandardEligible(context.durableAuthorization!.grants[0], context)).toBe(!bounded);
  if (bounded) {
    await expect(h.prepare()).rejects.toThrow(`unavailable effects ${use.effectId}`);
    await expect(h.prepare()).rejects.toThrow(`affected effect ${active.effectId}`);
  } else {
    const prepared = await h.prepare(); expect(prepared.plan.reapprovalRequired).toMatchObject([{ grantId: 'active', effectId: active.effectId }]); await h.enroll(prepared);
  }
});
it('does not refuse purged uses when retained use counts already prove a bounded grant exhausted', async () => {
  const active = await grant('exhausted', 'until-revoked', true);
  for (let i = 0; i < 5; i++) await recordIntent(h.ledger, { kind: AUTHORIZATION_USE_KIND, target: `x-authorization-use:${i}`,
    context: { grantEffectId: active.effectId }, payloadDigest: `sha256:${String(i).repeat(64)}` });
  const old = await recordIntent(h.ledger, { kind: AUTHORIZATION_USE_KIND, target: 'x-authorization-use:purged', context: {}, payloadDigest: `sha256:${'f'.repeat(64)}` });
  await purge(old);
  const prepared = await h.prepare(); expect(prepared.plan.reapprovalRequired).toEqual([]); await h.enroll(prepared);
});

it('names an unreadable use intent when the reader cannot decide a bounded grant count', async () => {
  const active = await grant('active', 'until-revoked', true);
  const use = await recordIntent(h.ledger, { kind: AUTHORIZATION_USE_KIND, target: 'x-authorization-use:unreadable', context: {}, payloadDigest: `sha256:${'e'.repeat(64)}` });
  await expect(h.prepare()).rejects.toThrow(`unavailable effects ${use.effectId}`);
  await expect(h.prepare()).rejects.toThrow(`affected effect ${active.effectId}`);
});

it('uses the protected accepted reader during commit while live readers still refuse a pending journal', async () => {
  const receipt = await grant('purged'); await purge(receipt);
  const prepared = await h.prepare(), original = runtime.fs;
  runtime.fs = { ...original, renameSync(from: string, to: string) {
    if (to === h.registryFile) throw new Error('pause before registry');
    return original.renameSync(from, to);
  } };
  try { await expect(h.enroll(prepared)).rejects.toThrow('pause before registry'); }
  finally { runtime.fs = original; }
  await expect(readAuthorizationGrants(bindHostAcceptance(h.ledger, true))).rejects.toThrow('HOST_TRANSACTION_PENDING');
});
