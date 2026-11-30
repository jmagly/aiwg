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
    const module = pathToFileURL(path.join(stage, 'dist/src/flow/step-validation.js')).href;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { playbookSchema, validateStepField } from ${JSON.stringify(module)};
      validateStepField('stepRoutingV1', { version: 1, entry: 'judge', maxTransitions: 2 });
      console.log(playbookSchema().$id);
    `], { cwd: scratch, encoding: 'utf8', timeout: 30_000 });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe('https://aiwg.io/schemas/workflow/v1/workflow-playbook.schema.json');
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}, 120_000);
