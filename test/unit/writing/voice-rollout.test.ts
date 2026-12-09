import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { outputModeHandler } from '../../../src/cli/handlers/output-mode.js';
import { applyWritingConsumer } from '../../../src/writing/writing-consumer.js';
import { readOutputModeState } from '../../../src/output-modes/registry.js';
const addon = 'agentic/code/addons/voice-framework';
const load = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const require = createRequire(import.meta.url);
const validate = new (require('ajv/dist/2020.js').default)({ strict: true }).compile(load(`${addon}/schemas/channel-rollout.v1.schema.json`));
const roots: string[] = [];
afterEach(async () => { vi.unstubAllEnvs(); await Promise.all(roots.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
describe('opt-in release ledger and rollback', () => {
  it('covers every enumerated consumer in #2301 across exactly five channels without qualification claims', () => {
    const matrix = load(`${addon}/channel-rollout.v1.json`);
    expect(validate(matrix)).toBe(true);
    expect(validate(load('test/fixtures/writing/channel-rollout-invalid.v1.json'))).toBe(false);
    expect(validate({ ...matrix, defaultEnabled: true })).toBe(false);
    expect(matrix.consumers).toHaveLength(18);
    const source = readFileSync(`${addon}/docs/consumer-coverage.md`, 'utf8');
    const coverageRows = source.split('\n').filter(line => line.startsWith('| ') && !line.startsWith('| Consumer') && !line.startsWith('| ---'));
    expect(coverageRows).toHaveLength(matrix.consumers.length);
    const identities = matrix.slices.map((r: any) => `${r.consumer}/${r.channel}`);
    expect(new Set(identities).size).toBe(90);
    expect(matrix.slices.every((r: any) => ['opt-in', 'limited'].includes(r.status))).toBe(true);
    for (const consumer of matrix.consumers) for (const channel of ['article','social','email','engineering','conversation']) {
      expect(identities).toContain(`${consumer.id}/${channel}`);
    }
  });
  it('requires engineering, fidelity and human evidence digests for a declared qualification', () => {
    const matrix = load(`${addon}/channel-rollout.v1.json`); matrix.slices[0].status = 'qualified';
    expect(validate(matrix)).toBe(false);
    const proof = { ref: 'synthetic-evidence-only.json', sha256: 'a'.repeat(64) };
    matrix.slices[0].qualification = { engineering: proof, fidelity: proof, humanEvaluation: proof };
    expect(validate(matrix)).toBe(true);
    matrix.slices[0].qualification.humanEvaluation = { ...proof, sha256: 'invalid' }; expect(validate(matrix)).toBe(false);
  });
  it('restores the prior effective profile and byte-exact no-op after temporary session/project selections', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'voice-rollback-')); roots.push(cwd);
    vi.stubEnv('TMPDIR', cwd);
    vi.stubEnv('HOME', path.join(cwd, 'home')); vi.stubEnv('AIWG_CONFIG', path.join(cwd, 'config')); vi.stubEnv('AIWG_SESSION_ID', 'rollback');
    const ctx = { cwd, frameworkRoot: process.cwd(), rawArgs: [], args: [] as string[] };
    const command = async (...args: string[]) => { const result = await outputModeHandler.execute({ ...ctx, args }); expect(result.exitCode, result.message).toBe(0); return result; };
    const input = 'Original 🙂\n`npm test`\n';
    const request = { cwd, frameworkRoot: process.cwd(), provider: 'fixture', consumer: 'rollback', format: 'prose' as const };
    const transform = vi.fn((text: string) => text.replace('Original', 'Reviewed'));
    expect((await applyWritingConsumer(input, { ...request, runtime: { transform } })).content).toBe(input);
    expect(transform).not.toHaveBeenCalled();
    await command('enable', 'wittgenstein-inspired', '--scope', 'project');
    const prior = await readOutputModeState(cwd, 'project');
    await command('disable', 'wittgenstein-inspired', '--scope', 'project');
    await command('enable', 'technical-authority', '--scope', 'session');
    const applied = await applyWritingConsumer(input, { ...request, runtime: { transform, validateFinal: () => ({ outcome: 'pass' }) } });
    expect(applied.content).toBe(input.replace('Original', 'Reviewed')); expect(applied.state.applied).toEqual(['technical-authority']);
    await command('disable', 'technical-authority', '--scope', 'session');
    await command('enable', prior.modes[0], '--scope', 'project');
    expect((await readOutputModeState(cwd, 'project')).modes).toEqual(prior.modes);
    expect((await applyWritingConsumer(input, request)).state.selected).toEqual(prior.modes);
    await command('clear', '--scope', 'project');
    transform.mockClear();
    const rolledBack = await applyWritingConsumer(input, { ...request, runtime: { transform } });
    expect(rolledBack.content).toBe(input); expect(rolledBack.state.applied).toEqual([]); expect(transform).not.toHaveBeenCalled();
    expect((await command('status')).message).toContain('No transformations active.');
    // State mutations never authorize or write publication artifacts.
    await expect(readFile(path.join(cwd, 'published.md'))).rejects.toThrow();
  });
});
