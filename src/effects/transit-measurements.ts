// Seven operator measurements, using only signer providers backed by the runtime client.
import { createHash, verify } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { LedgerSignerProvider, LedgerSigner } from './keys.js';
import type { TransitMeasurementHooks } from './transit-measurement-probes.js';
import { WRONG_TRANSIT_CA } from './transit-wrong-ca.js';
export type MeasurementFactory = (options: { hooks?: TransitMeasurementHooks; wrongCa?: Buffer }) => LedgerSignerProvider;
const check = (value: boolean, code: string) => { if (!value) throw new Error(code); };
const vectors = () => [Buffer.alloc(0), Buffer.from([0, 255, 13, 10, 128, 1]),
  Buffer.from('AIWG public exact bytes v1\n'), Buffer.alloc(1024 * 1024, 0xa5)];
async function exact(signer: LedgerSigner, bytes: Buffer) {
  const signature = await signer.sign(bytes);
  check(verify(null, bytes, { key: Buffer.from(signer.publicKey, 'base64'), type: 'spki', format: 'der' }, signature), 'TRANSIT_EXACT_BYTES_FAILED');
}
export async function measureTransit(factory: MeasurementFactory, { signal }: { signal?: AbortSignal } = {}) {
  const assertRunning = () => { if (signal?.aborted) throw new Error('TRANSIT_QUALIFICATION_CANCELLED'); };
  const outcomes: Array<{ id: string; status: 'passed' | 'failed'; durationMs: number; reason: string }> = [];
  let serverVersion = '', measuredMaxMs = 0;
  const observations = { vectorSizes: vectors().map(bytes => bytes.length),
    vectorDigests: vectors().map(bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`),
    aclStatuses: [] as number[], versionRefusalStatus: 0, wrongCaReason: '', cancelReason: '',
    cancelDispatched: false, cancelCleaned: false, auditPairDurationsMs: [] as number[] };
  const observed: TransitMeasurementHooks['observed'] = value => {
    if (value.aclStatuses) observations.aclStatuses = value.aclStatuses;
    if (value.versionRefusalStatus) observations.versionRefusalStatus = value.versionRefusalStatus;
  };
  const run = async (id: string, work: () => Promise<void>) => {
    assertRunning();
    const start = performance.now();
    try { await work(); outcomes.push({ id, status: 'passed', durationMs: Math.ceil(performance.now() - start), reason: 'MEASURED' }); }
    catch { outcomes.push({ id, status: 'failed', durationMs: Math.ceil(performance.now() - start), reason: `TRANSIT_${id.replaceAll('-', '_').toUpperCase()}_FAILED` }); }
    assertRunning();
  };
  const session = async (hooks: TransitMeasurementHooks, work: (signer: LedgerSigner) => Promise<void>) => {
    assertRunning();
    const signer = await factory({ hooks }).load({ signal });
    try { await work(signer); } finally { await signer.dispose(); }
  };
  // Successful load checks the non-exportable Ed25519 metadata and exact SPKI pin.
  // OpenBao identifies itself through its bounded route-specific OpenAPI document.
  await run('openbao-real-offline', async () => {
    await session({ probe: 'identity', observed: value => { serverVersion = value.serverVersion ?? ''; } }, async () => {});
    check(/^OpenBao v[0-9]+\.[0-9]+\.[0-9]+(?:[-+].*)?$/.test(serverVersion), 'TRANSIT_IDENTITY_FAILED');
  });
  // Includes empty, binary/newline, text, and the runtime's exact 1 MiB boundary.
  await run('exact-bytes', () => session({}, async signer => { for (const bytes of vectors()) await exact(signer, bytes); }));
  // The provider's own auth must get server ACL 403 for all three fixed safe probes.
  await run('jev-acl-denied', () => session({ probe: 'acl', observed }, async () => {}));
  // Runtime checks returned vault:vN and optional key_version. A future version
  // must be explicitly refused (400 or OpenBao 2.7.3's 500), then the pin must sign.
  await run('pinned-version', () => session({ probe: 'version', observed }, signer => exact(signer, Buffer.from('AIWG public pinned version v1'))));
  // A valid CA session succeeds; an unrelated throwaway CA must fail in the TLS
  // handshake. Node HTTPS cannot send HTTP headers/body before secureConnect.
  await run('tls-ca', async () => {
    await session({}, async () => {});
    let reason = '';
    try { const signer = await factory({ wrongCa: Buffer.from(WRONG_TRANSIT_CA) }).load({ signal }); await signer.dispose(); }
    catch (error) { reason = (error as { reason?: string }).reason ?? ''; }
    observations.wrongCaReason = reason;
    check(reason === 'transit-tls-refused', 'TRANSIT_TLS_CA_FAILED');
  });
  // Abort after the transport's request finish event (in flight, not pre-aborted).
  // No signature may escape. Owned tokens must revoke; borrowed tokens stay borrowed.
  await run('cancel', async () => {
    const abort = new AbortController(); let dispatched = false, cleaned = false, reason = '';
    await session({ dispatched: path => { if (path.includes('/sign/')) { dispatched = true; abort.abort(); } },
      cleaned: result => { cleaned = !result.owned || result.revoked; } }, async signer => {
      try { await signer.sign(Buffer.alloc(1024 * 1024, 0xa5), { signal: abort.signal }); }
      catch (error) { reason = (error as { reason?: string }).reason ?? ''; }
    });
    Object.assign(observations, { cancelDispatched: dispatched, cancelCleaned: cleaned, cancelReason: reason });
    check(dispatched && cleaned && reason === 'transit-cancelled', 'TRANSIT_CANCEL_FAILED');
  });
  // Three fresh operation sessions, each load + two sequential maximum-size exact
  // signatures + disposal. This conservatively bounds the runtime audit pair and
  // uses its 8s operation / 2s load / 1.5s per-sign limits, including cleanup.
  await run('audit-pair-budget', async () => {
    for (let i = 0; i < 3; i++) {
      const start = performance.now();
      try { await session({}, async signer => { const bytes = Buffer.alloc(1024 * 1024, 0xa5); await exact(signer, bytes); await exact(signer, bytes); }); }
      finally { const elapsed = Math.ceil(performance.now() - start); observations.auditPairDurationsMs.push(elapsed); measuredMaxMs = Math.max(measuredMaxMs, elapsed); }
    }
    check(measuredMaxMs <= 8000, 'TRANSIT_AUDIT_PAIR_BUDGET_FAILED');
  });
  return { outcomes, observations, serverVersion, budgetMs: 8000, measuredMaxMs };
}
