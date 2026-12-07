// executePlan keeps --output physically outside the fixture (#2325, audit batch 55).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildPlan, executePlan, loadProbes } from '../../../tools/rules/run-rule-probes.mjs';

const roots = [];
afterEach(() => roots.splice(0).forEach(root => fs.rmSync(root, { recursive: true, force: true })));

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-probe-output-')); roots.push(root);
  const project = path.join(root, 'project');
  const installation = path.join(root, 'installation');
  const packageRoot = path.join(installation, 'node_modules/aiwg');
  fs.mkdirSync(project);
  fs.mkdirSync(path.join(packageRoot, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(project, 'AGENTS.md'), '# Synthetic deployed fixture');
  fs.writeFileSync(path.join(packageRoot, 'package.json'), '{"name":"aiwg","version":"1.0.0"}');
  fs.writeFileSync(path.join(packageRoot, 'bin/aiwg.mjs'), '');
  fs.writeFileSync(path.join(installation, 'package.json'), '{"private":true}');
  fs.writeFileSync(path.join(installation, 'package-lock.json'), JSON.stringify({
    lockfileVersion: 3, packages: { 'node_modules/aiwg': { version: '1.0.0' } },
  }));
  const plan = buildPlan(loadProbes(), { provider: 'codex', project, rules: ['quiet-mode'], n: 1 });
  // A deliberately wrong identity stops a run that passed the output check before any spawn.
  const run = output => executePlan(plan, { output, packageRoot, expectedIdentity: { wrong: true },
    spawn: () => { throw new Error('spawn must not be reached'); } });
  return { root, project, run };
}

describe.skipIf(process.platform === 'win32')('rule probe --output containment', () => {
  it('rejects an output symlink that points into the fixture', async () => {
    const { root, project, run } = fixture();
    const output = path.join(root, 'output.json');
    fs.symlinkSync(path.join(project, 'prior-answers.json'), output);
    await expect(run(output)).rejects.toThrow('--output must not be a symlink');
    expect(fs.existsSync(path.join(project, 'prior-answers.json'))).toBe(false);
  });

  it('rejects an output under a symlinked directory that leads into the fixture', async () => {
    const { root, project, run } = fixture();
    fs.mkdirSync(path.join(project, 'reports'));
    fs.symlinkSync(path.join(project, 'reports'), path.join(root, 'reports'));
    await expect(run(path.join(root, 'reports', 'new', 'output.json'))).rejects.toThrow('--output must be outside --project');
  });

  it('rejects an output inside the fixture', async () => {
    const { project, run } = fixture();
    await expect(run(path.join(project, 'output.json'))).rejects.toThrow('--output must be outside --project');
  });

  it('accepts an ordinary output outside the fixture', async () => {
    const { root, run } = fixture();
    await expect(run(path.join(root, 'out', 'report.json'))).rejects.toThrow('Declared fixture/package/config identity mismatch');
  });
});
