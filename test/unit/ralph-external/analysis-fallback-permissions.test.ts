// Analysis without a provider adapter starts Claude read-only, never with a bypass (#4977).
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ralphPermissionArgs } from '../../../src/cli/ralph-permissions.js';
import { ClaudePromptGenerator } from '../../../tools/ralph-external/lib/claude-prompt-generator.mjs';
import { OutputAnalyzer } from '../../../tools/ralph-external/output-analyzer.mjs';
import { StateAssessor } from '../../../tools/ralph-external/state-assessor.mjs';

let root: string;
const readOnly = ralphPermissionArgs('claude', {}, true);
const argv = () => JSON.parse(readFileSync(join(root, 'argv.json'), 'utf8')) as string[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aiwg-analysis-fallback-'));
  const cli = join(root, 'claude');
  writeFileSync(cli, `#!${process.execPath}
require('node:fs').writeFileSync(${JSON.stringify(join(root, 'argv.json'))}, JSON.stringify(process.argv.slice(2)));
console.log(JSON.stringify({ completed: true, success: true }));
`);
  chmodSync(cli, 0o755);
  vi.stubEnv('PATH', `${root}${delimiter}${process.env.PATH}`);
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); });

function expectReadOnly(args: string[], model: string) {
  expect(readOnly.length).toBeGreaterThan(0);
  expect(args.slice(0, readOnly.length)).toEqual(readOnly);
  expect(args.join(' ')).not.toContain('--dangerously');
  expect(args[args.indexOf('--model') + 1]).toBe(model);
}

it.skipIf(process.platform === 'win32').each([[undefined, 'sonnet'], ['haiku', 'haiku']])('output analysis with model %s is read-only', (model, expected) => {
  const result = new OutputAnalyzer().analyzeWithClaude({ stdoutPath: join(root, 'none'), stderrPath: join(root, 'none'),
    exitCode: 0, model, context: { objective: 'synthetic', criteria: 'synthetic' } });
  expect(result).toMatchObject({ completed: true, success: true });
  expectReadOnly(argv(), expected);
});

it.skipIf(process.platform === 'win32')('state assessment is read-only', async () => {
  const assessor = new StateAssessor(root);
  vi.spyOn(assessor as any, '_buildClaudeAnalysisPrompt').mockReturnValue('synthetic');
  vi.spyOn(assessor as any, '_parseClaudeEnhancement').mockReturnValue({ enhanced: true });
  expect(await assessor.enhanceWithClaude({} as any, {} as any)).toEqual({ enhanced: true });
  expectReadOnly(argv(), 'sonnet');
});

it.each([[undefined, 'sonnet'], ['haiku', 'haiku']])('both use the configured tool when there is one (model %s)', async (model, expected) => {
  const buildAnalysisArgs = vi.fn(() => ['-e', 'console.log("{}")']);
  const adapter = { getBinary: () => process.execPath, buildAnalysisArgs } as any;
  const analyzer = new OutputAnalyzer(); analyzer.setProviderAdapter(adapter);
  analyzer.analyzeWithClaude({ stdoutPath: join(root, 'none'), stderrPath: join(root, 'none'), exitCode: 0, model,
    context: { objective: 'synthetic', criteria: 'synthetic' } });
  expect(buildAnalysisArgs).toHaveBeenLastCalledWith(expect.objectContaining({ model: expected }));
  const assessor = new StateAssessor(root); assessor.setProviderAdapter(adapter);
  vi.spyOn(assessor as any, '_buildClaudeAnalysisPrompt').mockReturnValue('synthetic');
  vi.spyOn(assessor as any, '_parseClaudeEnhancement').mockReturnValue({});
  await assessor.enhanceWithClaude({} as any, {} as any);
  expect(buildAnalysisArgs).toHaveBeenCalledTimes(2);
});

it.skipIf(process.platform === 'win32')('prompt generation is read-only, with or without a configured tool', async () => {
  const generator = new ClaudePromptGenerator({ model: 'haiku' });
  vi.spyOn(generator as any, '_buildAnalysisPrompt').mockReturnValue('synthetic');
  vi.spyOn(generator as any, '_parseClaudeResponse').mockReturnValue({ generated: true });
  vi.spyOn(generator as any, '_buildFallbackPrompt').mockReturnValue({ fallback: true });
  await generator.generate({} as any);
  expectReadOnly(argv(), 'haiku');
  const buildAnalysisArgs = vi.fn(() => ['-e', 'console.log("{}")']);
  generator.setProviderAdapter({ getBinary: () => process.execPath, buildAnalysisArgs } as any);
  await generator.generate({} as any);
  expect(buildAnalysisArgs).toHaveBeenCalledWith({ prompt: 'synthetic', model: 'haiku' });
});
