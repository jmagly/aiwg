// Keep namespace-only tests owned by the explicit host lane and its manual workflow.
import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { globSync } from 'glob';
import { parse } from 'yaml';
import base from '../../../config/vitest.config.js';
import lane from '../../../config/vitest.host-isolation.config.js';
import { hostIsolationFiles, unavailableLanes } from '../../../config/test-lanes.mjs';
import { expandScripts, workflowRunSteps } from '../../../tools/testing/workflow-commands.mjs';
const root = resolve(import.meta.dirname, '../../..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const scripts = JSON.parse(read('package.json')).scripts;
describe('named host isolation lane', () => {
  it('owns every bwrap account importer and excludes them from the default lane', () => {
    const files = globSync(hostIsolationFiles, { cwd: root });
    const importers = globSync('test/**/*.{ts,mjs,js}', { cwd: root }).filter(path => /^import .*from ['"][^'"]*host-registry-account-bwrap/m.test(read(path)));
    expect(importers.filter(path => !path.startsWith('test/helpers/')).sort()).toEqual(files.sort());
    expect(lane.test.include).toEqual(hostIsolationFiles);
    expect(base.test.exclude).toEqual(expect.arrayContaining(hostIsolationFiles));
    expect(unavailableLanes['config/vitest.host-isolation.config.js']).toContain('container CI');
  });
  it('is unreachable from every Gitea workflow and remains outside npm publication', () => {
    for (const name of readdirSync(join(root, '.gitea/workflows')).filter(name => /\.ya?ml$/.test(name))) {
      const run = workflowRunSteps(read(`.gitea/workflows/${name}`)).map(step => step.run).join('\n');
      const { text } = expandScripts(run, scripts);
      expect(text, name).not.toMatch(/host-isolation|test\/isolation/);
    }
    expect(read('.github/workflows/npm-publish.yml')).not.toContain('host-isolation');
    const workflow = parse(read('.github/workflows/host-isolation-qualification.yml'));
    expect(workflow.on).toEqual({ workflow_dispatch: null, push: { branches: ['qualification/host-isolation/**'] } });
    expect(workflow.jobs.qualify['runs-on']).toBe('ubuntu-latest');
    expect(JSON.stringify(workflow)).not.toContain('secrets.');
  });
  it('fails loudly without bwrap instead of skipping tests', () => {
    const empty = mkdtempSync(join(tmpdir(), 'host-isolation-path-'));
    try {
      const result = spawnSync(process.execPath, ['tools/testing/run-host-isolation.mjs'], { cwd: root, env: { PATH: empty }, encoding: 'utf8', timeout: 15_000 });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('HOST_ISOLATION_UNAVAILABLE: bwrap missing');
      const marker = join(empty, 'executed');
      writeFileSync(join(empty, 'bwrap'), `#!/bin/sh\n/usr/bin/touch '${marker}'\n`, { mode: 0o755 });
      const untrusted = spawnSync(process.execPath, ['tools/testing/run-host-isolation.mjs'], { cwd: root, env: { PATH: empty }, encoding: 'utf8', timeout: 15_000 });
      expect(untrusted.status).toBe(1); expect(untrusted.stderr).toContain('HOST_ISOLATION_UNAVAILABLE: untrusted bwrap');
      expect(existsSync(marker)).toBe(false);
    } finally { rmSync(empty, { recursive: true, force: true }); }
  });
  it('refuses an incomplete recorder invocation', () => {
    for (const args of [[], ['--lane-id', 'fixture'], ['--evidence-dir', '/tmp/unused']]) {
      const result = spawnSync(process.execPath, ['tools/testing/host-isolation-qualification.mjs', ...args], { cwd: root, encoding: 'utf8', timeout: 15_000 });
      expect(result.status).toBe(2); expect(result.stderr).toContain('HOST_ISOLATION_QUALIFICATION_REFUSED');
    }
  });
});
describe('manual macOS signing qualification entry', () => {
  it('passes bash syntax checking and supplies credential-free help', () => {
    const script = 'tools/testing/macos-signing-qualification.sh';
    expect(() => execFileSync('bash', ['-n', script], { cwd: root, timeout: 5000 })).not.toThrow();
    expect(execFileSync('bash', [script, '--help'], { cwd: root, encoding: 'utf8', timeout: 5000 })).toContain('--disposable-account-confirmed');
  });
  it('refuses missing flags before any account access', () => {
    const result = spawnSync('bash', ['tools/testing/macos-signing-qualification.sh'], { cwd: root, encoding: 'utf8', timeout: 5000 });
    expect(result.status).toBe(2); expect(result.stderr).toContain('MACOS_QUALIFICATION_REFUSED');
  });
});
