// Opt-in real product matrix; no lane attaches qualification or changes external material.
import { expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createPublicKey, verify } from 'node:crypto';
import { existsSync } from 'node:fs';
import { checkedFile } from '../../../src/effects/host-registry/files.mjs';
import { runSourceCommand } from '../../../src/effects/key-source-process.js';
import { assertSourceTool } from '../../../src/effects/registered-key-sources.js';
import { liveFixture, liveScratch, liveReport, assertNoPlaintext, measuredRefusal } from '../../helpers/key-source-live.js';
import { createCheckpoint } from '../../../src/effects/checkpoint.js';
import { signVerifiedBytes } from '../../../src/effects/keys.js';
import { assertSourceMutation, keySourceProvider } from '../../../src/effects/key-sources.js';
import { inputs, manager } from '../../fixtures/effects/key-source-inputs.js';
import { operationSignerProvider, withAuditSigningOperation } from '../../../src/effects/key-source-operation.js';
import { openEffectLedger, initLedgerKeyring, recordIntent, reconcileEffect } from '../../../src/effects/ledger.js';
import { assertNativeSourceUniqueness } from '../../../src/effects/native-source-uniqueness.js';
const selected = process.env.AIWG_TEST_KEY_SOURCE;
for (const lane of ['openbao', 'vault', 'op-service-account', 'bitwarden', 'tpm'] as const) {
  const enabled = selected === lane && (lane !== 'tpm' || existsSync('/dev/tpmrm0'));
  it.skipIf(!enabled)(`R-T12/T09 real ${lane}: fixed source read and offline pin verification`, async () => {
    const f = await liveFixture(), started = performance.now(), handle = await f.factory().load();
    try { expect(await signVerifiedBytes(handle, Buffer.from('disposable source interoperability'), handle)).toBeTruthy(); }
    finally { await handle.dispose(); }
    await liveReport('read', { durationMs: Math.ceil(performance.now() - started), readCount: f.readCount(), result: 'passed' });
  }, 60_000);
  it.skipIf(!enabled || process.env.AIWG_TEST_KEY_SOURCE_MATRIX !== 'latency')(`T08 ${lane}: cold/warm/contention and complete audit pairs`, async () => {
    const f = await liveFixture(), fault = await liveFixture('AIWG_TEST_KEY_SOURCE_FAULT_REGISTRY');
    await liveScratch(async path => {
      const durations: number[] = [];
      // Real adapter + real ledger locks/writes; this embedding lane is not production host acceptance.
      const makeLedger = () => openEffectLedger({ projectDir: path, scope: { tenant: 'fixture', project: 'fixture', subsystem: 'custom' }, writer: 'live',
        signerProvider: operationSignerProvider(f.factory(), 'live-custom') });
      await initLedgerKeyring(makeLedger());
      for (let pair = 0; pair < 10; pair++) {
        const started = performance.now();
        await withAuditSigningOperation(async () => {
          const ledger = makeLedger();
          const intent = await recordIntent(ledger, { kind: 'x.fixture.live', target: `x-live:pair-${pair}`, payloadDigest: `sha256:${'1'.repeat(64)}`, context: {} });
          await reconcileEffect(ledger, intent.effectId);
        });
        durations.push(Math.ceil(performance.now() - started));
      }
      const concurrent = performance.now();
      await Promise.all(Array.from({ length: 3 }, () => withAuditSigningOperation(async () => {
        const signer = await operationSignerProvider(f.factory(), 'contention').load();
        await signVerifiedBytes(signer, Buffer.from('contention'), signer);
      })));
      const contentionMs = Math.ceil(performance.now() - concurrent);
      const faultResult = await measuredRefusal(fault.factory()), cancelResult = await measuredRefusal(f.factory(), 5);
      await liveReport('latency', { pairMs: durations, maxPairMs: Math.max(...durations), contentionMs, sourceMs: f.timings.loads,
        cleanupMs: f.timings.cleanup, lockWaitMs: f.timings.lockWait, fault: faultResult, cancel: cancelResult, reads: f.readCount(),
        limitations: ['Adapter/ledger embedding only; production host registration and OS worker isolation still require operator evidence.'] });
      expect(Math.max(...durations)).toBeLessThanOrEqual(8000);
      expect(Math.max(...f.timings.cleanup)).toBeLessThanOrEqual(2000);
      expect(faultResult.outcome).toBe('refused'); expect(cancelResult.reason).toBe('SOURCE_CANCELLED');
    });
  }, 120_000);
  it.skipIf(!enabled || process.env.AIWG_TEST_KEY_SOURCE_MATRIX !== 'rotation')(`T10 ${lane}: immutable successor, mismatch, loss and historical verification`, async () => {
    const f = await liveFixture(), next = await liveFixture('AIWG_TEST_KEY_SOURCE_SUCCESSOR_REGISTRY'), loss = await liveFixture('AIWG_TEST_KEY_SOURCE_FAULT_REGISTRY');
    expect(next.provider.publicSpkiDer).not.toBe(f.provider.publicSpkiDer);
    expect(loss.provider.publicSpkiDer).toBe(f.provider.publicSpkiDer);
    const bytes = Buffer.from('disposable historical public verification'), before = await f.factory().load();
    const signature = await signVerifiedBytes(before, bytes, before); await before.dispose();
    const successor = await next.factory().load(); await successor.dispose();
    const count = f.readCount(); expect(() => assertSourceMutation(f.provider, 'rotate')).toThrow('read-only'); expect(f.readCount()).toBe(count);
    await expect(next.factory({ ...next.provider, publicSpkiDer: f.provider.publicSpkiDer }).load()).rejects.toMatchObject({ reason: 'source-key-pin-mismatch' });
    await expect(loss.factory().load()).rejects.toThrow();
    const key = createPublicKey({ key: Buffer.from(f.provider.publicSpkiDer, 'base64'), type: 'spki', format: 'der' });
    expect(verify(null, bytes, key, Buffer.from(signature, 'base64'))).toBe(true);
    await liveReport('rotation', { successorRead: 'passed', pinMismatch: 'refused', missingPredecessor: 'refused', automaticRotation: 'refused-read-only', history: 'verified' });
  }, 60_000);
  it.skipIf(!enabled || process.env.AIWG_TEST_KEY_SOURCE_MATRIX !== 'leaks')(`T07 ${lane}: plaintext canaries, argv, unrelated children and cancellation`, async () => {
    const f = await liveFixture(), fault = await liveFixture('AIWG_TEST_KEY_SOURCE_FAULT_REGISTRY');
    await liveScratch(async path => {
      const git = spawnSync('git', ['-C', path, 'init'], { env: { HOME: f.account.homedir, PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' }, timeout: 5000, stdio: 'ignore' });
      expect(git.status).toBe(0);
      await withAuditSigningOperation(async () => {
        const ledger = openEffectLedger({ projectDir: path, scope: { tenant: 'fixture', project: 'fixture', subsystem: 'custom' }, writer: 'leaks', signerProvider: operationSignerProvider(f.factory(), 'leaks') });
        await initLedgerKeyring(ledger);
        await recordIntent(ledger, { kind: 'x.fixture.live', target: 'x-live:leaks', payloadDigest: `sha256:${'2'.repeat(64)}`, context: {} });
        await createCheckpoint(ledger);
      });
      const failed = await measuredRefusal(fault.factory()); expect(failed.outcome).toBe('refused');
      const cancel = new AbortController(); cancel.abort(); await expect(f.factory().load({ signal: cancel.signal })).rejects.toMatchObject({ reason: 'source-cancelled' });
      const unrelated = spawnSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.env))'], { encoding: 'utf8', timeout: 2000 });
      expect(unrelated.status).toBe(0);
      const canaries = new Set([...f.canaries, ...fault.canaries]); expect(canaries.size > 0).toBe(true);
      for (const canary of canaries) {
        expect(JSON.stringify(f.argv).includes(canary)).toBe(false); expect(JSON.stringify(f.notices).includes(canary)).toBe(false); expect(unrelated.stdout.includes(canary)).toBe(false);
      }
      await assertNoPlaintext(path, canaries);
      if (f.provider.kind === 'bitwarden') await assertNoPlaintext(f.provider.stateDir, canaries);
      if (f.provider.kind === 'onepassword') await assertNoPlaintext(f.provider.configDir, canaries);
      await liveReport('leaks', { canaryCount: canaries.size, argv: 'clean', unrelatedChild: 'clean', files: 'clean', checkpointGit: 'exercised', failure: failed, preCancelled: 'refused',
        notRun: ['Kernel /proc and network-enabled abstract IPC isolation require the operator worker-boundary lane.'] });
    });
  }, 60_000);
}
it.skipIf(selected !== 'tpm' || !existsSync('/dev/tpmrm0'))('T09 TPM-only: wrong UID and wrong name refuse authenticated decrypt', async () => {
  const f = await liveFixture(); if (f.provider.kind !== 'tpm-credential') throw new Error('TPM fixture required');
  const provider = f.provider, valid = await f.factory().load(); await valid.dispose();
  const tool = f.registry.tools.find(tool => tool.id === provider.toolRef)!; assertSourceTool(tool);
  const blob = checkedFile(provider.blobPath, f.account.uid, 1024 * 1024);
  try {
    for (const [uid, name] of [[provider.uid === 65534 ? 0 : 65534, provider.name], [provider.uid, provider.name + '-wrong']] as const) {
      let refused = false, bytes: Buffer | undefined;
      try { bytes = await runSourceCommand({ executable: tool.path,
        args: ['--user', `--uid=${uid}`, `--name=${name}`, '--refuse-null', '--newline=no', '--no-ask-password', 'decrypt', '-', '-'],
        env: { HOME: f.account.homedir, LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin' }, stdin: blob,
        signal: AbortSignal.timeout(2000), timeoutMs: 2000, maxBytes: 65 }); }
      catch (error) { refused = !!error && typeof error === 'object' && 'reason' in error && error.reason === 'source-manager-refused'; }
      finally { bytes?.fill(0); }
      expect(refused).toBe(true);
      const matching = await f.factory().load(); await matching.dispose();
    }
    await liveReport('uid-name', { matchingUidName: 'passed', wrongUid: 'refused', wrongName: 'refused', uidVerification: 'authenticated-decrypt' });
  } finally { blob.fill(0); }
});
// Refusal checks remain runnable even while desktop IPC/SearchItems support is unavailable.
it.skipIf(selected !== 'op-desktop')('T09 op desktop: explicit interactive and audit refusal', async () => {
  const record = manager('onepassword'); if (record.kind !== 'onepassword') throw new Error(); record.session = { mode: 'desktop' }; record.interaction = 'required';
  const io = inputs(); io.interactive = true;
  await expect(keySourceProvider(record, io).load()).rejects.toMatchObject({ reason: 'source-unsupported-profile' });
  expect(io.run).not.toHaveBeenCalled(); await liveReport('refusal', { result: 'unsupported-profile', auditEligible: false });
});
it.skipIf(selected !== 'keepassxc')('T09 KeePassXC: pinned helper has no SearchItems uniqueness proof', async () => {
  expect(() => assertNativeSourceUniqueness('linux')).toThrow('manager-refused');
  await liveReport('refusal', { result: 'manager-refused', reason: 'Pinned secret-tool cannot prove unique SearchItems identity.' });
});
