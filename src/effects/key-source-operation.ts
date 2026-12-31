// HITL and role audit records share a signer only within one operation and ledger.
import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';
import { SourceLifetime } from './key-source-lifetime.js';
import { sourceFailure } from './key-source-errors.js';
import type { LedgerSigner, LedgerSignerProvider } from './keys.js';
import { linkSourcePersistence, sourceWasRecorded, SourceCleanupError, type SourceCleanupReport } from './key-source-cleanup.js';
export const AUDIT_OPERATION_MS = 8_000;
export const AUDIT_CLEANUP_MS = 2_000;
interface Operation { signal: AbortSignal; life: SourceLifetime; keys: Map<string, Promise<LedgerSigner>>; handles: Set<LedgerSigner>; pending: Set<Promise<unknown>>; failure?: unknown }
const operations = new AsyncLocalStorage<Operation>();
/** Request cancellation stops new work, without interrupting an in-flight signer. */
export function auditOperationSignal(): AbortSignal | undefined { return operations.getStore()?.signal; }

/** Transit also enforces its own session deadline, starting at load. */
export function auditOperationRemainingMs(): number {
  return operations.getStore()?.life.remaining ?? AUDIT_OPERATION_MS;
}

export function operationSignerProvider(provider: LedgerSignerProvider, id: string): LedgerSignerProvider {
  const operation = operations.getStore();
  if (!operation) return provider;
  const { life, keys, handles } = operation;
  return { name: provider.name, async preflight() { life.check(); await life.run(async () => { await provider.preflight?.(); }, false); },
    async load({ signal } = {}) {
      operation.signal.throwIfAborted();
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
        // Verification can precede the first load. Its 2s phase still ends
        // within the shared work budget.
        loading = life.run(() => raw, false, Math.min(performance.now() + 2000, life.end - AUDIT_CLEANUP_MS));
        keys.set(id, loading);
        loading.catch(error => { keys.delete(id); operation.failure = error; });
      }
      const key = await loading;
      const handle: LedgerSigner = { keyid: key.keyid, publicKey: key.publicKey, algorithm: key.algorithm, interaction: key.interaction,
        maxMessageBytes: key.maxMessageBytes, async dispose() {}, async sign(bytes, options = {}) {
          operation.signal.throwIfAborted();
          const copy = Buffer.from(bytes);
          life.check(); if (life.remaining <= AUDIT_CLEANUP_MS) throw sourceFailure('timed-out');
          if (options.signal?.aborted) { life.close(); throw sourceFailure('cancelled'); }
          const cancel = () => life.close();
          options.signal?.addEventListener('abort', cancel, { once: true });
          try { return await life.run(() => key.sign(copy, { signal: life.controller.signal }), false, life.end - AUDIT_CLEANUP_MS); }
          finally { options.signal?.removeEventListener('abort', cancel); copy.fill(0); }
        } };
      linkSourcePersistence(handle, key); return handle;
    } };
}
export async function withAuditSigningOperation<T>(work: (signal: AbortSignal) => Promise<T>,
  report?: (value: SourceCleanupReport) => void, request?: AbortSignal, timeoutMs = AUDIT_OPERATION_MS): Promise<T> {
  if (operations.getStore()) throw sourceFailure('configuration');
  request?.throwIfAborted();
  const life = new SourceLifetime(undefined, timeoutMs, 2000);
  const signal = request ? AbortSignal.any([request, life.controller.signal]) : life.controller.signal;
  const operation: Operation = { life, signal, keys: new Map(), handles: new Set(), pending: new Set() };
  let succeeded = false, failed = false;
  try { const result = await operations.run(operation, () => life.run(() => work(signal), false, life.end - AUDIT_CLEANUP_MS)); succeeded = true; return result; }
  finally {
    operation.life.controller.abort();
    const cleanup = Promise.allSettled([...operation.pending, ...[...operation.handles].map(handle => handle.dispose())]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const results = await Promise.race([cleanup, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(sourceFailure('timed-out')), Math.min(AUDIT_CLEANUP_MS, operation.life.remaining));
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
