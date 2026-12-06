/**
 * MigrationTool report tests.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import { MigrationTool } from '../../../tools/workspace/migration-tool.mjs';

describe('MigrationTool.getMigrationReport', () => {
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
});
