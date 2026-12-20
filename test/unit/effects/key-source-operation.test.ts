// T08/T10: the audit pair shares one load, cancellation and subsequent decisions never share it.
import { expect, it, vi } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { LedgerSigningKey } from '../../../src/effects/keys.js';
import { operationSignerProvider, withAuditSigningOperation } from '../../../src/effects/key-source-operation.js';
import { markSourceRecorded } from '../../../src/effects/key-source-cleanup.js';
function fixture() {
  const key = new LedgerSigningKey(generateKeyPairSync('ed25519').privateKey);
  const dispose = vi.fn(async () => {});
  const load = vi.fn(async () => ({ keyid: key.keyid, publicKey: key.publicKey, algorithm: key.algorithm,
    interaction: key.interaction, maxMessageBytes: key.maxMessageBytes, sign: key.sign.bind(key), dispose }));
  return { key, dispose, load, provider: { name: 'test', load } };
}
it('shares single-flight across intent/reconcile loads, disposes once and reloads next pair', async () => {
  const f = fixture();
  for (let pair = 0; pair < 2; pair++) await withAuditSigningOperation(async () => {
    const provider = operationSignerProvider(f.provider, 'custom');
    const [a, b] = await Promise.all([provider.load(), provider.load()]);
    await a.sign(Buffer.from('intent')); await a.dispose(); await b.sign(Buffer.from('reconcile')); await b.dispose();
    expect(f.load).toHaveBeenCalledTimes(pair + 1);
  });
  expect(f.dispose).toHaveBeenCalledTimes(2);
});
it('disposes on failure after intent without retrying the source', async () => {
  const f = fixture();
  await expect(withAuditSigningOperation(async () => {
    const key = await operationSignerProvider(f.provider, 'custom').load();
    await key.sign(Buffer.from('intent')); throw new Error('reconcile failed; intent remains saved');
  })).rejects.toThrow('intent remains saved');
  expect(f.dispose).toHaveBeenCalledTimes(1); expect(f.load).toHaveBeenCalledTimes(1);
});
it('a later locked operation cannot reuse the preceding key', async () => {
  const f = fixture();
  await withAuditSigningOperation(async () => { await operationSignerProvider(f.provider, 'custom').load(); });
  f.load.mockRejectedValueOnce(new Error('locked'));
  await expect(withAuditSigningOperation(async () => { await operationSignerProvider(f.provider, 'custom').load(); })).rejects.toThrow('locked');
  expect(f.load).toHaveBeenCalledTimes(2);
});
it.each([false, true])('reports cleanup failure with recorded=%s and no automatic signing retry', async recorded => {
  const f = fixture(), report = vi.fn(); f.dispose.mockRejectedValueOnce(new Error('synthetic-private-error'));
  await expect(withAuditSigningOperation(async () => {
    const handle = await operationSignerProvider(f.provider, 'custom').load();
    await handle.sign(Buffer.from('intent'));
    if (recorded) markSourceRecorded(handle);
  }, report)).rejects.toMatchObject({ recorded, cleanup: 'failed', reason: 'source-cleanup-failed' });
  expect(report).toHaveBeenCalledWith({ recorded, cleanup: 'failed', reason: 'source-cleanup-failed' });
  expect(JSON.stringify(report.mock.calls)).not.toContain('synthetic-private-error');
  expect(f.load).toHaveBeenCalledTimes(1); expect(f.dispose).toHaveBeenCalledTimes(1);
});
it('preserves the original reconcile error while reporting failed cleanup and a saved intent', async () => {
  const f = fixture(), report = vi.fn(); f.dispose.mockRejectedValueOnce(new Error('cleanup'));
  await expect(withAuditSigningOperation(async () => {
    const handle = await operationSignerProvider(f.provider, 'custom').load(); markSourceRecorded(handle);
    throw new Error('reconcile refused');
  }, report)).rejects.toThrow('reconcile refused');
  expect(report).toHaveBeenCalledWith({ recorded: true, cleanup: 'failed', reason: 'source-cleanup-failed' });
});
it('rejects a late source after deadline and disposes it', async () => {
  vi.useFakeTimers();
  const f = fixture(); let finish!: () => void;
  f.load.mockImplementationOnce(async () => { await new Promise<void>(resolve => { finish = resolve; }); return { ...f.key, sign: f.key.sign.bind(f.key), dispose: f.dispose }; });
  try {
    const pending = withAuditSigningOperation(async () => { await operationSignerProvider(f.provider, 'custom').load(); });
    const rejected = expect(pending).rejects.toMatchObject({ reason: 'source-timed-out' });
    await vi.advanceTimersByTimeAsync(4001); await rejected; finish(); await vi.advanceTimersByTimeAsync(1);
    expect(f.dispose).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});
