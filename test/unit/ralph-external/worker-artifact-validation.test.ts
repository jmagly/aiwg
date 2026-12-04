// Validate declarations against a usable private directory so I/O errors cannot stand in for validation.
import { mkdtemp, mkdir, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { materializeWorkerArtifacts } from '../../../tools/ralph-external/lib/worker-artifacts.mjs';

const roots: string[] = [];
beforeEach(() => vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src'));
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function privateRun() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aiwg-artifact-validation-')); roots.push(root);
  const runDir = path.join(root, 'run'); await mkdir(runDir, { mode: 0o700 });
  return runDir;
}
const declaration = (name = 'patch') => ({ argv: [process.execPath, `\${artifact:${name}}`],
  artifacts: [{ name, content: 'synthetic patch', location: 'run-directory' }] });

describe('T-OG-15 execution-time artifacts and adapter stdin (#3002/#2998)', () => {
  it.each(['../escape', '.hidden', 'a/b', 'a\\b', 'name\n', '', 'x'.repeat(65)])('refuses artifact name %j', async name => {
    const runDir = await privateRun();
    const invocation = { ...declaration(name), argv: [process.execPath] };
    await expect(materializeWorkerArtifacts(invocation, runDir)).rejects.toThrow(/Invalid worker artifact declaration/);
    expect(await readdir(runDir)).toEqual([]);
  });
  it('bounds count, per-file and total UTF-8 bytes, rejects unknown locations/placeholders before writes', async () => {
    const cases = [
      { ...declaration(), argv: [process.execPath], artifacts: Array.from({ length: 17 }, (_, i) => ({ name: `a${i}`, content: '' })) },
      { ...declaration(), artifacts: [{ name: 'patch', content: '雪'.repeat(400000) }] },
      { ...declaration(), argv: [process.execPath], artifacts: Array.from({ length: 5 }, (_, i) => ({ name: `a${i}`, content: 'x'.repeat(1048576) })) },
      { ...declaration(), artifacts: [{ name: 'patch', content: '', location: 'workspace' }] },
      { ...declaration(), artifacts: [] },
    ];
    const errors = [/count exceeds bound/, /bytes exceed bound/, /bytes exceed bound/, /Invalid worker artifact declaration/, /Undeclared worker artifact placeholder/];
    const runDir = await privateRun();
    for (const [index, invocation] of cases.entries()) {
      await expect(materializeWorkerArtifacts(invocation, runDir)).rejects.toThrow(errors[index]);
      expect(await readdir(runDir)).toEqual([]);
    }
  });
  it('bounds exact adapter bytes and rejects missing/nonbyte framers and unknown stdin', async () => {
    const { workerStdinBytes } = await import('../../../src/serve/worker-stdin-frame.mjs');
    const invocation = { stdin: 'adapter-frame' as const };
    expect(() => workerStdinBytes(invocation, 'brief')).toThrow(/framer/);
    expect(() => workerStdinBytes(invocation, 'brief', { buildWorkerStdinFrame: () => ({}) as any })).toThrow(/bytes/);
    expect(() => workerStdinBytes(invocation, 'brief', { buildWorkerStdinFrame: () => Buffer.alloc(1048577) })).toThrow(/bound/);
    const bytes = Buffer.from([0, 1, 255, 10]);
    expect(workerStdinBytes(invocation, 'brief', { buildWorkerStdinFrame: () => bytes })).toEqual(bytes);
    expect(() => workerStdinBytes({ stdin: 'other' } as any, 'brief')).toThrow(/Unsupported/);
  });
});
