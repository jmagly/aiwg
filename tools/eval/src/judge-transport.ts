// Resolve CLI invocations verbatim and capture optional OpenRouter responses without credentials.
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isAnthropicReview, isVeniceModel } from '../../../src/models/venice-review.js';
import { inspectWorkerPath } from '../../../src/serve/worker-invocation-paths.js';
import { boundedPrivateRead } from '../../ralph-external/lib/worker-inputs.mjs';
import { observeCli } from './judge-cli-observation.js';
import { stageJudgeAttempt } from './judge-project.js';
import { captureJudgmentArtifact } from './judge-artifact.js';
import type { CollectOptions, JudgeConfiguration, Observation } from './judge-types.js';

async function execute(file: string, args: string[], cwd: string) {
  return new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve, reject) => {
    const child = spawn(file, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', data => { stdout += data; });
    child.stderr.on('data', data => { stderr += data; });
    child.on('error', reject);
    child.on('close', code => resolve({ stdout, stderr, code }));
  });
}
const unavailable = (): Observation => ({ raw: '', content: '', flags: [], tokens: 'unknown', cost: 'unknown',
  observed_model: 'unknown', observed_vendor: 'unknown', observed_family: 'unknown', revision: 'unknown', settings: {} });
export function httpPayload(config: JudgeConfiguration, prompt: string) {
  return { model: config.model, messages: [{ role: 'user', content: prompt }], temperature: 0,
    max_tokens: config.max_tokens, stream: false, usage: { include: true } };
}
export function assertJudgeRoute(config: JudgeConfiguration) {
  if (config.group === 'venice-review' && !config.dataClass) throw new Error('Venice judges require dataClass');
  if (config.transport === 'openrouter' && config.model) {
    if (isAnthropicReview('judge', config.model)) throw new Error('Anthropic models are excluded from review judges');
    if (isVeniceModel(undefined, config.model)) throw new Error('Venice judges require recorded Pi shell dispatch');
  }
}
export async function invokeJudge(config: JudgeConfiguration, prompt: string, attemptDir: string, options: CollectOptions): Promise<Observation> {
  assertJudgeRoute(config);
  const observation = unavailable();
  await writeFile(path.join(attemptDir, 'brief.txt'), prompt);
  if (config.transport === 'cli') {
    const workdir = options.judgeProject!;
    const staged = await stageJudgeAttempt(workdir, attemptDir);
    try {
      const brief = path.join(staged.directory, 'brief.txt'), final = path.join(staged.directory, 'final.json');
      await writeFile(brief, prompt);
      const resolver = options.resolver ?? { file: 'aiwg', args: [] };
      const args = [...resolver.args, 'models', 'resolve', '--review', '--role', config.role!, '--task', config.task ?? 'inventory', '--group', config.group!,
        ...(config.dataClass ? ['--data-class', config.dataClass] : []),
        '--brief', brief, '--workdir', workdir, '--final-output', final, '--transport', 'shell', '--format', 'shell'];
      const rendered = await execute(resolver.file, args, workdir);
      await writeFile(path.join(attemptDir, 'resolver.stdout'), rendered.stdout);
      await writeFile(path.join(attemptDir, 'resolver.stderr'), rendered.stderr);
      observation.settings = { transport: 'cli', group: config.group, role: config.role, task: config.task ?? 'inventory',
        ...(config.dataClass ? { dataClass: config.dataClass } : {}), resolver: { file: resolver.file, args, cwd: workdir }, command: rendered.stdout, defaults: 'unknown' };
      const blocked = resolverBlock(rendered);
      if (blocked) {
        observation.status = 'provider-error'; observation.raw = JSON.stringify(rendered);
        observation.flags.push('resolver-blocked'); observation.settings.diagnostic = blocked;
        return observation;
      }
      if (rendered.code !== 0 || !rendered.stdout.trim()) {
        observation.status = 'provider-error'; observation.raw = JSON.stringify(rendered); observation.flags.push('resolver-error'); return observation;
      }
      // Pass exactly the resolver stdout as the shell program, including its final newline.
      const result = await execute('/bin/sh', ['-c', rendered.stdout], workdir);
      await writeFile(path.join(attemptDir, 'stdout'), result.stdout);
      await writeFile(path.join(attemptDir, 'stderr'), result.stderr);
      let finalText = ''; try { finalText = await readFile(final, 'utf8'); } catch (error: any) { if (error.code !== 'ENOENT') throw error; }
      if (result.code !== 0) { observation.status = 'provider-error'; observation.flags.push('nonzero-exit'); }
      // Pi emits the settled answer as JSONL. A raw shell handoff reserves
      // and redirects that stream beside the requested final output.
      const capture = `${final}.stdout`;
      const stream = config.group === 'venice-review' && await inspectWorkerPath(capture, 'file')
        ? (await boundedPrivateRead(capture, 10485760, inspectWorkerPath)).toString('utf8') : result.stdout;
      observation.raw = JSON.stringify({ ...result, stdout: stream, final: finalText });
      observation.content = finalText;
      await observeCli(config, stream, observation);
      if (!observation.status && !observation.content) observation.status = 'missing';
      if (!observation.status) await captureJudgmentArtifact(observation, staged.directory);
      return observation;
    } finally { await staged.archive(); }
  }
  const endpoint = options.httpEndpoint ?? 'https://openrouter.ai/api/v1/chat/completions';
  if (options.httpEndpoint && !/^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(endpoint)) throw new Error('HTTP fixture override must be loopback');
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error('OPENROUTER_API_KEY is required');
  const payload = httpPayload(config, prompt);
  observation.settings = { transport: 'openrouter', endpoint, payload, defaults: 'unknown', max_call_usd: config.max_call_usd };
  let httpFailed = false;
  try {
    const response = await fetch(endpoint, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(120_000) });
    httpFailed = !response.ok;
    // Retain received bytes even if the provider disconnects partway through a body.
    const reader = response.body?.getReader(), decoder = new TextDecoder();
    if (reader) while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      observation.raw += decoder.decode(chunk.value, { stream: true });
    }
    observation.raw += decoder.decode();
    // Redact even an error server that echoes the authorization value.
    observation.raw = observation.raw.split(key).join('[REDACTED]');
    if (!response.ok) { observation.status = 'provider-error'; observation.flags.push(`http-${response.status}`); return observation; }
    if (!observation.raw) { observation.status = 'missing'; return observation; }
    let body: any;
    try { body = JSON.parse(observation.raw); } catch { observation.status = 'partial'; return observation; }
    if (body.error) { observation.status = 'provider-error'; observation.flags.push('provider-error-event'); return observation; }
    const choice = body.choices?.[0];
    observation.content = typeof choice?.message?.content === 'string' ? choice.message.content : '';
    observation.observed_model = typeof body.model === 'string' && body.model ? body.model : 'unknown';
    if (Number.isInteger(body.usage?.total_tokens) && body.usage.total_tokens >= 0) observation.tokens = body.usage.total_tokens;
    if (typeof body.usage?.cost === 'number' && Number.isFinite(body.usage.cost) && body.usage.cost >= 0) observation.cost = body.usage.cost;
    if (!observation.content) observation.status = 'missing';
    else if (choice.finish_reason !== 'stop') { observation.status = 'partial'; observation.flags.push('incomplete-finish'); }
  } catch { observation.status = observation.raw && !httpFailed ? 'partial' : 'provider-error'; observation.flags.push('http-transport-error'); }
  finally { observation.raw = observation.raw.split(key).join('[REDACTED]'); }
  return observation;
}

function resolverBlock(result: { stdout: string; stderr: string }) {
  for (const stream of [result.stderr, result.stdout]) {
    try {
      const diagnostic = JSON.parse(stream);
      if (diagnostic.status === 'blocked') {
        if (!diagnostic.diagnostics?.length) {
          diagnostic.diagnostics = (diagnostic.exclusions ?? []).flatMap((exclusion: any) =>
            (exclusion.diagnostics ?? []).map((item: any) => ({ ...item, group: exclusion.group,
              member: exclusion.member, model: exclusion.model, effort: exclusion.effort })));
        }
        return diagnostic;
      }
    } catch { /* Shell success output and ordinary process errors are not resolver blocks. */ }
  }
  return undefined;
}
