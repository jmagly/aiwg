// Bounded bodies share versioned shapes on the existing Mission and Flow schema owners.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { validateWorkerPayload } from '../../../src/mission-protocol/codecs.js';
import { playbookSchema, validateStepField } from '../../../src/flow/step-validation.js';
import { flowPlaybookToMission } from '../../../src/flow/playbook-contracts.js';
import { MissionConductor } from '../../../src/serve/mission-conductor.js';
const loop = { version: 1, criterion: 'tests pass', maxIterations: 2 };
describe('bounded body schema revision 1', () => {
  it('registers the versioned fields without creating another schema family', () => {
    const mission = JSON.parse(readFileSync('schemas/mission-v1.schema.json', 'utf8'));
    expect(mission.$defs.missionLoopV1).toEqual(playbookSchema().definitions.missionLoopV1);
    expect(readFileSync('schemas/catalog/domains/control-plane.json', 'utf8')).toContain('missionLoopResultV1');
    expect(validateWorkerPayload('missionLoopV1', loop).valid).toBe(true);
    expect(() => validateStepField('missionLoopV1', loop)).not.toThrow();
  });
  it.each([null, { ...loop, version: 2 }, { ...loop, maxIterations: 0 }, { ...loop, maxIterations: -1 },
    { ...loop, maxIterations: 1001 }, { ...loop, maxIterations: 1.5 }, { ...loop, criterion: '' },
    { ...loop, criterion: '   ' }, { ...loop, extra: true }, { criterion: 'x', maxIterations: 1 }])('rejects malformed opt-in %j before dispatch', async body => {
    expect(validateWorkerPayload('missionLoopV1', body).valid).toBe(false);
    const worker = vi.fn();
    await expect(new MissionConductor({ runWorker: worker }).conduct({ missionId: 'invalid', goal: 'test', completionCriterion: 'done',
      cycles: [{ id: 'body', runtime: 'codex', prompt: 'test', loop: body as any }] }, [])).rejects.toThrow('MISSION_LOOP_INVALID');
    expect(worker).not.toHaveBeenCalled();
  });
  it('projects loops in a dependency flow without opting in to typed routing', () => {
    const p = { apiVersion: 'flow.aiwg.io/v1', kind: 'FlowPlaybook', metadata: { name: 'looping' },
      spec: { steps: [{ id: 'fix', kind: 'extension', loop }, { id: 'consume', kind: 'extension', depends_on: ['fix'] }] } };
    const mission = flowPlaybookToMission(p, step => ({ id: step.id, runtime: 'codex', prompt: step.id }));
    expect(mission.flowRouting).toBeUndefined();
    expect(mission.cycles[0].loop).toEqual(loop);
    expect(mission.cycles.map(c => c.dependsOn)).toEqual([[], ['fix']]);
    p.spec.steps[0].loop = { ...loop, maxIterations: 0 };
    expect(() => flowPlaybookToMission(p, step => ({ id: step.id, runtime: 'codex', prompt: step.id }))).toThrow('FLOW_CONTRACT_INVALID');
  });
});
