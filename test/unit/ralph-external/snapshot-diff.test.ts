import { describe, it, expect } from 'vitest';
// @ts-ignore - ESM import
import { SnapshotManager } from '../../../tools/ralph-external/snapshot-manager.mjs';

// calculateDiff only consumes the supplied snapshots; it performs no file I/O.
const snapshotManager = new SnapshotManager('unused-pure-diff');

describe('SnapshotManager', () => {
  describe('calculateDiff', () => {
    it('should calculate basic diff between snapshots', () => {
      // Create pre-snapshot
      const preSnapshot = {
        timestamp: new Date().toISOString(),
        git: {
          branch: 'main',
          commit: 'abc123',
          staged: [],
          unstaged: [],
          untracked: [],
        },
        keyFiles: [],
        aiwg: {
          files: [],
          ralphState: null,
        },
      };

      // Create post-snapshot (1 hour later)
      const postTime = new Date(Date.now() + 3600000);
      const postSnapshot = {
        timestamp: postTime.toISOString(),
        git: {
          branch: 'main',
          commit: 'def456',
          staged: [],
          unstaged: [],
          untracked: [],
        },
        fileDiffs: [
          { path: 'new-file.ts', status: 'added' as const },
          { path: 'existing.ts', status: 'modified' as const, diff: '...' },
        ],
        commits: ['def456 Add new file', 'abc124 Update existing'],
        aiwg: {
          files: [],
          ralphState: null,
        },
        tests: {
          found: false,
        },
      };

      const diff = snapshotManager.calculateDiff(preSnapshot, postSnapshot);

      expect(diff.duration).toContain('1h');
      expect(diff.durationMs).toBeGreaterThan(3000000);
      expect(diff.filesAdded).toContain('new-file.ts');
      expect(diff.filesModified).toContain('existing.ts');
      expect(diff.commitCount).toBe(2);
    });

    it('should detect .aiwg artifacts created', () => {
      const preSnapshot = {
        timestamp: new Date().toISOString(),
        git: { branch: 'main', commit: 'abc', staged: [], unstaged: [], untracked: [] },
        keyFiles: [],
        aiwg: {
          files: [],
          ralphState: null,
        },
      };

      const postSnapshot = {
        timestamp: new Date().toISOString(),
        git: { branch: 'main', commit: 'def', staged: [], unstaged: [], untracked: [] },
        fileDiffs: [],
        commits: [],
        aiwg: {
          files: [
            {
              path: '.aiwg/requirements/user-stories.md',
              hash: 'abc123',
              size: 100,
              mtime: new Date().toISOString(),
            },
          ],
          ralphState: null,
        },
        tests: { found: false },
      };

      const diff = snapshotManager.calculateDiff(preSnapshot, postSnapshot);

      expect(diff.aiwgArtifactsCreated).toHaveLength(1);
      expect(diff.aiwgArtifactsCreated[0]).toContain('user-stories.md');
    });

    it('should detect .aiwg artifacts updated', () => {
      const preSnapshot = {
        timestamp: new Date().toISOString(),
        git: { branch: 'main', commit: 'abc', staged: [], unstaged: [], untracked: [] },
        keyFiles: [],
        aiwg: {
          files: [
            {
              path: '.aiwg/architecture/sad.md',
              hash: 'oldhash',
              size: 100,
              mtime: new Date().toISOString(),
            },
          ],
          ralphState: null,
        },
      };

      const postSnapshot = {
        timestamp: new Date().toISOString(),
        git: { branch: 'main', commit: 'def', staged: [], unstaged: [], untracked: [] },
        fileDiffs: [],
        commits: [],
        aiwg: {
          files: [
            {
              path: '.aiwg/architecture/sad.md',
              hash: 'newhash',
              size: 200,
              mtime: new Date().toISOString(),
            },
          ],
          ralphState: null,
        },
        tests: { found: false },
      };

      const diff = snapshotManager.calculateDiff(preSnapshot, postSnapshot);

      expect(diff.aiwgArtifactsUpdated).toHaveLength(1);
      expect(diff.aiwgArtifactsUpdated[0]).toContain('sad.md');
    });

    it('should include test summary if tests were run', () => {
      const preSnapshot = {
        timestamp: new Date().toISOString(),
        git: { branch: 'main', commit: 'abc', staged: [], unstaged: [], untracked: [] },
        keyFiles: [],
        aiwg: { files: [], ralphState: null },
      };

      const postSnapshot = {
        timestamp: new Date().toISOString(),
        git: { branch: 'main', commit: 'def', staged: [], unstaged: [], untracked: [] },
        fileDiffs: [],
        commits: [],
        aiwg: { files: [], ralphState: null },
        tests: {
          found: true,
          file: 'test-results.json',
          summary: {
            type: 'jest',
            total: 20,
            passed: 18,
            failed: 2,
            skipped: 0,
          },
        },
      };

      const diff = snapshotManager.calculateDiff(preSnapshot, postSnapshot);

      expect(diff.hasTests).toBe(true);
      expect(diff.testSummary).toBeDefined();
      expect(diff.testSummary?.passed).toBe(18);
    });
  });

});
