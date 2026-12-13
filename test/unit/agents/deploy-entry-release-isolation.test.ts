/** Installed releases load this entry file from the next package; it must not share their modules. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = path.resolve(import.meta.dirname, '../../..');
const entry = path.join(repo, 'tools/agents/deploy-agents.mjs');
let root: string;
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};
const load = () => import(/* @vite-ignore */ pathToFileURL(path.join(root, 'tools/agents/deploy-agents.mjs')).href);
const pid = () => Number(readFileSync(path.join(root, 'pid'), 'utf8'));

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'aiwg-deploy-entry-'));
  write('package.json', JSON.stringify({ name: 'aiwg', version: '2.0.0', type: 'module' }));
  mkdirSync(path.join(root, 'tools/agents'), { recursive: true });
  copyFileSync(entry, path.join(root, 'tools/agents/deploy-agents.mjs'));
  copyFileSync(path.join(repo, 'tools/_resolve-impl.mjs'), path.join(root, 'tools/_resolve-impl.mjs'));
  write('dist/src/providers/deployment-lock.js', "export const providerDeploymentLockEnvironment = () => ({ LOCK_OWNER: 'held' });");
  write('dist/src/cli/update-continuation.js', `export const continuationForCli = argv => argv[0] === 'refresh' ? ['refresh', '--skip-update', ...argv.slice(1)] : null;`);
  write('bin/aiwg.mjs', `import { writeFileSync } from 'node:fs';
writeFileSync(new URL('../taken-over', import.meta.url), JSON.stringify({ args: process.argv.slice(2), lock: process.env.LOCK_OWNER ?? null }));
console.log('new release output'); process.exit(process.argv.includes('--fail') ? 5 : 0);`);
  // Stands in for the CLI process of an already-installed release.
  write('old-cli.mjs', `const { main } = await import('./tools/agents/deploy-agents.mjs');
await main(['--provider', 'claude'], { capture: true }); console.log('old code kept running');`);
  write('tools/agents/deploy-agents-core.mjs', `import { writeFileSync } from 'node:fs';
export async function main(args, internal) {
  writeFileSync(new URL('../../pid', import.meta.url), String(process.pid));
  writeFileSync(new URL('../../call', import.meta.url), JSON.stringify({ args, lock: process.env.LOCK_OWNER ?? null }));
  return args.includes('--fail') ? 4 : 0;
}`);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('deploy entry point', () => {
  it.each([['a release that reports no version', { capture: true }], ['another release', { capture: true, release: '1.9.0' }]])(
    'runs in a fresh process for %s and hands over the lock', async (_name, internal) => {
      const { main } = await load();
      expect(await main(['--provider', 'claude'], internal)).toBe(0);
      expect(pid()).not.toBe(process.pid);
      expect(JSON.parse(readFileSync(path.join(root, 'call'), 'utf8'))).toEqual({ args: ['--provider', 'claude'], lock: 'held' });
      expect(await main(['--fail'], internal)).toBe(4);
    });

  it.each([[[], 0], [['--fail'], 5]])('lets the new release finish an update and ends the old process (%j)', (extra, status) => {
    const result = spawnSync(process.execPath, [path.join(root, 'old-cli.mjs'), 'refresh', '--provider', 'claude', ...extra],
      { encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
    expect(result.status, result.stderr).toBe(status);
    expect(result.stdout).toBe('new release output\n');
    expect(JSON.parse(readFileSync(path.join(root, 'taken-over'), 'utf8')))
      .toEqual({ args: ['refresh', '--skip-update', '--provider', 'claude', ...extra], lock: 'held' });
  });

  it('never takes over twice', () => {
    const result = spawnSync(process.execPath, [path.join(root, 'old-cli.mjs'), 'refresh'],
      { encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL', env: { ...process.env, AIWG_UPDATE_TAKEN_OVER: '1' } });
    expect(result.stdout).toBe('old code kept running\n');
  });

  it('only deploys when the other release is not updating', () => {
    const result = spawnSync(process.execPath, [path.join(root, 'old-cli.mjs'), 'use', 'sdlc'], { encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
    expect(result.stdout).toBe('old code kept running\n');
    expect(JSON.parse(readFileSync(path.join(root, 'call'), 'utf8')).args).toEqual(['--provider', 'claude']);
  });

  it('stays in this process for the same release', async () => {
    const { main } = await load();
    expect(await main([], { capture: true, release: '2.0.0' })).toBe(0);
    expect(pid()).toBe(process.pid);
  });

  it('has no static import from the rest of AIWG', () => {
    const specifiers = [...readFileSync(entry, 'utf8').matchAll(/^(?:import|export)\s.*?from\s+'([^']+)'/gms)].map(match => match[1]);
    expect(specifiers.length).toBeGreaterThan(0);
    expect(specifiers.filter(specifier => !specifier.startsWith('node:'))).toEqual([]);
  });
});
