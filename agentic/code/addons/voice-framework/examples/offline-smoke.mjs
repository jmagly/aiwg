/** Offline packaged recipes. All writes, HOME and session state live in a disposable directory. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, copyFile, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { applyWritingChannel, applyWritingConsumer, parseWritingBrief, readWritingReceipt } from 'aiwg';

const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const examples = fileURLToPath(new URL('.', import.meta.url));
const sandbox = await mkdtemp(path.join(tmpdir(), 'aiwg-voice-release-'));
const previous = { ...process.env };
const execute = promisify(execFile);
const channels = ['article', 'social', 'email', 'engineering', 'conversation'];
const cli = path.join(root, 'bin/aiwg.mjs');
const cwd = path.join(sandbox, 'project');
let client;
try {
  await mkdir(cwd); await mkdir(path.join(sandbox, 'tmp'));
  Object.assign(process.env, { HOME: path.join(sandbox, 'home'), XDG_CONFIG_HOME: path.join(sandbox, 'xdg'), XDG_DATA_HOME: path.join(sandbox, 'data'),
    AIWG_CONFIG: path.join(sandbox, 'config'), TMPDIR: path.join(sandbox, 'tmp'), AIWG_SESSION_ID: 'voice-smoke', AIWG_ROOT: root, AIWG_NO_UPDATE_CHECK: '1', NO_UPDATE_NOTIFIER: '1', npm_config_offline: 'true' });
  for (const name of ['AIWG_ARTIFACTS_PATH', 'AIWG_FRAMEWORK_INDEX_CACHE', 'AIWG_FRAMEWORK_INDEX_CACHE_SOURCE']) delete process.env[name];
  for (const name of ['writer.json', 'proofread-brief.json', 'channel-brief.json', 'study.json', 'current.json', 'calibration.json']) await copyFile(path.join(examples, name), path.join(cwd, name));
  async function command(...args) {
    const { stdout, stderr } = await execute(process.execPath, [cli, ...args], { cwd, env: process.env, timeout: args[0] === 'index' ? 120_000 : 30_000, maxBuffer: 4 * 1024 * 1024 });
    console.log(`$ aiwg ${args.join(' ')}\n${stdout.trim()}`);
    if (stderr.trim()) console.log(`stderr: ${stderr.trim()}`);
    return stdout;
  }
  assert.match(await command('output-mode', 'status'), /No transformations active/);
  await command('writer-profile', 'import', 'writer.json', '--revision', '0');
  await command('writer-profile', 'inspect', 'smoke-writer');
  await command('output-mode', 'show', 'writer-smoke-writer');
  await command('output-mode', 'list');
  await command('config', 'path');
  // One-invocation selection inspection does not persist or generate prose.
  await command('output-mode', 'status', '--output-mode', 'writer-smoke-writer', '--output-mode', 'channel-article');
  assert.match(await command('output-mode', 'status'), /No transformations active/);
  await command('output-mode', 'enable', 'writer-smoke-writer', '--scope', 'session');
  await command('output-mode', 'enable', 'channel-article', '--scope', 'project');
  await command('output-mode', 'status');
  await command('output-mode', 'disable', 'channel-article', '--scope', 'project');
  await command('output-mode', 'disable', 'writer-smoke-writer', '--scope', 'session');
  // The skill is instructional. Inspect it, then run its actual profile loader.
  const instructions = await readFile(path.join(root, 'agentic/code/addons/voice-framework/skills/voice-apply/SKILL.md'), 'utf8');
  assert.match(instructions, /Voice Apply/);
  console.log('Skill instructions: $AIWG_ROOT/agentic/code/addons/voice-framework/skills/voice-apply/SKILL.md; instructional handoff only');
  const loader = path.join(root, 'agentic/code/addons/voice-framework/skills/voice-apply/scripts/voice_loader.py');
  const { stdout: skill } = await execute('python3', [loader, '--profile', 'technical-authority', '--format', 'json'], { cwd, env: process.env, timeout: 30_000 });
  assert.match(skill, /technical-authority/);
  console.log(`$ python3 $AIWG_ROOT/agentic/code/addons/voice-framework/skills/voice-apply/scripts/voice_loader.py --profile technical-authority --format json\n${skill.trim()}`);
  for (const channel of channels) {
    const output = JSON.parse(await command('writing', 'plan', '--brief', 'channel-brief.json', '--profile', 'smoke-writer', '--channel', channel));
    assert.equal(output.modelExecution, 'none'); assert.equal(output.publicationApproval, false);
    const plan = JSON.parse(await readFile(output.canonical, 'utf8'));
    assert.equal(plan.target.channel, channel);
  }
  const result = JSON.parse(await command('writing', 'proofread', '--brief', 'proofread-brief.json', '--profile', 'smoke-writer', '--correction', 'typo-1', '--output', 'reviewed.txt'));
  const after = await readFile(result.presentation, 'utf8');
  assert.equal(after, 'The adapter is experimental. Try the preview.');
  assert.equal(result.publicationApproval, false);
  const savedReceipt = JSON.parse(await readFile(result.receipt, 'utf8'));
  const { receipt } = await readWritingReceipt(cwd, savedReceipt.id);
  assert.equal(receipt.authorAcceptance.status, 'pending');
  console.log(`Proofread before: The adpater is experimental. Try the preview.\nProofread after: ${after}\nValidation: authorized-proofread-corrections; publicationApproval=false`);
  const brief = parseWritingBrief(JSON.parse(await readFile(path.join(cwd, 'channel-brief.json'), 'utf8')));
  const input = brief.inputs[0].text;
  for (const channel of channels) {
    const changed = await applyWritingChannel(input, { cwd, frameworkRoot: root, provider: 'offline-fixture', consumer: 'packaged-smoke',
      format: 'prose', channel, brief, invocationModes: ['writer-smoke-writer'],
      transform: (text, mode) => mode.kind === 'voice' ? text.replace('Use the preview.', 'Try the preview.') : text,
      runtime: { validateFinal: (original, candidate) => ({ outcome: original === input && candidate === input.replace('Use the preview.', 'Try the preview.') ? 'pass' : 'fail' }) },
    });
    assert.equal(changed.content, input.replace('Use the preview.', 'Try the preview.'));
    assert.equal(changed.channelCheck.valid, true); assert.equal(changed.state.fallback, 'none');
    assert.deepEqual(changed.state.applied, ['writer-smoke-writer', `channel-${channel}`]);
    assert.equal(changed.receipt.qualityEvaluation, 'not-performed');
    console.log(`API ${channel}: ${input} => ${changed.content}; channelCheck=pass; fixture final review=pass; qualityEvaluation=not-performed`);
  }
  const evaluation = JSON.parse(await command('writing', 'evaluate', '--input', 'study.json', '--calibration', 'calibration.json', '--current', 'current.json', '--json'));
  assert.equal(evaluation.reevaluation.slices[0].stale, false);
  assert.equal(evaluation.design.qualityVerdict, 'not-established');
  assert.equal(evaluation.publicationGate, false);
  // MCP resources/read through the actual packaged stdio server.
  client = new Client({ name: 'voice-offline-smoke', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp', 'serve'], cwd, env: process.env, stderr: 'pipe' });
  await client.connect(transport, { timeout: 30_000 });
  const catalog = await client.readResource({ uri: 'aiwg://writer-profiles/catalog' }, { timeout: 30_000 });
  assert.match(catalog.contents[0].text, /smoke-writer/);
  const profile = await client.readResource({ uri: 'aiwg://writer-profiles/project/smoke-writer' }, { timeout: 30_000 });
  const shared = JSON.parse(profile.contents[0].text);
  assert.equal(shared.id, 'shared-profile');
  assert.equal(shared.provenance.source, '[redacted]');
  assert.equal(shared.preferences[0].key, 'directness');
  console.log('MCP resources/read aiwg://writer-profiles/catalog: scoped smoke-writer present\nMCP resources/read aiwg://writer-profiles/project/smoke-writer: shared export read; no transformation');
  await client.close(); client = undefined;
  await command('output-mode', 'clear', '--scope', 'session');
  await command('output-mode', 'clear', '--scope', 'project');
  assert.match(await command('output-mode', 'status'), /No transformations active/);
  const untouched = await applyWritingConsumer(input, { cwd, frameworkRoot: root, provider: 'offline-fixture', consumer: 'rollback', format: 'prose',
    runtime: { transform: () => { throw new Error('Cleared stacks must not call a transformer'); } },
  });
  assert.equal(untouched.content, input); assert.deepEqual(untouched.state.applied, []);
  assert.equal((await readdir(cwd)).includes('published.md'), false);
  console.log('PASS: packaged CLI, profile-export skill, MCP resources, five deterministic channel callbacks, proofreading and no-op rollback. No models called or publication authorized.');
} finally {
  await client?.close();
  for (const name of Object.keys(process.env)) if (!(name in previous)) delete process.env[name];
  Object.assign(process.env, previous);
  await rm(sandbox, { recursive: true, force: true });
}
