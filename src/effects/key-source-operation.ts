// Audit intent and reconcile share one operation-owned single-flight signer, never a run cache.
import { AsyncLocalStorage } from 'node:async_hooks';
import { SourceLifetime } from './key-source-lifetime.js';
import { sourceFailure } from './key-source-errors.js';
import type { LedgerSigner, LedgerSignerProvider } from './keys.js';
import { linkSourcePersistence, sourceWasRecorded, SourceCleanupError, type SourceCleanupReport } from './key-source-cleanup.js';
interface Operation { life: SourceLifetime; keys: Map<string, Promise<LedgerSigner>>; handles: Set<LedgerSigner>; pending: Set<Promise<unknown>>; failure?: unknown }
const operations = new AsyncLocalStorage<Operation>();
export function operationSignerProvider(provider: LedgerSignerProvider, id: string): LedgerSignerProvider {
  const operation = operations.getStore();
  if (!operation) return provider;
  const { life, keys, handles } = operation;
  return { name: provider.name, async preflight() { life.check(); await life.run(async () => { await provider.preflight?.(); }, false); },
    async load({ signal } = {}) {
      life.check(); if (operation.failure) throw operation.failure;
      if (signal?.aborted) throw sourceFailure('cancelled');
      let loading = keys.get(id);
      if (!loading) {
        const raw = provider.load({ signal: life.controller.signal }).then(async key => {
          if (life.controller.signal.aborted) { await key.dispose(); throw sourceFailure('cancelled'); }
          handles.add(key); return key;
        });
        operation.pending.add(raw);
        void raw.finally(() => operation.pending.delete(raw)).catch(() => {});
        loading = life.run(() => raw);
        keys.set(id, loading);
        loading.catch(error => { keys.delete(id); operation.failure = error; });
      }
      const key = await loading;
      const handle: LedgerSigner = { keyid: key.keyid, publicKey: key.publicKey, algorithm: key.algorithm, interaction: key.interaction,
        maxMessageBytes: key.maxMessageBytes, async dispose() {}, async sign(bytes, options = {}) {
          const copy = Buffer.from(bytes);
          life.check(); if (life.remaining <= 2000) throw sourceFailure('timed-out');
          if (options.signal?.aborted) { life.close(); throw sourceFailure('cancelled'); }
          const cancel = () => life.close();
          options.signal?.addEventListener('abort', cancel, { once: true });
          try { return await life.run(() => key.sign(copy, { signal: life.controller.signal }), false, life.end - 2000); }
          finally { options.signal?.removeEventListener('abort', cancel); copy.fill(0); }
        } };
      linkSourcePersistence(handle, key); return handle;
    } };
}
export async function withAuditSigningOperation<T>(work: () => Promise<T>, report?: (value: SourceCleanupReport) => void): Promise<T> {
  if (operations.getStore()) throw sourceFailure('configuration');
  const operation: Operation = { life: new SourceLifetime(undefined, 8000, 2000), keys: new Map(), handles: new Set(), pending: new Set() };
  let succeeded = false, failed = false;
  try { const result = await operations.run(operation, () => operation.life.run(work, false, operation.life.end - 2000)); succeeded = true; return result; }
  finally {
    operation.life.controller.abort();
    const cleanup = Promise.allSettled([...operation.pending, ...[...operation.handles].map(handle => handle.dispose())]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const results = await Promise.race([cleanup, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(sourceFailure('timed-out')), Math.min(2000, operation.life.remaining));
      })]);
      if (results.some(result => result.status === 'rejected')) throw sourceFailure('manager-refused');
    }
    catch { failed = true; }
    finally {
      const recorded = [...operation.handles].some(sourceWasRecorded);
      const value: SourceCleanupReport = { recorded, cleanup: failed ? 'failed' : 'complete', reason: failed ? 'source-cleanup-failed' : null };
      clearTimeout(timer); operation.life.close(); operation.keys.clear(); operation.handles.clear(); operation.pending.clear();
      if (report) report(value);
      else if (failed) process.emitWarning(JSON.stringify(value), { code: 'AIWG_SOURCE_CLEANUP_FAILED' });
      if (failed && succeeded) throw new SourceCleanupError(recorded);
    }
  }
}
