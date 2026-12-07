import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, vi } from 'vitest';
import { importAgentSkill } from '../../../../src/skills/importer.js';

const IMPORTED_AT = '2026-07-26T12:00:00.000Z';
export const AIWG_VERSION = 'test-version';
const ORIGINAL_HERMES_HOME = process.env.HERMES_HOME;
const ORIGINAL_GROKBOT_SKILLS_DIR = process.env.AIWG_GROKBOT_SKILLS_DIR;
const ORIGINAL_XDG_CONFIG_HOME = process.env.XDG_CONFIG_HOME;

export let root: string;
export let projectDir: string;
export let homeDir: string;
export let sourceDir: string;

export function skillContent(
  name: string,
  description = 'Use this portable fixture to verify managed provider projection.',
): string {
  return [
    '---',
    `name: ${name}`,
    `description: ${description}`,
    'license: Apache-2.0',
    'compatibility: Requires a provider that discovers Agent Skills bundles.',
    'metadata:',
    '  fixture: "true"',
    '  owner: "aiwg-tests"',
    'allowed-tools: Read Bash',
    'namespace: fixture',
    'platforms: [all]',
    '---',
    '',
    `# ${name}`,
    '',
    'Read [the guide](references/guide.md) before using the binary fixture.',
    '',
  ].join('\n');
}

export function createSource(
  name: string,
  description?: string,
): string {
  const source = path.join(sourceDir, name);
  fs.mkdirSync(path.join(source, 'references', 'nested'), { recursive: true });
  fs.mkdirSync(path.join(source, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(source, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(source, 'empty'), { recursive: true });
  fs.writeFileSync(path.join(source, 'SKILL.md'), skillContent(name, description));
  fs.writeFileSync(path.join(source, 'references', 'guide.md'), '# Guide\n');
  fs.writeFileSync(path.join(source, 'references', 'nested', 'detail.md'), '# Detail\n');
  fs.writeFileSync(path.join(source, 'assets', 'fixture.bin'), Buffer.from([0, 1, 2, 255]));
  fs.writeFileSync(path.join(source, 'scripts', 'run.sh'), '#!/bin/sh\nexit 0\n');
  return source;
}

export async function importActive(
  name: string,
  description?: string,
): Promise<string> {
  const source = createSource(name, description);
  await importAgentSkill(
    { kind: 'directory', path: source },
    {
      projectDir,
      profile: 'compatible',
      trust: true,
      activate: true,
      importedAt: IMPORTED_AT,
      aiwgVersion: AIWG_VERSION,
    },
  );
  return source;
}

export function deployOptions(target: string, dryRun = false) {
  return {
    projectDir,
    homeDir,
    target,
    dryRun,
  };
}

export function setupAgentSkillDeployment(): void {
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-agent-skill-deploy-'));
    projectDir = path.join(root, 'project');
    homeDir = path.join(root, 'home');
    sourceDir = path.join(root, 'sources');
    fs.mkdirSync(projectDir);
    fs.mkdirSync(homeDir);
    fs.mkdirSync(sourceDir);
  });

  afterEach(() => {
    if (ORIGINAL_HERMES_HOME === undefined) delete process.env.HERMES_HOME;
    else process.env.HERMES_HOME = ORIGINAL_HERMES_HOME;
    if (ORIGINAL_GROKBOT_SKILLS_DIR === undefined) delete process.env.AIWG_GROKBOT_SKILLS_DIR;
    else process.env.AIWG_GROKBOT_SKILLS_DIR = ORIGINAL_GROKBOT_SKILLS_DIR;
    if (ORIGINAL_XDG_CONFIG_HOME === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = ORIGINAL_XDG_CONFIG_HOME;
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });
}
