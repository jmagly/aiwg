import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
import { runtime } from '../../../../src/effects/host-registry/runtime.mjs';
import { readRegistry } from '../../../../src/effects/host-registry/store.mjs';
import { writeRegistryTransaction, resumeRegistryTransaction } from '../../../../src/effects/host-registry/transaction.mjs';
import { digest } from '../../../../src/effects/host-registry/files.mjs';
import { canonicalBytes } from '../../../../src/effects/host-registry/json.mjs';
const read = (file: string) => JSON.parse(fs.readFileSync(new URL(`../../../fixtures/host-registry/schema/${file}`, import.meta.url), 'utf8'));
let home: string, security: string, registryPath: string, restore: () => void;
beforeEach(() => {
  home = fs.mkdtempSync(join(tmpdir(), 'registry-tx-')); restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  security = join(home, '.config/aiwg/security'); fs.mkdirSync(security, { recursive: true, mode: 0o700 });
  registryPath = join(security, 'key-registry.json'); fs.writeFileSync(registryPath, canonicalBytes(read('valid-empty.json')), { mode: 0o600 });
});
afterEach(() => { restore(); fs.rmSync(home, { recursive: true, force: true }); });
function transaction(withFile = false) {
  const before = read('valid-empty.json'), registry = { ...before, revision: 2 };
  const journal = read('valid-journal-shape-only.json');
  const id = `tx-${randomUUID()}`;
  journal.id = id; journal.operation = 'register'; journal.acceptedBefore = null; journal.acceptedAfter = null;
  journal.registryBefore = digest(canonicalBytes(before)); journal.registryAfter = digest(canonicalBytes(registry));
  Object.assign(journal.plan, { operation: 'register', registryBefore: journal.registryBefore, registryAfter: journal.registryAfter, acceptedBefore: null, acceptedAfter: null, attemptId: randomUUID() });
  journal.authorization.planDigest = digest(Buffer.from(canonicalBytes(journal.plan).toString().trimEnd()));
  journal.files = [];
  const live = join(home, 'project/.aiwg/security/artifact-trust-root.json');
  if (withFile) {
    fs.mkdirSync(join(live, '..'), { recursive: true, mode: 0o700 }); fs.writeFileSync(live, 'old', { mode: 0o600 });
    journal.files = [{ path: live, beforeDigest: digest(Buffer.from('old')), afterDigest: digest(Buffer.from('new')),
      beforeCopy: join(security, 'transactions', id, 'root-before'), afterCopy: join(security, 'transactions', id, 'root-after') }];
  }
  journal.plan.publications = journal.files.map(({ path, beforeDigest, afterDigest }: any) => ({ path, beforeDigest, afterDigest }));
  journal.authorization.planDigest = digest(Buffer.from(canonicalBytes(journal.plan).toString().trimEnd()));
  return { registry, journal, live, env: {}, recheck: async () => {}, withProjectLocks: async (callback: () => Promise<any>) => callback(), snapshotFiles: async () => {
    if (withFile) { fs.writeFileSync(journal.files[0].beforeCopy, 'old', { mode: 0o600 }); fs.writeFileSync(journal.files[0].afterCopy, 'new', { mode: 0o600 }); }
  } };
}
describe('registry-last journal and explicit recovery', () => {
  it('commits registry-only CAS, preserves private snapshots and removes journal', async () => {
    const tx = transaction();
    expect(await writeRegistryTransaction(tx)).toEqual({ digest: tx.journal.registryAfter, revision: 2 });
    expect((await readRegistry()).registry.revision).toBe(2);
    expect(fs.existsSync(join(security, 'transaction.json'))).toBe(false);
    expect(fs.statSync(join(security, 'transactions', tx.journal.id, 'registry-after.json')).mode & 0o777).toBe(0o600);
  });
  it('rejects a file publication changed outside the authorized plan', async () => {
    const tx = transaction(true); tx.journal.files[0].afterDigest = `sha256:${'f'.repeat(64)}`;
    await expect(writeRegistryTransaction(tx)).rejects.toMatchObject({ code: 'HOST_TRANSACTION_PLAN_CONFLICT' });
    expect(fs.readFileSync(tx.live, 'utf8')).toBe('old');
  });
  it('refuses stale digest and stale revision before snapshots or journal', async () => {
    const tx = transaction(); tx.journal.registryBefore = `sha256:${'f'.repeat(64)}`;
    await expect(writeRegistryTransaction(tx)).rejects.toMatchObject({ code: 'HOST_TRANSACTION_PLAN_CONFLICT' });
    expect(fs.readdirSync(security)).toEqual(['key-registry.json']);
  });
  it('retains Jev guards across provider removal', async () => {
    const tx = transaction();
    const before = read('valid-empty.json'); before.jevRefusals = [{ kind: 'kv-path', origin: 'https://vault.example', mount: 'kv', path: 'signing/key' }];
    fs.writeFileSync(registryPath, canonicalBytes(before));
    await expect(writeRegistryTransaction(tx)).rejects.toMatchObject({ code: 'JEV_GUARD_REMOVAL_REFUSED' });
  });
  it.each(['before-registry', 'after-registry'])('crash %s leaves authority blocked; exact resume commits without a second receipt', async point => {
    const tx = transaction(true), previous = runtime.fs;
    let failed = false;
    runtime.fs = { ...previous, renameSync(from: string, to: string) {
      if (!failed && ((point === 'before-registry' && to === registryPath) || (point === 'after-registry' && to === join(security, 'transaction.json') && fs.readFileSync(from, 'utf8').includes('"phase":"committed"')))) {
        failed = true; throw new Error('synthetic crash');
      }
      return previous.renameSync(from, to);
    } };
    await expect(writeRegistryTransaction(tx)).rejects.toThrow('synthetic crash');
    expect(fs.readFileSync(tx.live, 'utf8')).toBe('new');
    await expect(readRegistry()).rejects.toMatchObject({ code: 'HOST_TRANSACTION_PENDING' });
    runtime.fs = previous;
    expect(await resumeRegistryTransaction({ ...tx, id: tx.journal.id })).toEqual({ committed: true });
    expect((await readRegistry()).registry.revision).toBe(2);
  });
  it('allows exact precommit restoration and never rolls back committed acceptance', async () => {
    const tx = transaction(true), previous = runtime.fs;
    runtime.fs = { ...previous, renameSync(from: string, to: string) { if (to === registryPath) throw new Error('crash'); return previous.renameSync(from, to); } };
    await expect(writeRegistryTransaction(tx)).rejects.toThrow('crash'); runtime.fs = previous;
    expect(await resumeRegistryTransaction({ ...tx, id: tx.journal.id, restoreBeforeCommit: true })).toEqual({ committed: false });
    expect(fs.readFileSync(tx.live, 'utf8')).toBe('old');
    expect((await readRegistry()).registry.revision).toBe(1);
  });
});

describe('A7 archive deletion', () => {
  function archiveTransaction() {
    const tx = transaction(true);
    const original = tx.journal.files[0];
    const archive = join(tx.live, '..', 'trust-archive', tx.journal.id, 'artifact-trust-root.json');
    fs.mkdirSync(join(archive, '..'), { recursive: true, mode: 0o700 });
    tx.journal.files = [
      { path: archive, beforeDigest: null, beforeCopy: null, afterDigest: original.beforeDigest, afterCopy: original.beforeCopy },
      { ...original, afterDigest: null, afterCopy: null },
    ];
    tx.journal.plan.publications = tx.journal.files.map(({ path, beforeDigest, afterDigest }: any) => ({ path, beforeDigest, afterDigest }));
    tx.journal.authorization.planDigest = digest(Buffer.from(canonicalBytes(tx.journal.plan).toString().trimEnd()));
    tx.snapshotFiles = async () => { fs.writeFileSync(original.beforeCopy, 'old', { mode: 0o600 }); };
    return { tx, archive };
  }
  it('publishes the archive before deleting the original', async () => {
    const { tx, archive } = archiveTransaction();
    await writeRegistryTransaction(tx);
    expect(fs.existsSync(tx.live)).toBe(false);
    expect(fs.readFileSync(archive, 'utf8')).toBe('old');
  });
  it.each(['archive', 'deleted', 'prepared'])('SIGKILL at %s retains archive-before-delete and exact recovery', async point => {
    const { spawnSync } = await import('node:child_process');
    const { tx, archive } = archiveTransaction();
    const copy = tx.journal.files[1].beforeCopy;
    const input = join(home, 'archive-input.json');
    fs.writeFileSync(input, JSON.stringify({ registry: tx.registry, journal: tx.journal, archivePath: archive, originalPath: tx.live, snapshotContents: { [copy]: 'old' } }), { mode: 0o600 });
    const child = spawnSync(process.execPath, [new URL('../../../fixtures/host-registry/transaction-crash.mjs', import.meta.url).pathname, home, input, point], { env: {}, cwd: home, timeout: 15000, encoding: 'utf8' });
    expect(child.stderr).toBe(''); expect(child.signal).toBe('SIGKILL');
    if (point === 'prepared') {
      await expect(resumeRegistryTransaction({ ...tx, id: tx.journal.id })).rejects.toThrow(tx.live);
      await expect(resumeRegistryTransaction({ ...tx, id: tx.journal.id })).rejects.toThrow(archive);
      await resumeRegistryTransaction({ ...tx, id: tx.journal.id, restoreBeforeCommit: true });
      expect(fs.readFileSync(tx.live, 'utf8')).toBe('old'); expect((await readRegistry()).registry.revision).toBe(1);
    } else {
      await resumeRegistryTransaction({ ...tx, id: tx.journal.id });
      expect(fs.existsSync(tx.live)).toBe(false); expect(fs.readFileSync(archive, 'utf8')).toBe('old');
      expect((await readRegistry()).registry.revision).toBe(2);
    }
  });
  it('refuses a deletion without its exact preceding archive create', async () => {
    const { tx } = archiveTransaction(); tx.journal.files.shift(); tx.journal.plan.publications.shift(); tx.journal.authorization.planDigest = digest(Buffer.from(canonicalBytes(tx.journal.plan).toString().trimEnd()));
    await expect(writeRegistryTransaction(tx)).rejects.toMatchObject({ code: 'HOST_TRANSACTION_ARCHIVE_REQUIRED' });
    expect(fs.readFileSync(tx.live, 'utf8')).toBe('old');
  });
  it('resumes after archive publication and preserves the exact archived bytes', async () => {
    const { tx, archive } = archiveTransaction(), previous = runtime.fs;
    runtime.fs = { ...previous, unlinkSync(path: string) { if (path === tx.live) throw new Error('crash before deletion'); return previous.unlinkSync(path); } };
    await expect(writeRegistryTransaction(tx)).rejects.toThrow('crash before deletion'); runtime.fs = previous;
    expect(fs.readFileSync(archive, 'utf8')).toBe('old');
    await resumeRegistryTransaction({ ...tx, id: tx.journal.id });
    expect(fs.existsSync(tx.live)).toBe(false);
    expect((await readRegistry()).registry.revision).toBe(2);
  });
  it('refuses a changed archive on resume without deleting the original', async () => {
    const { tx, archive } = archiveTransaction(), previous = runtime.fs;
    runtime.fs = { ...previous, unlinkSync(path: string) { if (path === tx.live) throw new Error('crash'); return previous.unlinkSync(path); } };
    await expect(writeRegistryTransaction(tx)).rejects.toThrow('crash'); runtime.fs = previous;
    fs.writeFileSync(archive, 'changed');
    await expect(resumeRegistryTransaction({ ...tx, id: tx.journal.id })).rejects.toMatchObject({ code: 'HOST_TRANSACTION_ARCHIVE_INVALID' });
    expect(fs.readFileSync(tx.live, 'utf8')).toBe('old');
  });
  it('restores originals before removing archives on precommit rollback', async () => {
    const { tx, archive } = archiveTransaction(), previous = runtime.fs;
    runtime.fs = { ...previous, renameSync(from: string, to: string) { if (to === registryPath) throw new Error('crash'); return previous.renameSync(from, to); } };
    await expect(writeRegistryTransaction(tx)).rejects.toThrow('crash'); runtime.fs = previous;
    await resumeRegistryTransaction({ ...tx, id: tx.journal.id, restoreBeforeCommit: true });
    expect(fs.readFileSync(tx.live, 'utf8')).toBe('old');
    expect(fs.existsSync(archive)).toBe(false);
  });
});

describe('SIGKILL between every journal publication step', () => {
  it.each(['prepared', 'root', 'state', 'registry', 'committed', 'cleared'])('resumes %s with the exact frozen plan and no second receipt', async point => {
    const { spawnSync } = await import('node:child_process');
    const tx = transaction(true);
    const root = tx.journal.files[0];
    fs.writeFileSync(tx.live, 'old-root');
    const state = { path: join(tx.live, '..', 'artifact-trust-state.json'), beforeDigest: digest(Buffer.from('old-state')), afterDigest: digest(Buffer.from('new-state')),
      beforeCopy: join(root.beforeCopy, '..', 'state-before'), afterCopy: join(root.afterCopy, '..', 'state-after') };
    fs.writeFileSync(state.path, 'old-state', { mode: 0o600 });
    root.beforeDigest = digest(Buffer.from('old-root')); root.afterDigest = digest(Buffer.from('new-root'));
    tx.journal.files.push(state);
    tx.journal.plan.publications = tx.journal.files.map(({ path, beforeDigest, afterDigest }: any) => ({ path, beforeDigest, afterDigest }));
    tx.journal.authorization.planDigest = digest(Buffer.from(canonicalBytes(tx.journal.plan).toString().trimEnd()));
    const input = join(home, 'input.json'); fs.writeFileSync(input, JSON.stringify({ registry: tx.registry, journal: tx.journal }), { mode: 0o600 });
    const child = spawnSync(process.execPath, [new URL('../../../fixtures/host-registry/transaction-crash.mjs', import.meta.url).pathname, home, input, point],
      { env: {}, cwd: home, timeout: 15000, encoding: 'utf8' });
    expect(child.stderr).toBe(''); expect(child.signal).toBe('SIGKILL');
    expect(await resumeRegistryTransaction({ ...tx, id: tx.journal.id })).toEqual({ committed: true });
    expect(fs.readFileSync(tx.live, 'utf8')).toBe('new-root'); expect(fs.readFileSync(state.path, 'utf8')).toBe('new-state');
    expect((await readRegistry()).registry.revision).toBe(2);
    expect(fs.existsSync(join(security, 'transaction.json'))).toBe(false);
  });
});

describe('digest-bound discovery archive crash steps', () => {
  it.each([0, 1, 2, 3])('SIGKILL at discovered-state archive/deletion step %i preserves exact recovery', async index => {
    const { spawnSync } = await import('node:child_process');
    const tx = transaction(true), directory = join(security, 'transactions', tx.journal.id);
    const values = ['observed-state-a', 'observed-state-b'];
    const originals = values.map((text, i) => {
      const path = join(tx.live, '..', `external-state-${i}.json`); fs.writeFileSync(path, text, { mode: 0o600 });
      const digestValue = digest(Buffer.from(text)), copy = join(directory, `observed-${i}`);
      const archive = join(tx.live, '..', 'trust-archive', tx.journal.id, `${digestValue.slice(7)}-artifact-trust-state.json`);
      fs.mkdirSync(join(archive, '..'), { recursive: true, mode: 0o700 });
      return { path, digest: digestValue, copy, archive, text };
    });
    tx.journal.files = originals.flatMap(file => [
      { path: file.archive, beforeDigest: null, beforeCopy: null, afterDigest: file.digest, afterCopy: file.copy },
      { path: file.path, beforeDigest: file.digest, beforeCopy: file.copy, afterDigest: null, afterCopy: null },
    ]);
    tx.journal.plan.publications = tx.journal.files.map(({ path, beforeDigest, afterDigest }: any) => ({ path, beforeDigest, afterDigest }));
    tx.journal.authorization.planDigest = digest(Buffer.from(canonicalBytes(tx.journal.plan).toString().trimEnd()));
    const file = tx.journal.files[index], input = join(home, 'discovery-crash.json');
    fs.writeFileSync(input, JSON.stringify({ registry: tx.registry, journal: tx.journal,
      archivePath: file.path, originalPath: file.path, snapshotContents: Object.fromEntries(originals.map(f => [f.copy, f.text])) }), { mode: 0o600 });
    const child = spawnSync(process.execPath, [new URL('../../../fixtures/host-registry/transaction-crash.mjs', import.meta.url).pathname,
      home, input, index % 2 === 0 ? 'archive' : 'deleted'], { env: {}, cwd: home, timeout: 15000, encoding: 'utf8' });
    expect(child.stderr).toBe(''); expect(child.signal).toBe('SIGKILL');
    // A7 refuses forward deletion when a later archive create was not yet published; exact restore remains available.
    if (index < 2) {
      await expect(resumeRegistryTransaction({ ...tx, id: tx.journal.id })).rejects.toThrow('ARCHIVE_INVALID');
      await resumeRegistryTransaction({ ...tx, id: tx.journal.id, restoreBeforeCommit: true });
      for (const file of originals) expect(fs.readFileSync(file.path, 'utf8')).toBe(file.text);
    } else {
      await resumeRegistryTransaction({ ...tx, id: tx.journal.id });
      for (const file of originals) { expect(fs.existsSync(file.path)).toBe(false); expect(fs.readFileSync(file.archive, 'utf8')).toBe(file.text); }
    }
  });
});

describe('A1 approved frozen recovery authority', () => {
  it('resume refuses when the live journal differs from the frozen approved journal', async () => {
    const tx = transaction(true), previous = runtime.fs;
    runtime.fs = { ...previous, renameSync(from: string, to: string) {
      if (to === tx.live) throw new Error('crash before write');
      return previous.renameSync(from, to);
    } };
    await expect(writeRegistryTransaction(tx)).rejects.toThrow('crash before write'); runtime.fs = previous;
    const liveJournal = join(security, 'transaction.json');
    const tampered = JSON.parse(fs.readFileSync(liveJournal, 'utf8'));
    tampered.files = [];
    fs.writeFileSync(liveJournal, canonicalBytes(tampered));
    await expect(resumeRegistryTransaction({ ...tx, id: tx.journal.id })).rejects.toThrow('HOST_TRANSACTION_FROZEN_MISMATCH');
    expect(fs.readFileSync(tx.live, 'utf8')).toBe('old');
    expect((JSON.parse(fs.readFileSync(registryPath, 'utf8'))).revision).toBe(1);
  });
  it('refuses traversal in publication paths before snapshots or mutation', async () => {
    const tx = transaction(true);
    tx.journal.files[0].path = `${security}/../unapproved.json`;
    tx.journal.plan.publications[0].path = tx.journal.files[0].path;
    tx.journal.authorization.planDigest = digest(Buffer.from(canonicalBytes(tx.journal.plan).toString().trimEnd()));
    await expect(writeRegistryTransaction(tx)).rejects.toThrow('HOST_TRANSACTION_TARGET_INVALID');
  });
});
