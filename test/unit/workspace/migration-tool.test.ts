/**
 * MigrationTool migration and report tests.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import { MigrationTool } from '../../../tools/workspace/migration-tool.mjs';

describe('MigrationTool', () => {
  let base: string;

  beforeEach(async () => {
    base = await fs.mkdtemp(path.join(os.tmpdir(), 'aiwg-migration-tool-'));
  });

  afterEach(async () => {
    await fs.rm(base, { recursive: true, force: true });
  });

  it('lists only framework directories, not files beside them', async () => {
    const frameworks = path.join(base, 'frameworks');
    await fs.mkdir(path.join(frameworks, 'sdlc-complete'), { recursive: true });
    await fs.mkdir(path.join(frameworks, 'marketing'), { recursive: true });
    await fs.writeFile(path.join(frameworks, 'registry.json'), '{}');
    await fs.symlink(path.join(frameworks, 'marketing'), path.join(frameworks, 'linked'), 'dir');

    const report = await new MigrationTool(base).getMigrationReport();

    expect([...report.frameworksInstalled].sort()).toEqual(['linked', 'marketing', 'sdlc-complete']);
  });

  it('reports no frameworks when the directory is missing', async () => {
    const report = await new MigrationTool(base).getMigrationReport();
    expect(report.frameworksInstalled).toEqual([]);
  });

  it('migrates a validated legacy workspace without rejecting its own lock', async () => {
    const workspace = path.join(base, '.aiwg');
    const tool = new MigrationTool(workspace);
    const directories = [...Object.keys(tool.projectDirMapping), tool.workingDir];
    for (const directory of directories) {
      await fs.mkdir(path.join(workspace, directory), { recursive: true });
      await fs.writeFile(path.join(workspace, directory, 'artifact.md'), `Content for ${directory}\n`);
    }

    await expect(tool.validate()).resolves.toMatchObject({ passed: true });
    const result = await tool.migrate({ projectId: 'regression-4847' });

    expect(result).toMatchObject({ success: true, migratedFiles: directories.length });
    expect(result.backupPath).toEqual(expect.any(String));
    for (const directory of directories) {
      const target = directory === tool.workingDir
        ? path.join(workspace, 'frameworks', 'sdlc-complete', 'working')
        : path.join(workspace, 'frameworks', 'sdlc-complete', 'projects', 'regression-4847', directory);
      expect(await fs.readFile(path.join(target, 'artifact.md'), 'utf8')).toBe(`Content for ${directory}\n`);
      expect(await fs.readFile(path.join(result.backupPath, directory, 'artifact.md'), 'utf8'))
        .toBe(`Content for ${directory}\n`);
      await expect(fs.access(path.join(workspace, directory))).rejects.toMatchObject({ code: 'ENOENT' });
    }
    await expect(fs.access(tool.migrationLockFile)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each([false, true])('preserves another migration lock (force=%s)', async (force) => {
    const tool = new MigrationTool(base);
    const lock = JSON.stringify({ timestamp: '2026-12-01T00:00:00.000Z', pid: 123 });
    await fs.writeFile(tool.migrationLockFile, lock);

    await expect(tool.migrate({ projectId: 'blocked', force, skipBackup: true })).rejects.toThrow();

    expect(await fs.readFile(tool.migrationLockFile, 'utf8')).toBe(lock);
    await expect(fs.access(path.join(base, 'frameworks', 'sdlc-complete')))
      .rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('acquires migration locks exclusively even after a successful preflight', async () => {
    const first = new MigrationTool(base);
    const second = new MigrationTool(base);
    await expect(second.validate()).resolves.toMatchObject({ passed: true });
    await first._createLock();
    const lock = await fs.readFile(first.migrationLockFile, 'utf8');

    await expect(second._createLock()).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await fs.readFile(first.migrationLockFile, 'utf8')).toBe(lock);
  });
});
