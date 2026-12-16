import { accountSigningDeps } from '../../helpers/account-signing.js';
// Exercises both decision obligations with signed local receipts and synthetic native verifiers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { reconcileDecisions, decisionReconciliationText } from '../../../src/effects/decision-reconcile.js';
import { assertDecisionEffectBinding, decisionEffectId, type DecisionEffectBinding } from '../../../src/effects/decision-binding.js';
import { recordHitlAuthorization } from '../../../src/policy/hitl-receipt.js';
import { recordIntent, recordOutcome } from '../../../src/effects/ledger.js';
import { readAllSegments } from '../../../src/effects/reader.js';
import { isEffectSchemaValid } from '../../../src/effects/schema.js';
import { createVerifierRegistry } from '../../../src/effects/verifiers/registry.js';
import { action, context, policy } from '../../fixtures/policy/hitl.js';
import { harness, present, scope, testKeySeedHex, type Harness } from './helpers.js';
import { createEffectHandler } from '../../../src/cli/handlers/effect.js';
import { effectOutputJson } from '../../../src/effects/ledger.js';
import type { HandlerContext } from '../../../src/cli/handlers/types.js';
import type { VerificationResult } from '../../../src/effects/types.js';
import scenarios from '../../fixtures/effects/decision-scenarios.json';

let h: Harness;
let observation: VerificationResult;
const ledger = (subsystem = 'delivery' as 'delivery' | 'custom' | 'review' | 'job') => h.ledger({ scope: { ...scope, subsystem } });
const binding = (): DecisionEffectBinding => ({ schema: 'aiwg.effect.decision-binding.v1', subsystem: 'delivery',
  kind: 'x.test.native', target: 'file:output.txt', context: { action: 'protected' }, payloadDigest: action().inputDigest! });
const registry = () => createVerifierRegistry([{ kind: 'x.test.native', version: '1.0.0', canReportAbsent: true,
  verify: async () => ({ result: observation, complete: observation !== 'unknown',
    reason: observation === 'present' ? 'digest-match' : observation === 'absent' ? 'complete-query-no-match' : 'server-error' }) }]);
async function receipt(decision = 'grant', effect: DecisionEffectBinding | undefined = binding()) {
  const p = policy(); if (decision === 'deny') p.deny = [{ categories: ['repo.edit'] }];
  return recordHitlAuthorization(ledger('custom'), action(), context(p), effect);
}
async function complete(effect = binding()) {
  const l = ledger(effect.subsystem); const intent = await recordIntent(l, effect);
  await recordOutcome(l, intent.effectId, { payloadDigest: effect.payloadDigest, phase: 'completed', verification: present(effect.kind, l.now()) });
  return intent;
}
const reconcile = (scopeEndedAt?: string) => reconcileDecisions({ receipts: ledger('custom'), ledger, verifiers: registry(), scopeEndedAt });

beforeEach(() => { h = harness(); h.clock.now = Date.parse(context().now); observation = 'absent'; });
afterEach(() => { vi.restoreAllMocks(); h.cleanup(); });

describe('decision reconciliation', () => {
  it.each(scenarios)('$name', async scenario => {
    await receipt(scenario.decision);
    if (scenario.act) { await complete(); observation = 'present'; }
    h.clock.advance(10000);
    const report = await reconcile(scenario.ended ? context().now : undefined);
    expect(report.decisions[0]).toMatchObject({ state: scenario.expected, ageSeconds: 10 });
    expect(report.exitCode).toBe(scenario.exitCode);
    expect(isEffectSchemaValid('decisionReconcile', report)).toBe(true);
    expect(decisionReconciliationText(report)).toContain(scenario.expected);
  });

  it.each([false, true])('reconciles both obligations together when all-act is %s', async act => {
    const approved = binding(); const denied = { ...binding(), context: { action: 'denied-output' } };
    await receipt('grant', approved); await receipt('deny', denied);
    if (act) { await complete(approved); await complete(denied); observation = 'present'; }
    const report = await reconcile(context().now);
    expect(report.decisions.map(item => item.state)).toEqual(act
      ? ['grant fulfilled', 'denial violated'] : ['grant missing', 'denial respected']);
    expect(report.exitCode).toBe(act ? 5 : 3);
    expect(report.denialCoverage).toEqual({ status: 'recorded only', records: 1 });
  });

  it('keeps a denied occurrence after a later absent result and separate compensation', async () => {
    await receipt('deny'); const denied = await complete();
    const compensation = { ...binding(), context: { compensatesEffectId: denied.effectId }, target: 'file:undo.txt' };
    const undo = await complete(compensation);
    const report = await reconcile();
    expect(report.exitCode).toBe(5);
    expect(report.decisions[0].state).toBe('denial violated');
    expect(report.decisions[0].events).toContainEqual(expect.objectContaining({ effectId: denied.effectId, role: 'effect', phase: 'completed' }));
    expect(report.decisions[0].events).toContainEqual(expect.objectContaining({ effectId: undo.effectId, role: 'compensation', phase: 'completed' }));
  });

  it('detects a denied native effect even with no recorded intent', async () => {
    await receipt('deny'); observation = 'present';
    expect(await reconcile()).toMatchObject({ exitCode: 5, decisions: [{ state: 'denial violated', events: [] }] });
  });

  it('requires completion and an exact present result for fulfillment', async () => {
    await receipt(); observation = 'present';
    expect((await reconcile()).decisions[0].state).toBe('grant pending');
    await complete(); observation = 'absent';
    expect((await reconcile(context().now)).decisions[0].state).toBe('grant missing');
  });

  it('does not match a different causal identity or payload', async () => {
    await receipt(); await complete({ ...binding(), context: { action: 'different' } });
    expect((await reconcile(context().now)).decisions[0].state).toBe('grant missing');
    await complete({ ...binding(), payloadDigest: `sha256:${'b'.repeat(64)}` });
    expect(await reconcile()).toMatchObject({ exitCode: 6, decisions: [], failures: ['decision-payload-conflict'] });
  });

  it.each(['releasedAt', 'expiresAt'] as const)('reports explicit %s without claiming fulfillment', async field => {
    await receipt('grant', { ...binding(), [field]: context().now });
    expect(await reconcile(context().now)).toMatchObject({ exitCode: 0, decisions: [{ state: 'grant pending', reason: field === 'releasedAt' ? 'explicit-release' : 'explicit-expiry' }] });
  });

  it('uses bound scope end and ignores future release and expiry', async () => {
    await receipt('grant', { ...binding(), scopeEndedAt: context().now, releasedAt: '2026-10-28T00:00:00Z', expiresAt: '2026-10-28T00:00:00Z' });
    expect((await reconcile()).decisions[0].state).toBe('grant missing');
  });

  it.each(['grant', 'deny'])('keeps unknown verification unresolved for %s', async decision => {
    await receipt(decision); observation = 'unknown';
    const report = await reconcile(context().now);
    expect(report.exitCode).toBe(4);
    expect(report.decisions[0].reason).toBe('verification-unknown');
    expect(report.decisions[0].state).not.toBe('denial respected');
  });

  it('reports missing denial records and unlinked effects without inventing respect', async () => {
    await complete();
    const report = await reconcile();
    expect(report).toMatchObject({ decisions: [], denialCoverage: { status: 'not recorded', records: 0 },
      unrecordedEffects: [{ status: 'not recorded' }] });
    expect(decisionReconciliationText(report)).not.toContain('denial respected');
  });

  it('distinguishes unbound receipts and escalation from recorded denials', async () => {
    await recordHitlAuthorization(ledger('custom'), action(), context());
    const p = policy(); p.enabled = false;
    await recordHitlAuthorization(ledger('custom'), action(), context(p), binding());
    expect(await reconcile()).toMatchObject({ exitCode: 4, denialCoverage: { status: 'not recorded' },
      decisions: [{ state: 'not recorded', reason: 'effect-binding-not-recorded' }, { state: 'not recorded', reason: 'denial-not-recorded' }] });
  });

  it.each(['receipt', 'ledger'])('fails closed on tampered %s evidence', async which => {
    const r = await receipt();
    if (which === 'receipt') await writeFile(r.file, '{}\n');
    else {
      const file = join(ledger('custom').paths().segments, 'writer-a.jsonl');
      const bytes = await readFile(file, 'utf8');
      await writeFile(file, bytes.replace(/"recordHash":"sha256:./, '"recordHash":"sha256:z'));
    }
    expect(await reconcile()).toMatchObject({ exitCode: 6, decisions: [] });
  });

  it('rejects malformed bindings and invalid scope ends', async () => {
    expect(() => assertDecisionEffectBinding({ ...binding(), extra: true })).toThrow();
    expect(() => assertDecisionEffectBinding({ ...binding(), payloadDigest: 'bad' })).toThrow();
    await expect(reconcile('tomorrow')).rejects.toMatchObject({ exitCode: 2 });
    await expect(reconcile('2026-02-31T00:00:00Z')).rejects.toMatchObject({ exitCode: 2 });
    await expect(reconcile('2027-01-01T00:00:00Z')).rejects.toMatchObject({ exitCode: 2 });
  });

  it('reads a bound effect from another existing subsystem', async () => {
    const effect = { ...binding(), subsystem: 'job' as const };
    await receipt('grant', effect); await complete(effect); observation = 'present';
    expect((await reconcile()).decisions[0]).toMatchObject({ state: 'grant fulfilled', effectId: decisionEffectId(effect, scope) });
  });

  it('leaves every ledger and receipt byte unchanged', async () => {
    const r = await receipt(); await complete(); observation = 'present';
    const snapshot = async () => {
      const files: Record<string, string> = {};
      const visit = async (directory: string) => {
        for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
          const file = join(directory, entry.name);
          if (entry.isDirectory()) await visit(file);
          else files[file] = (await readFile(file)).toString('hex');
        }
      };
      await visit(join(h.dir, '.aiwg', 'effects'));
      return files;
    };
    const before = await snapshot(); const bytes = await readFile(r.file, 'utf8');
    await reconcile(); await reconcile(context().now);
    expect(await snapshot()).toEqual(before); expect(await readFile(r.file, 'utf8')).toBe(bytes);
  });

  it('preserves the captured legacy receipt and verify output bytes without optional inputs', async () => {
    const r = await recordHitlAuthorization(ledger('custom'), action(), context());
    expect(await readFile(r.file, 'utf8')).toBe(await readFile('test/fixtures/effects/compatibility/receipt.v1.json', 'utf8'));
    await mkdir(join(h.dir, '.aiwg'), { recursive: true });
    await writeFile(join(h.dir, '.aiwg', 'aiwg.config'), JSON.stringify({ version: '1', effects: { project: scope.project } }));
    // A separate empty scope matches the pre-change capture, with the same host project.
    const result = await createEffectHandler().execute({ args: ['verify', '--subsystem', 'job'], cwd: h.dir } as HandlerContext);
    const expected = (await readFile('test/fixtures/effects/compatibility/verify-empty.v1.json', 'utf8')).replace('"custom"', '"job"');
    expect(result.message).toBe(expected);
    const decoded = await readAllSegments(ledger('custom').paths());
    expect(decoded[0].lines[0].decoded!.statement.predicate.context).not.toHaveProperty('decisionEffect');
    expect(effectOutputJson(JSON.parse(result.message!))).toBe(expected);
  });
});


describe('effect verify --decisions CLI', () => {
  async function run(args: string[]) {
    await mkdir(join(h.dir, '.aiwg'), { recursive: true });
    await writeFile(join(h.dir, '.aiwg', 'aiwg.config'), JSON.stringify({ version: '1', effects: { project: scope.project } }));
    return createEffectHandler({ ...accountSigningDeps(testKeySeedHex('a')),
      clock: h.clock.read, sink: h.sink, verifiers: [registry().get('x.test.native')!] }).execute({ args, cwd: h.dir } as HandlerContext);
  }
  it.each(scenarios)('CLI: $name', async scenario => {
    await receipt(scenario.decision);
    if (scenario.act) { await complete(); observation = 'present'; }
    const args = ['verify', '--decisions', ...(scenario.ended ? ['--scope-ended-at', context().now] : [])];
    const result = await run(args);
    expect(result.exitCode, result.message).toBe(scenario.exitCode);
    expect(JSON.parse(result.message!)).toMatchObject({ schema: 'aiwg.effect.decision-reconcile.v1', decisions: [{ state: scenario.expected }] });
    const text = await run([...args, '--format', 'text']);
    expect(text.message).toContain(scenario.expected);
  });
  it('keeps operator-chain verification distinct and rejects invalid flag combinations', async () => {
    for (const args of [['--decisions', '--with-decisions', 'audit.jsonl'], ['--scope-ended-at', context().now]]) {
      expect((await run(['verify', ...args])).exitCode).toBe(2);
    }
  });
});
