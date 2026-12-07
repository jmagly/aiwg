import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { AgentSkillsAdapter } from '../../../src/skills/adapters/agent-skills.js';
import { importAgentSkill, getImportedAgentSkill, listImportedAgentSkills } from '../../../src/skills/importer.js';
import net from 'node:net';
import os from 'node:os';
import { importedSkillActivationError, main as skillsMain } from '../../../src/skills/cli.js';
import {
  tempRoot, projectDir, createSkill, skillFrontmatter, importOptions,
  expectImportError, createGitRepository, git,
} from '../../helpers/agent-skills-import.js';

describe('import security boundaries', () => {
  it('rejects symlinks, special files, oversized files, and recursive sources', async () => {
    const symlinkSkill = createSkill('symlink-skill');
    fs.symlinkSync(
      path.join(symlinkSkill, 'SKILL.md'),
      path.join(symlinkSkill, 'linked.md'),
    );
    await expectImportError(
      importAgentSkill(
        { kind: 'directory', path: symlinkSkill },
        importOptions(),
      ),
      'AS_IMPORT_SYMLINK',
    );

    // Unix socket paths are limited to about 108 bytes, and a long TMPDIR (CI tags, nested
    // worktrees) pushes the fixture past it (listen EINVAL). Keep this one parent short.
    const socketParent = fs.mkdtempSync('/tmp/as-');
    const socketSkill = createSkill('socket-skill', { parent: socketParent });
    const socketPath = path.join(socketSkill, 'fixture.sock');
    const server = net.createServer();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(socketPath, resolve);
    });
    try {
      await expectImportError(
        importAgentSkill(
          { kind: 'directory', path: socketSkill },
          importOptions(),
        ),
        'AS_IMPORT_SPECIAL_FILE',
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(socketParent, { recursive: true, force: true });
    }

    const largeSkill = createSkill('large-skill');
    const maxFileBytes = fs.statSync(path.join(largeSkill, 'SKILL.md')).size;
    const oversizedResource = path.join(largeSkill, 'large.bin');
    fs.writeFileSync(oversizedResource, Buffer.alloc(maxFileBytes + 1));
    // Prove the valid entrypoint fits so only the resource can trigger this limit.
    expect(fs.statSync(path.join(largeSkill, 'SKILL.md')).size).toBe(maxFileBytes);
    expect(fs.statSync(oversizedResource).size).toBeGreaterThan(maxFileBytes);
    await expectImportError(
      importAgentSkill(
        { kind: 'directory', path: largeSkill },
        importOptions({ limits: { maxFileBytes } }),
      ),
      'AS_IMPORT_FILE_SIZE',
    );

    const recursiveRoot = path.join(tempRoot, 'recursive-skill');
    fs.mkdirSync(recursiveRoot);
    fs.writeFileSync(
      path.join(recursiveRoot, 'SKILL.md'),
      skillFrontmatter('recursive-skill'),
    );
    await expectImportError(
      importAgentSkill(
        { kind: 'directory', path: '.' },
        {
          ...importOptions(),
          projectDir: recursiveRoot,
        },
      ),
      'AS_IMPORT_RECURSIVE_SOURCE',
    );
  });

  it('rejects unsafe Git arguments and subpaths before writing state', async () => {
    for (const subpath of ['../skill', '/absolute/skill', '.', 'a//b']) {
      await expectImportError(
        importAgentSkill(
          {
            kind: 'git',
            url: path.join(tempRoot, 'unused.git'),
            revision: 'deadbeef',
            subpath,
          },
          importOptions(),
        ),
        'AS_IMPORT_GIT_SUBPATH',
      );
    }
    await expectImportError(
      importAgentSkill(
        {
          kind: 'git',
          url: 'https://user:secret@example.invalid/repo.git',
          revision: 'deadbeef',
          subpath: 'skills/example',
        },
        importOptions(),
      ),
      'AS_IMPORT_GIT_CREDENTIALS',
    );
    await expectImportError(
      importAgentSkill(
        {
          kind: 'git',
          url: 'ext::sh -c touch /tmp/aiwg-import-should-not-run',
          revision: 'deadbeef',
          subpath: 'skills/example',
        },
        importOptions(),
      ),
      'AS_IMPORT_GIT_PROTOCOL',
    );
    await expectImportError(
      importAgentSkill(
        {
          kind: 'git',
          url: path.join(tempRoot, 'unused.git'),
          revision: 'main:refs/heads/injected',
          subpath: 'skills/example',
        },
        importOptions(),
      ),
      'AS_IMPORT_GIT_REVISION',
    );
    expect(fs.existsSync(path.join(projectDir, '.aiwg'))).toBe(false);
  });
});

describe('pinned Git Agent Skills import', () => {
  it('imports exact blobs and records the requested and resolved revisions', async () => {
    const fixture = createGitRepository();
    const result = await importAgentSkill(
      {
        kind: 'git',
        url: fixture.repository,
        revision: fixture.commit,
        subpath: 'skills/git-skill',
      },
      importOptions(),
    );

    expect(result).toMatchObject({
      status: 'imported',
      name: 'git-skill',
      source: {
        kind: 'git',
        locator: fixture.repository,
        subpath: 'skills/git-skill',
        requestedRevision: fixture.commit,
        resolvedRevision: fixture.commit,
      },
    });
    for (const relativePath of ['SKILL.md', 'resources/fixture.bin']) {
      expect(fs.readFileSync(path.join(result.managedLocation, relativePath)))
        .toEqual(fs.readFileSync(path.join(fixture.skillRoot, relativePath)));
    }
  });

  it('detects resolved revision and digest drift and updates atomically', async () => {
    const fixture = createGitRepository('git-update');
    const first = await importAgentSkill(
      {
        kind: 'git',
        url: fixture.repository,
        revision: fixture.commit,
        subpath: 'skills/git-update',
      },
      importOptions({ trust: true, activate: true }),
    );

    fs.appendFileSync(path.join(fixture.skillRoot, 'SKILL.md'), '\nUpdated.\n');
    git(['add', '.'], fixture.repository);
    git(['commit', '--quiet', '-m', 'update'], fixture.repository);
    const nextCommit = git(['rev-parse', 'HEAD'], fixture.repository);
    const source = {
      kind: 'git' as const,
      url: fixture.repository,
      revision: nextCommit,
      subpath: 'skills/git-update',
    };

    await expectImportError(
      importAgentSkill(source, importOptions()),
      'AS_IMPORT_COLLISION',
    );
    expect(getImportedAgentSkill(projectDir, 'git-update')?.digest)
      .toBe(first.digest);

    const updated = await importAgentSkill(
      source,
      importOptions({
        update: true,
        importedAt: '2026-07-26T13:00:00.000Z',
      }),
    );
    expect(updated.status).toBe('updated');
    expect(updated.source.resolvedRevision).toBe(nextCommit);
    expect(updated.digest).not.toBe(first.digest);
    expect(updated.trust).toEqual({
      state: 'untrusted',
      activation: 'inactive',
    });
  });

  it('rejects Git symlinks without executing or partially storing content', async () => {
    const fixture = createGitRepository('git-symlink');
    fs.symlinkSync(
      path.join(fixture.skillRoot, 'SKILL.md'),
      path.join(fixture.skillRoot, 'linked.md'),
    );
    git(['add', '.'], fixture.repository);
    git(['commit', '--quiet', '-m', 'symlink'], fixture.repository);
    const commit = git(['rev-parse', 'HEAD'], fixture.repository);

    await expectImportError(
      importAgentSkill(
        {
          kind: 'git',
          url: fixture.repository,
          revision: commit,
          subpath: 'skills/git-symlink',
        },
        importOptions(),
      ),
      'AS_IMPORT_SYMLINK',
    );
    expect(listImportedAgentSkills(projectDir)).toEqual([]);
  });
});

describe('managed Agent Skills registry adapter', () => {
  it('lists and inspects imports without changing existing adapter contracts', async () => {
    const source = createSkill('adapter-skill');
    const imported = await importAgentSkill(
      { kind: 'directory', path: source },
      importOptions(),
    );
    const adapter = new AgentSkillsAdapter(projectDir);

    expect(await adapter.isAvailable()).toBe(true);
    expect(await adapter.list()).toEqual([
      {
        name: 'adapter-skill',
        description: 'A portable test skill',
        source: 'agentskills',
        installed: true,
      },
    ]);
    expect(await adapter.search('portable')).toHaveLength(1);
    expect(await adapter.info('adapter-skill')).toMatchObject({
      name: 'adapter-skill',
      source: 'agentskills',
      path: path.join(imported.managedLocation, 'SKILL.md'),
      imported: {
        digest: imported.digest,
        trust: {
          state: 'untrusted',
          activation: 'inactive',
        },
      },
    });
    expect(await adapter.info('../adapter-skill')).toBeUndefined();
  });

  it('emits provenance, trust, diagnostics, and location in human and JSON dry runs', async () => {
    const source = createSkill('output-skill');
    const jsonLines: string[] = [];
    const jsonSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      jsonLines.push(args.join(' '));
    });
    await skillsMain(['import', source, '--dry-run', '--json']);
    jsonSpy.mockRestore();

    const json = JSON.parse(jsonLines.join('\n'));
    expect(json).toMatchObject({
      schemaVersion: 1,
      status: 'planned',
      dryRun: true,
      name: 'output-skill',
      source: {
        kind: 'directory',
        locator: fs.realpathSync(source),
      },
      trust: {
        state: 'untrusted',
        activation: 'inactive',
      },
      diagnostics: [],
      managedLocation: expect.stringContaining(
        `${path.sep}.aiwg${path.sep}skills${path.sep}imported${path.sep}output-skill${path.sep}source`,
      ),
    });

    const humanLines: string[] = [];
    const humanSpy = vi.spyOn(console, 'log').mockImplementation((...args) => {
      humanLines.push(args.join(' '));
    });
    await skillsMain(['import', source, '--dry-run']);
    humanSpy.mockRestore();
    const human = humanLines.join('\n');
    expect(human).toContain('Agent Skill import: planned');
    expect(human).toContain(`Locator:      ${fs.realpathSync(source)}`);
    expect(human).toContain('Trust:        untrusted');
    expect(human).toContain('Activation:   inactive');
    expect(human).toContain('Managed:');
  });

  it('blocks execution of an imported skill until its exact digest is trusted and active', async () => {
    const source = createSkill('inactive-skill');
    await importAgentSkill(
      { kind: 'directory', path: source },
      importOptions(),
    );
    const adapter = new AgentSkillsAdapter(projectDir);
    const details = await adapter.info('inactive-skill');

    expect(importedSkillActivationError(details!)).toContain(
      "Imported skill 'inactive-skill' is untrusted/inactive",
    );
    expect(importedSkillActivationError({
      ...details!,
      imported: {
        ...details!.imported!,
        trust: {
          state: 'trusted',
          activation: 'active',
        },
      },
    })).toBeUndefined();
  });
});
