import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Helper to create a sample skill directory structure
 */
export async function createSampleSkill(basePath: string, skillName: string, content?: string) {
  const skillDir = join(basePath, skillName);
  await mkdir(skillDir, { recursive: true });

  const skillContent = content || `# ${skillName}

A sample skill for testing.

## Usage

This skill can be triggered by...

## Behavior

When triggered, this skill will...
`;

  await writeFile(join(skillDir, 'SKILL.md'), skillContent, 'utf-8');
  return skillDir;
}

/**
 * Helper to create a directory structure mimicking AIWG source
 */
export async function createSourceStructure(sourceRoot: string) {
  // Create addon structure
  const addonsPath = join(sourceRoot, 'agentic', 'code', 'addons');

  // writing-quality skills
  const writingSkillsPath = join(addonsPath, 'writing-quality', 'skills');
  await mkdir(writingSkillsPath, { recursive: true });
  await createSampleSkill(writingSkillsPath, 'ai-pattern-detection', `# AI Pattern Detection

Detects AI-generated patterns in content.

## Triggers

- "Check this content for AI patterns"
- "Validate writing authenticity"
`);

  // aiwg-utils skills
  const utilsSkillsPath = join(addonsPath, 'aiwg-utils', 'skills');
  await mkdir(utilsSkillsPath, { recursive: true });
  await createSampleSkill(utilsSkillsPath, 'config-validator');
  await createSampleSkill(utilsSkillsPath, 'project-awareness');

  // voice-framework skills
  const voiceSkillsPath = join(addonsPath, 'voice-framework', 'skills');
  await mkdir(voiceSkillsPath, { recursive: true });
  await createSampleSkill(voiceSkillsPath, 'voice-apply');
  await createSampleSkill(voiceSkillsPath, 'voice-create');
  await createSampleSkill(voiceSkillsPath, 'voice-blend');
  await createSampleSkill(voiceSkillsPath, 'voice-analyze');

  // Create framework structure
  const frameworksPath = join(sourceRoot, 'agentic', 'code', 'frameworks');

  // SDLC skills
  const sdlcSkillsPath = join(frameworksPath, 'sdlc-complete', 'skills');
  await mkdir(sdlcSkillsPath, { recursive: true });
  await createSampleSkill(sdlcSkillsPath, 'project-health');
  await createSampleSkill(sdlcSkillsPath, 'artifact-indexer');

  // MMK skills
  const mmkSkillsPath = join(frameworksPath, 'media-marketing-kit', 'skills');
  await mkdir(mmkSkillsPath, { recursive: true });
  await createSampleSkill(mmkSkillsPath, 'campaign-tracker');
  await createSampleSkill(mmkSkillsPath, 'content-scheduler');

  return {
    writingSkillsPath,
    utilsSkillsPath,
    voiceSkillsPath,
    sdlcSkillsPath,
    mmkSkillsPath,
  };
}

