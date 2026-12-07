import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, expect } from 'vitest';
import { AgentSkillImportError } from '../../src/skills/importer.js';

export const IMPORTED_AT = '2026-07-26T12:00:00.000Z';
export const AIWG_VERSION = 'test-version';

export let tempRoot: string;
export let projectDir: string;
export let sourcesDir: string;

export function skillFrontmatter(
  name: string,
  extra = '',
  description = 'A portable test skill',
): string {
  return [
    '---',
    `name: ${name}`,
    `description: ${description}`,
    'metadata:',
    '  fixture: "true"',
    ...(extra ? extra.trim().split('\n') : []),
    '---',
    '',
    `# ${name}`,
    '',
    'Fixture body.',
    '',
  ].join('\n');
}

export function createSkill(
  name: string,
  options: {
    parent?: string;
    extraFrontmatter?: string;
    description?: string;
  } = {},
): string {
  const root = path.join(options.parent ?? sourcesDir, name);
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(
    path.join(root, 'SKILL.md'),
    skillFrontmatter(
      name,
      options.extraFrontmatter,
      options.description,
    ),
  );
  return root;
}

export function importOptions(overrides: Record<string, unknown> = {}) {
  return {
    projectDir,
    importedAt: IMPORTED_AT,
    aiwgVersion: AIWG_VERSION,
    ...overrides,
  };
}

export function expectImportError(
  promise: Promise<unknown>,
  code: string,
): Promise<void> {
  return expect(promise).rejects.toMatchObject<Partial<AgentSkillImportError>>({
    name: 'AgentSkillImportError',
    code,
  });
}

export function git(args: string[], cwd: string): string {
  const result = spawnSync('git', args, { timeout: 60_000,
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: os.devNull,
      GIT_CONFIG_NOSYSTEM: '1',
    },
  });
  if (result.status !== 0) {
    throw new Error(result.stderr || `git ${args.join(' ')} failed`);
  }
  return result.stdout.trim();
}

export function createGitRepository(
  skillName = 'git-skill',
): { repository: string; skillRoot: string; commit: string } {
  const repository = path.join(tempRoot, 'repository');
  fs.mkdirSync(repository);
  git(['init', '--quiet'], repository);
  git(['config', 'user.name', 'AIWG Test'], repository);
  git(['config', 'user.email', 'test@example.invalid'], repository);
  const skillRoot = createSkill(skillName, {
    parent: path.join(repository, 'skills'),
  });
  fs.mkdirSync(path.join(skillRoot, 'resources'));
  fs.writeFileSync(
    path.join(skillRoot, 'resources', 'fixture.bin'),
    Buffer.from([0, 1, 2, 255]),
  );
  git(['add', '.'], repository);
  git(['commit', '--quiet', '-m', 'fixture'], repository);
  return {
    repository,
    skillRoot,
    commit: git(['rev-parse', 'HEAD'], repository),
  };
}

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-agent-skill-import-'));
  projectDir = path.join(tempRoot, 'project');
  sourcesDir = path.join(tempRoot, 'sources');
  fs.mkdirSync(projectDir);
  fs.mkdirSync(sourcesDir);
});

afterEach(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});
