/**
 * Tests for the plugin uninstaller CLI wrapper (#118).
 *
 * Covers:
 *  - parseArgs records unknown flags instead of silently dropping them.
 *  - `aiwg remove <id> --provider <x>` exits non-zero with a clear "unknown
 *    flag" message rather than swallowing the flag.
 *  - `aiwg remove <unknown-id>` fails with a clear "not installed" error and
 *    NOT the "path argument must be of type string" TypeError that the broken
 *    `new PluginUninstaller({...})` constructor call produced.
 *
 * @module test/unit/plugin/plugin-uninstaller-cli.test
 */

import { describe, it, expect } from 'vitest';
import path from 'path';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import { execFileSync } from 'child_process';
// @ts-expect-error — plain .mjs module, no type declarations
import { parseArgs } from '../../../tools/plugin/plugin-uninstaller-cli.mjs';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const CLI = path.join(REPO_ROOT, 'tools/plugin/plugin-uninstaller-cli.mjs');

function runCli(args: string[], home = process.env.HOME): { status: number; output: string } {
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...args], {
      cwd: REPO_ROOT,
      encoding: 'utf-8',
      timeout: 60_000,
      env: { ...process.env, HOME: home, USERPROFILE: home, AIWG_RESOLVE_IMPL_FROM: 'src' },
    });
    return { status: 0, output: stdout };
  } catch (e: any) {
    return { status: e.status ?? 1, output: (e.stdout || '') + (e.stderr || '') };
  }
}

describe('plugin-uninstaller-cli parseArgs (#118)', () => {
  it('records an unknown flag instead of silently dropping it', () => {
    const opts = parseArgs(['all', '--provider', 'factory']);
    expect(opts.unknownFlag).toBe('--provider');
    // The positional id is still captured (it precedes the unknown flag).
    expect(opts.pluginId).toBe('all');
  });

  it('parses known flags without setting unknownFlag', () => {
    const opts = parseArgs(['my-plugin', '--force', '--dry-run', '--keep-data']);
    expect(opts.unknownFlag).toBeNull();
    expect(opts.pluginId).toBe('my-plugin');
    expect(opts.force).toBe(true);
    expect(opts.dryRun).toBe(true);
    expect(opts.keepData).toBe(true);
  });

  it('recognizes --help / -h', () => {
    expect(parseArgs(['-h']).help).toBe(true);
    expect(parseArgs(['--help']).help).toBe(true);
  });
});

describe('plugin-uninstaller-cli end-to-end (#118)', () => {
  it('rejects an unknown flag (--provider) with a clear message and exit code 2', () => {
    const { status, output } = runCli(['all', '--provider', 'factory']);
    expect(status).toBe(2);
    expect(output).toContain('unknown flag --provider');
    expect(output).not.toContain('must be of type string');
  });

  it(
    'fails cleanly on an unknown plugin id without a path TypeError',
    () => {
      const { status, output } = runCli(['all']);
      expect(status).toBe(1);
      // The old `new PluginUninstaller({...})` call threw this before doing
      // any work — the fix (createUninstaller) must prevent it.
      expect(output).not.toContain('must be of type string');
      expect(output).not.toContain('instance of Object');
      expect(output.toLowerCase()).toContain('not installed');
    },
  );

  it('forwards --dry-run and preserves an installed plugin and its registry', async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'uninstaller-cli-home-'));
    try {
      const root = path.join(home, '.local/share/ai-writing-guide');
      const plugin = { id: 'preview-plugin', type: 'extension', name: 'Preview',
        version: '1.0.0', path: 'extensions/preview-plugin', installedAt: '2026-01-01' };
      await fs.mkdir(path.join(root, plugin.path), { recursive: true });
      await fs.writeFile(path.join(root, plugin.path, 'keep.txt'), 'preserved bytes');
      const registry = JSON.stringify({ version: '1.0.0', plugins: [plugin] });
      await fs.writeFile(path.join(root, 'registry.json'), registry);

      const { status, output } = runCli([plugin.id, '--dry-run'], home);
      expect(status).toBe(0);
      expect(output).toContain('[DRY RUN]');
      expect(output).toContain('uninstalled successfully');
      expect(await fs.readFile(path.join(root, plugin.path, 'keep.txt'), 'utf8')).toBe('preserved bytes');
      expect(await fs.readFile(path.join(root, 'registry.json'), 'utf8')).toBe(registry);
    } finally {
      await fs.rm(home, { recursive: true, force: true });
    }
  });
});
