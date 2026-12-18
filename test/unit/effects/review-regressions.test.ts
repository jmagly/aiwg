// Security review regressions for commit boundaries, retention preimages and publication guards.
import { chmodSync, existsSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LedgerSigningKey, staticKeyProvider } from '../../../src/effects/keys.js';
import { recordIntent, recordOutcome, rotateKey, initLedgerKeyring } from '../../../src/effects/ledger.js';
import { rotateKeyring } from '../../../src/effects/keyring.js';
import { decodeSegmentLine, signSegmentLine } from '../../../src/effects/records.js';
import { writeCheckpoint } from '../../../src/effects/checkpoint.js';
import { purgeEffect } from '../../../src/effects/lifecycle.js';
import { purgePlanDigest, readPurgePlan, type PurgePlan } from '../../../src/effects/purge-progress.js';
import { verifyLedger } from '../../../src/effects/verify.js';
import { sha256Digest } from '../../../src/effects/identity.js';
import { DECISION_LIFECYCLE_SURFACES, DECISION_LIFECYCLE_VERSION, type DecisionLifecyclePolicy } from '../../../src/decision/lifecycle.js';
import * as store from '../../../src/effects/store.js';
import * as protectedFiles from '../../../src/storage/protected-files.js';
import * as signing from '../../../src/effects/signing-state.js';
import { harness, comment, present, testKey, type Harness } from './helpers.js';

let h: Harness;
beforeEach(() => { h = harness(); });
afterEach(() => { vi.restoreAllMocks(); h.cleanup(); });
const lifecycle: DecisionLifecyclePolicy = { version: DECISION_LIFECYCLE_VERSION,
  surfaces: Object.fromEntries(DECISION_LIFECYCLE_SURFACES.map(surface => [surface, { classification: 'restricted', accessScopes: ['effect-ledger'],
    retentionMs: 1, export: 'denied', deletion: 'tombstone', backup: 'expire-with-primary' }])) as DecisionLifecyclePolicy['surfaces'] };
const options = { lifecycle };
function decoded(text: string) {
  const value = decodeSegmentLine(text);
  if ('failure' in value) throw new Error(value.failure);
  return value;
}
async function fixture() {
  const ledger = h.ledger(), receipt = await recordIntent(ledger, comment(1));
  await recordOutcome(h.ledger({ writer: 'writer-b' }), receipt.effectId, { phase: 'completed', payloadDigest: receipt.payloadDigest, verification: present() });
  await recordIntent(ledger, comment(2)); // Non-target record sharing the first writer.
  h.clock.advance(2000);
  const paths = ledger.paths(), manifest = join(paths.root, 'retention.json');
  const bytes = () => ['writer-a', 'writer-b'].map(writer => readFileSync(store.segmentFile(paths, writer), 'utf8'));
  const before = bytes();
  async function stage() {
    let plan!: PurgePlan;
    const replace = store.replaceFile;
    const spy = vi.spyOn(store, 'replaceFile').mockImplementation(async (directory, file, contents) => {
      if (file === store.segmentFile(paths, 'writer-a')) { plan = (await readPurgePlan(paths))!; throw new Error('before first rename'); }
      return replace(directory, file, contents);
    });
    await expect(purgeEffect(ledger, receipt.effectId, options)).rejects.toMatchObject({ code: 'purge-refused' });
    spy.mockRestore();
    expect(existsSync(manifest)).toBe(false);
    return plan;
  }
  function save(plan: PurgePlan) {
    for (const row of plan.writers) row.newDigest = sha256Digest(row.contents);
    plan.digest = purgePlanDigest(plan);
    writeFileSync(manifest, JSON.stringify(plan), { mode: 0o600 });
  }
  return { ledger, receipt, paths, manifest, bytes, before, stage, save };
}

describe('append commit and repair', () => {
  it('refuses rotation at the final preclaim recheck without leaving a claim or stale pending line', async () => {
    const ledger = h.ledger(); await initLedgerKeyring(ledger);
    h.clock.advance(1000);
    const write = store.writePending;
    const spy = vi.spyOn(store, 'writePending').mockImplementation(async (...args) => {
      await write(...args);
      await rotateKey(h.ledger(), staticKeyProvider(testKey('b')), { effectiveAt: ledger.now() });
    });
    await expect(recordIntent(ledger, comment(1))).rejects.toMatchObject({ reason: 'signing-keyring-changed' });
    spy.mockRestore();
    expect(readdirSync(ledger.paths().index)).toEqual([]);
    expect(await store.readPending(ledger.paths(), ledger.writer)).toBeNull();
    ledger.useKeyProvider(staticKeyProvider(testKey('b')));
    await recordIntent(ledger, comment(2));
    expect((await verifyLedger(ledger)).ok).toBe(true);
    expect(readFileSync(store.segmentFile(ledger.paths(), ledger.writer), 'utf8').trim().split('\n')).toHaveLength(1);
  });
  it('does not run a signing refusal after the index claim commits', async () => {
    const ledger = h.ledger(); await initLedgerKeyring(ledger);
    const claim = store.claimIndex;
    vi.spyOn(store, 'claimIndex').mockImplementation(async (...args) => {
      const result = await claim(...args);
      vi.spyOn(signing, 'assertSigningState').mockRejectedValue(new Error('too late to refuse'));
      return result;
    });
    await recordIntent(ledger, comment(1));
    expect((await verifyLedger(ledger)).ok).toBe(true);
  });
  it('cleans a losing writer pending file without publishing it or blocking its next append', async () => {
    const ledger = h.ledger(), winner = h.ledger({ writer: 'writer-b' });
    await recordIntent(winner, comment(1));
    const line = decoded(readFileSync(store.segmentFile(winner.paths(), winner.writer), 'utf8').trim());
    line.statement.predicate.writer = ledger.writer;
    const pending = await signSegmentLine(line.statement, new LedgerSigningKey(testKey('a')));
    await store.writePending(ledger.paths(), ledger.writer, { indexName: readdirSync(ledger.paths().index)[0], line: pending });
    await recordIntent(ledger, comment(2));
    expect(await store.readPending(ledger.paths(), ledger.writer)).toBeNull();
    expect((await verifyLedger(ledger)).ok).toBe(true);
    expect(readFileSync(store.segmentFile(ledger.paths(), ledger.writer), 'utf8').trim().split('\n')).toHaveLength(1);
  });
  it.each(['window', 'signature', 'chain'] as const)('preserves invalid pending %s evidence without publishing it', async mode => {
    const ledger = h.ledger(); await initLedgerKeyring(ledger); h.clock.advance(1000);
    if (mode === 'chain') await recordIntent(ledger, comment(0));
    const append = vi.spyOn(store, 'appendSegmentLine').mockRejectedValue(new Error('I/O after claim'));
    await expect(recordIntent(ledger, comment(1))).rejects.toThrow('I/O after claim'); append.mockRestore();
    const pending = (await store.readPending(ledger.paths(), ledger.writer))!;
    if (mode === 'window') {
      await rotateKey(h.ledger(), staticKeyProvider(testKey('b')), { effectiveAt: ledger.now() });
      ledger.useKeyProvider(staticKeyProvider(testKey('b')));
    } else {
      const line = decoded(JSON.stringify(pending.line));
      if (mode === 'signature') pending.line.envelope.signatures[0].sig = Buffer.alloc(64).toString('base64');
      else {
        line.statement.predicate.prev = `sha256:${'f'.repeat(64)}`;
        pending.line = await signSegmentLine(line.statement, new LedgerSigningKey(testKey('a')));
      }
      await store.writePending(ledger.paths(), ledger.writer, pending);
    }
    const evidence = await store.readPending(ledger.paths(), ledger.writer);
    await expect(recordIntent(ledger, comment(2))).rejects.toMatchObject({ reason: `pending-line-${mode === 'window' ? 'key-window' : mode === 'chain' ? 'chain-broken' : 'signature-invalid'}` });
    expect(await store.readPending(ledger.paths(), ledger.writer)).toEqual(evidence);
    const raw = existsSync(store.segmentFile(ledger.paths(), ledger.writer)) ? readFileSync(store.segmentFile(ledger.paths(), ledger.writer), 'utf8') : '';
    expect(raw.trim().split('\n').filter(Boolean)).toHaveLength(mode === 'chain' ? 1 : 0);
  });
});

describe('pending repair index state', () => {
  it('keeps pending evidence when the committed index entry is malformed', async () => {
    const ledger = h.ledger(); await initLedgerKeyring(ledger); h.clock.advance(1000);
    const append = vi.spyOn(store, 'appendSegmentLine').mockRejectedValue(new Error('I/O after claim'));
    await expect(recordIntent(ledger, comment(1))).rejects.toThrow('I/O after claim'); append.mockRestore();
    const pending = (await store.readPending(ledger.paths(), ledger.writer))!;
    writeFileSync(join(ledger.paths().index, pending.indexName), '{not json');
    await expect(recordIntent(ledger, comment(2))).rejects.toMatchObject({ reason: 'index-entry-malformed' });
    expect(await store.readPending(ledger.paths(), ledger.writer)).toEqual(pending);
  });
});

describe('retention retry validation', () => {
  it.each(['prefix', 'non-target', 'wrong-effect', 'foreign-key', 'signature'] as const)('refuses a forged %s manifest before any segment change', async mode => {
    const f = await fixture(), plan = await f.stage(), row = plan.writers[0];
    const lines = row.contents.trimEnd().split('\n');
    if (mode === 'prefix') row.contents = `${lines[0]}\n`;
    else if (mode === 'non-target') {
      const line = decoded(lines[1]); line.statement.predicate.payloadDigest = `sha256:${'d'.repeat(64)}`;
      lines[1] = JSON.stringify(await signSegmentLine(line.statement, new LedgerSigningKey(testKey('a'))));
      row.contents = `${lines.join('\n')}\n`;
    }
    else {
      const line = decoded(lines[0]), key = new LedgerSigningKey(testKey(mode === 'foreign-key' ? 'b' : 'a'));
      if (mode === 'wrong-effect') {
        line.statement.predicate.effectId = 'eff1_' + 'e'.repeat(51) + 'a';
        line.statement.subject[0].name = `aiwg-effect:${line.statement.predicate.effectId}`;
      }
      const forged = await signSegmentLine(line.statement, key, line.line.recordHash);
      if (mode === 'foreign-key') { plan.key = { keyid: key.keyid, publicKey: key.publicKey }; plan.keyring = await rotateKeyring(plan.keyring, new LedgerSigningKey(testKey('a')), key, f.ledger.now()); }
      if (mode === 'signature') forged.envelope.signatures[0].sig = Buffer.alloc(64).toString('base64');
      lines[0] = JSON.stringify(forged); row.contents = `${lines.join('\n')}\n`;
    }
    f.save(plan);
    await expect(purgeEffect(f.ledger, f.receipt.effectId, { ...options, retry: true })).rejects.toMatchObject({ code: 'integrity' });
    expect(f.bytes()).toEqual(f.before);
    expect((await verifyLedger(f.ledger)).ok).toBe(true);
  });
  it('computes retry counts from checked records rather than the manifest result', async () => {
    const f = await fixture(), plan = await f.stage();
    plan.result.tombstoned = 999; plan.result.alreadyTombstoned = 999; f.save(plan);
    expect(await purgeEffect(f.ledger, f.receipt.effectId, { ...options, retry: true })).toMatchObject({ tombstoned: 2, alreadyTombstoned: 0 });
    expect((await verifyLedger(f.ledger)).ok).toBe(true);
  });
  it.each(['symlink', 'mode'] as const)('refuses a %s manifest from the opened handle', async mode => {
    const f = await fixture(), plan = await f.stage();
    f.save(plan);
    if (mode === 'mode') chmodSync(f.manifest, 0o644);
    else {
      const target = join(f.paths.root, 'manifest-target.json');
      writeFileSync(target, readFileSync(f.manifest), { mode: 0o600 });
      const { unlinkSync } = await import('node:fs'); unlinkSync(f.manifest); symlinkSync(target, f.manifest);
    }
    await expect(purgeEffect(f.ledger, f.receipt.effectId, { ...options, retry: true })).rejects.toMatchObject({ reason: 'purge-plan-permissions' });
    expect(f.bytes()).toEqual(f.before);
  });
  it('removes a manifest after zero changes but retains it after a first successful rename', async () => {
    const f = await fixture(); await f.stage(); expect(existsSync(f.manifest)).toBe(false);
    const replace = store.replaceFile;
    vi.spyOn(store, 'replaceFile').mockImplementation(async (directory, file, contents) => {
      if (file === store.segmentFile(f.paths, 'writer-b')) throw new Error('second rename');
      return replace(directory, file, contents);
    });
    await expect(purgeEffect(f.ledger, f.receipt.effectId, options)).rejects.toMatchObject({ code: 'purge-partial', changed: ['writer-a'], pending: ['writer-b'] });
    expect(existsSync(f.manifest)).toBe(true);
  });
  it('keeps partial evidence when a completed writer later drifts before retry', async () => {
    const f = await fixture();
    const replace = store.replaceFile;
    const spy = vi.spyOn(store, 'replaceFile').mockImplementation(async (directory, file, contents) => {
      if (file === store.segmentFile(f.paths, 'writer-b')) throw new Error('second rename');
      return replace(directory, file, contents);
    });
    await expect(purgeEffect(f.ledger, f.receipt.effectId, options)).rejects.toMatchObject({ code: 'purge-partial', changed: ['writer-a'], pending: ['writer-b'] });
    spy.mockRestore();
    await recordIntent(f.ledger, comment(3)); // Ordinary append moves writer-a off its staged digest.
    await expect(purgeEffect(f.ledger, f.receipt.effectId, { ...options, retry: true })).rejects.toMatchObject({ code: 'purge-partial', changed: ['writer-a'], pending: ['writer-b'] });
    expect(existsSync(f.manifest)).toBe(true);
  });
  it('moves a refused retry manifest aside instead of deleting it', async () => {
    const f = await fixture(), plan = await f.stage();
    plan.writers[0].contents = `${plan.writers[0].contents.trimEnd().split('\n')[0]}\n`; f.save(plan);
    const rejected = () => readdirSync(f.paths.root).filter(name => name.startsWith('retention.rejected-'));
    const before = rejected(); // The staging refusal already set its own plan aside.
    await expect(purgeEffect(f.ledger, f.receipt.effectId, { ...options, retry: true })).rejects.toMatchObject({ code: 'integrity' });
    expect(existsSync(f.manifest)).toBe(false);
    const added = rejected().filter(name => !before.includes(name));
    expect(added).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(f.paths.root, added[0]), 'utf8')).digest).toBe(plan.digest);
    expect(f.bytes()).toEqual(f.before);
  });
  it('refuses a tombstone signed by another ring key that was valid for the original record', async () => {
    const f = await fixture();
    await rotateKey(h.ledger(), staticKeyProvider(testKey('b')), { effectiveAt: f.ledger.now() });
    f.ledger.useKeyProvider(staticKeyProvider(testKey('b')));
    const plan = await f.stage(), row = plan.writers[0], lines = row.contents.trimEnd().split('\n');
    const staged = decoded(lines[0]);
    expect(staged.statement.predicate.phase).toBe('tombstone');
    // purgedAt is the one free field: backdate it into key a's window so only the plan-key check can refuse.
    staged.statement.predicate.tombstone!.purgedAt = staged.statement.predicate.recordedAt;
    lines[0] = JSON.stringify(await signSegmentLine(staged.statement, new LedgerSigningKey(testKey('a')), staged.line.recordHash));
    row.contents = `${lines.join('\n')}\n`; f.save(plan);
    await expect(purgeEffect(f.ledger, f.receipt.effectId, { ...options, retry: true })).rejects.toMatchObject({ code: 'integrity' });
    expect(f.bytes()).toEqual(f.before);
  });
});

describe('publication rechecks', () => {
  it('purge stops after the first tombstone if rotation completes during that sign', async () => {
    const f = await fixture(), key = new LedgerSigningKey(testKey('a'));
    const sign = vi.fn(async (bytes: Uint8Array) => {
      const result = key.sign(bytes);
      h.clock.advance(1000); await rotateKey(h.ledger(), staticKeyProvider(testKey('b')));
      return result;
    });
    f.ledger.useSignerProvider({ name: 'rotating', load: async () => ({ ...key, keyid: key.keyid, publicKey: key.publicKey,
      algorithm: key.algorithm, interaction: key.interaction, maxMessageBytes: key.maxMessageBytes, sign, dispose: async () => {} }) });
    await expect(purgeEffect(f.ledger, f.receipt.effectId, options)).rejects.toMatchObject({ reason: 'signing-keyring-changed' });
    expect(sign).toHaveBeenCalledTimes(1); expect(f.bytes()).toEqual(f.before);
  });
  it.each(['ring', 'host'] as const)('purge checks %s again after staging and before its first rename', async mode => {
    const f = await fixture(), publish = protectedFiles.publishExclusive;
    vi.spyOn(protectedFiles, 'publishExclusive').mockImplementation(async (...args) => {
      const result = await publish(...args);
      if (args[1] === f.manifest) {
        if (mode === 'ring') { h.clock.advance(1000); await rotateKey(h.ledger(), staticKeyProvider(testKey('b'))); }
        else vi.spyOn(signing, 'signingHostDigest').mockReturnValue(`sha256:${'f'.repeat(64)}`);
      }
      return result;
    });
    await expect(purgeEffect(f.ledger, f.receipt.effectId, options)).rejects.toMatchObject({ reason: mode === 'ring' ? 'signing-keyring-changed' : 'purge-host-drift' });
    expect(f.bytes()).toEqual(f.before); expect(existsSync(f.manifest)).toBe(false);
  });
  it('checkpoint refuses a signature completed after rotation before publishing to either sink', async () => {
    const ledger = h.ledger(); await recordIntent(ledger, comment(1));
    const key = new LedgerSigningKey(testKey('a'));
    ledger.useSignerProvider({ name: 'rotating-checkpoint', load: async () => ({ keyid: key.keyid, publicKey: key.publicKey,
      algorithm: key.algorithm, interaction: key.interaction, maxMessageBytes: key.maxMessageBytes,
      sign: async bytes => { const signed = key.sign(bytes); h.clock.advance(1000); await rotateKey(h.ledger(), staticKeyProvider(testKey('b'))); return signed; }, dispose: async () => {} }) });
    await expect(writeCheckpoint(ledger)).rejects.toMatchObject({ reason: 'signing-keyring-changed' });
    expect(h.sink.published).toEqual([]); expect(readdirSync(ledger.paths().checkpoints)).toEqual([]);
  });
  it('checkpoint completes local persistence after the sink commit even if rotation follows publication', async () => {
    const ledger = h.ledger(); await recordIntent(ledger, comment(1));
    const publish = h.sink.publish;
    vi.spyOn(h.sink, 'publish').mockImplementation(async checkpoint => {
      const receipt = await publish(checkpoint);
      h.clock.advance(1000); await rotateKey(h.ledger(), staticKeyProvider(testKey('b')));
      return receipt;
    });
    await writeCheckpoint(ledger);
    expect(h.sink.published).toHaveLength(1); expect(readdirSync(ledger.paths().checkpoints)).toHaveLength(1);
  });
});
