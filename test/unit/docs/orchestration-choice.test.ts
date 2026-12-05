// Executes the guide's declarations using the existing offline conductor and Ralph fixtures.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MissionConductor, type MissionPlan } from '../../../src/serve/mission-conductor.js';
import { flowPlaybookToMission } from '../../../src/flow/playbook-contracts.js';
import { resolveWorkerEffectiveHealth } from '../../../src/serve/worker-invocation.js';
import type { ExecutorRegistration } from '../../../src/serve/executor-registry.js';
vi.mock('../../../src/serve/cycle-delegation.js', () => ({ routeCycleWorker: async (_c: unknown, i: unknown) => i }));
const root = resolve(import.meta.dirname, '../../..');
const source = 'agentic/code/addons/aiwg-utils/docs/';
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const guide = read(`${source}choosing-orchestration.md`);
const block = (name: string) => {
  const match = guide.match(new RegExp(`<!-- example: ${name} -->\\s*\x60\x60\x60\\w+\\n([\\s\\S]*?)\\n\x60\x60\x60`));
  if (!match) throw new Error(`Missing guide example: ${name}`);
  return match[1];
};
const json = (name: string) => JSON.parse(block(name));
const pool = [{ executorId: 'local', name: 'fake', connected: true, capabilities: ['runtime:codex'],
  currentMissions: new Set(), registeredAt: '2026-01-01T00:00:00Z' }] as ExecutorRegistration[];
let scratch: string, project: string, env: NodeJS.ProcessEnv;
const command = (binary: string, args: string[]) => {
  console.log('$', binary, ...args);
  const output = execFileSync(binary, args, { cwd: project, env, encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
  console.log(output);
  return output;
};
const cli = (...args: string[]) => command(process.execPath, [join(root, 'bin/aiwg.mjs'), ...args]);
const prompts = [...guide.matchAll(/^\| (?:Plain Ralph loop|Mission with dependencies|Evaluate then grow|Typed flow|Loop inside a node) \| “([^”]+)”/gm)]
  .map(match => match[1]);
const runWorker = (cycle: { id: string }) => ({ output: cycle.id, cost: 2 });
const growth = () => {
  // This is the literal callback from the article, evaluated only as trusted test source.
  return new Function(`${block('evaluator')}; return evaluateGrowth;`)();
};
const typed = () => flowPlaybookToMission(json('typed'), step => ({ id: step.id, runtime: 'codex', prompt: step.id }));
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'aiwg-guide-'));
  project = join(scratch, 'project');
  for (const dir of ['project', 'home', 'config', 'bin']) mkdirSync(join(scratch, dir));
  symlinkSync(process.execPath, join(scratch, 'bin/node'));
  env = { PATH: `${join(scratch, 'bin')}:/usr/bin:/bin`, HOME: join(scratch, 'home'),
    AIWG_CONFIG: join(scratch, 'config'), XDG_CONFIG_HOME: join(scratch, 'config'),
    XDG_CACHE_HOME: join(scratch, 'cache'), AIWG_ROOT: root, CI: 'true', NO_COLOR: '1' };
  vi.stubEnv('HOME', env.HOME!); vi.stubEnv('AIWG_CONFIG', env.AIWG_CONFIG!);
  command('git', ['init', '--quiet']);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(scratch, { recursive: true, force: true }); });

describe('T-OG-04 prompt-led orchestration guide (#4611)', () => {
  it('keeps prompts first, quotations exact, source links and collected/plugin copies registered', () => {
    expect(prompts).toHaveLength(5);
    expect(guide.indexOf('## Start with a prompt')).toBeLessThan(guide.indexOf('## Minimal declarations'));
    expect(guide.indexOf('## Minimal declarations')).toBeLessThan(guide.indexOf('## Failure,'));
    const quotations = [...guide.matchAll(/(?:^>.*\n)+/gm)].map(match => match[0]
      .split('\n').filter(line => line.startsWith('>')).map(line => line.replace(/^> ?/, '')).join('\n'));
    expect(quotations).toHaveLength(4);
    const shipped = read(`${source}mission-recovery.md`) + read(`${source}flow-step-contracts.md`);
    for (const quote of quotations) expect(shipped).toContain(quote);
    for (const ref of ['REF-3285', 'REF-3289', 'REF-3290', 'REF-3127', 'REF-3293']) expect(guide).toContain(ref);
    expect(guide).toContain('higher agent cost in 16/18 rows');
    for (const doc of ['mission-recovery', 'flow-step-contracts']) expect(read(`${source}${doc}.md`)).toContain('(choosing-orchestration.md)');
    expect(read('agentic/code/addons/aiwg-utils/skills/aiwg-mission/SKILL.md')).toContain('$AIWG_ROOT/docs/addons/aiwg-utils/choosing-orchestration.md');
    expect(read('docs/addons/aiwg-utils/choosing-orchestration.md')).toBe(guide);
    expect(read('agentic/code/plugins/utils/docs/choosing-orchestration.md')).toBe(guide);
    expect(JSON.parse(read('docs/_manifest.json')).sections.some((s: { file: string }) => s.file === 'addons/aiwg-utils/choosing-orchestration.md')).toBe(true);
    const fixture = JSON.parse(read('test/fixtures/mission-recovery/typed-flow.json'));
    expect(json('typed').spec).toEqual(fixture.spec);
  });

  it('executes the plain-loop prompt and CLI using the existing local stub', { timeout: 60_000 }, async () => {
    // Register the existing test adapter as codex in each child; no real CLI is reachable.
    const preload = join(scratch, 'stub.mjs');
    writeFileSync(preload, `import { StubProviderAdapter } from ${JSON.stringify(join(root, 'test/fixtures/stub-provider-adapter.mjs'))};\n`
      + `import { registerProvider, ensureProvidersRegistered } from ${JSON.stringify(join(root, 'tools/ralph-external/lib/provider-adapter.mjs'))};\n`
      + `await ensureProvidersRegistered(); registerProvider('codex', () => new StubProviderAdapter());\n`);
    env.NODE_OPTIONS = `--import=${preload}`;
    const args = [...block('ralph-command').matchAll(/"([^"]*)"|(\S+)/g)].map(m => m[1] ?? m[2]).slice(1);
    expect(cli(...args)).toContain('Success: true');
    expect(cli('ralph-external', '--status')).toContain('No external Ralph loop found.');
    const { StateManager } = await import('../../../tools/ralph-external/state-manager.mjs');
    // Create an interrupted current state through the existing state owner, as its tests do.
    new StateManager(project).initialize({ objective: 'Reply with OK', completionCriteria: 'Output contains OK',
      maxIterations: 2, provider: 'codex' });
    expect(cli('ralph-external', '--status')).toContain('running');
    expect(cli('ralph-external', '--resume', '--provider', 'codex')).toContain('Success: true');
  });

  it('executes dependencies, a failed cut, authorized resume and correction without replaying right', async () => {
    cli('discover', prompts[1], '--limit', '1');
    const p: MissionPlan = json('dependencies');
    const fixture = JSON.parse(read('test/fixtures/mission-recovery/missions.json')).diamond;
    expect(p.cycles.map(c => [c.id, c.dependsOn])).toEqual(fixture.cycles.map((c: any) => [c.id, c.dependsOn]));
    const calls: string[] = [];
    const first = await new MissionConductor({ runWorker: c => {
      calls.push(c.id); if (c.id === 'left') throw new Error('injected'); return runWorker(c);
    } }).conduct(p, pool);
    expect(first.checkpoint).toMatchObject({ completed: ['root', 'right'], failed: ['left'], blocked: ['join'] });
    const health = resolveWorkerEffectiveHealth(undefined, { role: 'coding', effort: null, modelKey: 'openai/test',
      profileRef: 'fake', wallSeconds: 10, stepEnforcement: 'external' });
    const conductor = new MissionConductor({ runWorker: c => { calls.push(c.id); return runWorker(c); },
      authorizeRetry: c => ({ cycleId: c.id, previousAttemptId: 'owned', taskBindingDigest: `sha256:${'a'.repeat(64)}`,
        termination: 'confirmed', health }) });
    const resumed = await conductor.conduct(p, pool, first);
    expect(resumed.checkpoint.failed).toEqual([]);
    p.recoveryPolicy!.corrections = ['left'];
    const corrected = await conductor.conduct(p, pool, resumed);
    expect(calls).toEqual(['root', 'left', 'right', 'left', 'join', 'left', 'join']);
    expect(corrected.recovery!.details!.invalidated).toEqual(['left', 'join']);
    console.log(JSON.stringify({ first, resumed, corrected, calls }));
  });

  it('executes growth and resumes its saved decisions without evaluating again', async () => {
    cli('discover', prompts[2], '--limit', '1');
    const evaluateGrowth = vi.fn(growth()), worker = vi.fn(runWorker), p: MissionPlan = json('growth');
    const conductor = new MissionConductor({ runWorker: worker, evaluateGrowth });
    const first = await conductor.conduct(p, pool);
    const resumed = await conductor.conduct(p, pool, JSON.parse(JSON.stringify(first)));
    expect(first.growth).toMatchObject({ status: 'complete', rounds: 1, taskCap: 2 });
    expect(worker.mock.calls.map(([c]) => c.id)).toEqual(['observe', 'check']);
    expect(evaluateGrowth).toHaveBeenCalledTimes(2);
    expect(resumed.growth).toEqual(first.growth);
    console.log(JSON.stringify({ first, resumed }));
  });

  it.each([true, false, 'invalid'])('executes typed routing for approved=%s', async approved => {
    cli('discover', prompts[3], '--limit', '1');
    const dispatched: Array<{ id: string; inputs: unknown }> = [];
    const ledger = await new MissionConductor({ runWorker: (c, _executor, invocation) => {
      dispatched.push({ id: c.id, inputs: structuredClone(invocation.stepInputs) });
      return { output: JSON.stringify(c.id === 'judge' ? { approved } : 'done'), cost: 2 };
    } }).conduct(typed(), pool);
    expect(dispatched).toEqual([
      { id: 'judge', inputs: {} },
      ...(approved === 'invalid' ? [] : [{ id: approved ? 'publish' : 'reject', inputs: approved ? { approved: true } : {} }]),
    ]);
    if (approved === 'invalid') {
      expect(ledger.cycles[0].reason).toContain('FLOW_INVALID_OUTPUT');
      expect(ledger.totalCost).toBe(2);
    } else expect(ledger.flowRouting!.completion).toMatchObject({ terminalOutcome: approved ? 'success' : 'failure', strictCompletion: approved });
    console.log(JSON.stringify(ledger));
  });

  it.each([true, false])('executes a node-local loop, passing=%s', async passed => {
    cli('discover', prompts[4], '--limit', '1');
    const p: MissionPlan = json('dependencies');
    p.cycles.find(c => c.id === 'left')!.loop = json('node-loop');
    const calls: string[] = [];
    const conductor = new MissionConductor({ runWorker: c => { calls.push(c.id); return runWorker(c); },
      verifyLoop: ({ iteration }) => ({ passed: passed && iteration.iteration === 2, output: 'local diagnostic' }) });
    const ledger = await conductor.conduct(p, pool);
    const left = ledger.cycles.find(c => c.cycleId === 'left')!;
    expect(left.loop).toMatchObject({ iterations: passed ? 2 : 3, status: passed ? 'passed' : 'exhausted' });
    if (passed) {
      const again = await conductor.conduct(p, pool, ledger);
      expect(again.cycles).toEqual(ledger.cycles);
      expect(calls).toEqual(['root', 'left', 'left', 'right', 'join']);
    } else {
      expect(left.reason).toContain('MISSION_LOOP_EXHAUSTED');
      expect(ledger.checkpoint).toMatchObject({ completed: ['root', 'right'], blocked: ['join'] });
    }
    console.log(JSON.stringify({ ledger, calls }));
  });

  it('rejects typed routing plus growth before dispatch and reports unavailable evaluators', async () => {
    const worker = vi.fn(runWorker), p = { ...typed(), growthPolicy: json('growth').growthPolicy };
    await expect(new MissionConductor({ runWorker: worker, evaluateGrowth: growth() }).conduct(p, pool)).rejects.toThrow('MISSION_MODE_CONFLICT');
    expect(worker).not.toHaveBeenCalled();
    const missing = await new MissionConductor({ runWorker }).conduct(json('growth'), pool);
    expect(missing.growth!.status).toBe('evaluation-failed');
    const budget = json('growth'); budget.growthPolicy.taskCap = 1;
    const stopped = await new MissionConductor({ runWorker, evaluateGrowth: growth() }).conduct(budget, pool);
    expect(stopped.growth!.status).toBe('budget-exhausted');
    console.log(JSON.stringify({ conflict: 'MISSION_MODE_CONFLICT', missing, stopped }));
  });
});
