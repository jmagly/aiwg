// Regression coverage for update selection and scoped config persistence.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { emptyConfig, writeAiwgConfig } from '../../../../src/config/aiwg-config.js';
import { updateHandler } from '../../../../src/cli/handlers/utilities.js';
import { deploymentSessionInput } from '../../../../src/providers/deployment-input-session.mjs';
import type { HandlerContext } from '../../../../src/cli/handlers/types.js';
const { deploy, update } = vi.hoisted(() => ({ deploy: vi.fn(), update: vi.fn() }));
vi.mock('../../../../src/update/service.mjs', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../../src/update/service.mjs')>();
  return { ...actual, updateInstallation: update };
});
vi.mock('../../../../src/cli/handlers/use.js', () => ({ useHandler: { execute: deploy } }));

describe('update installed authority', () => {
  let root: string;
  let ctx: HandlerContext;
  let log: ReturnType<typeof vi.spyOn>;
  let originalHome: string | undefined;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'aiwg-update-selection-'));
    originalHome = process.env.HOME;
    process.env.HOME = root;
    await fs.mkdir(path.join(root, '.aiwg/frameworks'), { recursive: true });
    await fs.writeFile(path.join(root, '.aiwg/frameworks/registry.json'), JSON.stringify({ frameworks: [
      { id: 'sdlc-complete' }, { id: 'media-marketing-kit' },
    ] }));
    ctx = { args: ['--skip-check'], rawArgs: [], cwd: root, frameworkRoot: root };
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
    deploy.mockReset().mockResolvedValue({ exitCode: 0 });
    update.mockReset();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome;
    await fs.rm(root, { recursive: true, force: true });
  });
  async function config(installed?: Record<string, unknown>) {
    const value = { ...emptyConfig(), installed };
    await fs.writeFile(path.join(root, '.aiwg/aiwg.config'), JSON.stringify(value));
    return fs.readFile(path.join(root, '.aiwg/aiwg.config'), 'utf8');
  }
  const entry = { version: '1', source: 'bundled', installedAt: '2026-01-01', deployedTo: { codex: {} } };
  const output = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.flat().join('\n');

  it('deploys only config entries and reports stale registry frameworks', async () => {
    const before = await config({ 'custom-addon': entry });
    await updateHandler.execute(ctx);
    expect(deploy.mock.calls.map(([c]) => c.args[0])).toEqual(['custom-addon']);
    expect(output(log)).toContain('Skipped legacy registry frameworks: sdlc-complete, media-marketing-kit');
    expect(await fs.readFile(path.join(root, '.aiwg/aiwg.config'), 'utf8')).toBe(before);
  });
  it('shares staging inputs across the update and releases them before the next update', async () => {
    await config({ sdlc: entry, marketing: entry });
    ctx.args.push('--provider', 'codex');
    const create = vi.fn(() => ({}));
    const dispose = vi.fn();
    const inputs: unknown[] = [];
    deploy.mockImplementation(async () => {
      inputs.push(deploymentSessionInput('corpus', create, dispose));
      return { exitCode: 0 };
    });
    expect((await updateHandler.execute(ctx)).exitCode).toBe(0);
    expect(inputs[0]).toBeDefined();
    expect(inputs[0]).toBe(inputs[1]);
    expect(create).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect((await updateHandler.execute(ctx)).exitCode).toBe(0);
    expect(create).toHaveBeenCalledTimes(2);
    expect(dispose).toHaveBeenCalledTimes(2);
    expect(inputs[2]).not.toBe(inputs[0]);
  });
  it('treats an empty installed block as authoritative', async () => {
    const before = await config({});
    await updateHandler.execute(ctx);
    expect(deploy).not.toHaveBeenCalled();
    expect(await fs.readFile(path.join(root, '.aiwg/aiwg.config'), 'utf8')).toBe(before);
  });
  it.each([0, 1])('keeps the per-framework summary when cleanup fails (deploy exit %i)', async exitCode => {
    await config({ sdlc: entry, marketing: entry });
    ctx.args.push('--provider', 'codex');
    const warning = vi.spyOn(console, 'error').mockImplementation(() => {});
    const dispose = vi.fn(() => { throw new Error('synthetic cleanup failure'); });
    deploy.mockImplementation(async () => {
      deploymentSessionInput('corpus', () => ({}), dispose);
      return { exitCode: deploy.mock.calls.length === 1 ? exitCode : 0, message: 'synthetic deploy result' };
    });
    const result = await updateHandler.execute(ctx);
    expect(result.exitCode).toBe(1);
    expect(result.message).toContain(exitCode ? 'Some frameworks failed to update: sdlc' : 'Deployment input cleanup failed');
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(deploy).toHaveBeenCalledTimes(2);
    expect(output(warning)).toContain('Warning: Deployment input cleanup failed: Failed to dispose deployment inputs');
    expect(output(log)).toContain('Update Summary:');
    expect(output(log)).toContain(`sdlc: ${exitCode ? 'FAILED' : 'updated'}`);
    expect(output(log)).toContain('marketing: updated');
    expect(output(log)).toContain(`Updated: ${exitCode ? 1 : 2}/2`);
  });
  it('reports legacy fallback only when installed is absent', async () => {
    await config();
    await updateHandler.execute(ctx);
    expect(deploy.mock.calls.map(([c]) => c.args[0])).toEqual(['sdlc', 'marketing']);
    expect(output(log)).toContain('Legacy fallback');
  });
  it('keeps agreeing aliases and passes the provider through', async () => {
    await config({ sdlc: entry, marketing: entry });
    ctx.args.push('--provider', 'codex');
    await updateHandler.execute(ctx);
    expect(deploy.mock.calls.map(([c]) => c.args)).toEqual([
      ['sdlc', '--provider', 'codex'], ['marketing', '--provider', 'codex'],
    ]);
    expect(output(log)).not.toContain('Skipped');
  });
  it('shows the exact dry-run commands and disagreement without writes', async () => {
    const before = await config({ 'research-complete': entry });
    ctx.args.push('--dry-run', '--provider', 'codex');
    await updateHandler.execute(ctx);
    expect(output(log)).toContain('aiwg use research --provider codex');
    expect(output(log)).toContain('Skipped legacy registry frameworks: sdlc-complete, media-marketing-kit');
    expect(deploy).not.toHaveBeenCalled();
    expect(await fs.readFile(path.join(root, '.aiwg/aiwg.config'), 'utf8')).toBe(before);
  });
  it.each([{ flags: [] }, { flags: ['--all'] }])('records expansion only for explicit --all with flags %j', async ({ flags }) => {
    await config({ 'sdlc-complete': entry });
    deploy.mockImplementation(async () => {
      const value = emptyConfig();
      value.installed = { sdlc: entry, marketing: entry } as typeof value.installed;
      await writeAiwgConfig(root, value);
      return { exitCode: 0 };
    });
    ctx.args.push(...flags);
    await updateHandler.execute(ctx);
    expect(deploy.mock.calls.map(([context]) => context.args)).toEqual(
      flags.includes('--all') ? [['all']] : [['sdlc', '--provider', 'codex']],
    );
    const after = JSON.parse(await fs.readFile(path.join(root, '.aiwg/aiwg.config'), 'utf8'));
    if (flags.includes('--all')) expect(output(log)).not.toContain('Skipped legacy');
    expect(after.installed).toEqual(flags.includes('--all')
      ? { sdlc: entry, marketing: entry }
      : { 'sdlc-complete': entry });
  });
  it('runs the real installation dry-run without skip-check and leaves all files unchanged', async () => {
    await config({ sdlc: entry });
    const manager = path.join(root, 'fake-npm');
    const marker = path.join(root, 'manager-write');
    await fs.writeFile(manager, '#!/bin/sh\nprintf touched > "' + marker + '"\n');
    await fs.chmod(manager, 0o755);
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'aiwg' }));
    await fs.mkdir(path.join(root, '.claude/agents'), { recursive: true });
    await fs.writeFile(path.join(root, '.claude/agents/existing.md'), 'existing deployed content');
    const snapshot = async (dir: string): Promise<Record<string, string>> => {
      const files: Record<string, string> = {};
      for (const item of await fs.readdir(dir, { withFileTypes: true })) {
        const file = path.join(dir, item.name);
        if (item.isDirectory()) Object.assign(files, await snapshot(file));
        else files[file] = (await fs.readFile(file)).toString('base64');
      }
      return files;
    };
    const before = await snapshot(root);
    const actual = await vi.importActual<typeof import('../../../../src/update/service.mjs')>(
      '../../../../src/update/service.mjs');
    update.mockImplementation(options => actual.updateInstallation({
      ...options, packageRoot: root, config: { channel: 'stable' }, managerExecutable: manager,
      env: { ...process.env, AIWG_INSTALL_MODE: 'npm' },
    }));
    ctx.args = ['--dry-run'];
    expect((await updateHandler.execute(ctx)).exitCode).toBe(0);
    expect(await snapshot(root)).toEqual(before);
    expect(update).toHaveBeenCalledWith({ dryRun: true, offline: false });
    expect(output(log)).toContain('Would update aiwg@latest through the recorded package manager.');
    expect(output(log)).toContain('aiwg use sdlc');
    expect(deploy).not.toHaveBeenCalled();
  });
  it('refreshes existing metadata and releases the guard for explicit use writes', async () => {
    await config({ sdlc: entry });
    const value = emptyConfig();
    value.installed = { sdlc: { ...entry, version: '2' }, marketing: entry } as typeof value.installed;
    deploy.mockImplementation(async () => {
      await writeAiwgConfig(root, value);
      return { exitCode: 0 };
    });
    await updateHandler.execute(ctx);
    const after = JSON.parse(await fs.readFile(path.join(root, '.aiwg/aiwg.config'), 'utf8'));
    expect(after.installed).toEqual({ sdlc: { ...entry, version: '2' } });
    await writeAiwgConfig(root, value);
    const explicit = JSON.parse(await fs.readFile(path.join(root, '.aiwg/aiwg.config'), 'utf8'));
    expect(explicit.installed).toEqual(value.installed);
  });
  it('does not promote legacy fallback entries into config', async () => {
    await config();
    deploy.mockImplementation(async () => {
      const value = emptyConfig();
      value.installed = { sdlc: entry } as typeof value.installed;
      await writeAiwgConfig(root, value);
      return { exitCode: 0 };
    });
    await updateHandler.execute(ctx);
    const after = JSON.parse(await fs.readFile(path.join(root, '.aiwg/aiwg.config'), 'utf8'));
    expect(after).not.toHaveProperty('installed');
  });
  it('refuses malformed config instead of falling back', async () => {
    await fs.writeFile(path.join(root, '.aiwg/aiwg.config'), '{bad');
    const result = await updateHandler.execute(ctx);
    expect(result.exitCode).not.toBe(0);
    expect(deploy).not.toHaveBeenCalled();
  });
});
