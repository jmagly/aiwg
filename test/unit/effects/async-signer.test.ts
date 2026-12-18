// Exact-byte asynchronous software signing and retention publication regression controls.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dssePae } from '../../../src/security/artifact-trust.js';
import { LedgerSigningKey, credentialStoreKeyProvider, signVerifiedBytes, signVerifiedPae, staticKeyProvider, type LedgerSigner } from '../../../src/effects/keys.js';
import { MemorySecretStore } from '../../../src/auth/credential-store.js';
import { recordIntent, recordOutcome, recordReconciled, rotateKey, initLedgerKeyring, EffectLedger } from '../../../src/effects/ledger.js';
import { writeCheckpoint } from '../../../src/effects/checkpoint.js';
import { verifyLedger } from '../../../src/effects/verify.js';
import { purgeEffect } from '../../../src/effects/lifecycle.js';
import { readPurgePlan } from '../../../src/effects/purge-progress.js';
import * as store from '../../../src/effects/store.js';
import { DECISION_LIFECYCLE_SURFACES, DECISION_LIFECYCLE_VERSION, type DecisionLifecyclePolicy } from '../../../src/decision/lifecycle.js';
import { harness, comment, present, testKey, scope, type Harness } from './helpers.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
function backend(key = new LedgerSigningKey(testKey('a')), sign = key.sign.bind(key)): LedgerSigner {
  return { keyid: key.keyid, publicKey: key.publicKey, algorithm: 'ed25519', interaction: 'none',
    maxMessageBytes: key.maxMessageBytes, sign, dispose: vi.fn(async () => {}) };
}
const lifecycle = (): DecisionLifecyclePolicy => ({ version: DECISION_LIFECYCLE_VERSION,
  surfaces: Object.fromEntries(DECISION_LIFECYCLE_SURFACES.map(surface => [surface, {
    classification: 'restricted', accessScopes: ['effect-ledger'], retentionMs: 1,
    export: 'denied', deletion: 'tombstone', backup: 'expire-with-primary',
  }])) as DecisionLifecyclePolicy['surfaces'] });
let h: Harness;
beforeEach(() => { h = harness(); });
afterEach(() => { vi.restoreAllMocks(); h.cleanup(); });

describe('async verified signer', () => {
  it('copies before suspension, builds the same PAE and dispatches once', async () => {
    const key = new LedgerSigningKey(testKey('a')), gate = deferred();
    const sign = vi.fn(async (bytes: Uint8Array) => { await gate.promise; return key.sign(bytes); });
    const signer = backend(key, sign), bytes = Buffer.from('original');
    const result = signVerifiedPae(signer, 'fixture', bytes, key);
    bytes.fill(0); gate.resolve();
    expect(await result).toBe(key.signPae('fixture', Buffer.from('original')));
    expect(sign).toHaveBeenCalledTimes(1);
    expect(Buffer.from(sign.mock.calls[0][0])).toEqual(dssePae('fixture', Buffer.from('original')));
  });

  it.each(['key', 'bytes', 'short', 'long', 'prehash', 'mutation'] as const)('rejects a %s signature without a retry', async mode => {
    const key = new LedgerSigningKey(testKey('a')), other = new LedgerSigningKey(testKey('b'));
    const sign = vi.fn(async (bytes: Uint8Array) => {
      await Promise.resolve();
      if (mode === 'short') return Buffer.alloc(63);
      if (mode === 'long') return Buffer.alloc(65);
      if (mode === 'key') return other.sign(bytes);
      if (mode === 'prehash') return key.sign(createHash('sha512').update(bytes).digest());
      if (mode === 'mutation') { bytes.fill(0); return key.sign(bytes); }
      return key.sign(Buffer.from('wrong bytes'));
    });
    await expect(signVerifiedBytes(backend(key, sign), Buffer.from('original'), key)).rejects.toMatchObject({ reason: 'signer-signature-invalid' });
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it('refuses descriptor substitution, maximum and pre-dispatch abort without calling the backend', async () => {
    const key = new LedgerSigningKey(testKey('a')), signer = backend(key, vi.fn(key.sign.bind(key))), abort = new AbortController();
    abort.abort();
    await expect(signVerifiedBytes(signer, Buffer.from('x'), key, { signal: abort.signal })).rejects.toMatchObject({ reason: 'signing-aborted' });
    await expect(signVerifiedBytes(signer, Buffer.from('x'), new LedgerSigningKey(testKey('b')))).rejects.toMatchObject({ code: 'key-unavailable' });
    await expect(signVerifiedBytes({ ...signer, maxMessageBytes: 1 }, Buffer.from('xx'), key)).rejects.toThrow('limit');
    expect(signer.sign).not.toHaveBeenCalled();
  });

  it('discards an aborted in-flight result and never replays it', async () => {
    const key = new LedgerSigningKey(testKey('a')), gate = deferred(), abort = new AbortController();
    const signer = backend(key, vi.fn(async bytes => { await gate.promise; return key.sign(bytes); }));
    const result = signVerifiedBytes(signer, Buffer.from('x'), key, { signal: abort.signal });
    abort.abort(); gate.resolve();
    await expect(result).rejects.toMatchObject({ reason: 'signing-aborted' });
    expect(signer.sign).toHaveBeenCalledTimes(1);
  });
  it('keeps the original abort signal when the caller mutates its options after dispatch', async () => {
    const key = new LedgerSigningKey(testKey('a')), gate = deferred(), abort = new AbortController();
    const options = { signal: abort.signal };
    const signer = backend(key, async bytes => { await gate.promise; return key.sign(bytes); });
    const result = signVerifiedBytes(signer, Buffer.from('x'), key, options);
    options.signal = new AbortController().signal;
    abort.abort(); gate.resolve();
    await expect(result).rejects.toMatchObject({ reason: 'signing-aborted' });
  });
  it('does not provision a software key when its load is aborted', async () => {
    const gate = deferred(), abort = new AbortController(), store = new MemorySecretStore();
    vi.spyOn(store, 'loadSecret').mockImplementation(async () => { await gate.promise; return null; });
    const save = vi.spyOn(store, 'saveSecret');
    const provider = credentialStoreKeyProvider({ account: 'synthetic', store, provisionIfMissing: true });
    const result = provider.load({ signal: abort.signal });
    abort.abort(); gate.resolve();
    await expect(result).rejects.toMatchObject({ reason: 'signing-aborted' });
    expect(save).not.toHaveBeenCalled();
  });

  it('awaits append and checkpoint, rejecting bad signatures before pending/index/sink writes', async () => {
    const ledger = h.ledger(); await initLedgerKeyring(ledger);
    const signer = backend(undefined, vi.fn(async () => Buffer.alloc(64)));
    ledger.useSignerProvider({ name: 'synthetic', load: async () => signer });
    await expect(recordIntent(ledger, comment(1))).rejects.toMatchObject({ reason: 'signer-signature-invalid' });
    expect(readdirSync(ledger.paths().segments)).toEqual([]);
    expect(readdirSync(ledger.paths().index)).toEqual([]);
    ledger.useKeyProvider(staticKeyProvider(testKey('a')));
    await recordIntent(ledger, comment(1));
    ledger.useSignerProvider({ name: 'synthetic', load: async () => signer });
    await expect(writeCheckpoint(ledger)).rejects.toMatchObject({ reason: 'signer-signature-invalid' });
    expect(h.sink.published).toHaveLength(0);
    expect(readdirSync(ledger.paths().checkpoints)).toEqual([]);
    expect(signer.dispose).toHaveBeenCalledTimes(2);
  });
  it('waits for a delayed checkpoint signature before publishing to its sink', async () => {
    const ledger = h.ledger(); await recordIntent(ledger, comment(1));
    const key = new LedgerSigningKey(testKey('a')), gate = deferred(), entered = deferred();
    const signer = backend(key, async bytes => { entered.resolve(); await gate.promise; return key.sign(bytes); });
    ledger.useSignerProvider({ name: 'delayed', load: async () => signer });
    const result = writeCheckpoint(ledger);
    await entered.promise;
    expect(h.sink.published).toEqual([]); expect(readdirSync(ledger.paths().checkpoints)).toEqual([]);
    gate.resolve();
    expect((await result).checkpoint.signatures[0].sig).toMatch(/==$/);
    expect(h.sink.published).toHaveLength(1);
  });
  it.each(['prior', 'successor'] as const)('refuses an invalid %s rotation signature before replacing the keyring', async role => {
    const ledger = h.ledger(); await initLedgerKeyring(ledger); h.clock.advance(1000);
    const before = readFileSync(ledger.paths().keyring, 'utf8');
    const bad = backend(new LedgerSigningKey(testKey(role === 'prior' ? 'a' : 'b')), async () => Buffer.alloc(64));
    if (role === 'prior') ledger.useSignerProvider({ name: 'invalid-prior', load: async () => bad });
    await expect(rotateKey(ledger, role === 'prior' ? staticKeyProvider(testKey('b')) : { name: 'invalid-successor', load: async () => bad }))
      .rejects.toMatchObject({ reason: 'signer-signature-invalid' });
    expect(readFileSync(ledger.paths().keyring, 'utf8')).toBe(before);
  });

  it('discards a suspended append after another handle completes rotation', async () => {
    const ledger = h.ledger(); await initLedgerKeyring(ledger);
    const key = new LedgerSigningKey(testKey('a')), entered = deferred(), resume = deferred();
    const signer = backend(key, async bytes => { entered.resolve(); await resume.promise; return key.sign(bytes); });
    ledger.useSignerProvider({ name: 'delayed', load: async () => signer });
    const result = recordIntent(ledger, comment(1));
    const rejected = expect(result).rejects.toMatchObject({ reason: 'signing-keyring-changed' });
    await entered.promise;
    h.clock.advance(1000); await rotateKey(h.ledger(), staticKeyProvider(testKey('b')));
    resume.resolve(); await rejected;
    expect(readdirSync(ledger.paths().segments)).toEqual([]);
    expect(readdirSync(ledger.paths().index)).toEqual([]);
    expect(signer.dispose).toHaveBeenCalledTimes(1);
  });

  it('accepts one provider form and refuses private export from an opaque handle', async () => {
    const provider = { name: 'synthetic', load: async () => backend() };
    expect(() => new EffectLedger({ projectDir: h.dir, scope, writer: 'test', signerProvider: provider, keyProvider: staticKeyProvider(testKey('a')) })).toThrow('only one');
    const ledger = new EffectLedger({ projectDir: h.dir, scope, writer: 'test', signerProvider: provider });
    await expect(ledger.signingKey()).rejects.toMatchObject({ reason: 'signer-not-exportable' });
  });
  it('ordinary public API append and rotation require explicit genesis even with an injected signer', async () => {
    const sign = vi.fn(new LedgerSigningKey(testKey('a')).sign.bind(new LedgerSigningKey(testKey('a'))));
    const ledger = new EffectLedger({ projectDir: h.dir, scope, writer: 'test',
      signerProvider: { name: 'synthetic', load: async () => backend(undefined, sign) }, sink: h.sink, clock: h.clock.read });
    await expect(recordIntent(ledger, comment(1))).rejects.toMatchObject({ reason: 'host-init-required' });
    await expect(rotateKey(ledger, staticKeyProvider(testKey('b')))).rejects.toMatchObject({ reason: 'host-init-required' });
    expect(sign).not.toHaveBeenCalled();
    expect((await verifyLedger(ledger)).records).toBe(0);
    expect(existsSync(ledger.paths().keyring)).toBe(false);
  });
});

describe('all-writer async purge', () => {
  async function fixture() {
    const ledger = h.ledger(), outcome = h.ledger({ writer: 'writer-b' });
    const receipt = await recordIntent(ledger, comment(1));
    await recordOutcome(outcome, receipt.effectId, { phase: 'completed', payloadDigest: receipt.payloadDigest, verification: present() });
    h.clock.advance(2000);
    const paths = ledger.paths(), writers = ['writer-a', 'writer-b'];
    const bytes = () => writers.map(writer => readFileSync(store.segmentFile(paths, writer), 'utf8'));
    const index = () => readdirSync(paths.index).map(name => readFileSync(join(paths.index, name), 'utf8'));
    return { ledger, receipt, paths, writers, bytes, index, before: bytes(), indexBefore: index(), options: { lifecycle: lifecycle() } };
  }

  it('a final signer failure leaves every writer unchanged and no staged plan', async () => {
    const f = await fixture(), key = new LedgerSigningKey(testKey('a'));
    let count = 0;
    const signer = backend(key, async bytes => { if (++count === 2) throw new Error('last signer failed'); return key.sign(bytes); });
    f.ledger.useSignerProvider({ name: 'synthetic', load: async () => signer });
    await expect(purgeEffect(f.ledger, f.receipt.effectId, f.options)).rejects.toThrow('last signer failed');
    expect(count).toBe(2); expect(f.bytes()).toEqual(f.before); expect(f.index()).toEqual(f.indexBefore);
    expect(await readPurgePlan(f.paths)).toBeNull();
  });
  it('an invalid final tombstone signature leaves every segment unchanged', async () => {
    const f = await fixture(), key = new LedgerSigningKey(testKey('a')); let count = 0;
    const signer = backend(key, async bytes => ++count === 2 ? Buffer.alloc(64) : key.sign(bytes));
    f.ledger.useSignerProvider({ name: 'invalid-last', load: async () => signer });
    await expect(purgeEffect(f.ledger, f.receipt.effectId, f.options)).rejects.toMatchObject({ reason: 'signer-signature-invalid' });
    expect(f.bytes()).toEqual(f.before); expect(f.index()).toEqual(f.indexBefore);
    expect(await readPurgePlan(f.paths)).toBeNull();
  });
  it('discards the unpublished plan if another writer adds a target record while signing is suspended', async () => {
    const f = await fixture(), key = new LedgerSigningKey(testKey('a')), entered = deferred(), resume = deferred();
    const signer = backend(key, async bytes => { entered.resolve(); await resume.promise; return key.sign(bytes); });
    f.ledger.useSignerProvider({ name: 'delayed-purge', load: async () => signer });
    const result = purgeEffect(f.ledger, f.receipt.effectId, f.options);
    const rejected = expect(result).rejects.toMatchObject({ reason: 'purge-source-drift' });
    await entered.promise;
    await recordReconciled(h.ledger({ writer: 'writer-c' }), f.receipt.effectId, present());
    resume.resolve(); await rejected;
    expect(f.bytes()).toEqual(f.before); expect(f.index()).toEqual(f.indexBefore);
    expect(await readPurgePlan(f.paths)).toBeNull();
  });

  it.each(['rename', 'fsync'] as const)('reports exact %s publication and resumes without signing', async mode => {
    const f = await fixture(), replace = store.replaceFile;
    vi.spyOn(store, 'replaceFile').mockImplementation(async (directory, file, contents) => {
      if (file === store.segmentFile(f.paths, 'writer-b')) {
        if (mode === 'fsync') await replace(directory, file, contents);
        throw new Error('injected publication failure');
      }
      return replace(directory, file, contents);
    });
    await expect(purgeEffect(f.ledger, f.receipt.effectId, f.options)).rejects.toMatchObject({ code: 'purge-partial', exitCode: 1,
      changed: mode === 'rename' ? ['writer-a'] : f.writers, pending: mode === 'rename' ? ['writer-b'] : [] });
    expect(statSync(join(f.paths.root, 'retention.json')).mode & 0o777).toBe(0o600);
    expect((await verifyLedger(f.ledger)).warnings).toContain(`purge-pending:${f.receipt.effectId}`);
    await expect(purgeEffect(f.ledger, f.receipt.effectId, f.options)).rejects.toMatchObject({ reason: 'purge-pending' });
    vi.restoreAllMocks();
    const load = vi.fn(async (): Promise<LedgerSigner> => { throw new Error('retry must not load a signer'); });
    f.ledger.useSignerProvider({ name: 'refusing', load });
    expect(await purgeEffect(f.ledger, f.receipt.effectId, { ...f.options, retry: true })).toMatchObject({ tombstoned: 2 });
    expect(load).not.toHaveBeenCalled();
    expect((await verifyLedger(f.ledger)).ok).toBe(true); expect(f.index()).toEqual(f.indexBefore);
    const hashes = (bytes: string[]) => bytes.map(raw => raw.trim().split('\n').map(line => JSON.parse(line).recordHash));
    expect(hashes(f.bytes())).toEqual(hashes(f.before));
    expect(await readPurgePlan(f.paths)).toBeNull();
  });

  it('refuses drift on explicit retry without overwriting a segment', async () => {
    const f = await fixture(), replace = store.replaceFile;
    vi.spyOn(store, 'replaceFile').mockImplementation(async (directory, file, contents) => {
      if (file === store.segmentFile(f.paths, 'writer-b')) throw new Error('injected rename failure');
      return replace(directory, file, contents);
    });
    await expect(purgeEffect(f.ledger, f.receipt.effectId, f.options)).rejects.toMatchObject({ code: 'purge-partial' });
    vi.restoreAllMocks();
    const file = store.segmentFile(f.paths, 'writer-b'); writeFileSync(file, f.before[1] + '\n');
    const drifted = f.bytes();
    await expect(purgeEffect(f.ledger, f.receipt.effectId, { ...f.options, retry: true })).rejects.toMatchObject({ code: 'purge-partial', changed: ['writer-a'], pending: ['writer-b'], drift: ['writer-b'] });
    expect(f.bytes()).toEqual(drifted);
  });
});
