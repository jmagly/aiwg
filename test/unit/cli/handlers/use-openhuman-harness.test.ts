import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, readFile, rm, writeFile } from 'fs/promises';
import { existsSync } from 'fs';
import os from 'os';
import path from 'path';
import {
  deployOpenHumanHarnessAgents,
  parseOpenHumanHarnessAgentSelector,
  resolveOpenHumanHarnessAgentSelectors,
} from '../../../../src/cli/handlers/use.js';

describe('OpenHuman native harness stubs (#1559)', () => {
  let tmpDir: string;
  let oldHome: string | undefined;
  let oldOpenHumanHome: string | undefined;

  async function writeAgent(root: string, slug: string, content: string) {
    const agentsDir = path.join(root, 'agentic', 'code', 'frameworks', 'sdlc-complete', 'agents');
    await mkdir(agentsDir, { recursive: true });
    await writeFile(path.join(agentsDir, `${slug}.md`), content, 'utf-8');
  }

  beforeEach(async () => {
    tmpDir = path.join(os.tmpdir(), `aiwg-openhuman-harness-test-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    oldHome = process.env.HOME;
    oldOpenHumanHome = process.env.OPENHUMAN_HOME;
    process.env.HOME = path.join(tmpDir, 'home');
    process.env.OPENHUMAN_HOME = path.join(tmpDir, 'openhuman-home');
    await mkdir(tmpDir, { recursive: true });
  });

  afterEach(async () => {
    if (oldHome === undefined) delete process.env.HOME;
    else process.env.HOME = oldHome;
    if (oldOpenHumanHome === undefined) delete process.env.OPENHUMAN_HOME;
    else process.env.OPENHUMAN_HOME = oldOpenHumanHome;
    if (existsSync(tmpDir)) await rm(tmpDir, { recursive: true, force: true });
  });

  it('parses --harness-agents selectors and keeps no-selector default empty', () => {
    expect(parseOpenHumanHarnessAgentSelector(['--provider', 'openhuman'])).toEqual([]);
    expect(parseOpenHumanHarnessAgentSelector(['--harness-agents=test-engineer, security-auditor'])).toEqual([
      'test-engineer',
      'security-auditor',
    ]);
    expect(parseOpenHumanHarnessAgentSelector(['--harness-agents', 'TestEngineer,test-engineer.md'])).toEqual([
      'test-engineer',
    ]);
  });

  it('keeps native harness emission opt-in unless explicitly selected', () => {
    const defaults = resolveOpenHumanHarnessAgentSelectors(['--provider', 'openhuman']);
    expect(defaults).toEqual([]);
    expect(resolveOpenHumanHarnessAgentSelectors(['--provider', 'openhuman', '--no-harness-agents'])).toEqual([]);
    expect(resolveOpenHumanHarnessAgentSelectors(['--harness-agents=security-auditor'])).toEqual(['security-auditor']);
  });

  it('emits project-scope TOML plus a frontmatter-stripped prompt file', async () => {
    await writeAgent(tmpDir, 'test-engineer', `---
name: Test Engineer
description: Creates comprehensive test suites
model: sonnet
---
# Test Engineer

Write tests.
`);

    const target = path.join(tmpDir, 'project');
    const result = await deployOpenHumanHarnessAgents({
      frameworkRoot: tmpDir,
      target,
      selectors: ['test-engineer'],
      scope: 'project',
    });

    expect(result.emitted).toBe(1);
    const toml = await readFile(path.join(target, 'agents', 'aiwg_test_engineer.toml'), 'utf-8');
    expect(toml).toContain('id = "aiwg_test_engineer"');
    expect(toml).toContain('when_to_use = "Creates comprehensive test suites"');
    expect(toml).toContain('display_name = "Test Engineer"');
    expect(toml).toContain('[system_prompt]');
    expect(toml).toContain('file = "aiwg/test_engineer.md"');
    expect(toml).not.toMatch(/^subagents\s*=/m);

    const prompt = await readFile(path.join(target, 'agent', 'prompts', 'aiwg', 'test_engineer.md'), 'utf-8');
    expect(prompt).toBe('# Test Engineer\n\nWrite tests.\n');
    expect(prompt).not.toMatch(/^---$/m);
  });

  it('emits user-scope rich TOML with an inline prompt and no project prompt file', async () => {
    await writeAgent(tmpDir, 'security-auditor', `---
description: Reviews code for security issues
---
Audit the code.
`);

    const target = path.join(tmpDir, 'project');
    const result = await deployOpenHumanHarnessAgents({
      frameworkRoot: tmpDir,
      target,
      selectors: ['security-auditor'],
      scope: 'user',
    });

    expect(result.emitted).toBe(1);
    const toml = await readFile(path.join(process.env.OPENHUMAN_HOME!, 'agents', 'aiwg_security_auditor.toml'), 'utf-8');
    expect(toml).toContain('id = "aiwg_security_auditor"');
    expect(toml).toContain('when_to_use = "Reviews code for security issues"');
    expect(toml).toContain('agent_tier = "worker"');
    expect(toml).toContain('iteration_policy = "extended"');
    expect(toml).toContain('sandbox_mode = "none"');
    expect(toml).toContain('tokenjuice_compression = "light"');
    expect(toml).toContain("inline = '''Audit the code.'''");
    expect(toml).toContain('[model]');
    expect(toml).toContain('hint = "coding"');
    expect(toml).not.toMatch(/^subagents\s*=/m);
    expect(existsSync(path.join(target, 'agent', 'prompts', 'aiwg', 'security_auditor.md'))).toBe(false);
  });

  it('is idempotent for repeated project-scope emission', async () => {
    await writeAgent(tmpDir, 'test-engineer', `---
description: Creates tests
---
Write tests.
`);
    const target = path.join(tmpDir, 'project');

    await deployOpenHumanHarnessAgents({ frameworkRoot: tmpDir, target, selectors: ['test-engineer'], scope: 'project' });
    const firstToml = await readFile(path.join(target, 'agents', 'aiwg_test_engineer.toml'), 'utf-8');
    const firstPrompt = await readFile(path.join(target, 'agent', 'prompts', 'aiwg', 'test_engineer.md'), 'utf-8');
    await deployOpenHumanHarnessAgents({ frameworkRoot: tmpDir, target, selectors: ['test-engineer'], scope: 'project' });

    expect(await readFile(path.join(target, 'agents', 'aiwg_test_engineer.toml'), 'utf-8')).toBe(firstToml);
    expect(await readFile(path.join(target, 'agent', 'prompts', 'aiwg', 'test_engineer.md'), 'utf-8')).toBe(firstPrompt);
  });

  it('fails when the selected AIWG agent is unknown', async () => {
    await expect(deployOpenHumanHarnessAgents({
      frameworkRoot: tmpDir,
      target: path.join(tmpDir, 'project'),
      selectors: ['missing-agent'],
      scope: 'project',
    })).rejects.toThrow("Unknown AIWG agent 'missing-agent'");
  });
});
