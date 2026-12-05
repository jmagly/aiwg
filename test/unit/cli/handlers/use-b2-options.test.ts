import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { countPiAgentFiles, UseHandler, useHandler, validateUseOptions } from '../../../../src/cli/handlers/use.js';
import type { HandlerContext, HandlerResult } from '../../../../src/cli/handlers/types.js';
import { ContextWriteJournal, writeContextFileSync } from '../../../../src/smiths/context-pipeline/context-file-safety.js';

describe('use boundary validation', () => {
  it.each(['--bogus', '--dev', '--no-hook', '-z', '--provider=pi'])('names unknown option %s', (flag) => {
    expect(validateUseOptions(['all', flag])).toBe(`Unknown option '${flag}'. See aiwg use --help.`);
  });
  it('validates before framework lookup or bootstrap', async () => {
    const result = await useHandler.execute({ args: ['all', '--bogus'], rawArgs: [], cwd: '/missing', frameworkRoot: '/missing' });
    expect(result.exitCode).toBe(2);
    expect(result.message).toContain('--bogus');
  });
  it('preserves supported options and values without interpreting them as bundles', () => {
    expect(validateUseOptions(['all', '--provider', 'pi', '--no-hooks', '--no-attribution', '--model', 'model/id', '--coding', 'model/id', '--save-user', '--no-context-files', '--copy-all', '-v'])).toBeUndefined();
  });
  it.each(['--quiet', '-q'])('preserves the supported deployer option %s (#3467)', (flag) => {
    expect(validateUseOptions(['sdlc', '--provider', 'claude', flag])).toBeUndefined();
  });
  it.each(['--provider', '--model', '--scope'])('rejects a missing value for %s', (flag) => {
    expect(validateUseOptions(['all', flag, '--dry-run'])).toContain(`Missing value for option '${flag}'`);
  });
  it('only accepts internal continuation capabilities issued by this handler', () => {
    expect(validateUseOptions(['all', '--aiwg-provider-main-prepared', 'forged'])).toContain('Unknown option');
    expect(validateUseOptions(['all', '--aiwg-provider-main-prepared', 'issued'], new Set(['issued']))).toBeUndefined();
  });

  it.each(['--provider', '--platform'])('rejects comma lists for %s with actionable guidance (#3958)', flag => {
    expect(validateUseOptions(['all', flag, 'claude,codex,muse'])).toContain('--providers');
  });

  it.each([
    ['--provider', 'claude,codex,muse'],
    ['--platform', 'claude,codex,muse'],
    ['--provider', 'not-a-provider'],
    ['--providers', 'claude,not-a-provider'],
  ])('rejects %s %s before creating or changing config (#3958)', async (flag, value) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'aiwg-use-invalid-provider-'));
    const controlDir = path.join(dir, '.aiwg');
    const configPath = path.join(controlDir, 'aiwg.config');
    const execute = () => useHandler.execute({
      args: ['all', flag, value, '--target', dir, '--no-context-files', '--no-hooks'],
      rawArgs: [], cwd: dir, frameworkRoot: dir,
    });
    try {
      const fresh = await execute();
      expect(fresh.exitCode).not.toBe(0);
      expect(existsSync(configPath)).toBe(false);
      expect(existsSync(controlDir)).toBe(false);

      await mkdir(controlDir);
      const original = '{\n  "providers": ["claude"],\n  "installed": {}\n}\n';
      await writeFile(configPath, original);
      const existing = await execute();
      expect(existing.exitCode).not.toBe(0);
      expect(await readFile(configPath, 'utf8')).toBe(original);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});

describe('pi agent file counts', () => {
  it('excludes kernel skill directories and counts actual markdown agent files', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'aiwg-pi-count-'));
    try {
      await mkdir(path.join(dir, 'skills', 'use'), { recursive: true });
      await writeFile(path.join(dir, 'skills/use/SKILL.md'), 'skill');
      await writeFile(path.join(dir, 'skills/.aiwg-manifest.json'), '{}');
      expect(await countPiAgentFiles(dir, 'skills')).toBe(0);
      await writeFile(path.join(dir, 'skills/agent.md'), 'agent');
      expect(await countPiAgentFiles(dir, 'skills')).toBe(1);
      expect(await countPiAgentFiles(dir, path.join(dir, 'skills'))).toBe(1);
      expect(await countPiAgentFiles(dir, null)).toBe(0);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});

// Gate only the deployment body: execute still owns policy, reporting and rollback.
function deploymentBoundary(handler: UseHandler) {
  return handler as unknown as { executeDeployment(ctx: HandlerContext): Promise<HandlerResult> };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

describe('use execution boundaries (#4738)', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'aiwg-use-execution-'));
    await writeFile(path.join(root, 'package.json'), '{"version":"1.0.0"}');
    // The journal's subprocess environment has its own lifetime; restore it
    // after deliberately completing these boundaries out of stack order.
    vi.stubEnv('AIWG_CONTEXT_WRITE_JOURNAL', process.env.AIWG_CONTEXT_WRITE_JOURNAL);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });
  const context = (root: string, args: string[]): HandlerContext => ({
    args, rawArgs: ['use', ...args], cwd: root, frameworkRoot: root,
  });

  it.each([false, true])('isolates overlapping runs that finish first-started first (same handler=%s)', async sameHandler => {
    const firstHandler = new UseHandler();
    const secondHandler = sameHandler ? firstHandler : new UseHandler();
    const firstEntered = deferred(), secondEntered = deferred();
    const finishFirst = deferred(), finishSecond = deferred();
    const deploy = async (ctx: HandlerContext): Promise<HandlerResult> => {
      const first = ctx.args[0] === 'first';
      (first ? firstEntered : secondEntered).resolve();
      await (first ? finishFirst : finishSecond).promise;
      return { exitCode: 0, message: ctx.args[0] };
    };
    vi.spyOn(deploymentBoundary(firstHandler), 'executeDeployment').mockImplementation(deploy);
    if (!sameHandler) vi.spyOn(deploymentBoundary(secondHandler), 'executeDeployment').mockImplementation(deploy);
    const first = firstHandler.execute(context(root, ['first', '--copy-all']));
    await firstEntered.promise;
    const second = secondHandler.execute(context(root, ['second']));
    // Attach rejection handlers before either run completes.
    const results = Promise.allSettled([first, second]);
    await secondEntered.promise;
    finishFirst.resolve();
    await first.catch(() => undefined);
    finishSecond.resolve();
    expect(await results).toEqual([
      { status: 'fulfilled', value: { exitCode: 0, message: 'first' } },
      { status: 'fulfilled', value: { exitCode: 0, message: expect.stringContaining('Indexed second;') } },
    ]);
  });

  it('keeps nested copy re-entry inside the outer journal and rolls back on outer failure', async () => {
    const handler = new UseHandler();
    const file = path.join(root, 'WORKSPACE.md');
    await writeFile(file, 'operator original');
    const dispose = vi.spyOn(ContextWriteJournal.prototype, 'dispose');
    const rollback = vi.spyOn(ContextWriteJournal.prototype, 'rollback');
    let journal: string | undefined;
    vi.spyOn(deploymentBoundary(handler), 'executeDeployment').mockImplementation(async ctx => {
      if (ctx.args[0] === 'outer') {
        journal = process.env.AIWG_CONTEXT_WRITE_JOURNAL;
        const nested = await new UseHandler().execute(context(root, ['inner', '--copy', '--json']));
        expect(nested.exitCode, nested.message).toBe(0);
        expect(JSON.parse(nested.message!)).not.toHaveProperty('contextFiles');
        expect(dispose).not.toHaveBeenCalled();
        expect(await readFile(file, 'utf8')).toBe('nested deployment');
        return { exitCode: 1, message: 'outer failed' };
      }
      expect(process.env.AIWG_CONTEXT_WRITE_JOURNAL).toBe(journal);
      expect(ctx.args).toContain('--copy-all');
      writeContextFileSync(file, 'nested deployment');
      return { exitCode: 0, message: '{}' };
    });
    // The nested handler instance uses the same real execute boundary.
    vi.spyOn(deploymentBoundary(UseHandler.prototype), 'executeDeployment')
      .mockImplementation(deploymentBoundary(handler).executeDeployment);
    const result = await handler.execute(context(root, ['outer', '--json']));
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.message!)).toMatchObject({
      contextFiles: [], contextRollback: { restored: [file], conflicts: [] },
    });
    expect(rollback).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(await readFile(file, 'utf8')).toBe('operator original');
  });
});
