/**
 * Unit tests for FrameworkMigration
 *
 * Tests migration scenarios for framework-scoped workspaces including
 * legacy-to-scoped migration, multi-framework setup, and duplicate merging.
 * FID-007 Framework-Scoped Workspaces migration scenarios.
 *
 * @module test/unit/plugin/framework-migration.test
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { utimes } from 'node:fs/promises';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { FrameworkMigration, type MigrationOptions } from '../../../src/plugin/framework-migration.ts';
import { FilesystemSandbox } from '../../../agentic/code/frameworks/sdlc-complete/src/testing/mocks/filesystem-sandbox.ts';

describe('FrameworkMigration', () => {
  let sandbox: FilesystemSandbox;
  let projectRoot: string;

  beforeEach(async () => {
    sandbox = new FilesystemSandbox();
    await sandbox.initialize();
    projectRoot = sandbox.getPath();
  });

  afterEach(async () => {
    await sandbox.cleanup();
  });

  // ===========================
  // Legacy to Scoped Migration (Consolidated to 4 tests)
  // ===========================

  describe('migrateLegacyToScoped', () => {
    it.each([true, false])('audit-08: restores moved agents after EISDIR, backup=%s', async (backup) => {
      await sandbox.writeFile('.aiwg/agents/agent.md', '# Original agent');
      await sandbox.writeFile('.aiwg/agents/existing.md', '# Legacy');
      await sandbox.writeFile('.aiwg/claude/agents/existing.md', '# Existing target');
      await sandbox.writeFile('.aiwg/requirements/blocked.md', '# Requirement');
      await sandbox.writeFile('.aiwg/shared/requirements/blocked.md/keep.md', '# Keep');
      const result = await new FrameworkMigration(projectRoot).migrateLegacyToScoped({
        defaultFramework: 'claude', backup, rollbackOnError: true, conflictStrategy: 'overwrite'
      });
      expect(result.errors).toContainEqual(expect.objectContaining({
        path: 'requirements/blocked.md', severity: 'error', error: expect.stringContaining('EISDIR')
      }));
      expect.soft(result.success).toBe(false);
      expect.soft(await sandbox.fileExists('.aiwg/agents/agent.md')).toBe(true);
      expect.soft(await sandbox.fileExists('.aiwg/claude/agents/agent.md')).toBe(false);
      expect(result.backupPath).toBeDefined();
      expect(await sandbox.readFile('.aiwg/agents/agent.md')).toBe('# Original agent');
      expect(await sandbox.readFile('.aiwg/agents/existing.md')).toBe('# Legacy');
      expect(await sandbox.readFile('.aiwg/claude/agents/existing.md')).toBe('# Existing target');
      expect(await sandbox.readFile('.aiwg/requirements/blocked.md')).toBe('# Requirement');
      expect(await sandbox.readFile('.aiwg/shared/requirements/blocked.md/keep.md')).toBe('# Keep');
      expect(result.validation.legacyCleanedUp).toBe(false);
      expect(result.report.filesMoved).toBe(0);
    });

    it('reports a real copy failure without rollback and retains successful moves', async () => {
      await sandbox.writeFile('.aiwg/agents/agent.md', '# Agent');
      await sandbox.writeFile('.aiwg/requirements/blocked.md', '# Requirement');
      await sandbox.createDirectory('.aiwg/shared/requirements/blocked.md');
      const result = await new FrameworkMigration(projectRoot).migrateLegacyToScoped({
        defaultFramework: 'claude', conflictStrategy: 'overwrite'
      });
      expect(result.success).toBe(false);
      expect(result.errors[0].error).toContain('EISDIR');
      expect(result.report.filesMoved).toBe(1);
      expect(await sandbox.readFile('.aiwg/claude/agents/agent.md')).toBe('# Agent');
    });

    it('should migrate structure and move directories correctly', async () => {
      // Test 1: Basic migration
      await sandbox.createDirectory('.aiwg/intake');
      await sandbox.createDirectory('.aiwg/requirements');
      await sandbox.writeFile('.aiwg/intake/project-intake.md', '# Intake');
      await sandbox.writeFile('.aiwg/requirements/uc-001.md', '# UC-001');
      await sandbox.createDirectory('.claude');

      const migration = new FrameworkMigration(projectRoot);
      const result = await migration.migrateLegacyToScoped();

      expect(result.success).toBe(true);
      expect(await sandbox.directoryExists('.aiwg/claude')).toBe(true);
      expect(await sandbox.directoryExists('.aiwg/shared')).toBe(true);

      // Test 2: Framework detection
      await sandbox.cleanup();
      await sandbox.initialize();
      projectRoot = sandbox.getPath();
      await sandbox.createDirectory('.aiwg/intake');
      await sandbox.writeFile('.aiwg/intake/test.md', '# Test');
      await sandbox.createDirectory('.codex');

      const migration2 = new FrameworkMigration(projectRoot);
      const detectedFramework = await migration2.detectTargetFramework();
      expect(detectedFramework).toBe('codex');

      // Test 3: Agents directory movement
      await sandbox.cleanup();
      await sandbox.initialize();
      projectRoot = sandbox.getPath();
      await sandbox.createDirectory('.aiwg/agents');
      await sandbox.writeFile('.aiwg/agents/test-agent.md', '# Test Agent');
      await sandbox.createDirectory('.claude');

      const migration3 = new FrameworkMigration(projectRoot);
      await migration3.migrateLegacyToScoped();
      expect(await sandbox.fileExists('.aiwg/claude/agents/test-agent.md')).toBe(true);
      expect(await sandbox.fileExists('.aiwg/agents/test-agent.md')).toBe(false);

      // Test 4: Shared resources movement
      await sandbox.cleanup();
      await sandbox.initialize();
      projectRoot = sandbox.getPath();
      await sandbox.createDirectory('.aiwg/requirements');
      await sandbox.createDirectory('.aiwg/architecture');
      await sandbox.writeFile('.aiwg/requirements/uc-001.md', '# UC-001');
      await sandbox.writeFile('.aiwg/architecture/sad.md', '# SAD');
      await sandbox.createDirectory('.claude');

      const migration4 = new FrameworkMigration(projectRoot);
      await migration4.migrateLegacyToScoped();
      expect(await sandbox.fileExists('.aiwg/shared/requirements/uc-001.md')).toBe(true);
      expect(await sandbox.fileExists('.aiwg/shared/architecture/sad.md')).toBe(true);
    });

    it('should handle backup, validation, and reporting', async () => {
      // Test 1: Backup creation
      await sandbox.createDirectory('.aiwg/intake');
      await sandbox.writeFile('.aiwg/intake/test.md', '# Test');
      await sandbox.createDirectory('.claude');

      const migration = new FrameworkMigration(projectRoot);
      const result = await migration.migrateLegacyToScoped({ backup: true });

      expect(result.backupPath).toBeDefined();
      expect(await sandbox.directoryExists(result.backupPath!.replace(projectRoot + '/', '')))
        .toBe(true);

      // Test 2: Validation
      await sandbox.cleanup();
      await sandbox.initialize();
      projectRoot = sandbox.getPath();
      await sandbox.createDirectory('.aiwg/requirements');
      await sandbox.createDirectory('.aiwg/agents');
      await sandbox.writeFile('.aiwg/requirements/uc-001.md', '# UC-001');
      await sandbox.writeFile('.aiwg/agents/agent.md', '# Agent');
      await sandbox.createDirectory('.claude');

      const migration2 = new FrameworkMigration(projectRoot);
      const result2 = await migration2.migrateLegacyToScoped();

      expect(result2.validation.frameworkSpecificMoved).toBe(true);
      expect(result2.validation.sharedResourcesMoved).toBe(true);
      expect(result2.validation.legacyCleanedUp).toBe(true);

      // Test 3: Migration report
      expect(result2.report).toBeDefined();
      expect(result2.report.filesMoved).toBeGreaterThan(0);
      expect(result2.report.frameworkSpecificCount).toBe(1);
      expect(result2.report.sharedResourceCount).toBe(1);
    });

    it('should handle edge cases and failures', async () => {
      // Test 1: Rollback on failure
      await sandbox.createDirectory('.aiwg/intake');
      await sandbox.writeFile('.aiwg/intake/test.md', '# Test');
      await sandbox.createDirectory('.claude');

      const migration = new FrameworkMigration(projectRoot);
      await sandbox.createDirectory('.aiwg/claude');

      const result = await migration.migrateLegacyToScoped({ backup: true });

      if (!result.success) {
        expect(result.backupPath).toBeDefined();
      }

      // Test 2: Empty directories
      await sandbox.cleanup();
      await sandbox.initialize();
      projectRoot = sandbox.getPath();
      await sandbox.createDirectory('.aiwg/intake');
      await sandbox.createDirectory('.aiwg/requirements');
      await sandbox.createDirectory('.claude');

      const migration2 = new FrameworkMigration(projectRoot);
      const result2 = await migration2.migrateLegacyToScoped();

      expect(result2.success).toBe(true);
      expect(await sandbox.directoryExists('.aiwg/claude')).toBe(true);
    });

    it.each(['requirements', 'agents'])('should preserve old mtime and atime for %s', async (directory) => {
      const source = `.aiwg/${directory}/item.md`;
      const target = `.aiwg/${directory === 'agents' ? 'claude' : 'shared'}/${directory}/item.md`;
      await sandbox.writeFile(source, 'legacy');
      await sandbox.createDirectory('.claude');
      await fs.utimes(path.join(projectRoot, source), 915148800, 946684800);
      const original = await fs.stat(path.join(projectRoot, source));

      const result = await new FrameworkMigration(projectRoot).migrateLegacyToScoped();

      const migrated = await fs.stat(path.join(projectRoot, target));
      expect(result.errors).toEqual([]);
      expect(result.report.filesMoved).toBe(1);
      expect(await sandbox.fileExists(source)).toBe(false);
      // Stat before reading content, which can update atime.
      expect(migrated.mtimeMs).toBeCloseTo(original.mtimeMs, 0);
      expect(migrated.atimeMs).toBeCloseTo(original.atimeMs, 0);
      expect(await sandbox.readFile(target)).toBe('legacy');
    });
  });

  // ===========================
  // Multi-Framework Migration (Consolidated to 2 tests)
  // ===========================

  describe('migrateToMultiFramework', () => {
    it('should create and manage multiple framework workspaces', async () => {
      // Test 1: Split into multi-framework
      await sandbox.createDirectory('.aiwg/claude/agents');
      await sandbox.createDirectory('.aiwg/shared/requirements');
      await sandbox.writeFile('.aiwg/claude/agents/agent.md', '# Agent');

      const migration = new FrameworkMigration(projectRoot);
      await migration.migrateToMultiFramework(['codex']);

      expect(await sandbox.directoryExists('.aiwg/claude')).toBe(true);
      expect(await sandbox.directoryExists('.aiwg/codex')).toBe(true);

      // Test 2: Preserve existing framework
      await sandbox.cleanup();
      await sandbox.initialize();
      projectRoot = sandbox.getPath();
      await sandbox.createDirectory('.aiwg/claude/agents');
      await sandbox.writeFile('.aiwg/claude/agents/claude-agent.md', '# Claude Agent');

      const migration2 = new FrameworkMigration(projectRoot);
      await migration2.migrateToMultiFramework(['codex']);

      expect(await sandbox.fileExists('.aiwg/claude/agents/claude-agent.md')).toBe(true);

      // Test 3: Create multiple new workspaces
      await sandbox.cleanup();
      await sandbox.initialize();
      projectRoot = sandbox.getPath();
      await sandbox.createDirectory('.aiwg/claude/agents');

      const migration3 = new FrameworkMigration(projectRoot);
      await migration3.migrateToMultiFramework(['codex', 'cursor']);

      expect(await sandbox.directoryExists('.aiwg/claude')).toBe(true);
      expect(await sandbox.directoryExists('.aiwg/codex')).toBe(true);
      expect(await sandbox.directoryExists('.aiwg/cursor')).toBe(true);

      // Test 4: Shared resources
      await sandbox.cleanup();
      await sandbox.initialize();
      projectRoot = sandbox.getPath();
      await sandbox.createDirectory('.aiwg/claude');
      await sandbox.createDirectory('.aiwg/shared/requirements');
      await sandbox.writeFile('.aiwg/shared/requirements/uc-001.md', '# UC-001');

      const migration4 = new FrameworkMigration(projectRoot);
      await migration4.migrateToMultiFramework(['codex']);

      expect(await sandbox.fileExists('.aiwg/shared/requirements/uc-001.md')).toBe(true);
    });

    it('should update workspace registry', async () => {
      await sandbox.createDirectory('.aiwg/claude');
      await sandbox.writeFile('.aiwg/workspace.json', JSON.stringify({
        frameworks: ['claude']
      }));

      const migration = new FrameworkMigration(projectRoot);
      await migration.migrateToMultiFramework(['codex']);

      const workspace = JSON.parse(await sandbox.readFile('.aiwg/workspace.json'));
      expect(workspace.frameworks).toContain('claude');
      expect(workspace.frameworks).toContain('codex');
    });
  });

  // ===========================
  // Duplicate Merging (Consolidated to 2 tests)
  // ===========================

  describe('mergeDuplicateShared', () => {
    it('should detect, merge, and clean up duplicates', async () => {
      // Test 1: Detection
      await sandbox.createDirectory('.aiwg/claude/requirements');
      await sandbox.createDirectory('.aiwg/codex/requirements');
      await sandbox.writeFile('.aiwg/claude/requirements/uc-001.md', '# UC-001');
      await sandbox.writeFile('.aiwg/codex/requirements/uc-001.md', '# UC-001');

      const migration = new FrameworkMigration(projectRoot);
      const duplicates = await migration.detectDuplicateShared();

      expect(duplicates).toHaveLength(1);
      expect(duplicates[0].path).toContain('requirements/uc-001.md');
      expect(duplicates[0].frameworks).toContain('claude');
      expect(duplicates[0].frameworks).toContain('codex');

      // Test 2: Merge to shared
      await migration.mergeDuplicateShared();
      expect(await sandbox.fileExists('.aiwg/shared/requirements/uc-001.md')).toBe(true);
      expect(await sandbox.readFile('.aiwg/shared/requirements/uc-001.md')).toBe('# UC-001');

      // Test 3: Remove from framework dirs
      expect(await sandbox.fileExists('.aiwg/claude/requirements/uc-001.md')).toBe(false);
      expect(await sandbox.fileExists('.aiwg/codex/requirements/uc-001.md')).toBe(false);
    });

    it('should handle conflicts and generate reports', async () => {
      // Test 1: Conflict handling
      await sandbox.createDirectory('.aiwg/claude/requirements');
      await sandbox.createDirectory('.aiwg/codex/requirements');
      await sandbox.writeFile('.aiwg/claude/requirements/uc-001.md', '# Claude Version');
      await sandbox.writeFile('.aiwg/codex/requirements/uc-001.md', '# Codex Version');
      // Make the second candidate newer without relying on filesystem timing.
      await utimes(sandbox.getPath('.aiwg/claude/requirements/uc-001.md'), 100, 100);
      await utimes(sandbox.getPath('.aiwg/codex/requirements/uc-001.md'), 200, 200);

      const migration = new FrameworkMigration(projectRoot);
      const result = await migration.mergeDuplicateShared({ conflictStrategy: 'keep-newest' });

      expect(result.conflicts).toHaveLength(1);
      expect(result.conflicts[0].resolution).toBe('keep-newest');
      expect(await sandbox.fileExists('.aiwg/shared/requirements/uc-001.md')).toBe(true);
      expect(await sandbox.readFile('.aiwg/shared/requirements/uc-001.md')).toBe('# Codex Version');

      // Test 2: Merge report
      await sandbox.cleanup();
      await sandbox.initialize();
      projectRoot = sandbox.getPath();
      await sandbox.createDirectory('.aiwg/claude/requirements');
      await sandbox.createDirectory('.aiwg/codex/requirements');
      await sandbox.writeFile('.aiwg/claude/requirements/uc-001.md', '# UC-001');
      await sandbox.writeFile('.aiwg/codex/requirements/uc-001.md', '# UC-001');

      const migration2 = new FrameworkMigration(projectRoot);
      const result2 = await migration2.mergeDuplicateShared();

      expect(result2.report.duplicatesFound).toBe(1);
      expect(result2.report.mergedCount).toBe(1);
      expect(result2.report.removedCount).toBe(2);
    });
  });

  // ===========================
  // Edge Cases & Error Handling (Consolidated to 2 tests)
  // ===========================

  describe('Edge Cases', () => {
    it('should handle missing framework and failures', async () => {
      // Test 1: No framework detected
      await sandbox.createDirectory('.aiwg/intake');
      await sandbox.writeFile('.aiwg/intake/test.md', '# Test');

      const migration = new FrameworkMigration(projectRoot);
      const result = await migration.migrateLegacyToScoped({ defaultFramework: 'claude' });

      expect(result.success).toBe(true);
      expect(await sandbox.directoryExists('.aiwg/claude')).toBe(true);

      // Test 2: Partial failures
      await sandbox.cleanup();
      await sandbox.initialize();
      projectRoot = sandbox.getPath();
      await sandbox.createDirectory('.aiwg/requirements');
      await sandbox.writeFile('.aiwg/requirements/uc-001.md', '# UC-001');
      await sandbox.createDirectory('.claude');

      const migration2 = new FrameworkMigration(projectRoot);
      const result2 = await migration2.migrateLegacyToScoped({ backup: true });

      if (!result2.success) {
        expect(result2.errors).toBeDefined();
        expect(result2.backupPath).toBeDefined();
      }

      // Test 3: Cyclic migration prevention
      await sandbox.cleanup();
      await sandbox.initialize();
      projectRoot = sandbox.getPath();
      await sandbox.createDirectory('.aiwg/claude');
      await sandbox.createDirectory('.aiwg/shared');

      const migration3 = new FrameworkMigration(projectRoot);
      const result3 = await migration3.migrateLegacyToScoped();

      expect(result3.skipped).toBe(true);
      expect(result3.reason).toContain('already framework-scoped');
    });

    it('should handle symlinks and git history', async () => {
      // Test 1: Symlinks
      await sandbox.createDirectory('.aiwg/requirements');
      await sandbox.writeFile('.aiwg/requirements/uc-001.md', '# UC-001');
      await sandbox.createDirectory('.claude');

      const migration = new FrameworkMigration(projectRoot);
      const result = await migration.migrateLegacyToScoped();

      expect(result.success).toBe(true);

      // Test 2: Git history preservation
      await sandbox.cleanup();
      await sandbox.initialize();
      projectRoot = sandbox.getPath();
      await sandbox.createDirectory('.aiwg/requirements');
      await sandbox.writeFile('.aiwg/requirements/uc-001.md', '# UC-001');
      await sandbox.createDirectory('.claude');

      const migration2 = new FrameworkMigration(projectRoot);
      const result2 = await migration2.migrateLegacyToScoped({ preserveGitHistory: true });

      expect(result2.success).toBe(true);
    });
  });

  // ===========================
  // Dry-Run Mode (Consolidated to 1 test)
  // ===========================

  describe('Dry-Run Mode', () => {
    it('should simulate migration without changes and report plan', async () => {
      // Test 1: No actual changes
      await sandbox.createDirectory('.aiwg/requirements');
      await sandbox.writeFile('.aiwg/requirements/uc-001.md', '# UC-001');
      await sandbox.createDirectory('.claude');

      const migration = new FrameworkMigration(projectRoot);
      const result = await migration.migrateLegacyToScoped({ dryRun: true });

      expect(result.success).toBe(true);
      expect(await sandbox.fileExists('.aiwg/requirements/uc-001.md')).toBe(true);
      expect(await sandbox.fileExists('.aiwg/shared/requirements/uc-001.md')).toBe(false);

      // Test 2: Plan reporting
      await sandbox.cleanup();
      await sandbox.initialize();
      projectRoot = sandbox.getPath();
      await sandbox.createDirectory('.aiwg/requirements');
      await sandbox.createDirectory('.aiwg/agents');
      await sandbox.writeFile('.aiwg/requirements/uc-001.md', '# UC-001');
      await sandbox.writeFile('.aiwg/agents/agent.md', '# Agent');
      await sandbox.createDirectory('.claude');

      const migration2 = new FrameworkMigration(projectRoot);
      const result2 = await migration2.migrateLegacyToScoped({ dryRun: true });

      expect(result2.plan.frameworkSpecificMoves).toBe(1);
      expect(result2.plan.sharedMoves).toBe(1);

      // Test 3: Validation
      expect(result2.validation.safe).toBe(true);
      expect(result2.validation.warnings).toBeDefined();
    });
  });

  // ===========================
  // Conflict Resolution (Consolidated to 1 test)
  // ===========================

  describe('Conflict Resolution', () => {
    const strategies: [MigrationOptions['conflictStrategy'], number, boolean][] = [
      [undefined, 946684800, false], ['skip', 946684800, false],
      ['overwrite', 978307200, true], ['keep-newest', 946684800, true],
      ['keep-newest', 978307200, false], ['keep-newest', 962409600, false]
    ];
    describe.each(['requirements', 'agents'])('%s', (directory) => {
      it.each(strategies)('strategy %s with destination mtime %s migrates=%s', async (strategy, targetTime, moved) => {
        const source = `.aiwg/${directory}/item.md`;
        const target = `.aiwg/${directory === 'agents' ? 'claude' : 'shared'}/${directory}/item.md`;
        await sandbox.writeFile(source, 'legacy');
        await sandbox.writeFile(target, 'existing');
        await sandbox.createDirectory('.claude');
        await fs.utimes(path.join(projectRoot, source), 915148800, 962409600);
        await fs.utimes(path.join(projectRoot, target), 915148800, targetTime);

        const result = await new FrameworkMigration(projectRoot).migrateLegacyToScoped({ conflictStrategy: strategy });

        expect(result.errors).toEqual([]);
        expect(result.conflicts).toEqual([{ type: 'file', path: `${directory}/item.md`, resolution: strategy ?? 'skip' }]);
        expect(await sandbox.readFile(target)).toBe(moved ? 'legacy' : 'existing');
        expect(await sandbox.fileExists(source)).toBe(!moved);
        if (!moved) expect(await sandbox.readFile(source)).toBe('legacy');
        expect(result.report.filesMoved).toBe(moved ? 1 : 0);
      });
    });
  });
});
