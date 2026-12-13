// Verify overseer decisions at the real loop boundary with synthetic agents.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Orchestrator } from '../../../tools/ralph-external/orchestrator.mjs';
import { Overseer } from '../../../tools/ralph-external/lib/overseer.mjs';
import { InterventionSystem } from '../../../tools/ralph-external/lib/intervention-system.mjs';
import { EscalationHandler } from '../../../tools/ralph-external/lib/escalation-handler.mjs';

let root, previousCwd, owner, launch, analyze, escalate, stops;
const options = {
  objective: 'Synthetic task', completionCriteria: 'Synthetic marker', provider: 'codex',
  model: 'synthetic-model', maxIterations: 8,
  enableCheckpoints: false, enableSnapshots: false, crossTask: false,
  enableAnalytics: false, enableBestOutput: false, enableEarlyStopping: false,
  enablePIDControl: false, enableSemanticMemory: false, enableClaudeIntelligence: false,
  enableOverseer: true,
};
const incomplete = {
  completed: false, success: false, shouldContinue: true, completionPercentage: 10,
  nextApproach: 'Continue synthetic work',
};
function fakeAgents() {
  launch = vi.spyOn(owner.sessionLauncher, 'launch').mockImplementation(async invocation => {
    writeFileSync(invocation.stdoutPath, 'Synthetic agent output');
    writeFileSync(invocation.stderrPath, '');
    return { exitCode: 0, timedOut: false };
  });
  analyze = vi.spyOn(owner.outputAnalyzer, 'analyze').mockResolvedValue(incomplete);
  vi.spyOn(owner.stateAssessor, 'assess').mockResolvedValue({ completionPercentage: 10, phase: 'normal' });
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aiwg-overseer-loop-'));
  previousCwd = process.cwd();
  vi.stubEnv('RALPH_LOOP_ID', undefined);
  process.chdir(root);
  stops = [];
  vi.spyOn(console, 'log').mockImplementation((message) => {
    if (/LOOP (PAUSED|ABORTED)/.test(message)) stops.push(owner.stateManager.load()?.status);
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // No channels or authorization lookups are invoked by these tests.
  escalate = vi.spyOn(EscalationHandler.prototype, 'escalate').mockResolvedValue({ channels: [] });
  owner = new Orchestrator(root);
  fakeAgents();
});
afterEach(() => {
  process.chdir(previousCwd);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe('#4970 overseer stops', () => {
  it('records no intervention for a healthy iteration and shares the initialized components', async () => {
    const intervene = vi.spyOn(InterventionSystem.prototype, 'intervene');
    await owner.execute({ ...options, maxIterations: 1 });
    expect(launch).toHaveBeenCalledOnce();
    expect(intervene).not.toHaveBeenCalled();
    expect(escalate).not.toHaveBeenCalled();
    expect(owner.overseer.loopId).toBe(owner.stateManager.load().loopId);
    expect(owner.overseer.taskDescription).toBe(options.objective);
    expect(owner.overseer.detector).toBe(owner.behaviorDetector);
    expect(owner.overseer.interventionSystem).toBe(owner.interventionSystem);
    expect(owner.overseer.escalationHandler).toBe(owner.escalationHandler);
    expect(stops).toEqual([]);
  });

  it('aborts on real regression detection before a third agent can start', async () => {
    analyze.mockResolvedValueOnce({ ...incomplete, testsPassing: true, coveragePercent: 90 })
      .mockResolvedValue({ ...incomplete, testsPassing: false, coveragePercent: 50 });
    const result = await owner.execute(options);
    expect(launch).toHaveBeenCalledTimes(2);
    const state = owner.stateManager.load();
    expect(state.status).toBe('aborted');
    expect(state.iterations).toHaveLength(2);
    expect(state.iterations[1].healthReport.interventions).toEqual(expect.arrayContaining([
      expect.objectContaining({ level: 'abort', detection: expect.objectContaining({ type: 'regression' }) }),
    ]));
    expect(result).toMatchObject({ success: false, iterations: 2 });
    expect(stops).toEqual(['aborted']);
    expect(escalate).toHaveBeenCalledOnce();
    expect(escalate).toHaveBeenCalledWith('emergency', expect.objectContaining({
      loopId: state.loopId, iterationNumber: 2, reason: expect.stringContaining('Regression'),
    }));
  });

  it('persists a pause, waits without another agent, and continues through explicit resume', async () => {
    analyze.mockResolvedValue({ ...incomplete, failureClass: 'same error' });
    const result = await owner.execute(options);
    expect(launch).toHaveBeenCalledTimes(5);
    const paused = owner.stateManager.load();
    expect(paused.status).toBe('paused');
    expect(paused.iterations).toHaveLength(5);
    expect(paused.pauseReason).toContain('Same error repeated 5 times');
    expect(owner.multiLoopManager.getLoop(paused.loopId).status).toBe('paused');
    expect(owner.stateManager.getStateDir()).toContain('/loops/');
    expect(result).toMatchObject({ success: false, iterations: 5 });
    await new Promise(resolve => setImmediate(resolve));
    expect(launch).toHaveBeenCalledTimes(5);
    expect(stops).toEqual(['paused']);
    expect(escalate).toHaveBeenCalledOnce();
    expect(escalate.mock.calls[0][0]).toBe('critical');

    const previousLaunch = launch;
    owner = new Orchestrator(root);
    fakeAgents();
    vi.stubEnv('RALPH_LOOP_ID', paused.loopId);
    analyze.mockResolvedValue({ ...incomplete, completed: true, success: true, completionPercentage: 100 });
    const resumed = await owner.resume();
    expect(resumed).toMatchObject({ success: true, iterations: 6 });
    expect(previousLaunch).toHaveBeenCalledTimes(5);
    expect(launch).toHaveBeenCalledOnce();
    expect(owner.stateManager.load().iterations).toHaveLength(6);
    expect(owner.stateManager.load().iterations[5].healthReport.iterationNumber).toBe(6);
  });

  it('still stops when escalation fails', async () => {
    analyze.mockResolvedValue({ ...incomplete, failureClass: 'same error' });
    escalate.mockRejectedValue(new Error('Synthetic channel failure'));
    await owner.execute(options);
    expect(launch).toHaveBeenCalledTimes(5);
    expect(owner.stateManager.load().status).toBe('paused');
    expect(stops).toEqual(['paused']);
  });

  it('does not retry or announce a stop if persisting the paused state fails', async () => {
    analyze.mockResolvedValue({ ...incomplete, failureClass: 'same error' });
    const save = owner.stateManager.save.bind(owner.stateManager);
    vi.spyOn(owner.stateManager, 'save').mockImplementation(state => {
      if (state.status === 'paused') throw new Error('Synthetic storage failure');
      return save(state);
    });
    await expect(owner.execute(options)).rejects.toThrow('Synthetic storage failure');
    expect(launch).toHaveBeenCalledTimes(5);
    expect(stops).toEqual([]);
    expect(escalate).not.toHaveBeenCalled();
  });

  it('gives abort precedence when pause and abort detections coexist', async () => {
    vi.spyOn(Overseer.prototype, 'check').mockImplementation(async function (iteration) {
      const interventions = [
        this.interventionSystem.intervene({ type: 'stuck', severity: 'critical', message: 'stuck' }),
        this.interventionSystem.intervene({ type: 'regression', severity: 'critical', message: 'regression' }),
      ];
      return { iterationNumber: iteration.number, interventions, detections: interventions.map(i => i.detection),
        status: this.determineStatus([], interventions) };
    });
    await owner.execute(options);
    expect(launch).toHaveBeenCalledOnce();
    const state = owner.stateManager.load();
    expect(state.status).toBe('aborted');
    expect(state.iterations[0].healthReport.status).toBe('aborted');
    expect(stops).toEqual(['aborted']);
  });

  it.each([['pause', { type: 'stuck', severity: 'critical', message: 'stuck' }, 'completed'],
    ['abort', { type: 'regression', severity: 'critical', message: 'regression' }, 'aborted']])(
    'on a completing iteration, %s leaves the loop as expected', async (level, detection, status) => {
      analyze.mockResolvedValue({ ...incomplete, completed: true, success: true, shouldContinue: false, completionPercentage: 100 });
      vi.spyOn(Overseer.prototype, 'check').mockImplementation(async function (iteration) {
        const interventions = [this.interventionSystem.intervene(detection)];
        return { iterationNumber: iteration.number, interventions, detections: [detection], status: this.determineStatus([], interventions) };
      });
      const result = await owner.execute(options);
      expect(owner.stateManager.load().iterations[0].healthReport.interventions[0].level).toBe(level);
      expect(owner.stateManager.load().status).toBe(status);
      expect(result.success).toBe(level === 'pause');
      expect(launch).toHaveBeenCalledOnce();
    });

  it('reproduces eight component checks without a false stopped announcement', async () => {
    const overseer = new Overseer('repro', 'same error repeats', { storagePath: root, autoEscalate: false });
    const reports = [];
    for (let iteration = 1; iteration <= 8; iteration++) {
      reports.push(await overseer.check({ iteration, analysis: { ...incomplete, failureClass: 'same error' } }));
    }
    expect(reports.slice(0, 2).map(h => h.interventions)).toEqual([[], []]);
    expect(reports[4].interventions[0].level).toBe('pause');
    expect(stops).toEqual([]);
    expect(escalate).not.toHaveBeenCalled();
  });
});
