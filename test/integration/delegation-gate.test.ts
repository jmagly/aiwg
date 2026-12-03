import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import topologyLab from '../../agentic/code/addons/orchestration-topology-lab/commands/topology-lab.mjs';
import { planDelegationGate } from '../../agentic/code/addons/orchestration-topology-lab/commands/delegation-gate.mjs';

const fixture = 'agentic/code/addons/orchestration-topology-lab/fixtures/delegation-gate.json';
const load = async () => JSON.parse(await readFile(fixture, 'utf8'));
afterEach(() => vi.restoreAllMocks());
describe('offline delegation gate preregistration', () => {
  it('dry-runs two task families and every arm with estimates and no confirmed thresholds or calls', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network forbidden'));
    const result = await topologyLab(['--gate-plan', fixture, '--dry-run'], { cwd: process.cwd() });
    const report = JSON.parse(result.message);
    expect(report).toMatchObject({ mode: 'offline-dry-run', status: 'NOT RUN', thresholds_confirmed: false, model_calls: 0, estimated_sessions: 72, estimated_model_calls: 180 });
    expect(report.estimated_cost_usd).toBeCloseTo(19.5642);
    expect(report.thresholds).toHaveLength(7);
    expect(report.thresholds.every((r: any) => r.raw === null && r.verdict === 'NOT RUN')).toBe(true);
    const markdown = await topologyLab(['--gate-plan', path.resolve(fixture), '--dry-run', '--format', 'markdown'], { cwd: process.cwd() });
    expect(markdown.message).toContain('not observations');
    expect(markdown.message).toContain('NOT RUN');
    expect(fetch).not.toHaveBeenCalled();
    await expect(topologyLab(['--gate-plan', fixture], { cwd: process.cwd() })).rejects.toThrow('--dry-run');
    await expect(topologyLab(['--gate-plan', fixture, '--dry-run', 'extra'], { cwd: process.cwd() })).rejects.toThrow('named flags');
    await expect(topologyLab(['--gate-plan'], { cwd: process.cwd() })).rejects.toThrow();
  });

  it('rejects missing family/repeats/baselines, altered thresholds or claims of confirmation', async () => {
    for (const mutate of [
      (p: any) => p.thresholds_confirmed = true,
      (p: any) => p.thresholds.delegation_precision.minimum = 0.6,
      (p: any) => p.task_families.pop(),
      (p: any) => p.runs_per_task = 2,
      (p: any) => p.arms.pop(),
      (p: any) => p.same_prompts = false,
      (p: any) => p.seeds = [],
      (p: any) => p.task_families[0].task_count = 0,
      (p: any) => p.arms[0].planning_estimate.calls_per_session = -1,
    ]) { const plan = await load(); mutate(plan); expect(() => planDelegationGate(plan)).toThrow(); }
    const plan = await load();
    plan.arms[0].planning_estimate.usd_per_session = null;
    expect(planDelegationGate(plan).estimated_cost_usd).toBeNull();
  });
});
