import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PROVIDER_IDS } from '../../../src/providers/provider-definitions.js';
import { main as skillsMain } from '../../../src/skills/cli.js';
import {
  AGENT_SKILL_DEPLOYMENT_SIDECAR,
  AGENT_SKILL_MANAGED_MARKER,
  deployImportedAgentSkill,
  uninstallImportedAgentSkill,
} from '../../../src/skills/deployer.js';
import { validateAgentSkillFile } from '../../../src/skills/validator.js';

import {
  root, projectDir, homeDir, importActive, deployOptions, setupAgentSkillDeployment,
} from './helpers/agent-skill-deployment-helper.js';

setupAgentSkillDeployment();

describe('managed Agent Skills provider matrix', () => {
  it('projects one conforming resource bundle through every provider policy', async () => {
    const name = 'provider-matrix-skill';
    const source = await importActive(name);
    const grokbotSkills = path.join(homeDir, 'configured-grokbot-skills');
    fs.mkdirSync(grokbotSkills, { recursive: true });
    process.env.AIWG_GROKBOT_SKILLS_DIR = grokbotSkills;
    const results = PROVIDER_IDS.map((target) => (
      deployImportedAgentSkill(name, deployOptions(target))
    ));

    expect(results.map((item) => item.provider)).toEqual([...PROVIDER_IDS]);
    expect(results.map((item) => [item.provider, item.projectionStatus])).toEqual([
      ['antigravity', 'native'],
      ['claude', 'native'],
      ['codex', 'projected'],
      ['copilot', 'native'],
      ['cursor', 'native'],
      ['deepseek-harness', 'native'],
      ['factory', 'projected'],
      ['flue', 'native'],
      ['grokbot', 'native'],
      ['grok-build', 'native'],
      ['hermes', 'native'],
      // Muse shares the portable .agents/skills project surface with
      // antigravity/codex/deepseek-harness (see providersShareProjectionSurface).
      ['muse', 'native'],
      ['opencode', 'native'],
      ['openclaw', 'native'],
      ['openhuman', 'projected'],
      ['pi', 'native'],
      ['omp', 'native'],
      ['warp', 'native'],
      ['devin', 'projected'],
      ['generic', 'native'],
    ]);

    for (const result of results) {
      expect(result.sourceDigest).toMatch(/^[0-9a-f]{64}$/);
      expect(result.path).toContain(name);
      expect(result.reasons.length).toBeGreaterThan(0);
      expect(result.outcome).toBe(
        ['codex', 'deepseek-harness', 'flue', 'muse'].includes(result.provider) ? 'unchanged' : 'deployed',
      );
      expect(fs.readFileSync(path.join(result.path, AGENT_SKILL_MANAGED_MARKER), 'utf8'))
        .toBe('aiwg-agent-skill-v1\n');
      const sidecar = JSON.parse(fs.readFileSync(
        path.join(result.path, AGENT_SKILL_DEPLOYMENT_SIDECAR),
        'utf8',
      )) as Record<string, unknown>;
      expect(sidecar).toMatchObject({
        schemaVersion: 1,
        name,
        provider: ['codex', 'deepseek-harness', 'flue', 'muse'].includes(result.provider)
          ? 'antigravity'
          : result.provider,
        projectionStatus: ['codex', 'deepseek-harness', 'flue', 'muse'].includes(result.provider)
          ? 'native'
          : result.projectionStatus,
        sourceDigest: result.sourceDigest,
        portable: {
          aiwg: {
            namespace: 'fixture',
            platforms: ['all'],
          },
          provenance: {
            sourceKind: 'directory',
            sourceDigest: result.sourceDigest,
          },
          validationProfile: 'compatible',
          trust: {
            state: 'trusted',
            activation: 'active',
          },
        },
      });

      const validation = validateAgentSkillFile(path.join(result.path, 'SKILL.md'), {
        profile: 'strict',
        directoryName: name,
        skillRoot: result.path,
        checkResources: true,
      });
      expect(validation.diagnostics.filter((item) => item.severity === 'error')).toEqual([]);
      expect(validation.frontmatter).toMatchObject({
        name,
        license: 'Apache-2.0',
        compatibility: 'Requires a provider that discovers Agent Skills bundles.',
        metadata: {
          fixture: 'true',
          owner: 'aiwg-tests',
        },
        'allowed-tools': 'Read Bash',
      });
      expect(validation.frontmatter).not.toHaveProperty('namespace');
      expect(validation.frontmatter).not.toHaveProperty('platforms');
      if (result.provider === 'factory') {
        expect(validation.frontmatter?.description).toContain(
          'Use when relevant to the task.',
        );
      }
      for (const relativePath of [
        'references/guide.md',
        'references/nested/detail.md',
        'assets/fixture.bin',
        'scripts/run.sh',
      ]) {
        expect(fs.readFileSync(path.join(result.path, relativePath)))
          .toEqual(fs.readFileSync(path.join(source, relativePath)));
      }
      expect(fs.statSync(path.join(result.path, 'empty')).isDirectory()).toBe(true);
    }

    expect(results.find((item) => item.provider === 'codex')?.path)
      .toBe(path.join(projectDir, '.agents', 'skills', name));
    expect(results.find((item) => item.provider === 'openhuman')?.path)
      .toBe(path.join(homeDir, '.openhuman', 'skills', name));
    expect(results.find((item) => item.provider === 'hermes')?.path)
      .toBe(path.join(homeDir, '.hermes', 'skills', name));
    expect(results.find((item) => item.provider === 'grokbot')?.path)
      .toBe(path.join(homeDir, 'configured-grokbot-skills', name));
    expect(results.find((item) => item.provider === 'grok-build')?.path)
      .toBe(path.join(projectDir, '.grok', 'skills', name));
    expect(fs.existsSync(path.join(projectDir, '.openhuman'))).toBe(false);
    expect(fs.existsSync(path.join(projectDir, '.hermes'))).toBe(false);
  });

  it('deploys a managed Hermes skill to the active HERMES_HOME', async () => {
    const name = 'hermes-profile-skill';
    const hermesHome = path.join(root, 'hermes-profile');
    process.env.HERMES_HOME = hermesHome;
    await importActive(name);

    const result = deployImportedAgentSkill(name, {
      projectDir,
      target: 'hermes',
      dryRun: false,
    });

    expect(result.path).toBe(path.join(hermesHome, 'skills', name));
    expect(fs.existsSync(path.join(result.path, 'SKILL.md'))).toBe(true);
  });

  it('reports provider incompatibility instead of truncating standard metadata', async () => {
    const name = 'codex-limit-skill';
    const description = 'd'.repeat(501);
    await importActive(name, description);

    const result = deployImportedAgentSkill(name, deployOptions('codex'));

    expect(result).toMatchObject({
      outcome: 'blocked',
      projectionStatus: 'degraded',
    });
    expect(result.reasons.join(' ')).toContain('no truncation was applied');
    expect(fs.existsSync(result.path)).toBe(false);
  });
});

describe('grokbot Agent Skills fail-closed deploy (#212)', () => {
  it('blocks deploy without AIWG_GROKBOT_SKILLS_DIR and invents no home skill root', async () => {
    delete process.env.AIWG_GROKBOT_SKILLS_DIR;
    const name = 'grokbot-blocked-skill';
    await importActive(name);
    const result = deployImportedAgentSkill(name, deployOptions('grokbot'));
    expect(result.outcome).toBe('blocked');
    expect(result.projectionStatus).toBe('unsupported');
    expect(result.reasons.join(' ')).toMatch(/AIWG_GROKBOT_SKILLS_DIR/);
    expect(fs.existsSync(path.join(homeDir, 'grokbot-skills'))).toBe(false);
    expect(fs.existsSync(path.join(homeDir, '.grokbot'))).toBe(false);
    expect(fs.existsSync(path.join(homeDir, 'AIWG_GROKBOT_SKILLS_DIR'))).toBe(false);
    expect(fs.existsSync(path.join(projectDir, '.cursor'))).toBe(false);
  });

  it('deploys under absolute AIWG_GROKBOT_SKILLS_DIR only', async () => {
    const name = 'grokbot-configured-skill';
    await importActive(name);
    const skillsRoot = path.join(homeDir, 'real-grokbot-skills');
    fs.mkdirSync(skillsRoot, { recursive: true });
    process.env.AIWG_GROKBOT_SKILLS_DIR = skillsRoot;
    const result = deployImportedAgentSkill(name, deployOptions('grokbot'));
    expect(result.outcome).toBe('deployed');
    expect(result.path).toBe(path.join(skillsRoot, name));
    expect(fs.existsSync(path.join(result.path, 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(homeDir, 'grokbot-skills'))).toBe(false);
    expect(fs.existsSync(path.join(projectDir, '.cursor'))).toBe(false);
  });

  it('rejects relative AIWG_GROKBOT_SKILLS_DIR overrides', async () => {
    const name = 'grokbot-relative-skill';
    await importActive(name);
    process.env.AIWG_GROKBOT_SKILLS_DIR = 'relative-skills';
    const result = deployImportedAgentSkill(name, deployOptions('grokbot'));
    expect(result.outcome).toBe('blocked');
    expect(fs.existsSync(path.join(projectDir, 'relative-skills'))).toBe(false);
    expect(fs.existsSync(path.join(homeDir, 'relative-skills'))).toBe(false);
  });
});

describe('muse Agent Skills XDG resolution (#234)', () => {
  it('deploys user-scope skills under $XDG_CONFIG_HOME/muse/skills', async () => {
    const name = 'muse-xdg-skill';
    const xdgConfig = path.join(root, 'xdg-config');
    process.env.XDG_CONFIG_HOME = xdgConfig;
    await importActive(name);

    // Explicit user scope resolves the XDG root (mirrors the HERMES_HOME pattern).
    const result = deployImportedAgentSkill(name, {
      projectDir,
      target: 'muse',
      scope: 'user',
      dryRun: false,
    });

    expect(result.outcome).toBe('deployed');
    expect(result.projectionStatus).toBe('native');
    expect(result.path).toBe(path.join(xdgConfig, 'muse', 'skills', name));
    expect(fs.existsSync(path.join(result.path, 'SKILL.md'))).toBe(true);
    expect(result.reasons.join(' ')).toMatch(/XDG/);
    expect(fs.existsSync(path.join(homeDir, '.muse'))).toBe(false);
    expect(fs.existsSync(path.join(projectDir, '.cursor'))).toBe(false);
  });

  it('falls back to ~/.config/muse/skills when XDG_CONFIG_HOME is unset', async () => {
    delete process.env.XDG_CONFIG_HOME;
    vi.spyOn(os, 'homedir').mockReturnValue(homeDir);
    const name = 'muse-xdg-default-skill';
    await importActive(name);

    const result = deployImportedAgentSkill(name, {
      projectDir,
      target: 'muse',
      scope: 'user',
      dryRun: false,
    });

    expect(result.outcome).toBe('deployed');
    expect(result.path).toBe(path.join(homeDir, '.config', 'muse', 'skills', name));
    expect(fs.existsSync(path.join(result.path, 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(homeDir, '.muse'))).toBe(false);
  });

  it('fails closed on bad XDG_CONFIG_HOME metadata without inventing a home tree', async () => {
    vi.spyOn(os, 'homedir').mockReturnValue(homeDir);
    for (const bad of ['relative/config', '~']) {
      process.env.XDG_CONFIG_HOME = bad;
      const name = `muse-xdg-bad-${bad === '~' ? 'tilde' : 'relative'}`;
      await importActive(name);

      const result = deployImportedAgentSkill(name, {
        projectDir,
        target: 'muse',
        scope: 'user',
        dryRun: false,
      });

      expect(result.outcome).toBe('blocked');
      expect(result.projectionStatus).toBe('unsupported');
      expect(result.reasons.join(' ')).toMatch(/XDG_CONFIG_HOME/);
      expect(result.warnings.join(' ')).toMatch(/no filesystem root was invented/);
    }
    expect(fs.existsSync(path.join(homeDir, '.muse'))).toBe(false);
    expect(fs.existsSync(path.join(homeDir, '.config', 'muse'))).toBe(false);
    expect(fs.existsSync(path.join(projectDir, 'relative'))).toBe(false);
    expect(fs.existsSync(path.join(projectDir, '.cursor'))).toBe(false);
  });

  it('keeps project-scope deploys on <repo>/.agents/skills', async () => {
    const name = 'muse-project-skill';
    await importActive(name);

    // The default scope is the project namespace shared with
    // antigravity/codex/deepseek-harness, with or without a homeDir.
    const result = deployImportedAgentSkill(name, deployOptions('muse'));

    expect(result.outcome).toBe('deployed');
    expect(result.path).toBe(path.join(projectDir, '.agents', 'skills', name));
    expect(fs.existsSync(path.join(result.path, 'SKILL.md'))).toBe(true);
  });

  it('defaults to the project root without a homeDir so Muse never lists a skill twice', async () => {
    const name = 'muse-default-scope-skill';
    process.env.XDG_CONFIG_HOME = path.join(root, 'xdg-default-scope');
    await importActive(name);

    const result = deployImportedAgentSkill(name, { projectDir, target: 'muse', dryRun: true });

    expect(result.path).toBe(path.join(projectDir, '.agents', 'skills', name));
    expect(fs.existsSync(path.join(root, 'xdg-default-scope'))).toBe(false);
  });

  it('uninstalls user-scope skills from the XDG root', async () => {
    const name = 'muse-xdg-uninstall-skill';
    const xdgConfig = path.join(root, 'xdg-uninstall');
    process.env.XDG_CONFIG_HOME = xdgConfig;
    await importActive(name);

    const deployed = deployImportedAgentSkill(name, {
      projectDir,
      target: 'muse',
      scope: 'user',
      dryRun: false,
    });
    expect(deployed.outcome).toBe('deployed');

    const removed = uninstallImportedAgentSkill(name, {
      projectDir,
      target: 'muse',
      scope: 'user',
      dryRun: false,
    });
    expect(removed.outcome).toBe('removed');
    expect(removed.path).toBe(path.join(xdgConfig, 'muse', 'skills', name));
    expect(fs.existsSync(path.join(xdgConfig, 'muse', 'skills', name))).toBe(false);
  });
});

describe('skills deploy CLI muse targets (#234)', () => {
  interface CliResult {
    provider: string;
    outcome: string;
    path: string;
  }

  async function deployJson(args: string[]): Promise<CliResult[]> {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(process, 'cwd').mockReturnValue(projectDir);
    const savedExitCode = process.exitCode;
    try {
      await skillsMain(args);
      const jsonText = log.mock.calls.at(-1)?.[0] as string;
      const output = JSON.parse(jsonText) as { results: CliResult[] };
      return output.results;
    } finally {
      process.exitCode = savedExitCode;
    }
  }

  it('--target muse plans under the project .agents/skills root, never cursor or invented .muse trees', async () => {
    const name = 'cli-muse-xdg-skill';
    const xdgConfig = path.join(root, 'cli-xdg');
    process.env.XDG_CONFIG_HOME = xdgConfig;
    vi.spyOn(os, 'homedir').mockReturnValue(homeDir);
    await importActive(name);

    const results = await deployJson(['deploy', name, '--target', 'muse', '--dry-run', '--json']);

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ provider: 'muse', outcome: 'planned' });
    expect(results[0].path).toBe(path.join(projectDir, '.agents', 'skills', name));
    expect(results[0].path.startsWith(xdgConfig)).toBe(false);
    expect(results[0].path).not.toContain('.cursor');
    expect(results[0].path).not.toContain('.muse');
  });

  it('--target all never plans cursor or invented .muse skill trees', async () => {
    const name = 'cli-all-targets-skill';
    const xdgConfig = path.join(root, 'cli-all-xdg');
    process.env.XDG_CONFIG_HOME = xdgConfig;
    vi.spyOn(os, 'homedir').mockReturnValue(homeDir);
    await importActive(name);

    const results = await deployJson(['deploy', name, '--target', 'all', '--dry-run', '--json']);

    expect(results.length).toBeGreaterThan(0);
    for (const item of results) {
      // No provider may write an invented ~/.muse tree.
      expect(item.path.startsWith(path.join(homeDir, '.muse'))).toBe(false);
      // Only the cursor provider itself may target a .cursor tree; muse
      // (and every other provider) must not leak into it.
      if (item.provider !== 'cursor') {
        expect(item.path).not.toContain(`${path.sep}.cursor${path.sep}`);
      }
      // Acceptance: this deployer path must never write home-rooted
      // .claude/skills or .codex/skills trees (project-scoped
      // <project>/.claude/skills is the cursor provider's legitimate native
      // surface, asserted elsewhere).
      expect(item.path.startsWith(path.join(homeDir, '.claude'))).toBe(false);
      expect(item.path.startsWith(path.join(homeDir, '.codex'))).toBe(false);
    }
    // Muse shares the project .agents/skills projection; nothing lands in
    // its XDG user root, which Muse would read as a second copy.
    const museResult = results.find((item) => item.provider === 'muse');
    expect(museResult?.path).toBe(path.join(projectDir, '.agents', 'skills', name));
    expect(results.some((item) => item.path.startsWith(xdgConfig))).toBe(false);
  });
});
