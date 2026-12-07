import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it, vi } from 'vitest';
import { main as skillsMain } from '../../../src/skills/cli.js';
import {
  AGENT_SKILL_DEPLOYMENT_SIDECAR, AGENT_SKILL_MANAGED_MARKER,
  deployImportedAgentSkill, inspectImportedAgentSkillProjection, uninstallImportedAgentSkill,
} from '../../../src/skills/deployer.js';
import { importAgentSkill } from '../../../src/skills/importer.js';
import {
  AIWG_VERSION, root, projectDir, importActive, deployOptions, setupAgentSkillDeployment,
} from './helpers/agent-skill-deployment-helper.js';

setupAgentSkillDeployment();

describe('managed Agent Skills deployment lifecycle', () => {
  it('makes dry-run write-free and repeated deployment byte-idempotent', async () => {
    const name = 'idempotent-skill';
    await importActive(name);
    const planned = deployImportedAgentSkill(name, deployOptions('claude', true));
    expect(planned.outcome).toBe('planned');
    expect(fs.existsSync(planned.path)).toBe(false);

    const first = deployImportedAgentSkill(name, deployOptions('claude'));
    const firstSkill = fs.readFileSync(path.join(first.path, 'SKILL.md'));
    const firstMtime = fs.statSync(first.path).mtimeMs;
    const second = deployImportedAgentSkill(name, deployOptions('claude'));
    expect(second.outcome).toBe('unchanged');
    expect(fs.readFileSync(path.join(second.path, 'SKILL.md'))).toEqual(firstSkill);
    expect(fs.statSync(second.path).mtimeMs).toBe(firstMtime);
  });

  it('updates atomically and removes only managed targets', async () => {
    const name = 'managed-update-skill';
    const source = await importActive(name);
    const first = deployImportedAgentSkill(name, deployOptions('generic'));
    fs.writeFileSync(path.join(first.path, 'stale-managed-resource.txt'), 'stale\n');
    fs.appendFileSync(path.join(source, 'references', 'guide.md'), 'Updated.\n');
    await importAgentSkill(
      { kind: 'directory', path: source },
      {
        projectDir,
        profile: 'compatible',
        update: true,
        trust: true,
        activate: true,
        importedAt: '2026-07-26T13:00:00.000Z',
        aiwgVersion: AIWG_VERSION,
      },
    );

    const oldProjectionRemoval = uninstallImportedAgentSkill(
      name,
      deployOptions('generic', true),
    );
    expect(oldProjectionRemoval.sourceDigest).toBe(first.sourceDigest);

    const updated = deployImportedAgentSkill(name, deployOptions('generic'));
    expect(updated.outcome).toBe('updated');
    expect(updated.sourceDigest).not.toBe(first.sourceDigest);
    expect(fs.readFileSync(path.join(updated.path, 'references', 'guide.md'), 'utf8'))
      .toContain('Updated.');
    expect(fs.existsSync(path.join(updated.path, 'stale-managed-resource.txt')))
      .toBe(false);

    const planned = uninstallImportedAgentSkill(name, deployOptions('generic', true));
    expect(planned.outcome).toBe('planned');
    expect(fs.existsSync(updated.path)).toBe(true);
    const removed = uninstallImportedAgentSkill(name, deployOptions('generic'));
    expect(removed.outcome).toBe('removed');
    expect(fs.existsSync(updated.path)).toBe(false);
    expect(uninstallImportedAgentSkill(name, deployOptions('generic')).outcome)
      .toBe('absent');
  });

  it('does not overwrite or uninstall a user-owned collision', async () => {
    const name = 'collision-safe-skill';
    await importActive(name);
    const target = path.join(projectDir, '.claude', 'skills', name);
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'SKILL.md'), 'user owned\n');

    const deployed = deployImportedAgentSkill(name, deployOptions('claude'));
    expect(deployed).toMatchObject({
      outcome: 'blocked',
      projectionStatus: 'degraded',
    });
    expect(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8')).toBe('user owned\n');

    const removed = uninstallImportedAgentSkill(name, deployOptions('claude'));
    expect(removed.outcome).toBe('blocked');
    expect(fs.existsSync(target)).toBe(true);

    fs.writeFileSync(
      path.join(target, AGENT_SKILL_MANAGED_MARKER),
      'aiwg-agent-skill-v1\n',
    );
    expect(uninstallImportedAgentSkill(name, deployOptions('claude')).outcome)
      .toBe('blocked');
    expect(fs.existsSync(target)).toBe(true);
  });

  it('rejects non-portable uninstall names before resolving a target path', () => {
    expect(() => uninstallImportedAgentSkill(
      '../../outside',
      deployOptions('generic'),
    )).toThrow('Agent Skill name must be');
    expect(fs.existsSync(path.join(root, 'outside'))).toBe(false);
  });

  it('restores the prior projection when atomic promotion fails', async () => {
    const name = 'rollback-projection-skill';
    const source = await importActive(name);
    const first = deployImportedAgentSkill(name, deployOptions('generic'));
    const original = fs.readFileSync(path.join(first.path, 'SKILL.md'));
    fs.appendFileSync(path.join(source, 'SKILL.md'), '\nUpdated body.\n');
    await importAgentSkill(
      { kind: 'directory', path: source },
      {
        projectDir,
        profile: 'compatible',
        update: true,
        trust: true,
        activate: true,
        importedAt: '2026-07-26T13:00:00.000Z',
        aiwgVersion: AIWG_VERSION,
      },
    );

    const rename = fs.renameSync.bind(fs);
    let calls = 0;
    vi.spyOn(fs, 'renameSync').mockImplementation((
      oldPath: fs.PathLike,
      newPath: fs.PathLike,
    ) => {
      calls += 1;
      if (calls === 2) throw new Error('simulated deployment promotion failure');
      rename(oldPath, newPath);
    });

    expect(() => deployImportedAgentSkill(name, deployOptions('generic')))
      .toThrow('simulated deployment promotion failure');
    expect(fs.readFileSync(path.join(first.path, 'SKILL.md'))).toEqual(original);
    expect(fs.readdirSync(path.dirname(first.path))
      .filter((entry) => entry.startsWith(`.${name}.`))).toEqual([]);
  });

  it('detects sidecar, resource, and strict projection drift', async () => {
    const name = 'inspection-skill';
    await importActive(name);
    const deployed = deployImportedAgentSkill(name, deployOptions('claude'));
    expect(inspectImportedAgentSkillProjection(name, deployOptions('claude')))
      .toMatchObject({
        exists: true,
        managed: true,
        matches: true,
      });

    fs.appendFileSync(path.join(deployed.path, 'references', 'guide.md'), 'Drift.\n');
    expect(inspectImportedAgentSkillProjection(name, deployOptions('claude')))
      .toMatchObject({
        exists: true,
        managed: true,
        matches: false,
      });

    // Repair each drift independently so one mismatch cannot mask another.
    expect(deployImportedAgentSkill(name, deployOptions('claude')).outcome).toBe('updated');
    const skillPath = path.join(deployed.path, 'SKILL.md');
    fs.appendFileSync(skillPath, '\nChanged instructions.\n');
    expect(inspectImportedAgentSkillProjection(name, deployOptions('claude')))
      .toMatchObject({ exists: true, managed: true, matches: false });
    expect(deployImportedAgentSkill(name, deployOptions('claude')).outcome).toBe('updated');
    expect(fs.readFileSync(skillPath, 'utf8')).not.toContain('Changed instructions.');
    expect(inspectImportedAgentSkillProjection(name, deployOptions('claude')).matches).toBe(true);

    const sidecarPath = path.join(deployed.path, AGENT_SKILL_DEPLOYMENT_SIDECAR);
    const originalSidecar = fs.readFileSync(sidecarPath);
    const sidecar = JSON.parse(originalSidecar.toString('utf8'));
    sidecar.sourceDigest = '0'.repeat(64);
    sidecar.portable.provenance.sourceDigest = sidecar.sourceDigest;
    fs.writeFileSync(sidecarPath, JSON.stringify(sidecar));
    expect(inspectImportedAgentSkillProjection(name, deployOptions('claude')))
      .toMatchObject({ exists: true, managed: true, matches: false });
    fs.writeFileSync(sidecarPath, originalSidecar);
    expect(inspectImportedAgentSkillProjection(name, deployOptions('claude')).matches).toBe(true);
  });
});

describe('skills deploy CLI', () => {
  it('emits deterministic JSON and human provider results', async () => {
    const name = 'cli-deploy-skill';
    await importActive(name);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(process, 'cwd').mockReturnValue(projectDir);
    await skillsMain(['deploy', name, '--target', 'generic', '--json']);
    const jsonText = log.mock.calls.at(-1)?.[0] as string;
    const output = JSON.parse(jsonText) as {
      schemaVersion: number;
      operation: string;
      results: Array<Record<string, unknown>>;
    };
    expect(output).toMatchObject({
      schemaVersion: 1,
      operation: 'deploy',
    });
    expect(output.results).toEqual([
      expect.objectContaining({
        provider: 'generic',
        outcome: 'deployed',
        projectionStatus: 'native',
      }),
    ]);

    log.mockClear();
    await skillsMain(['uninstall', name, '--target', 'generic']);
    const human = log.mock.calls.flat().join('\n');
    expect(human).toContain('generic');
    expect(human).toContain('removed');
    expect(human).toContain(path.join(projectDir, 'skills', name));
  });
});

describe('strict projection serialization', () => {
  it('keeps standard YAML values typed after projection', async () => {
    const name = 'yaml-projection-skill';
    await importActive(name);
    const deployed = deployImportedAgentSkill(name, deployOptions('generic'));
    const content = fs.readFileSync(path.join(deployed.path, 'SKILL.md'), 'utf8');
    const frontmatter = content.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '';
    expect(parse(frontmatter)).toMatchObject({
      name,
      metadata: {
        fixture: 'true',
        owner: 'aiwg-tests',
      },
    });
  });
});

