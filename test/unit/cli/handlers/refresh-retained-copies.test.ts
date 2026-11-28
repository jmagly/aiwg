// #4538: index-only refresh keeps retained agent/command copies, so their staleness must stay visible
// and every remediation must name a command that actually clears it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { detectStaleProviderTrees, staleProviderTreeRemediation } from '../../../../src/cli/handlers/refresh.js';
import { deploymentStaleness } from '../../../../src/cli/services/deployment-staleness.js';

let root: string;
let projectRoot: string;
let frameworkRoot: string;
const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-refresh-retained-'));
  projectRoot = path.join(root, 'project');
  frameworkRoot = path.join(root, 'framework');
  write(path.join(frameworkRoot, 'package.json'), JSON.stringify({ name: 'aiwg', version: '2026.11.10' }));
  // Copies deployed by an older package before index-only use; legacy receipts carry no sourceHash.
  write(path.join(projectRoot, '.claude/agents/aiwg-model-coding-worker.md'), '# aiwg:managed v2026.11.1 bundled\nname: aiwg-model-coding-worker\n');
  write(path.join(projectRoot, '.claude/commands/project-status.md'), '# aiwg:managed v2026.11.1 bundled\nProject status.\n');
  // Rules rewritten by this refresh carry the current marker.
  write(path.join(projectRoot, '.claude/rules/core-anti-laziness.md'), '<!-- aiwg:managed v2026.11.10 bundled -->\n# Core\n');
});
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

describe('retained provider copies after an index-only refresh (#4538)', () => {
  it('reports the refreshed provider\'s own retained copies instead of skipping them', async () => {
    const trees = await detectStaleProviderTrees({ projectRoot, frameworkRoot, provider: 'claude', currentVersion: '2026.11.10' });
    expect(trees).toHaveLength(1);
    expect(trees[0]).toMatchObject({ provider: 'claude', version: '2026.11.1', total: 2, counts: { agents: 1, commands: 1, rules: 0 } });
  });

  it('does not report copies the refresh rewrote with the current marker', async () => {
    for (const file of ['.claude/agents/aiwg-model-coding-worker.md', '.claude/commands/project-status.md']) {
      write(path.join(projectRoot, file), '# aiwg:managed v2026.11.10 bundled\nCurrent.\n');
    }
    expect(await detectStaleProviderTrees({ projectRoot, frameworkRoot, provider: 'claude', currentVersion: '2026.11.10' })).toEqual([]);
  });

  it('never tells the operator to rerun refresh for agent or command copies', () => {
    const text = staleProviderTreeRemediation({ provider: 'claude', counts: { agents: 12, commands: 2, rules: 0 } });
    expect(text).not.toContain('aiwg refresh');
    expect(text).toContain("aiwg use all --copy-all --provider claude");
    expect(text).toContain("aiwg remove all --provider claude --dry-run");
  });

  it('names refresh for the rules part of a mixed tree only', () => {
    const text = staleProviderTreeRemediation({ provider: 'codex', counts: { agents: 12, commands: 10, rules: 5 } });
    expect(text.startsWith("Refresh its rules with 'aiwg refresh --provider codex'. ")).toBe(true);
    expect(text).toContain("aiwg use all --copy-all --provider codex");
  });

  it('keeps refresh as the remediation when only rules are stale', () => {
    expect(staleProviderTreeRemediation({ provider: 'codex', counts: { agents: 0, commands: 0, rules: 5 } }))
      .toBe("Refresh it with 'aiwg refresh --provider codex'.");
    expect(staleProviderTreeRemediation({ provider: 'codex', counts: { agents: 0, commands: 0, rules: 5 } }, 'user'))
      .toBe("Refresh it with 'aiwg refresh --provider codex --global'.");
  });

  it('gives doctor a stale-tree remediation that is not the circular refresh', async () => {
    const findings = await deploymentStaleness({ projectRoot, frameworkRoot, provider: 'claude', scope: 'project', requestedBundles: [] }, {});
    const tree = findings.find(item => item.id === 'deployment-stale-tree');
    expect(tree?.message).toBe('Stale claude deployment: 2 AIWG-managed file(s) from v2026.11.1.');
    expect(tree?.remediation).toContain('aiwg use all --copy-all --provider claude');
    expect(tree?.remediation).not.toContain('aiwg refresh --provider claude');
  });
});
