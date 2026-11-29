// Quota recovery uses the trusted installation store and exact observation identity.
import { chmod, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { clearWorkerQuotaObservations, loadWorkerQuotaObservations, recordWorkerQuotaFailure,
  recordWorkerQuotaSuccess } from '../../../src/models/worker-quota-observations.mjs';
import { resolveWorkerPlan } from '../../../src/models/resolver.js';
import { workerResolutionFixture } from '../../fixtures/worker-resolution.js';

const roots: string[] = [];
const now = Date.parse('2026-11-23T12:00:00Z');
afterEach(async () => { vi.unstubAllEnvs(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'aiwg-quota-recovery-')); roots.push(root);
  const cwd = path.join(root, 'project'); await mkdir(cwd);
  const config = path.join(root, 'config'); await mkdir(config, { mode: 0o700 });
  const filename = path.join(config, 'worker-installations.json');
  vi.stubEnv('AIWG_CONFIG', config);
  const record = { cli: 'codex', quotaScope: 'limited', observedAt: new Date(now).toISOString(), resetAt: null };
  const registrations = [{ cli: 'synthetic', preserved: true }];
  await writeFile(filename, JSON.stringify({ version: 1, registrations, quotaObservations: [record,
    { ...record, cli: 'other', quotaScope: 'other' }] }), { mode: 0o600 });
  return { cwd, filename, root, record, registrations };
}

it('restores resolver eligibility before reset after a matching successful observation', async () => {
  const f = await fixture(); const { snapshot, request } = workerResolutionFixture();
  snapshot.config.parallelism!.clis = { codex: { adapter: 'providers:codex', accountScope: 'synthetic', quotaScope: 'limited' } };
  snapshot.quotaObservations = await loadWorkerQuotaObservations(f.cwd);
  expect(resolveWorkerPlan(snapshot, { ...request, role: 'coding' }).status).toBe('blocked');
  expect(await recordWorkerQuotaSuccess({ cwd: f.cwd, cli: 'codex', quotaScope: 'limited', now: now + 1 })).toBe(true);
  snapshot.quotaObservations = await loadWorkerQuotaObservations(f.cwd);
  expect(resolveWorkerPlan(snapshot, { ...request, role: 'coding' }).selected?.member).toBe('primary');
  expect(snapshot.quotaObservations.map(row => row.quotaScope)).toEqual(['other']);
  expect(JSON.parse(await readFile(f.filename, 'utf8')).registrations).toEqual(f.registrations);
});

it('requires the same CLI and scope and a strictly later observation', async () => {
  const f = await fixture();
  for (const input of [{ cli: 'wrong', quotaScope: 'limited', now: now + 1 },
    { cli: 'codex', quotaScope: 'other', now: now + 1 }, { cli: 'codex', now: now + 1 },
    { cli: 'codex', quotaScope: 'limited', now }, { cli: 'codex', quotaScope: 'limited', now: now - 1 }]) {
    expect(await recordWorkerQuotaSuccess({ cwd: f.cwd, ...input })).toBe(false);
  }
  expect(await loadWorkerQuotaObservations(f.cwd)).toHaveLength(2);
  await expect(clearWorkerQuotaObservations({ cwd: f.cwd, quotaScope: '' })).rejects.toThrow('scope');
  await expect(recordWorkerQuotaSuccess({ cwd: f.cwd, cli: 'codex', quotaScope: 'limited', now: NaN })).rejects.toThrow('time');
});

it('preserves a newer repeated failure against an in-flight older successful probe', async () => {
  const f = await fixture();
  await recordWorkerQuotaFailure({ cwd: f.cwd, cli: 'codex', quotaScope: 'limited', now: now + 10,
    output: 'Quota exhausted', exitCode: 1 });
  expect(await recordWorkerQuotaSuccess({ cwd: f.cwd, cli: 'codex', quotaScope: 'limited', now: now + 5 })).toBe(false);
  expect((await loadWorkerQuotaObservations(f.cwd))[0].observedAt).toBe(new Date(now + 10).toISOString());
});

it('previews exact-scope removal without changing any bytes and accepts a missing scope', async () => {
  const f = await fixture(); const before = await readFile(f.filename, 'utf8');
  expect(await clearWorkerQuotaObservations({ cwd: f.cwd, quotaScope: 'limited', dryRun: true })).toEqual([f.record]);
  expect(await clearWorkerQuotaObservations({ cwd: f.cwd, quotaScope: 'absent' })).toEqual([]);
  expect(await readFile(f.filename, 'utf8')).toBe(before);
  expect(await clearWorkerQuotaObservations({ cwd: f.cwd, quotaScope: 'limited' })).toEqual([f.record]);
  expect((await loadWorkerQuotaObservations(f.cwd)).map(row => row.quotaScope)).toEqual(['other']);
});

it.each(['writable', 'symlink', 'worker-writable'])('refuses an untrusted %s store when clearing', async kind => {
  const f = await fixture();
  if (kind === 'writable') await chmod(f.filename, 0o666);
  if (kind === 'symlink') { await rm(f.filename); await symlink(path.join(f.root, 'absent'), f.filename); }
  if (kind === 'worker-writable') vi.stubEnv('AIWG_CONFIG', f.cwd);
  if (kind === 'worker-writable') await writeFile(path.join(f.cwd, 'worker-installations.json'), JSON.stringify({ version: 1, registrations: [] }));
  await expect(clearWorkerQuotaObservations({ cwd: f.cwd, quotaScope: 'limited' })).rejects.toThrow(/installation store|Dangling worker path/i);
});

it('does not create a store on successful observations without prior exhaustion', async () => {
  const f = await fixture(); await rm(f.filename);
  expect(await recordWorkerQuotaSuccess({ cwd: f.cwd, cli: 'codex', quotaScope: 'limited' })).toBe(false);
  await expect(readFile(f.filename)).rejects.toMatchObject({ code: 'ENOENT' });
});
