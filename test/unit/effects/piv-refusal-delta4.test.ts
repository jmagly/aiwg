// First-install refusal and changed Git metadata preserve the cleanup group's recovery contract.
import { afterEach, expect, it, vi } from 'vitest';
import { openSync, closeSync, existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { hostname } from 'node:os';
import { pivQualificationFixture } from '../../fixtures/effects/piv-qualification.js';
import { bootstrapWorkspace } from '../../../tools/security/piv/qualification-workspace.mjs';
import { creationSnapshot } from '../../../tools/security/piv/qualification-creation.mjs';
import { workspaceLease } from '../../../tools/security/piv/qualification-workspace-lock.mjs';
import { withQualificationEnvironment } from '../../../src/effects/qualification-environment.js';
import { directoryIdentity } from '../../../src/effects/host-registry/identity.mjs';
import { readJevRegistry } from '../../../src/effects/host-registry/store.mjs';
import * as store from '../../../src/effects/host-registry/store.mjs';
import * as operations from '../../../src/effects/host-registry/operation.js';
const state = vi.hoisted(() => ({ args: [] as string[] }));
vi.mock('../../../src/effects/hardware-terminal.js', () => ({ hardwareHelperArgs: () => state.args,
  openHardwareTerminal: () => { const fd = openSync('/dev/null', 'r+'); return { fd, pgid: 1, check() {}, watchExit() {}, close() { closeSync(fd); } }; } }));
let fixture: Awaited<ReturnType<typeof pivQualificationFixture>>;
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); fixture?.cleanup(); });
async function context(securityAbsent = false) {
  fixture = await pivQualificationFixture(state, { securityAbsent });
  return { options: fixture.options, dependencies: {} as any, account: { homedir: fixture.h.home },
    measured: { publicKey: fixture.f.record().publicSpkiDer }, modulePath: fixture.f.tool.path,
    report: { vectors: [] }, confirm: vi.fn(), interaction: fixture.dependencies.interaction } as any;
}
const run = (ctx: any) => withQualificationEnvironment(fixture.h.home, () => bootstrapWorkspace(ctx));
it('D4-03 removes every run-owned entry on first-install refusal, then retries successfully', async () => {
  const ctx = await context(true);
  expect(existsSync(fixture.h.security)).toBe(false);
  vi.spyOn(operations, 'commitOperation').mockRejectedValueOnce(new Error('OPERATOR_CONSENT_DECLINED'));
  await expect(run(ctx)).rejects.toThrow('OPERATOR_CONSENT_DECLINED');
  expect(readdirSync(fixture.options.workspace)).toEqual([]);
  expect(existsSync(ctx.ownership.routine.path)).toBe(false);
  expect(existsSync(ctx.staging)).toBe(false);
  expect(existsSync(fixture.h.security)).toBe(false);
  await run(ctx);
  expect((await readJevRegistry())!.registry.projects.some(p => p.id === ctx.bootstrapProjectId)).toBe(true);
});
it('D4-04 retains the complete group when HEAD changes and resumes with original evidence and key', async () => {
  const ctx = await context(), interaction = ctx.interaction;
  let entries: any[], snapshots: any[], log: string;
  ctx.interaction = { confirm: async () => {
    writeFileSync(join(ctx.options.workspace, '.git/HEAD'), 'ref: refs/heads/operator-recovery\n', { mode: 0o600 });
    log = readFileSync(join(ctx.staging, 'creation-manifest.jsonl'), 'utf8');
    entries = log.trim().split('\n').map(line => JSON.parse(line));
    snapshots = entries.map(entry => creationSnapshot(entry.path));
    throw new Error('OPERATOR_CONSENT_DECLINED');
  } };
  await expect(run(ctx)).rejects.toThrow('OPERATOR_CONSENT_DECLINED');
  expect(entries!.map(entry => creationSnapshot(entry.path))).toEqual(snapshots!);
  expect(readFileSync(join(ctx.staging, 'creation-manifest.jsonl'), 'utf8')).toBe(log!);
  const cleanup = JSON.parse(readFileSync(join(ctx.staging, 'cleanup.json'), 'utf8'));
  expect(cleanup.removed).toEqual([]);
  expect(new Set(cleanup.kept.map((entry: any) => entry.path))).toEqual(new Set([...entries!.map(entry => entry.path), join(ctx.staging, 'creation-manifest.jsonl')]));
  expect(cleanup.recovery).toContain('original workspace and evidence directory');
  const routine = ctx.ownership.routine, originalRun = ctx.staging;
  ctx.interaction = interaction;
  await run(ctx);
  expect(ctx.ownership.directory).toBe(originalRun);
  expect(ctx.ownership.routine).toEqual(routine);
  expect(readFileSync(join(ctx.options.workspace, '.git/HEAD'), 'utf8')).toContain('operator-recovery');
  expect((await readJevRegistry())!.registry.providers.filter(p => p.id === routine.id)).toHaveLength(1);
});
it('N1 refuses a foreign .aiwg created after the freshness recheck', async () => {
  const ctx = await context(), control = join(ctx.options.workspace, '.aiwg');
  ctx.dependencies.runStarted = () => { mkdirSync(control, { mode: 0o700 }); };
  await expect(run(ctx)).rejects.toMatchObject({ pivReason: 'PIV_WORKSPACE_CHANGED' });
  expect(readdirSync(control)).toEqual([]);
  expect(existsSync(ctx.ownership.routine.path)).toBe(false);
  expect(existsSync(join(ctx.options.workspace, '.git'))).toBe(false);
});
it.each(['path', 'identity'])('D4-03 excludes no lock with a different acquired %s', async mismatch => {
  const ctx = await context(true), lock = store.withRegistryLock;
  vi.spyOn(store, 'withRegistryLock').mockImplementation((paths, callback) => lock(paths, (check, held) =>
    callback(check, { ...held, ...(mismatch === 'path' ? { path: held.path + '.foreign' } : { inode: '0' }) })));
  vi.spyOn(operations, 'commitOperation').mockRejectedValueOnce(new Error('OPERATOR_CONSENT_DECLINED'));
  await expect(run(ctx)).rejects.toThrow('OPERATOR_CONSENT_DECLINED');
  expect(existsSync(ctx.ownership.routine.path)).toBe(true);
  const record = JSON.parse(readFileSync(join(ctx.staging, 'cleanup.json'), 'utf8'));
  expect(record.removed).toEqual([]);
  expect(record.kept.every((entry: any) => entry.reason === 'unrecorded directory contents' || entry.reason === 'retained creation manifest')).toBe(true);
});
it('N3 reclaims a crashed workspace lease through the existing directory-lock protocol', async () => {
  await context();
  const identity = directoryIdentity(fixture.options.workspace), { path: _path, ...physical } = identity;
  const path = join(fixture.h.home, `.piv-workspace-${operations.objectDigest(physical).slice(7)}.lock`);
  mkdirSync(path, { mode: 0o700 });
  writeFileSync(join(path, 'owner'), `2147483647:12345678-1234-4234-8234-123456789abc:${hostname()}\n`, { mode: 0o600 });
  const lease = await workspaceLease(identity);
  expect(readFileSync(join(path, 'owner'), 'utf8')).toMatch(new RegExp(`^${process.pid}:`));
  await lease.release();
  expect(existsSync(path)).toBe(false);
});
