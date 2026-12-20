// Exercise startup-visible skill budgets through the real offline doctor.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { openSync, closeSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { workerVersionProbeEnvironment } from '../../../src/models/worker-installation.mjs';
import { writeExecutable } from '../../helpers/write-executable.js';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
let root: string;
let project: string;
let probeBin: string;
async function put(file: string, text: string) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
}
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'doctor-skill-listing-'));
  project = path.join(root, 'project');
  await put(path.join(project, '.aiwg/aiwg.config'), JSON.stringify({ version: '1', providers: ['claude'] }));
  await put(path.join(root, '.claude/settings.json'), '{"skillListingBudgetFraction":0.03}');
  const probe = await readFile(path.join(repo, 'test/fixtures/cli/doctor-discovery-probe.mjs'), 'utf8');
  probeBin = path.join(root, process.platform === 'win32' ? 'aiwg-probe.cmd' : 'aiwg-probe');
  if (process.platform === 'win32') {
    const script = path.join(root, 'aiwg-probe.mjs');
    await put(script, probe);
    await put(probeBin, `@"${process.execPath}" "${script}" %*\r\n`);
  } else await writeExecutable(probeBin, `#!${process.execPath}\n${probe}`);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
// Regular files retain child output even in sandboxes that reject Node's stdio pipes.
async function runNode(args: string[], env: NodeJS.ProcessEnv, timeout: number) {
  const stdoutFile = path.join(root, 'child-stdout.log');
  const stderrFile = path.join(root, 'child-stderr.log');
  const out = openSync(stdoutFile, 'w');
  const err = openSync(stderrFile, 'w');
  let code: number | null;
  try {
    code = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(process.execPath, args, { cwd: project, env, timeout, stdio: ['ignore', out, err] });
      child.once('error', reject);
      child.once('close', (exitCode, signal) => signal ? reject(new Error(`Child terminated: ${signal}`)) : resolve(exitCode));
    });
  } finally { closeSync(out); closeSync(err); }
  return { code, stdout: await readFile(stdoutFile, 'utf8'), stderr: await readFile(stderrFile, 'utf8') };
}
async function doctorReport() {
  const env = { ...workerVersionProbeEnvironment(), HOME: root, USERPROFILE: root,
    XDG_CONFIG_HOME: path.join(root, '.config'), XDG_DATA_HOME: path.join(root, '.local/share'),
    XDG_CACHE_HOME: path.join(root, '.cache'), XDG_STATE_HOME: path.join(root, '.local/state'), AIWG_CONFIG: path.join(root, '.aiwg'),
    CODEX_HOME: path.join(root, '.codex'), HERMES_HOME: path.join(root, '.hermes'),
    // Exercise the real skill checks without cold-starting four unrelated CLI commands (#4570).
    AIWG_BIN: probeBin,
    PATH: root, AIWG_ROOT: repo, AIWG_HOME: repo, AIWG_NO_UPDATE_CHECK: '1', AIWG_COMMAND_LOG: 'off' };
  const { stdout, stderr, code } = await runNode([path.join(repo, 'tools/cli/doctor.mjs'), '--provider', 'claude'], env, 30_000);
  expect([0, 1], stderr).toContain(code);
  expect(stdout).toMatch(/(?:FAIL|WARN|OK) /);
  return stdout;
}
async function doctor() {
  const stdout = await doctorReport();
  expect((await readFile(path.join(project, 'doctor-probe-calls.jsonl'), 'utf8'))
    .trim().split('\n').map(line => JSON.parse(line)).sort()).toEqual([
    ['discover', 'aiwg doctor', '--json', '--limit', '10'],
    ['show', 'skill', 'aiwg-doctor', '--body'],
    ['index', 'stats', '--json'],
    ['runtime-info', '--check', 'aiwg'],
  ].sort());
  expect(stdout).not.toMatch(/⚠ Discovery:/);
  return stdout as string;
}
async function skill(relative: string, name: string, size: number) {
  await put(path.join(project, relative, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${'x'.repeat(size)}\n---\n`);
}

describe('Claude startup skill listing (#4314)', () => {
  it('ignores the hidden standard tier in a default kernel install', async () => {
    for (let i = 0; i < 26; i++) await skill('.claude/skills', `kernel-${i}`, 203);
    for (let i = 0; i < 121; i++) await skill('.claude/.aiwg/skills', `standard-${i}`, 110);
    const output = await doctor();
    expect(output).toMatch(/✓ Claude Code Deployed Skill Count: 26 deployed skills .*within/);
    expect(output).not.toMatch(/⚠ Claude Code Deployed Skill Count/);
  });

  it('still warns when startup-visible skills exceed the budget', async () => {
    await skill('.claude/skills', 'visible-oversized', 24_100);
    expect(await doctor()).toMatch(/⚠ Claude Code Deployed Skill Count: 1 deployed skills .*above/);
  });

  it('does not warn when only hidden standard-tier skills exist', async () => {
    await skill('.claude/.aiwg/skills', 'hidden-oversized', 6_100);
    expect(await doctor()).not.toContain('Claude Code Deployed Skill Count');
  });
});


describe('Claude listing budget regressions (#4539)', () => {
  it('fits a fresh use all deployment within the default token budget', async () => {
    await rm(path.join(root, '.claude/settings.json'));
    const env = { ...workerVersionProbeEnvironment(), HOME: root, USERPROFILE: root,
      XDG_CONFIG_HOME: path.join(root, '.config'), XDG_DATA_HOME: path.join(root, '.local/share'),
      XDG_CACHE_HOME: path.join(root, '.cache'), XDG_STATE_HOME: path.join(root, '.local/state'),
      HERMES_HOME: path.join(root, '.hermes'), AIWG_CONFIG: path.join(root, '.aiwg'),
      AIWG_ROOT: repo, AIWG_HOME: repo, AIWG_NO_UPDATE_CHECK: '1', AIWG_COMMAND_LOG: 'off' };
    const deployed = await runNode([path.join(repo, 'bin/aiwg.mjs'), 'use', 'all', '--provider', 'claude'], env, 120_000);
    expect(deployed.code, deployed.stdout + deployed.stderr).toBe(0);
    const output = await doctorReport();
    expect(output).toMatch(/✓ Claude Code Skill Budget: .*vs 2,000 tokens budget/);
    expect(output).not.toMatch(/⚠ Claude Code (?:Skill Budget|Deployed Skill Count)/);
  }, 150_000);

  it('compares listing tokens directly with the configured context fraction', async () => {
    await skill('.claude/skills', 'visible', 6_100);
    const output = await doctorReport();
    expect(output).toMatch(/✓ Claude Code Skill Budget: .*vs 6,000 tokens budget/);
    expect(output).toMatch(/✓ Claude Code Deployed Skill Count: .*within/);
  });

  it('honors a smaller context window and suggests a sufficient fraction in token units', async () => {
    await put(path.join(project, 'CLAUDE.md'), '<!-- AIWG_CONTEXT_WINDOW: 100000 -->');
    await skill('.claude/skills', 'oversized', 12_100);
    const output = await doctorReport();
    expect(output).toMatch(/EXCEEDS OVERRIDE .*vs 3,000 tokens budget/);
    expect(output).toContain('raise skillListingBudgetFraction to 0.04 (~4%)');
    const budgetLines = output.split('\n').filter(line => /Skill Budget:|Deployed Skill Count:/.test(line)).join('\n');
    expect(budgetLines).not.toContain('aiwg use all');
    expect(budgetLines).not.toContain('aiwg remove');
  });

  it('does not invent removable frameworks for an over-budget kernel-only deployment', async () => {
    await put(path.join(project, '.aiwg/aiwg.config'), JSON.stringify({ version: '1', providers: ['claude'],
      installed: { all: { deployedTo: { claude: { skills: 1, agents: 0 } } },
        'decision-engine': { deployedTo: { claude: { skills: 0, agents: 0 } } } } }));
    await skill('.claude/skills', 'kernel-oversized', 24_100);
    await put(path.join(project, '.claude/skills/kernel-oversized/SKILL.md'),
      `---\nname: kernel-oversized\nkernel: true\ndescription: ${'x'.repeat(24_100)}\n---\n`);
    const output = await doctorReport();
    const budgetLines = output.split('\n').filter(line => /Skill Budget:|Deployed Skill Count:/.test(line)).join('\n');
    expect(budgetLines).toContain('EXCEEDS OVERRIDE');
    expect(budgetLines).not.toContain('aiwg use all');
    expect(budgetLines).not.toContain('aiwg remove');
    expect(budgetLines).toContain('/skills');
  });

  it('suggests only installed bundles contributing removable startup skills', async () => {
    await put(path.join(project, '.aiwg/aiwg.config'), JSON.stringify({ version: '1', providers: ['claude'],
      installed: Object.fromEntries(['all', 'cicd', 'research', 'marketing', 'other-provider', 'edited', 'shared']
        .map(id => [id, { deployedTo: { [id === 'other-provider' ? 'codex' : 'claude']: { skills: 1, agents: 0 } } }])) }));
    for (const [name, owner, tier] of [['ci-assess', 'cicd-complete', 'standard'],
      ['research-query', 'research-complete', 'hidden'], ['marketing-quickref', 'media-marketing-kit', 'kernel'],
      ['foreign', 'other-provider', 'standard'], ['edited', 'edited', 'edited'], ['shared', 'shared', 'shared']]) {
      const relative = `${tier === 'hidden' ? '.claude/.aiwg/skills' : '.claude/skills'}/${name}`;
      const content = `---\nname: ${name}\n${tier === 'kernel' ? 'kernel: true\n' : ''}description: ${'x'.repeat(25_000)}\n---\n`;
      await put(path.join(project, relative, 'SKILL.md'), content);
      await put(path.join(project, relative, '.aiwg-manifest.json'), JSON.stringify({ managed: {
        'SKILL.md': { owners: tier === 'shared' ? [owner, 'all'] : [owner],
          hash: `sha256:${createHash('sha256').update(tier === 'edited' ? 'old' : content).digest('hex')}` } } }));
    }
    const output = await doctorReport();
    const budgetLines = output.split('\n').filter(line => /Skill Budget:|Deployed Skill Count:/.test(line)).join('\n');
    expect(budgetLines).toContain('aiwg remove cicd --provider claude');
    for (const id of ['all', 'research', 'marketing', 'media-marketing', 'other-provider', 'edited', 'shared']) {
      expect(budgetLines).not.toContain(`aiwg remove ${id}`);
    }
    expect(budgetLines).not.toContain('aiwg use all');
  });
});
