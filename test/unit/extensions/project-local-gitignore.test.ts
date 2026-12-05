/**
 * Unit tests for .gitignore self-heal in project-local bundle scaffolding.
 *
 * @source @src/extensions/project-local-gitignore.ts
 * @implements #1085
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'fs';
import { join } from 'path';
import { execFileSync } from 'child_process';
import { tmpdir } from 'os';
import {
  AIWG_GITIGNORE_SENTINEL,
  AIWG_GITIGNORE_TRAVERSAL,
  detectAiwgBlanketIgnore,
  appendAiwgSourceTrackBlock,
  checkBundleManifestIgnored,
} from '../../../src/extensions/project-local-gitignore.js';

function makeTmpDir(): string {
  return mkdtempSync(join(tmpdir(), 'aiwg-gitignore-test-'));
}

describe('project-local-gitignore', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it.skipIf(process.platform === 'win32')('omits unrelated shell values from the Git ignore helper', async () => {
    mkdirSync(join(tmpDir, '.git'));
    const observed = join(tmpDir, 'git-environment.json');
    writeFileSync(join(tmpDir, 'git'), `#!${process.execPath}\n` +
      `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(observed)}, JSON.stringify({env:{SYNTHETIC_GIT_SECRET:process.env.SYNTHETIC_GIT_SECRET},argv:process.argv.slice(2)}));\n`, { mode: 0o755 });
    vi.stubEnv('PATH', tmpDir);
    vi.stubEnv('SYNTHETIC_GIT_SECRET', 'synthetic-git-private-value');
    expect(await checkBundleManifestIgnored(tmpDir, '.aiwg/addons/example/manifest.json')).toBe(true);
    const child = JSON.parse(readFileSync(observed, 'utf8'));
    expect(child.env.SYNTHETIC_GIT_SECRET).toBeUndefined();
    expect(child.argv).toEqual(['check-ignore', '-q', '.aiwg/addons/example/manifest.json']);
  });

  describe('detectAiwgBlanketIgnore', () => {
    it('reports no .gitignore when missing', async () => {
      const r = await detectAiwgBlanketIgnore(tmpDir);
      expect(r.gitignoreExists).toBe(false);
      expect(r.blanketIgnore).toBe(false);
    });

    it('detects .aiwg/ blanket ignore', async () => {
      writeFileSync(join(tmpDir, '.gitignore'), 'node_modules\n.aiwg/\nbuild\n');
      const r = await detectAiwgBlanketIgnore(tmpDir);
      expect(r.gitignoreExists).toBe(true);
      expect(r.blanketIgnore).toBe(true);
      expect(r.hasExistingNegation).toBe(false);
      expect(r.hasManagedBlock).toBe(false);
    });

    it('detects .aiwg blanket ignore (no trailing slash)', async () => {
      writeFileSync(join(tmpDir, '.gitignore'), '.aiwg\n');
      const r = await detectAiwgBlanketIgnore(tmpDir);
      expect(r.blanketIgnore).toBe(true);
    });

    it('detects /.aiwg/ blanket ignore (path-anchored)', async () => {
      writeFileSync(join(tmpDir, '.gitignore'), '/.aiwg/\n');
      const r = await detectAiwgBlanketIgnore(tmpDir);
      expect(r.blanketIgnore).toBe(true);
    });

    it('detects .aiwg/* blanket ignore', async () => {
      writeFileSync(join(tmpDir, '.gitignore'), '.aiwg/*\n');
      const r = await detectAiwgBlanketIgnore(tmpDir);
      expect(r.blanketIgnore).toBe(true);
    });

    it('does NOT report blanket ignore for a specific subdirectory', async () => {
      writeFileSync(join(tmpDir, '.gitignore'), '.aiwg/working/\n.aiwg/research/\n');
      const r = await detectAiwgBlanketIgnore(tmpDir);
      expect(r.blanketIgnore).toBe(false);
    });

    it('detects existing source-directory negation', async () => {
      writeFileSync(
        join(tmpDir, '.gitignore'),
        '.aiwg/\n!.aiwg/addons/\n',
      );
      const r = await detectAiwgBlanketIgnore(tmpDir);
      expect(r.blanketIgnore).toBe(true);
      expect(r.hasExistingNegation).toBe(true);
    });

    it('detects existing managed block by sentinel', async () => {
      writeFileSync(
        join(tmpDir, '.gitignore'),
        `.aiwg/\n${AIWG_GITIGNORE_SENTINEL}\n!.aiwg/addons/\n`,
      );
      const r = await detectAiwgBlanketIgnore(tmpDir);
      expect(r.hasManagedBlock).toBe(true);
    });

    it('ignores comments when classifying', async () => {
      writeFileSync(join(tmpDir, '.gitignore'), '# .aiwg/\n# this is just a comment\n');
      const r = await detectAiwgBlanketIgnore(tmpDir);
      expect(r.blanketIgnore).toBe(false);
    });
  });

  describe('appendAiwgSourceTrackBlock', () => {
    it('no-ops when .gitignore is missing', async () => {
      const r = await appendAiwgSourceTrackBlock(tmpDir);
      expect(r.added).toBe(false);
      expect(r.reason).toMatch(/no \.gitignore/);
    });

    it('no-ops when .aiwg/ is not blanket-ignored', async () => {
      writeFileSync(join(tmpDir, '.gitignore'), 'node_modules\n.aiwg/working/\n');
      const r = await appendAiwgSourceTrackBlock(tmpDir);
      expect(r.added).toBe(false);
      expect(r.reason).toMatch(/no blanket .aiwg ignore/);
    });

    it('no-ops when operator already has !.aiwg negation', async () => {
      writeFileSync(
        join(tmpDir, '.gitignore'),
        '.aiwg/\n!.aiwg/extensions/\n',
      );
      const r = await appendAiwgSourceTrackBlock(tmpDir);
      expect(r.added).toBe(false);
      expect(r.reason).toMatch(/explicit !\.aiwg negation/);
    });

    it('appends the un-ignore block when blanket-ignored', async () => {
      writeFileSync(join(tmpDir, '.gitignore'), 'node_modules\n.aiwg/\n');
      const r = await appendAiwgSourceTrackBlock(tmpDir);
      expect(r.added).toBe(true);

      const content = readFileSync(join(tmpDir, '.gitignore'), 'utf8');
      expect(content).toContain(AIWG_GITIGNORE_SENTINEL);
      expect(content).toContain('!.aiwg/aiwg.config');
      expect(content).toContain('!.aiwg/quickref.json');
      expect(content).toContain('!.aiwg/addons/');
      expect(content).toContain('!.aiwg/extensions/');
      expect(content).toContain('!.aiwg/frameworks/');
      expect(content).toContain('!.aiwg/plugins/');
      expect(content).toContain('!.aiwg/providers/');
    });

    it('is idempotent — running twice does not duplicate the block', async () => {
      writeFileSync(join(tmpDir, '.gitignore'), 'node_modules\n.aiwg/\n');
      await appendAiwgSourceTrackBlock(tmpDir);
      const r2 = await appendAiwgSourceTrackBlock(tmpDir);
      expect(r2.added).toBe(false);
      expect(r2.reason).toMatch(/block already present/);

      const content = readFileSync(join(tmpDir, '.gitignore'), 'utf8');
      const sentinelCount = content.split(AIWG_GITIGNORE_SENTINEL).length - 1;
      expect(sentinelCount).toBe(1);
    });

    it('repairs an older managed block to track the canonical quickref source', async () => {
      writeFileSync(
        join(tmpDir, '.gitignore'),
        `.aiwg/\n${AIWG_GITIGNORE_SENTINEL}\n!.aiwg/aiwg.config\n!.aiwg/addons/\n`,
      );
      const result = await appendAiwgSourceTrackBlock(tmpDir);
      expect(result.added).toBe(true);
      expect(result.reason).toMatch(/quickref\.json/);
      expect(readFileSync(join(tmpDir, '.gitignore'), 'utf8')).toContain('!.aiwg/quickref.json');
    });

    it('appends a trailing newline when .gitignore lacks one', async () => {
      writeFileSync(join(tmpDir, '.gitignore'), '.aiwg/'); // no trailing \n
      await appendAiwgSourceTrackBlock(tmpDir);
      const content = readFileSync(join(tmpDir, '.gitignore'), 'utf8');
      // Should not produce a malformed line like ".aiwg/# AIWG..."
      expect(content).toMatch(/\.aiwg\/\n/);
    });

    // Real `git check-ignore` decides whether the block actually tracks sources (#4760).
    function gitRepo(gitignore: string): void {
      execFileSync('git', ['init', '-q', tmpDir], { timeout: 10_000 });
      for (const dir of ['.aiwg/addons/example', '.aiwg/working']) mkdirSync(join(tmpDir, dir), { recursive: true });
      writeFileSync(join(tmpDir, '.aiwg/addons/example/manifest.json'), '{}\n');
      writeFileSync(join(tmpDir, '.aiwg/aiwg.config'), '{}\n');
      writeFileSync(join(tmpDir, '.aiwg/working/scratch.txt'), 'runtime\n');
      writeFileSync(join(tmpDir, '.gitignore'), gitignore);
    }
    const manifest = '.aiwg/addons/example/manifest.json';

    it.skipIf(process.platform === 'win32').each(['.aiwg', '.aiwg/', '/.aiwg/', '.aiwg/*', '.aiwg/**'])(
      'makes bundle sources tracked under a %s blanket ignore while runtime files stay ignored', async blanket => {
        gitRepo(`node_modules\n${blanket}\n`);
        expect(await checkBundleManifestIgnored(tmpDir, manifest)).toBe(true);
        expect((await appendAiwgSourceTrackBlock(tmpDir)).added).toBe(true);
        expect(await checkBundleManifestIgnored(tmpDir, manifest)).toBe(false);
        expect(await checkBundleManifestIgnored(tmpDir, '.aiwg/aiwg.config')).toBe(false);
        expect(await checkBundleManifestIgnored(tmpDir, '.aiwg/working/scratch.txt')).toBe(true);
      });

    it.skipIf(process.platform === 'win32')('repairs an older managed block that never made sources traversable', async () => {
      gitRepo(`.aiwg/\n${AIWG_GITIGNORE_SENTINEL}\n!.aiwg/aiwg.config\n!.aiwg/quickref.json\n` +
        '!.aiwg/quickref.config.json\n!.aiwg/addons/\n');
      expect(await checkBundleManifestIgnored(tmpDir, manifest)).toBe(true);
      const result = await appendAiwgSourceTrackBlock(tmpDir);
      expect(result).toEqual({ added: true,
        reason: 'updated managed block to track !.aiwg/, .aiwg/*, !.aiwg/addons/**' });
      const lines = readFileSync(join(tmpDir, '.gitignore'), 'utf8').split('\n');
      const sentinel = lines.indexOf(AIWG_GITIGNORE_SENTINEL);
      expect(lines.slice(sentinel + 1, sentinel + 3)).toEqual([...AIWG_GITIGNORE_TRAVERSAL]);
      expect(await checkBundleManifestIgnored(tmpDir, manifest)).toBe(false);
      expect(await checkBundleManifestIgnored(tmpDir, '.aiwg/working/scratch.txt')).toBe(true);
      expect(await appendAiwgSourceTrackBlock(tmpDir)).toEqual({ added: false, reason: 'block already present — no change' });
    });

    it('preserves original .gitignore content', async () => {
      const original = '# my project\nnode_modules/\n.env\n.aiwg/\nbuild/\n';
      writeFileSync(join(tmpDir, '.gitignore'), original);
      await appendAiwgSourceTrackBlock(tmpDir);
      const content = readFileSync(join(tmpDir, '.gitignore'), 'utf8');
      expect(content.startsWith(original)).toBe(true);
    });
  });
});
