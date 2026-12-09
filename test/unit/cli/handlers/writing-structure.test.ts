import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writingHandler } from '../../../../src/cli/handlers/writing.js';

let cwd: string;
beforeEach(async () => {
  cwd = await mkdtemp(path.join(tmpdir(), 'writing-structure-cli-'));
  vi.stubEnv('HOME', cwd);
  vi.stubEnv('AIWG_CONFIG', path.join(cwd, 'config'));
  vi.stubEnv('AIWG_DECISION_ENABLED', '0');
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(cwd, { recursive: true, force: true }); });
const run = (args: string[], dryRun = false) => writingHandler.execute({ cwd, frameworkRoot: cwd, args, rawArgs: ['writing', ...args], dryRun });

describe('writing structure report', () => {
  it('reports warnings in readable and JSON formats with success and no writes, also in dry run', async () => {
    const content = await readFile('test/fixtures/writing/structure-warnings/answer-positive.md', 'utf8');
    await writeFile(path.join(cwd, 'draft.md'), content);
    for (const dryRun of [false, true]) {
      const readable = await run(['--structure', 'draft.md'], dryRun);
      expect(readable.exitCode).toBe(0);
      expect(readable.message).toContain('[watch] answer-not-front-loaded (low confidence)');
      const json = await run(['--structure', '--json', 'draft.md'], dryRun);
      expect(json.exitCode).toBe(0);
      const result = JSON.parse(json.message!)[path.join(cwd, 'draft.md')];
      expect(result.publicationGate).toBe(false);
      expect(result.diagnostics).toContainEqual(expect.objectContaining({ ruleId: 'answer-not-front-loaded', authority: 'advisory', tier: 'watch', confidence: { kind: 'heuristic', calibrated: false, level: 'low' } }));
    }
    expect(await readdir(cwd)).toEqual(['draft.md']);
    expect(await readFile(path.join(cwd, 'draft.md'), 'utf8')).toBe(content);
  });

  it('supports cross plus structure and protects legacy default output', async () => {
    const content = await readFile('test/fixtures/writing/structure-warnings/nesting-positive.md', 'utf8');
    await writeFile(path.join(cwd, 'draft.md'), content);
    expect((await run(['--cross', '--structure', cwd])).message).toContain('[watch] deep-nesting');
    expect((await run(['--cross', cwd])).message).not.toContain('deep-nesting');
    const help = await writingHandler.help({ cwd, frameworkRoot: cwd, args: [], rawArgs: [], dryRun: false });
    expect(help.message).toContain('--structure');
  });

  it('rejects unknown or fail-on options, missing files and empty input', async () => {
    await writeFile(path.join(cwd, 'clean.md'), 'A brief answer.');
    expect(await run(['--structure', 'clean.md'])).toMatchObject({ exitCode: 0 });
    for (const args of [['--structure'], ['--structure', '--fail-on', 'watch', 'clean.md'], ['--structure', '--unknown', 'clean.md'], ['--structure', 'missing.md']]) expect((await run(args)).exitCode).toBe(1);
  });
});
