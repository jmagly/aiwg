// Refusal cleanup keeps recovery authority through permission failures, partial removals and lock races.
import { afterEach, expect, it, vi } from 'vitest';
import { chmodSync, openSync, closeSync, existsSync, readFileSync, readdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pivQualificationFixture } from '../../fixtures/effects/piv-qualification.js';
import { bootstrapWorkspace } from '../../../tools/security/piv/qualification-workspace.mjs';
import { creationSnapshot } from '../../../tools/security/piv/qualification-creation.mjs';
import { withQualificationEnvironment } from '../../../src/effects/qualification-environment.js';
import { readJevRegistry } from '../../../src/effects/host-registry/store.mjs';
import * as store from '../../../src/effects/host-registry/store.mjs';
import * as operations from '../../../src/effects/host-registry/operation.js';
const state = vi.hoisted(() => ({ args: [] as string[], failRemoval: '', failUnlink: '' }));
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, unlinkSync: (path: string) => {
    if (path === state.failUnlink) throw Object.assign(new Error('injected unlink failure'), { code: 'EACCES' });
    return fs.unlinkSync(path);
  }, rmdirSync: (path: string, ...args: any[]) => {
    if (path === state.failRemoval) throw Object.assign(new Error('injected removal failure'), { code: 'EACCES' });
    return fs.rmdirSync(path, ...args);
  } };
});
vi.mock('../../../src/effects/hardware-terminal.js', () => ({ hardwareHelperArgs: () => state.args,
  openHardwareTerminal: () => { const fd = openSync('/dev/null', 'r+'); return { fd, pgid: 1, check() {}, watchExit() {}, close() { closeSync(fd); } }; } }));
let fixture: Awaited<ReturnType<typeof pivQualificationFixture>>;
const modes: string[] = [];
afterEach(() => {
  state.failRemoval = ''; state.failUnlink = '';
  for (const path of modes.splice(0)) if (existsSync(path)) chmodSync(path, 0o700);
  vi.restoreAllMocks(); vi.unstubAllEnvs(); fixture?.cleanup();
});
async function context(securityAbsent = false) {
  fixture = await pivQualificationFixture(state, { securityAbsent });
  return { options: fixture.options, dependencies: {} as any, account: { homedir: fixture.h.home },
    measured: { publicKey: fixture.f.record().publicSpkiDer }, modulePath: fixture.f.tool.path,
    report: { vectors: [] }, confirm: vi.fn(), interaction: fixture.dependencies.interaction } as any;
}
const run = (ctx: any) => withQualificationEnvironment(fixture.h.home, () => bootstrapWorkspace(ctx));
const listing = (ctx: any) => JSON.parse(readFileSync(join(ctx.staging, 'cleanup.json'), 'utf8'));
function expectRecovery(ctx: any) {
  for (const path of [ctx.ownership.routine.path, join(ctx.ownership.directory, 'workspace.json'), join(ctx.staging, 'creation-manifest.jsonl')]) {
    expect(existsSync(path), path).toBe(true);
    expect(listing(ctx).kept.some((entry: any) => entry.path === path), path).toBe(true);
  }
}
// Root ignores directory mode bits, so a 0500 parent cannot make cleanup fail (CI job containers run as root).
const rootIgnoresModeBits = process.getuid?.() === 0;
it.skipIf(rootIgnoresModeBits).each([true, false])('D5-01 retains the whole group with a 0500 workspace root (first install: %s)', async first => {
  const ctx = await context(first), interaction = ctx.interaction;
  let entries: any[], snapshots: any[], log: string;
  ctx.interaction = { confirm: async () => {
    log = readFileSync(join(ctx.staging, 'creation-manifest.jsonl'), 'utf8');
    entries = log.trim().split('\n').map(line => JSON.parse(line));
    snapshots = entries.map(entry => creationSnapshot(entry.path));
    chmodSync(ctx.options.workspace, 0o500); modes.push(ctx.options.workspace);
    throw new Error('OPERATOR_CONSENT_DECLINED');
  } };
  await expect(run(ctx)).rejects.toThrow('OPERATOR_CONSENT_DECLINED');
  expect(entries!.map(entry => creationSnapshot(entry.path))).toEqual(snapshots!);
  expect(readFileSync(join(ctx.staging, 'creation-manifest.jsonl'), 'utf8')).toBe(log!);
  expect(listing(ctx).removed).toEqual([]);
  expectRecovery(ctx);
  chmodSync(ctx.options.workspace, 0o700);
  const routine = ctx.ownership.routine, originalRun = ctx.staging;
  ctx.interaction = interaction;
  await run(ctx);
  expect(ctx.ownership.directory).toBe(originalRun);
  expect(ctx.ownership.routine).toEqual(routine);
  expect((await readJevRegistry())!.registry.providers.filter(p => p.id === routine.id)).toHaveLength(1);
});
it.skipIf(rootIgnoresModeBits)('D5-01 checks the pre-existing parent of the first-install security directory', async () => {
  const ctx = await context(true), parent = dirname(fixture.h.security), interaction = ctx.interaction;
  ctx.interaction = { confirm: async () => {
    chmodSync(parent, 0o500); modes.push(parent);
    throw new Error('OPERATOR_CONSENT_DECLINED');
  } };
  await expect(run(ctx)).rejects.toThrow('OPERATOR_CONSENT_DECLINED');
  expect(listing(ctx).removed).toEqual([]); expectRecovery(ctx);
  chmodSync(parent, 0o700); ctx.interaction = interaction;
  await run(ctx);
  expect((await readJevRegistry())!.registry.projects.some(p => p.id === ctx.bootstrapProjectId)).toBe(true);
});
it('D5-01 keeps the routine key and metadata after a middle-of-group removal failure, then resumes', async () => {
  const ctx = await context(), interaction = ctx.interaction;
  ctx.interaction = { confirm: async () => {
    state.failRemoval = join(ctx.options.workspace, '.git/objects');
    throw new Error('OPERATOR_CONSENT_DECLINED');
  } };
  await expect(run(ctx)).rejects.toThrow('OPERATOR_CONSENT_DECLINED');
  expect(listing(ctx).removed.length).toBeGreaterThan(0); expectRecovery(ctx);
  const routine = ctx.ownership.routine;
  state.failRemoval = ''; ctx.interaction = interaction;
  await run(ctx);
  expect(ctx.ownership.routine).toEqual(routine);
  expect(execFileSync('/usr/bin/git', ['-C', ctx.options.workspace, 'rev-parse', '--git-dir'], {
    encoding: 'utf8', timeout: 5000, env: { PATH: '/usr/bin:/bin', HOME: fixture.h.home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  }).trim()).toBe('.git');
  expect((await readJevRegistry())!.registry.projects.some(p => p.id === ctx.bootstrapProjectId)).toBe(true);
});
it('D5-02 tolerates another registry lock immediately after cleanup releases its own lock, then retries', async () => {
  const ctx = await context(true), lock = store.withRegistryLock;
  let injected = '';
  vi.spyOn(store, 'withRegistryLock').mockImplementation(async (paths, callback) => {
    let owner: Buffer | undefined;
    const result = await lock(paths, (check, held) => {
      if (callback.name === 'clean') owner = readFileSync(paths.lock);
      return callback(check, held);
    });
    if (owner) {
      writeFileSync(paths.lock, owner, { flag: 'wx', mode: 0o600 }); injected = paths.lock;
    }
    return result;
  });
  vi.spyOn(operations, 'commitOperation').mockRejectedValueOnce(new Error('OPERATOR_CONSENT_DECLINED'));
  await expect(run(ctx)).rejects.toThrow('OPERATOR_CONSENT_DECLINED');
  expect(injected).not.toBe(''); expect(existsSync(injected)).toBe(true);
  expect(existsSync(ctx.ownership.routine.path) || !existsSync(join(ctx.staging, 'workspace.json'))).toBe(true);
  expect(readdirSync(ctx.options.workspace)).toEqual([]);
  unlinkSync(injected); vi.mocked(store.withRegistryLock).mockRestore();
  await run(ctx);
  expect((await readJevRegistry())!.registry.projects.some(p => p.id === ctx.bootstrapProjectId)).toBe(true);
});
it.each(['key', 'workspace.json', 'creation-manifest.jsonl'])('D5-01 retains recovery when terminal %s unlink fails', async target => {
  const ctx = await context(), interaction = ctx.interaction;
  ctx.interaction = { confirm: async () => {
    state.failUnlink = target === 'key' ? ctx.ownership.routine.path : join(ctx.staging, target);
    throw new Error('OPERATOR_CONSENT_DECLINED');
  } };
  await expect(run(ctx)).rejects.toThrow('OPERATOR_CONSENT_DECLINED');
  expectRecovery(ctx);
  const routine = ctx.ownership.routine;
  state.failUnlink = ''; ctx.interaction = interaction;
  await run(ctx);
  expect(ctx.ownership.routine).toEqual(routine);
  expect((await readJevRegistry())!.registry.projects.some(p => p.id === ctx.bootstrapProjectId)).toBe(true);
});
