// Exercise early quota recovery and the audited clear command through the shipped CLI, offline.
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { doctorWorkerCliFixture } from '../../helpers/doctor-worker-cli.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
  const f = await doctorWorkerCliFixture(); roots.push(f.root);
  const qualified = await f.run(['doctor', '--probe-workers', '--qualify', '--yes', '--json']);
  expect(qualified.code, qualified.stdout + qualified.stderr).toBe(0);
  const filename = path.join(f.config, 'worker-installations.json');
  const stored = JSON.parse(await readFile(filename, 'utf8'));
  const observation = { cli: 'codex', quotaScope: 'synthetic-quota',
    observedAt: new Date(Date.now() - 1000).toISOString(), resetAt: new Date(Date.now() + 86400000).toISOString() };
  stored.quotaObservations = [observation, { ...observation, cli: 'other', quotaScope: 'other' }];
  await writeFile(filename, JSON.stringify(stored), { mode: 0o600 });
  return { ...f, filename, stored };
}

it.each([false, true])('clears stale quota after a successful doctor probe (qualify: %s), allowing resolve', async qualify => {
  const f = await fixture();
  expect((await f.resolve()).code).toBe(2);
  const result = await f.run(['doctor', '--probe-workers', ...(qualify ? ['--qualify', '--yes'] : []), '--json']);
  expect(result.code, result.stdout + result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).workers[0].ready).toBe(true);
  expect(JSON.parse(await readFile(f.filename, 'utf8')).quotaObservations.map(row => row.quotaScope)).toEqual(['other']);
  expect((await f.resolve()).code).toBe(0);
});

it.each(['probe-failed', 'qualification-failed', 'dry-run'])('preserves exhaustion after %s', async kind => {
  const f = await fixture();
  const before = await readFile(f.filename, 'utf8');
  if (kind !== 'dry-run') await writeFile(path.join(f.root, 'fake-bin/codex'), `#!${process.execPath}\n${kind === 'qualification-failed' ? "if (process.argv.includes('--version')) console.log('codex-cli 0.161.0'); else" : ''} process.exit(91);\n`);
  await f.run(['doctor', '--probe-workers', ...(kind !== 'probe-failed' ? ['--qualify', '--yes'] : []),
    ...(kind === 'dry-run' ? ['--dry-run'] : []), '--json']);
  expect(await readFile(f.filename, 'utf8')).toBe(before);
  expect((await f.resolve()).code).toBe(2);
});

it('clears one scope with an audit line, preserving approvals and other scopes; dry-run does not write', async () => {
  const f = await fixture();
  const artifactRoot = (await readFile(path.join(f.project, '.aiwg-location'), 'utf8')).trim();
  const log = path.join(artifactRoot, 'activity.log');
  Object.assign(f.env, { AIWG_SKIP_ACTIVITY_LOG: '0' });
  const before = await readFile(f.filename, 'utf8');
  const dry = await f.run(['models', 'quota', 'clear', '--scope', 'synthetic-quota', '--dry-run', '--json']);
  expect(dry.code, dry.stdout + dry.stderr).toBe(0);
  expect(await readFile(f.filename, 'utf8')).toBe(before);
  await expect(readFile(log)).rejects.toMatchObject({ code: 'ENOENT' });
  const result = await f.run(['models', 'quota', 'clear', '--scope=synthetic-quota', '--json']);
  expect(result.code, result.stdout + result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).removed).toEqual([f.stored.quotaObservations[0]]);
  const stored = JSON.parse(await readFile(f.filename, 'utf8'));
  expect(stored.registrations).toEqual(f.stored.registrations);
  expect(stored.quotaObservations).toEqual([f.stored.quotaObservations[1]]);
  expect(result.stderr).not.toContain('activity-log auto-append failed');
  expect(await readFile(log, 'utf8')).toMatch(/delete \| aiwg models quota clear --scope=synthetic-quota/);
  expect((await f.resolve()).code).toBe(0);
  expect((await f.run(['models', 'quota', 'clear', '--scope', 'absent'])).code).toBe(0);
  for (const args of [['quota', 'clear'], ['quota', 'clear', '--scope'], ['quota', 'clear', '--scope='],
    ['quota', 'reset'], ['quota', 'clear', '--scope', 'other', '--all'], ['quota', 'clear', '--scope', 'other', '--scope', 'other']]) {
    expect((await f.run(['models', ...args])).code).toBe(2);
  }
}, 120_000);
