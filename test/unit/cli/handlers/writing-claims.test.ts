import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writingHandler } from '../../../../src/cli/handlers/writing.js';

const roots: string[] = [];
beforeEach(() => vi.stubEnv('AIWG_DECISION_ENABLED', '0'));
afterEach(async () => { vi.unstubAllEnvs(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function setup() {
  const cwd = await mkdtemp(path.join(tmpdir(), 'writing-claims-')); roots.push(cwd);
  vi.stubEnv('HOME', cwd);
  for (const file of ['ledger.json', 'clean.md', 'dropped-value.md', 'hedge-upgrade.md']) await writeFile(path.join(cwd, file), await readFile(`test/fixtures/writing/claim-ledger/${file}`, 'utf8'));
  const run = (args: string[], dryRun = false) => writingHandler.execute({ cwd, frameworkRoot: cwd, args, rawArgs: ['writing', ...args], dryRun });
  return { cwd, run };
}
describe('writing claim check CLI', () => {
  it('returns headless JSON and readable advisory findings without writing', async () => {
    const { cwd, run } = await setup();
    const before = await readdir(cwd);
    const clean = await run(['check', '--ledger', 'ledger.json', '--json', '--baseline', 'clean.md', 'clean.md']);
    expect(clean.exitCode).toBe(0);
    expect(JSON.parse(clean.message!)[0]).toMatchObject({ valid: true, advisory: true, metrics: { support: 1, preservation: 1 } });
    for (const file of ['dropped-value.md', 'hedge-upgrade.md']) {
      const result = await run(['check', '--ledger', 'ledger.json', file]);
      expect(result.exitCode).toBe(0);
      expect(result.message).toContain('advisory claim findings');
      expect(result.message).toContain(`${file}:1`);
      expect((await run(['check', '--ledger', 'ledger.json', '--strict', file])).exitCode).toBe(2);
    }
    expect((await run(['check', '--ledger', 'ledger.json', '--strict', 'clean.md'], true)).exitCode).toBe(0);
    expect(await readdir(cwd)).toEqual(before);
  });
  it('rejects missing, malformed, duplicate and unknown options with redacted errors', async () => {
    const { run, cwd } = await setup();
    await writeFile(path.join(cwd, 'private.json'), '{ private author source');
    for (const args of [[], ['--ledger'], ['clean.md'], ['--ledger', 'private.json', 'clean.md'], ['--ledger', 'ledger.json', '--unknown', 'clean.md'], ['--ledger', 'ledger.json', '--ledger', 'ledger.json', 'clean.md'], ['--ledger', 'ledger.json', '--json', '--json', 'clean.md'], ['--ledger', 'ledger.json', '--baseline', 'clean.md', 'clean.md', 'clean.md']]) {
      const result = await run(['check', ...args]);
      expect(result.exitCode).toBe(1);
      expect(result.message).not.toContain('private author source');
    }
    expect((await writingHandler.help({ cwd, frameworkRoot: cwd, args: [], rawArgs: [], dryRun: false })).message).toContain('writing check --ledger');
  });
});
