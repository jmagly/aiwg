// Exercise the installed schema loader from a staged CLI, outside the checkout.
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { buildCliPackage } from '../../../tools/release/build-cli-package.mjs';

it('ships the existing playbook schema with the CLI and validates it from an installed layout', async () => {
  const root = process.cwd(), scratch = mkdtempSync(path.join(tmpdir(), 'aiwg-flow-installed-'));
  try {
    const stage = path.join(scratch, 'stage');
    await buildCliPackage({ outputDir: stage });
    const schema = 'agentic/code/addons/aiwg-utils/workflow/schemas/workflow-playbook.schema.json';
    expect(readFileSync(path.join(stage, schema))).toEqual(readFileSync(path.join(root, schema)));
    const manifest = JSON.parse(readFileSync(path.join(stage, 'package.json'), 'utf8'));
    expect(manifest.files).toContain(schema);
    symlinkSync(path.join(root, 'node_modules'), path.join(stage, 'node_modules'), 'dir');
    const conductor = pathToFileURL(path.join(stage, 'dist/src/serve/mission-conductor.js')).href;
    const module = pathToFileURL(path.join(stage, 'dist/src/flow/step-validation.js')).href;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { playbookSchema, validateStepField } from ${JSON.stringify(module)};
      validateStepField('stepRoutingV1', { version: 1, entry: 'judge', maxTransitions: 2 });
      import { MissionConductor } from ${JSON.stringify(conductor)};
      const pool = [{ executorId: 'local', name: 'fake', connected: true,
        capabilities: ['runtime:codex'], currentMissions: new Set() }];
      const ledger = await new MissionConductor({
        runWorker: () => ({ output: 'candidate', cost: 1 }),
        verifyLoop: ({ iteration }) => ({ passed: iteration.iteration === 2, output: 'checked' }),
      }).conduct({ missionId: 'packed-loop', goal: 'synthetic', completionCriterion: 'done', cycles: [
        { id: 'fix', runtime: 'codex', prompt: 'fix', dependsOn: [],
          loop: { version: 1, criterion: 'local check passes', maxIterations: 2 } },
      ] }, pool);
      if (ledger.cycles[0].loop?.status !== 'passed' || ledger.totalCost !== 2) throw Error('packed loop failed');
      console.log(playbookSchema().$id);
    `], { cwd: scratch, encoding: 'utf8', timeout: 30_000 });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe('https://aiwg.io/schemas/workflow/v1/workflow-playbook.schema.json');
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}, 120_000);
