import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { AgentSkillsAdapter } from '../../../src/skills/adapters/agent-skills.js';
import { importAgentSkill, getImportedAgentSkill, listImportedAgentSkills } from '../../../src/skills/importer.js';
import {
  IMPORTED_AT, AIWG_VERSION, tempRoot, projectDir,
  createSkill, skillFrontmatter, importOptions, expectImportError,
} from '../../helpers/agent-skills-import.js';

describe('secure local Agent Skills import', () => {
  it('preserves the complete source tree and exact bytes without executing scripts', async () => {
    const source = createSkill('portable-skill');
    fs.mkdirSync(path.join(source, 'resources', 'empty'), { recursive: true });
    fs.writeFileSync(
      path.join(source, 'resources', 'binary.dat'),
      Buffer.from([0, 10, 13, 255, 42]),
    );
    const sentinel = path.join(tempRoot, 'script-executed');
    const script = path.join(source, 'scripts', 'run.sh');
    fs.mkdirSync(path.dirname(script));
    fs.writeFileSync(script, `#!/bin/sh\ntouch "${sentinel}"\n`);
    fs.chmodSync(script, 0o755);

    const result = await importAgentSkill(
      { kind: 'directory', path: source },
      importOptions(),
    );

    expect(result).toMatchObject({
      schemaVersion: 1,
      status: 'imported',
      dryRun: false,
      name: 'portable-skill',
      source: {
        kind: 'directory',
        locator: fs.realpathSync(source),
      },
      validationProfile: 'strict',
      trust: {
        state: 'untrusted',
        activation: 'inactive',
      },
      importedAt: IMPORTED_AT,
      aiwgVersion: AIWG_VERSION,
      fileCount: 3,
    });
    expect(result.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.existsSync(sentinel)).toBe(false);
    expect(fs.readdirSync(path.join(result.managedLocation, 'resources', 'empty')))
      .toEqual([]);

    for (const relativePath of [
      'SKILL.md',
      'resources/binary.dat',
      'scripts/run.sh',
    ]) {
      expect(fs.readFileSync(path.join(result.managedLocation, relativePath)))
        .toEqual(fs.readFileSync(path.join(source, relativePath)));
    }
    expect(fs.statSync(path.join(result.managedLocation, 'scripts', 'run.sh')).mode & 0o111)
      .toBe(0);
  });

  it('supports deterministic dry-run output without creating project state', async () => {
    const source = createSkill('dry-run-skill');
    const result = await importAgentSkill(
      { kind: 'directory', path: source },
      importOptions({ dryRun: true }),
    );

    expect(result).toMatchObject({
      status: 'planned',
      dryRun: true,
      name: 'dry-run-skill',
      importedAt: IMPORTED_AT,
      aiwgVersion: AIWG_VERSION,
    });
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
    expect(fs.existsSync(path.join(projectDir, '.aiwg'))).toBe(false);
  });

  it('is idempotent for identical content and preserves the first record', async () => {
    const source = createSkill('stable-skill');
    const first = await importAgentSkill(
      { kind: 'directory', path: source },
      importOptions(),
    );
    const manifestPath = path.join(
      projectDir,
      '.aiwg',
      'skills',
      'imported',
      'stable-skill',
      'manifest.json',
    );
    const firstManifest = fs.readFileSync(manifestPath);
    const firstMtime = fs.statSync(manifestPath).mtimeMs;

    const second = await importAgentSkill(
      { kind: 'directory', path: source },
      importOptions({ importedAt: '2026-07-26T13:00:00.000Z' }),
    );

    expect(second.status).toBe('unchanged');
    expect(second.importedAt).toBe(first.importedAt);
    expect(fs.readFileSync(manifestPath)).toEqual(firstManifest);
    expect(fs.statSync(manifestPath).mtimeMs).toBe(firstMtime);
  });

  it('invalidates trust on managed byte drift and requires force to restore it', async () => {
    const source = createSkill('managed-drift');
    const first = await importAgentSkill(
      { kind: 'directory', path: source },
      importOptions({ trust: true, activate: true }),
    );
    fs.appendFileSync(path.join(first.managedLocation, 'SKILL.md'), '\nTampered.\n');

    expect(getImportedAgentSkill(projectDir, 'managed-drift')).toMatchObject({
      trust: {
        state: 'untrusted',
        activation: 'inactive',
      },
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ code: 'AS_IMPORT_MANAGED_DRIFT' }),
      ]),
    });
    expect((await new AgentSkillsAdapter(projectDir).info('managed-drift'))?.content)
      .toBeUndefined();
    await expectImportError(
      importAgentSkill(
        { kind: 'directory', path: source },
        importOptions(),
      ),
      'AS_IMPORT_MANAGED_DRIFT',
    );

    const restored = await importAgentSkill(
      { kind: 'directory', path: source },
      importOptions({ force: true }),
    );
    expect(restored.status).toBe('updated');
    expect(restored.digest).toBe(first.digest);
    expect(restored.trust).toEqual({
      state: 'trusted',
      activation: 'active',
    });
    expect(fs.readFileSync(path.join(restored.managedLocation, 'SKILL.md')))
      .toEqual(fs.readFileSync(path.join(source, 'SKILL.md')));
  });

  it('requires update for same-source drift and force for source replacement', async () => {
    const source = createSkill('drift-skill');
    const initial = await importAgentSkill(
      { kind: 'directory', path: source },
      importOptions(),
    );
    fs.appendFileSync(path.join(source, 'SKILL.md'), '\nChanged.\n');

    await expectImportError(
      importAgentSkill(
        { kind: 'directory', path: source },
        importOptions(),
      ),
      'AS_IMPORT_COLLISION',
    );
    expect(getImportedAgentSkill(projectDir, 'drift-skill')?.digest)
      .toBe(initial.digest);

    const updated = await importAgentSkill(
      { kind: 'directory', path: source },
      importOptions({
        update: true,
        importedAt: '2026-07-26T13:00:00.000Z',
      }),
    );
    expect(updated.status).toBe('updated');
    expect(updated.digest).not.toBe(initial.digest);

    const replacementParent = path.join(tempRoot, 'replacement');
    const replacement = createSkill('drift-skill', { parent: replacementParent });
    fs.appendFileSync(path.join(replacement, 'SKILL.md'), '\nReplacement.\n');
    await expectImportError(
      importAgentSkill(
        { kind: 'directory', path: replacement },
        importOptions({ update: true }),
      ),
      'AS_IMPORT_COLLISION',
    );

    const forced = await importAgentSkill(
      { kind: 'directory', path: replacement },
      importOptions({
        force: true,
        importedAt: '2026-07-26T14:00:00.000Z',
      }),
    );
    expect(forced.status).toBe('updated');
    expect(forced.source.locator).toBe(fs.realpathSync(replacement));
  });

  it('rolls back the prior managed version when atomic promotion fails', async () => {
    const source = createSkill('rollback-skill');
    const initial = await importAgentSkill(
      { kind: 'directory', path: source },
      importOptions(),
    );
    const initialBytes = fs.readFileSync(
      path.join(initial.managedLocation, 'SKILL.md'),
    );
    fs.appendFileSync(path.join(source, 'SKILL.md'), '\nChanged.\n');

    const originalRename = fs.renameSync.bind(fs);
    let renameCalls = 0;
    const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation((
      oldPath: fs.PathLike,
      newPath: fs.PathLike,
    ) => {
      renameCalls += 1;
      if (renameCalls === 2) throw new Error('simulated promotion failure');
      originalRename(oldPath, newPath);
    });
    try {
      await expect(importAgentSkill(
        { kind: 'directory', path: source },
        importOptions({
          update: true,
          importedAt: '2026-07-26T13:00:00.000Z',
        }),
      )).rejects.toThrow('simulated promotion failure');
    } finally {
      renameSpy.mockRestore();
    }

    const restored = getImportedAgentSkill(projectDir, 'rollback-skill');
    expect(restored?.digest).toBe(initial.digest);
    expect(fs.readFileSync(path.join(restored!.managedLocation, 'SKILL.md')))
      .toEqual(initialBytes);
    const importedStore = path.join(projectDir, '.aiwg', 'skills', 'imported');
    expect(
      fs.readdirSync(importedStore)
      .filter((entry) => entry.startsWith('.rollback-skill.')),
    ).toEqual([]);
  });

  it('serializes writes and recovers an interrupted promotion before inspection', async () => {
    const source = createSkill('recovery-skill');
    const initial = await importAgentSkill(
      { kind: 'directory', path: source },
      importOptions(),
    );
    const importedStore = path.join(projectDir, '.aiwg', 'skills', 'imported');
    const finalRoot = path.join(importedStore, 'recovery-skill');
    const lockPath = path.join(importedStore, '.recovery-skill.lock');

    fs.writeFileSync(lockPath, JSON.stringify({
      pid: process.pid,
      createdAt: new Date().toISOString(),
    }));
    fs.appendFileSync(path.join(source, 'SKILL.md'), '\nChanged.\n');
    await expectImportError(
      importAgentSkill(
        { kind: 'directory', path: source },
        importOptions({ update: true }),
      ),
      'AS_IMPORT_BUSY',
    );
    expect(getImportedAgentSkill(projectDir, 'recovery-skill')?.digest)
      .toBe(initial.digest);

    fs.rmSync(lockPath);
    const backupRoot = path.join(importedStore, '.recovery-skill.backup-crash');
    const stagingRoot = path.join(importedStore, '.recovery-skill.staging-crash');
    fs.renameSync(finalRoot, backupRoot);
    fs.mkdirSync(stagingRoot);
    fs.writeFileSync(lockPath, JSON.stringify({
      pid: 1_073_741_824,
      createdAt: '2026-01-01T00:00:00.000Z',
    }));

    const recovered = getImportedAgentSkill(projectDir, 'recovery-skill');
    expect(recovered?.digest).toBe(initial.digest);
    expect(fs.existsSync(finalRoot)).toBe(true);
    expect(fs.existsSync(backupRoot)).toBe(false);
    expect(fs.existsSync(stagingRoot)).toBe(false);
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it('requires explicit trust for activation and invalidates trust on digest drift', async () => {
    const source = createSkill('trusted-skill');
    await expectImportError(
      importAgentSkill(
        { kind: 'directory', path: source },
        importOptions({ activate: true }),
      ),
      'AS_IMPORT_TRUST_REQUIRED',
    );
    expect(listImportedAgentSkills(projectDir)).toEqual([]);

    const trusted = await importAgentSkill(
      { kind: 'directory', path: source },
      importOptions({ trust: true, activate: true }),
    );
    expect(trusted.trust).toEqual({
      state: 'trusted',
      activation: 'active',
    });

    fs.appendFileSync(path.join(source, 'SKILL.md'), '\nDigest drift.\n');
    const updated = await importAgentSkill(
      { kind: 'directory', path: source },
      importOptions({
        update: true,
        importedAt: '2026-07-26T13:00:00.000Z',
      }),
    );
    expect(updated.trust).toEqual({
      state: 'untrusted',
      activation: 'inactive',
    });
  });

  it('rejects validation failures and higher-precedence collisions without partial state', async () => {
    const invalid = createSkill('invalid-skill', {
      extraFrontmatter: 'unexpected: true',
    });
    await expectImportError(
      importAgentSkill(
        { kind: 'directory', path: invalid },
        importOptions(),
      ),
      'AS_IMPORT_VALIDATION',
    );

    const colliding = createSkill('collision-skill');
    const projectSkill = path.join(
      projectDir,
      '.agents',
      'skills',
      'collision-skill',
    );
    fs.mkdirSync(projectSkill, { recursive: true });
    fs.writeFileSync(
      path.join(projectSkill, 'SKILL.md'),
      skillFrontmatter('collision-skill'),
    );
    await expectImportError(
      importAgentSkill(
        { kind: 'directory', path: colliding },
        importOptions(),
      ),
      'AS_IMPORT_COLLISION',
    );

    expect(listImportedAgentSkills(projectDir)).toEqual([]);
    const importedStore = path.join(projectDir, '.aiwg', 'skills', 'imported');
    if (fs.existsSync(importedStore)) {
      expect(
        fs.readdirSync(importedStore)
          .filter((entry) => !entry.startsWith('.')),
      ).toEqual([]);
    }
  });

  it('accepts mapped AIWG fields only under the compatible profile', async () => {
    const source = createSkill('compatible-skill', {
      extraFrontmatter: [
        'namespace: aiwg',
        'platforms: [all]',
      ].join('\n'),
    });
    await expectImportError(
      importAgentSkill(
        { kind: 'directory', path: source },
        importOptions(),
      ),
      'AS_IMPORT_VALIDATION',
    );

    const result = await importAgentSkill(
      { kind: 'directory', path: source },
      importOptions({ profile: 'compatible' }),
    );
    expect(result.status).toBe('imported');
    expect(result.validationProfile).toBe('compatible');
  });
});
