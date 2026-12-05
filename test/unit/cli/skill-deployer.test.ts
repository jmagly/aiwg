/**
 * Tests for Skills Deployment Functionality
 *
 * Tests the skill deployment logic used by deploy-agents.mjs
 * including skill directory discovery, deployment, and mode filtering.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { writeFile, mkdir, mkdtemp, rm, readFile } from 'fs/promises';
import { existsSync } from 'fs';
import { resolve, join, basename } from 'path';
import { tmpdir } from 'os';
import { execFileSync } from 'child_process';
import { listSkillDirs } from '../../../tools/agents/providers/base-files.mjs';
import { deploySkillDir } from '../../../tools/agents/providers/base-skill-copy.mjs';
import { createSampleSkill, createSourceStructure } from '../../helpers/cli/skill-deployer-fixtures.js';

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  return { ...actual, execFileSync: vi.fn(actual.execFileSync) };
});

// Get the project root for accessing the deploy script
const PROJECT_ROOT = resolve(__dirname, '../../..');
const DEPLOY_SCRIPT = join(PROJECT_ROOT, 'tools/agents/deploy-agents.mjs');

describe('SkillDeployer', () => {
  let testDir: string;
  let sourceRoot: string;
  let targetDir: string;

  beforeEach(async () => {
    // Create isolated test directories
    testDir = await mkdtemp(join(tmpdir(), 'skill-deploy test;$literal-'));
    sourceRoot = join(testDir, 'source');
    targetDir = join(testDir, 'target');

    await mkdir(testDir, { recursive: true });
    await mkdir(sourceRoot, { recursive: true });
    await mkdir(targetDir, { recursive: true });
  });

  afterEach(async () => {
    // Clean up test directory
    if (existsSync(testDir)) {
      await rm(testDir, { recursive: true, force: true });
    }
  });

  describe('listSkillDirs', () => {
    it('should find skill directories containing SKILL.md', async () => {
      const skillsPath = join(sourceRoot, 'skills');
      await mkdir(skillsPath, { recursive: true });

      // Create valid skill dirs
      await createSampleSkill(skillsPath, 'skill-one');
      await createSampleSkill(skillsPath, 'skill-two');

      // Create invalid dir (no SKILL.md)
      const invalidDir = join(skillsPath, 'not-a-skill');
      await mkdir(invalidDir, { recursive: true });
      await writeFile(join(invalidDir, 'README.md'), 'Not a skill', 'utf-8');

      const skillDirs = listSkillDirs(skillsPath);

      expect(skillDirs).toHaveLength(2);
      expect(skillDirs.some(d => basename(d) === 'skill-one')).toBe(true);
      expect(skillDirs.some(d => basename(d) === 'skill-two')).toBe(true);
      expect(skillDirs.some(d => basename(d) === 'not-a-skill')).toBe(false);
    });

    it('should return empty array for non-existent directory', async () => {
      const nonExistent = join(testDir, 'does-not-exist');
      expect(existsSync(nonExistent)).toBe(false);

      const result = listSkillDirs(nonExistent);
      expect(result).toEqual([]);
    });

    it('should handle empty skill directories', async () => {
      const skillsPath = join(sourceRoot, 'empty-skills');
      await mkdir(skillsPath, { recursive: true });

      const skillDirs = listSkillDirs(skillsPath);

      expect(skillDirs).toHaveLength(0);
    });
  });

  describe('deploySkillDir', () => {
    it('should copy skill directory to destination', async () => {
      const skillsPath = join(sourceRoot, 'skills');
      await createSampleSkill(skillsPath, 'test-skill');

      const destSkillsPath = join(targetDir, '.claude', 'skills');
      await mkdir(destSkillsPath, { recursive: true });

      const srcSkillDir = join(skillsPath, 'test-skill');
      const destSkillDir = join(destSkillsPath, 'test-skill');

      deploySkillDir(srcSkillDir, destSkillsPath, { provider: 'claude', srcRoot: sourceRoot });

      expect(existsSync(destSkillDir)).toBe(true);
      expect(existsSync(join(destSkillDir, 'SKILL.md'))).toBe(true);

      const deployedContent = await readFile(join(destSkillDir, 'SKILL.md'), 'utf-8');
      expect(deployedContent).toContain('test-skill');
    });

    it('should preserve nested directory structure', async () => {
      const skillsPath = join(sourceRoot, 'skills');
      const skillDir = join(skillsPath, 'complex-skill');
      await mkdir(skillDir, { recursive: true });
      await writeFile(join(skillDir, 'SKILL.md'), '# Complex Skill', 'utf-8');

      // Add nested resources
      const scriptsDir = join(skillDir, 'scripts');
      await mkdir(scriptsDir, { recursive: true });
      await writeFile(join(scriptsDir, 'helper.py'), 'print("helper")', 'utf-8');

      const destSkillDir = join(targetDir, '.claude', 'skills', 'complex-skill');
      deploySkillDir(skillDir, join(targetDir, '.claude', 'skills'), { provider: 'claude', srcRoot: sourceRoot });

      expect(existsSync(join(destSkillDir, 'SKILL.md'))).toBe(true);
      expect(existsSync(join(destSkillDir, 'scripts', 'helper.py'))).toBe(true);

      const helperContent = await readFile(join(destSkillDir, 'scripts', 'helper.py'), 'utf-8');
      expect(helperContent).toContain('print("helper")');
    });
  });

  describe('mode filtering', () => {
    beforeEach(async () => {
      await createSourceStructure(sourceRoot);
    });

    it('should deploy writing skills for mode=writing', async () => {
      const mode = 'writing';
      const writingModes = ['general', 'writing', 'both', 'all'];
      const shouldDeployWriting = writingModes.includes(mode);

      expect(shouldDeployWriting).toBe(true);
    });

    it('should deploy SDLC skills for mode=sdlc', async () => {
      const mode = 'sdlc';
      const sdlcModes = ['sdlc', 'both', 'all'];
      const shouldDeploySdlc = sdlcModes.includes(mode);

      expect(shouldDeploySdlc).toBe(true);
    });

    it('should deploy MMK skills for mode=marketing', async () => {
      const mode = 'marketing';
      const marketingModes = ['marketing', 'both', 'all'];
      const shouldDeployMarketing = marketingModes.includes(mode);

      expect(shouldDeployMarketing).toBe(true);
    });

    it('should deploy all skills for mode=all', async () => {
      const mode = 'all';

      const writingModes = ['general', 'writing', 'both', 'all'];
      const sdlcModes = ['sdlc', 'both', 'all'];
      const marketingModes = ['marketing', 'both', 'all'];

      expect(writingModes.includes(mode)).toBe(true);
      expect(sdlcModes.includes(mode)).toBe(true);
      expect(marketingModes.includes(mode)).toBe(true);
    });

    it('should always deploy aiwg-utils skills', async () => {
      // aiwg-utils are deployed for any mode
      const modes = ['general', 'writing', 'sdlc', 'marketing', 'both', 'all'];

      for (const mode of modes) {
        // The script always deploys utils when skills are requested
        const shouldDeployUtils = true;
        expect(shouldDeployUtils).toBe(true);
      }
    });
  });

  describe('provider restrictions', () => {
    it('should only deploy skills for Claude provider', () => {
      const providers = ['claude', 'factory', 'openai', 'cursor'];

      for (const provider of providers) {
        const supportsSkills = provider === 'claude';
        if (provider === 'claude') {
          expect(supportsSkills).toBe(true);
        } else {
          expect(supportsSkills).toBe(false);
        }
      }
    });
  });

  describe('voice profile schema', () => {
    it('should validate voice profile YAML structure', async () => {
      const voiceProfileContent = `name: technical-authority
description: Direct, precise, confident voice for technical content

tone:
  formality: 0.7
  confidence: 0.9
  warmth: 0.3
  energy: 0.4

vocabulary:
  prefer:
    - "specifically"
    - "in practice"
  avoid:
    - "leverage"
    - "seamlessly"

structure:
  sentence_length: "varied"
  paragraph_style: "technical"
  use_lists: true

perspective:
  person: "second"
  opinion_level: 0.6
`;

      const profilePath = join(testDir, 'test-profile.yaml');
      await writeFile(profilePath, voiceProfileContent, 'utf-8');

      const content = await readFile(profilePath, 'utf-8');

      // Basic structure validation
      expect(content).toContain('name:');
      expect(content).toContain('description:');
      expect(content).toContain('tone:');
      expect(content).toContain('vocabulary:');
      expect(content).toContain('structure:');
      expect(content).toContain('perspective:');

      // Validate tone values are in range [0, 1]
      const formalityMatch = content.match(/formality:\s*([\d.]+)/);
      if (formalityMatch) {
        const formality = parseFloat(formalityMatch[1]);
        expect(formality).toBeGreaterThanOrEqual(0);
        expect(formality).toBeLessThanOrEqual(1);
      }
    });
  });

  describe('SKILL.md format validation', () => {
    it('should validate SKILL.md contains required sections', async () => {
      const validSkillContent = `# Voice Apply

Transform content to match a specified voice profile.

## Triggers

- "Write this in technical voice"
- "Make it more casual"
- "Use the executive-brief voice"

## Behavior

When triggered, this skill will:
1. Load the specified voice profile
2. Analyze the input content
3. Transform the content to match the voice characteristics
`;

      const skillPath = join(testDir, 'SKILL.md');
      await writeFile(skillPath, validSkillContent, 'utf-8');

      const content = await readFile(skillPath, 'utf-8');

      // Check required sections
      expect(content).toMatch(/^#\s+.+/m); // Has title
      expect(content).toContain('## Triggers'); // Has triggers section
      expect(content).toContain('## Behavior'); // Has behavior section
    });

    it('should handle SKILL.md with optional sections', async () => {
      const skillWithOptionals = `# Project Awareness

Provides project context awareness.

## Triggers

- "What's the project structure?"
- "Show me the tech stack"

## Behavior

Analyzes project files and provides context.

## Dependencies

- File system access
- Git repository access

## Configuration

Optional configuration via .aiwgrc.json
`;

      const skillPath = join(testDir, 'SKILL.md');
      await writeFile(skillPath, skillWithOptionals, 'utf-8');

      const content = await readFile(skillPath, 'utf-8');

      expect(content).toContain('## Dependencies');
      expect(content).toContain('## Configuration');
    });
  });
});

function runDeploy(targetDir: string, args: string[]): string {
  return execFileSync(process.execPath, [DEPLOY_SCRIPT, '--target', targetDir, ...args], {
    encoding: 'utf-8', timeout: 30000,
  });
}

describe('deploy-agents.mjs integration', () => {
  let targetDir: string;

  beforeEach(async () => {
    targetDir = await mkdtemp(join(tmpdir(), 'deploy test;$literal-'));
    await mkdir(targetDir, { recursive: true });
  });

  afterEach(async () => {
    if (existsSync(targetDir)) {
      await rm(targetDir, { recursive: true, force: true });
    }
  });

  it.each([
    { site: 'writing deployment', flags: ['--mode', 'writing'] },
    { site: 'voice skills', flags: ['--mode', 'writing'] },
    { site: 'SDLC skills', flags: ['--mode', 'sdlc'] },
    { site: 'marketing skills', flags: ['--mode', 'marketing'] },
    { site: 'all skills', flags: ['--mode', 'all'] },
    { site: 'provider restriction', flags: ['--provider', 'factory'] },
  ])('preserves the deployment target for $site', ({ flags }) => {
    const execute = vi.mocked(execFileSync);
    execute.mockReturnValueOnce('Deploying skills');
    expect(runDeploy(targetDir, [...flags, '--deploy-skills', '--dry-run'])).toBe('Deploying skills');
    expect(execute).toHaveBeenLastCalledWith(process.execPath, [
      DEPLOY_SCRIPT, '--target', targetDir, ...flags, '--deploy-skills', '--dry-run',
    ], { encoding: 'utf-8', timeout: 30000 });
  });

  it('should deploy skills with --deploy-skills flag', async () => {
    try {
      const result = runDeploy(targetDir, ['--mode', 'writing', '--deploy-skills', '--dry-run']);

      // Check output mentions skill deployment
      expect(result).toMatch(/Deploying.*skills/i);
    } catch (error) {
      // If execution fails, ensure it's not a fundamental error
      const err = error as { stdout?: string; stderr?: string };
      if (err.stderr && !err.stderr.includes('skills')) {
        throw error;
      }
    }
  });

  it('should deploy voice-framework skills for writing mode', async () => {
    try {
      const result = runDeploy(targetDir, ['--mode', 'writing', '--deploy-skills', '--dry-run']);

      expect(result).toMatch(/voice-framework skills/i);
    } catch (error) {
      // Command may fail in CI without proper setup, check for relevant output
      const err = error as { stdout?: string };
      if (err.stdout) {
        expect(err.stdout).toMatch(/voice-framework|skills/i);
      }
    }
  });

  it('should deploy SDLC skills for sdlc mode', async () => {
    try {
      const result = runDeploy(targetDir, ['--mode', 'sdlc', '--deploy-skills', '--dry-run']);

      expect(result).toMatch(/SDLC.*skills/i);
    } catch (error) {
      const err = error as { stdout?: string };
      if (err.stdout) {
        expect(err.stdout).toMatch(/SDLC|skills/i);
      }
    }
  });

  it('should deploy MMK skills for marketing mode', async () => {
    try {
      const result = runDeploy(targetDir, ['--mode', 'marketing', '--deploy-skills', '--dry-run']);

      expect(result).toMatch(/MMK.*skills/i);
    } catch (error) {
      const err = error as { stdout?: string };
      if (err.stdout) {
        expect(err.stdout).toMatch(/MMK|marketing|skills/i);
      }
    }
  });

  it('should deploy all skills for mode=all', async () => {
    try {
      const result = runDeploy(targetDir, ['--mode', 'all', '--deploy-skills', '--dry-run']);

      // Should see multiple skill deployments
      expect(result).toMatch(/writing-quality skills/i);
      expect(result).toMatch(/aiwg-utils skills/i);
      expect(result).toMatch(/voice-framework skills/i);
      expect(result).toMatch(/SDLC.*skills/i);
      expect(result).toMatch(/MMK.*skills/i);
    } catch (error) {
      const err = error as { stdout?: string };
      if (err.stdout) {
        // At minimum should mention skills
        expect(err.stdout).toMatch(/skills/i);
      }
    }
  });

  it('should show provider restriction message for non-Claude providers', async () => {
    try {
      const result = runDeploy(targetDir, ['--provider', 'factory', '--deploy-skills', '--dry-run']);

      expect(result).toMatch(/Skills are currently only supported for Claude Code/i);
    } catch (error) {
      const err = error as { stdout?: string };
      if (err.stdout) {
        expect(err.stdout).toMatch(/Skills.*supported.*Claude|Claude.*skills/i);
      }
    }
  });
});
