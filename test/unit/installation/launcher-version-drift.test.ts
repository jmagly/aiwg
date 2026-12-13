// Exercise version aliases and mutation blocking through the real launcher under drift.
import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '../../..');
const launcher = path.join(repo, 'bin/aiwg.mjs');
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function fixture(direction: 'method' | 'root') {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-version-drift-'));
  roots.push(home);
  const config = path.join(home, 'config');
  fs.mkdirSync(config);
  const other = path.join(home, 'other-checkout');
  fs.mkdirSync(path.join(other, '.git'), { recursive: true });
  fs.writeFileSync(path.join(other, 'package.json'), JSON.stringify({ name: 'aiwg', version: '0.0.0' }));
  const identity = path.join(config, 'installation.json');
  fs.writeFileSync(identity, JSON.stringify({
    schemaVersion: 1, runMode: 'normal', channel: 'stable', edgePath: null,
    method: direction === 'method' ? 'npm' : 'source',
    root: direction === 'method' ? repo : other,
    updateStrategy: direction === 'method' ? 'npm-global' : 'source-git',
    managerExecutable: process.execPath, checkOnStartup: false,
    lastUpdateCheck: null, updateCheckInterval: 86_400_000,
    recordedAt: '2026-12-12T00:00:00.000Z',
  }));
  const before = fs.readFileSync(identity);
  return (args: string[]) => {
    const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, 'xdg'),
      AIWG_CONFIG: config, AIWG_ARTIFACTS_PATH: path.join(home, 'artifacts'),
      AIWG_USER_REGISTRY_PATH: path.join(home, 'registry.json'),
      NO_UPDATE_NOTIFIER: '1', AIWG_NO_UPDATE_CHECK: '1', AIWG_TELEMETRY_DISABLED: '1' };
    delete env.AIWG_ROOT;
    const result = spawnSync(process.execPath, [launcher, ...args], {
      cwd: home, env, encoding: 'utf8', timeout: 30_000,
    });
    expect(result.error).toBeUndefined();
    expect(fs.readFileSync(identity)).toEqual(before);
    return result;
  };
}

describe.each(['method', 'root'] as const)('version entrypoints under %s drift (FB-20261212-009)', direction => {
  it.each(['version', '--version', '-version'])('allows %s --json with a drift warning', command => {
    const result = fixture(direction)([command, '--json']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('installation identity drift detected');
    const report = JSON.parse(result.stdout);
    expect(['mismatch', 'stale']).toContain(report.installation.state);
    expect(report.installation.actualRoot).toBe(repo);
    expect(report.installation.drift.join(' ')).toContain(
      direction === 'method' ? 'actual method source differs from canonical method npm' : 'differs from canonical root',
    );
  });

  it.each(['--version', '-version'])('keeps %s --verbose reachable', command => {
    const result = fixture(direction)([command, '--verbose']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('installation identity drift detected');
    expect(result.stdout).toContain('canonical:');
  });

  it.each(['use', 'refresh'])('blocks %s when version flags belong to the command', command => {
    const run = fixture(direction);
    for (const flag of ['--version', '-version', '-v']) {
      const args = command === 'use' ? ['use', 'sdlc', flag, 'x'] : ['refresh', flag, 'x'];
      const result = run(args);
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain('installation identity drift detected');
      expect(result.stderr).toContain('update and refresh are blocked');
      expect(result.stderr).not.toContain('is read-only and continues');
    }
  });

  it('does not grant recovery access to unsupported -v as a command', () => {
    const result = fixture(direction)(['-v', '--json']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('update and refresh are blocked');
  });
});
