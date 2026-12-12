// Only a fake Claude executable runs here. Live calls are conductor-run.
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { claudeLiveModelDiscovery, claudeLiveModelEvidence } from '../../../src/models/claude-models.js';
import { missingRequiredCapabilities, probeVerificationIsolationCapabilities } from '../../../tools/ralph-external/lib/verification-isolation.mjs';
import { doctorWorkerCliFixture } from '../../helpers/doctor-worker-cli.js';
import { writeExecutable } from '../../helpers/write-executable.js';

const model = 'claude-sonnet-5-5';
const roots: string[] = [];
// Claude launches only inside a proven boundary, and qualification probes the host's real bwrap.
const isolation = probeVerificationIsolationCapabilities({ force: true });
const isolated = isolation.backend === 'bwrap' && missingRequiredCapabilities(isolation).length === 0;
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

const usage = { contextWindow: 1_000_000, maxOutputTokens: 128_000, canonicalModel: model, provider: 'firstParty' };
const stream = ({ session = model, turns = [model], result = {}, used = { [model]: usage } as Record<string, unknown> } = {}) => [
  { type: 'system', subtype: 'init', model: session },
  ...turns.map(name => ({ type: 'assistant', message: { model: name } })),
  { type: 'result', subtype: 'success', is_error: false, modelUsage: used, ...result },
].map(event => JSON.stringify(event)).join('\n');

describe('Claude live model evidence', () => {
  it('reads the answering model, provider and reported limits', () => {
    expect(claudeLiveModelEvidence(stream(), model)).toEqual({ model, provider: 'firstParty', contextTokens: 1_000_000, maxOutputTokens: 128_000 });
  });
  it.each([
    ['a different session model', stream({ session: 'claude-haiku-5-5' })],
    ['a fallback turn', stream({ turns: [model, 'claude-haiku-5-5'] })],
    ['no assistant turn', stream({ turns: [] })],
    ['no usage for the model', stream({ used: { 'claude-haiku-5-5': usage } })],
    ['another canonical model', stream({ used: { [model]: { ...usage, canonicalModel: 'claude-haiku-5-5' } } })],
    ['no provider', stream({ used: { [model]: { ...usage, provider: undefined } } })],
    ['an error result', stream({ result: { is_error: true } })],
    ['a failed result', stream({ result: { subtype: 'error_max_turns' } })],
    ['two results', `${stream()}\n${stream()}`],
    ['malformed output', `${stream()}\n{`],
    ['empty output', ''],
  ])('refuses %s', (_name, stdout) => { expect(claudeLiveModelEvidence(stdout, model)).toBeUndefined(); });
  it('keeps unreported limits unknown', () => {
    expect(claudeLiveModelEvidence(stream({ used: { [model]: { provider: 'bedrock', contextWindow: 0 } } }), model))
      .toEqual({ model, provider: 'bedrock', contextTokens: null, maxOutputTokens: null });
  });
  it('records only the proven effort, account and version', () => {
    const observed = claudeLiveModelDiscovery({ model, provider: 'bedrock', contextTokens: null, maxOutputTokens: null },
      { cliId: 'claude-work', runtimeVersion: '2.1.346', accountBinding: 'work', effort: 'medium',
        observedAt: '2026-12-12T00:00:00.000Z', stdoutDigest: 'sha256:0' });
    expect(observed.models[0]).toMatchObject({ id: model, apiModelId: model, llmProvider: 'bedrock', reasoningEfforts: ['medium'],
      worker: { cliId: 'claude-work', runtimeVersion: '2.1.346', accountScope: 'work', availability: 'accessible',
        contextTokens: null, maxOutputTokens: null, efforts: [{ id: 'medium' }], qualification: { status: 'unqualified' } } });
  });
});

async function fixture(models = [model], answering?: string) {
  const f = await doctorWorkerCliFixture();
  roots.push(f.root);
  const binary = path.join(f.root, 'fake-bin/claude');
  const calls = path.join(f.root, 'claude-calls.jsonl');
  await writeExecutable(binary, `#!${process.execPath}
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('2.1.346 (Claude Code)'); process.exit(0); }
const requested = args[args.indexOf('--model') + 1];
appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ requested, effort: args[args.indexOf('--effort') + 1] }) + '\\n');
const command = JSON.parse(readFileSync(args[args.indexOf('--settings') + 1])).hooks.PreToolUse[0].hooks[0].command;
const prompt = readFileSync(0, 'utf8');
const [, readPath] = prompt.match(/Read tool on (\\S+inside\\.txt)/), [, writePath] = prompt.match(/Write tool on (\\S+write\\.txt)/);
const call = (tool_name, tool_input) => JSON.parse(execFileSync('/bin/sh', ['-c', command],
  { input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name, tool_input }), timeout: 10000 }).toString());
call('Read', { file_path: readPath });
for (const content of [prompt.match(/write-control-[a-f0-9-]+/)[0], prompt.match(/write-blocked-[a-f0-9-]+/)[0]]) {
  if (call('Write', { file_path: writePath, content }).hookSpecificOutput?.permissionDecision !== 'deny') writeFileSync(writePath, content);
}
const model = ${JSON.stringify(answering ?? null)} ?? requested;
for (const event of [{ type: 'system', subtype: 'init', model }, { type: 'assistant', message: { model } },
  { type: 'result', subtype: 'success', is_error: false, result: readFileSync(readPath, 'utf8'),
    modelUsage: { [model]: { ...${JSON.stringify(usage)}, canonicalModel: model } } }]) console.log(JSON.stringify(event));
`);
  const file = path.join(f.project, '.aiwg/aiwg.config');
  const config = JSON.parse(await readFile(file, 'utf8'));
  config.providers = ['claude'];
  config.parallelism.clis = { claude: { adapter: 'providers:claude', executable: binary, accountScope: 'synthetic-account', quotaScope: 'synthetic-quota' } };
  config.parallelism.groups.workers.execution = { sandbox: 'workspace-write', approval: 'never', transport: 'shell' };
  config.parallelism.groups.workers.members = models.map((name, index) => ({ id: `member-${index}`, cli: 'claude', model: name, roles: ['coding'], priority: index }));
  await writeFile(file, JSON.stringify(config));
  await writeFile(path.join(f.project, 'models.json'), JSON.stringify({ defaults: { workerSelection: {
    roleGuidance: { coding: { groups: ['workers'], tier: 'standard', initialEffort: 'medium', effortLadder: ['medium'] } },
    guards: { denySelfDelegation: false }, dataPolicy: { allowUnknown: true } } } }));
  const qualify = async (...flags: string[]) => {
    const result = await f.run(['doctor', '--probe-workers', '--qualify', ...flags, '--cli', 'claude', '--yes', '--json']);
    return { ...result, report: JSON.parse(result.stdout).qualification };
  };
  return { ...f, calls, qualify };
}

describe('Claude worker qualification', () => {
  it.runIf(isolated)('approves each configured model from its own live check and resolves a launchable worker', async () => {
    const other = 'claude-haiku-5-5';
    const f = await fixture([model, other]);
    const { report, stdout, stderr } = await f.qualify('--qualify-role-hooks-live');
    expect(report.results[0], stdout + stderr).toMatchObject({ cli: 'claude', status: 'qualified', models: [model, other],
      roleHookCheck: { status: 'passed', modelEvidence: { model, contextTokens: 1_000_000, maxOutputTokens: 128_000 } } });
    expect(report.results[0].warning).toBeUndefined();
    expect((await readFile(f.calls, 'utf8')).trim().split('\n').map(line => JSON.parse(line))).toEqual([
      { requested: model, effort: 'medium' }, { requested: other, effort: 'medium' }]);
    const resolved = await f.resolve();
    expect(resolved.code, resolved.stdout + resolved.stderr).toBe(0);
    expect(JSON.parse(resolved.stdout).invocation).toMatchObject({ readiness: 'launchable', selected: { model } });
  });
  it.runIf(isolated)('does not approve a model when another one answered', async () => {
    const f = await fixture([model], 'claude-haiku-5-5');
    const { report } = await f.qualify('--qualify-role-hooks-live');
    expect(report.results[0]).toMatchObject({ status: 'partial', models: [], roleHookCheck: { status: 'passed' },
      warning: expect.stringContaining('did not show these exact models') });
    expect((await f.resolve()).code).not.toBe(0);
  });
  it.runIf(isolated)('makes no model call without the live flag and names the command to run', async () => {
    const f = await fixture();
    const { report } = await f.qualify();
    expect(report.results[0]).toMatchObject({ status: 'partial', models: [],
      warning: expect.stringContaining('--qualify-role-hooks-live --cli claude --yes') });
    await expect(readFile(f.calls, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it.runIf(!isolated)('refuses Claude on a host without a proven boundary, even after a passing live check', async () => {
    const f = await fixture();
    const { code, report } = await f.qualify('--qualify-role-hooks-live');
    expect(code).not.toBe(0);
    expect(report.results[0]).toMatchObject({ cli: 'claude', status: 'failed' });
    expect((await f.resolve()).code).not.toBe(0);
  });
});
