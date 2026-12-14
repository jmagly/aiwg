import { childTempEnv } from '../helpers/child-temp-env.mjs';
import { assertStartupRuleDelivery } from '../helpers/rule-delivery-context.js';
/**
 * Practical end-to-end coverage for `aiwg use --provider grok-build`.
 * Project deploy, $GROK_HOME user mirroring, registry record, and receipts.
 * Reviewed project removal (including the use → remove round trip) is covered
 * here; live `grok inspect` runs in grok-build-live-inspect.test.ts when a
 * real binary is available.
 *
 * @issue #2575
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { load as loadYaml } from 'js-yaml';

const REPO_ROOT = path.resolve(__dirname, '../..');
const roots: string[] = [];

function repositoryDeploymentState() {
  return {
    status: execFileSync('git', ['status', '--porcelain', '--', 'AGENTS.md', '.grok-build'], {
      cwd: REPO_ROOT, encoding: 'utf8', timeout: 30_000,
    }),
    agents: readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8'),
    grokBuildExists: existsSync(path.join(REPO_ROOT, '.grok-build')),
  };
}

let repositoryBefore: ReturnType<typeof repositoryDeploymentState>;
beforeEach(() => { repositoryBefore = repositoryDeploymentState(); });

function isolated(prefix: string): string {
  const root = mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  expect(repositoryDeploymentState(), 'Grok Build tests must leave the repository root unchanged')
    .toEqual(repositoryBefore);
});

function runUse(args: string[], env: NodeJS.ProcessEnv, cwd: string) {
  const routerUrl = pathToFileURL(path.join(REPO_ROOT, 'src/cli/router.ts')).href;
  const runner = `import { run } from ${JSON.stringify(routerUrl)}; await run(process.argv.slice(1), { cwd: process.env.AIWG_TEST_PROJECT_ROOT }); process.exit(typeof process.exitCode === 'number' ? process.exitCode : 0);`;
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(require.resolve('tsx')).href, '--eval', runner, ...args], {
    // The CLI also uses process.cwd() when --target is omitted.
    cwd,
    encoding: 'utf8',
    timeout: 180_000,
    env: {
      ...process.env,
      ...env,
      NO_UPDATE_NOTIFIER: '1',
    },
  });
  let json: Record<string, unknown> = {};
  try {
    json = result.stdout ? JSON.parse(result.stdout) : {};
  } catch {
    json = { raw: result.stdout };
  }
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    json,
  };
}

function runRemoval(args: string[], env: NodeJS.ProcessEnv, cwd: string) {
  // CI builds the packaged CLI before tests. Exercise that path when available;
  // source-only local test runs can still validate the removal contract.
  if (!existsSync(path.join(REPO_ROOT, 'dist/src/cli/router.js'))) return runUse(args, env, cwd);
  const routerUrl = pathToFileURL(path.join(REPO_ROOT, 'dist/src/cli/router.js')).href;
  const runner = `import { run } from ${JSON.stringify(routerUrl)}; await run(process.argv.slice(1), { cwd: process.env.AIWG_TEST_PROJECT_ROOT }); process.exit(typeof process.exitCode === 'number' ? process.exitCode : 0);`;
  const result = spawnSync(process.execPath, ['--eval', runner, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 180_000,
    env: { ...process.env, ...env, NO_UPDATE_NOTIFIER: '1' },
  });
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

describe('aiwg use grok-build e2e (#2575)', () => {
  it('fails a user-scope mirror before writing through a linked skill root', () => {
    const home = isolated('aiwg-grok-user-link-home-');
    const project = isolated('aiwg-grok-user-link-project-');
    const outside = isolated('aiwg-grok-user-link-outside-');
    const grokHome = path.join(home, 'grok');
    mkdirSync(grokHome);
    writeFileSync(path.join(outside, 'operator.txt'), 'keep\n');
    symlinkSync(outside, path.join(grokHome, 'skills'), 'dir');
    mkdirSync(path.join(home, '.aiwg'), { recursive: true });
    writeFileSync(path.join(home, '.aiwg', 'channel.json'), JSON.stringify({
      channel: 'edge', edgePath: REPO_ROOT, devMode: true,
    }));
    const result = runUse(['use', 'sdlc', '--provider', 'grok-build', '--scope', 'user', '--no-project-local', '--no-utils', '--json'], { ...childTempEnv(),
      HOME: home,
      USERPROFILE: home,
      GROK_HOME: grokHome,
      AIWG_TEST_PROJECT_ROOT: project,
      AIWG_USER_REGISTRY_PATH: path.join(home, '.aiwg', 'installed.json'),
      PATH: path.dirname(process.execPath),
    }, project);
    expect(result.status).toBe(1);
    expect(result.stdout + result.stderr).toContain('unsafe Grok Build user mirror root');
    expect(readFileSync(path.join(outside, 'operator.txt'), 'utf8')).toBe('keep\n');
    expect(readdirSync(outside)).toEqual(['operator.txt']);
  }, 180_000);

  it.each([
    { mode: 'default', flags: [], agents: 0 },
    { mode: 'copy-all', flags: ['--copy-all'], agents: 226 },
  ])('deploys $mode with indexed availability, mirrors, and registry/receipts', ({ flags, agents }) => {
    const home = isolated('aiwg-grok-use-home-');
    const project = isolated('aiwg-grok-use-project-');
    const grokHome = path.join(home, 'custom-grok-home');
    const operatorProjectSkill = path.join(project, '.grok', 'skills', 'operator', 'SKILL.md');
    const operatorUserSkill = path.join(grokHome, 'skills', 'operator', 'SKILL.md');
    mkdirSync(path.dirname(operatorProjectSkill), { recursive: true });
    mkdirSync(path.dirname(operatorUserSkill), { recursive: true });
    writeFileSync(operatorProjectSkill, '# Operator-owned project skill\n');
    writeFileSync(operatorUserSkill, '# Operator-owned user skill\n');
    const operatorConfig = '[mcp_servers.operator]\ncommand = "operator-tool"\n# SECRET_CANARY_2580\n';
    writeFileSync(path.join(project, '.grok', 'config.toml'), operatorConfig);
    mkdirSync(path.join(home, '.aiwg'), { recursive: true });
    writeFileSync(path.join(home, '.aiwg', 'channel.json'), JSON.stringify({
      channel: 'edge',
      edgePath: REPO_ROOT,
      devMode: true,
    }));
    const userRegistry = path.join(home, '.aiwg', 'installed.json');

    const useArgs = [
      'use', 'all',
      '--provider', 'grok-build',
      '--target', project,
      '--scope', 'user',
      '--no-project-local',
      '--no-utils',
      '--json',
      ...flags,
    ];
    const useEnv = { ...childTempEnv(),
      HOME: home,
      USERPROFILE: home,
      XDG_CACHE_HOME: path.join(home, '.cache'),
      XDG_CONFIG_HOME: path.join(home, '.config'),
      XDG_DATA_HOME: path.join(home, '.local', 'share'),
      AIWG_USER_REGISTRY_PATH: userRegistry,
      AIWG_TEST_PROJECT_ROOT: project,
      GROK_HOME: grokHome,
      // Keep the runner's Node executable available without normal Grok install roots.
      PATH: path.dirname(process.execPath),
    };
    const use = runUse(useArgs, useEnv, project);

    expect(use.status, use.stderr || use.stdout).toBe(0);
    expect(readFileSync(operatorProjectSkill, 'utf8')).toBe('# Operator-owned project skill\n');
    expect(readFileSync(operatorUserSkill, 'utf8')).toBe('# Operator-owned user skill\n');
    expect(readFileSync(path.join(project, '.grok', 'config.toml'), 'utf8')).toBe(operatorConfig);
    expect(use.stdout + use.stderr).not.toContain('SECRET_CANARY_2580');
    const repeated = runUse(useArgs, useEnv, project);
    expect(repeated.status, repeated.stderr || repeated.stdout).toBe(0);
    expect(readFileSync(operatorProjectSkill, 'utf8')).toBe('# Operator-owned project skill\n');
    expect(readFileSync(operatorUserSkill, 'utf8')).toBe('# Operator-owned user skill\n');
    expect(use.json).toMatchObject({
      schema: 'aiwg.use.result.v1',
    });

    expect(existsSync(path.join(project, 'AGENTS.md'))).toBe(true);
    expect(readFileSync(path.join(project, 'AGENTS.md'), 'utf8')).toMatch(/Grok Build|grok-build/i);
    expect(existsSync(path.join(project, '.grok', 'skills'))).toBe(true);
    const projectSkills = readdirSync(path.join(project, '.grok', 'skills')).filter((name) =>
      existsSync(path.join(project, '.grok', 'skills', name, 'SKILL.md')));
    expect(projectSkills.length).toBeGreaterThan(0);
    expect(projectSkills.length).toBeLessThan(80);
    // No full-corpus dump into the standard mirror without --copy-all.
    expect(existsSync(path.join(project, '.grok', '.aiwg', 'skills'))).toBe(agents > 0);
    expect(use.json.discovery).toMatchObject({ byType: { agent: expect.any(Number) } });
    expect((use.json.discovery as { byType: { agent: number } }).byType.agent).toBeGreaterThanOrEqual(agents || 226);
    // Native agent copies require explicit opt-in; all modes retain index discovery.
    const projectAgents = path.join(project, '.grok', 'agents');
    expect(existsSync(projectAgents)).toBe(agents > 0);
    expect((use.json.providers as Array<{ counts: { agents: number } }>)[0].counts.agents)
      .toBe(agents);
    expect(existsSync(projectAgents) ? readdirSync(projectAgents).filter(name => name.endsWith('.md')) : []).toHaveLength(agents);
    for (const name of ['test-engineer', 'aiwg-model-reasoning-worker', 'aiwg-model-coding-worker', 'aiwg-model-efficiency-worker', 'aiwg-model-explorer', 'aiwg-model-verifier']) {
      const shown = runUse(['show', 'agent', name, '--json'], useEnv, project);
      expect(shown.status, shown.stderr || shown.stdout).toBe(0);
      expect(shown.json?.installed).toBe(agents > 0);
      expect(existsSync(path.join(grokHome, 'agents', `${name}.md`))).toBe(agents > 0);
      if (!agents) continue;
      const compiled = readFileSync(path.join(projectAgents, `${name}.md`), 'utf8');
      expect(readFileSync(path.join(grokHome, 'agents', `${name}.md`), 'utf8')).toBe(compiled);
      expect(Object.keys(loadYaml(compiled.split('---')[1]) as object).sort()).toEqual(['description', 'name']);
      expect(compiled).toContain('AIWG model role:');
      expect(compiled).toContain('-m');
    }
    const diagnostics = (use.json.providers as Array<{ findings: Array<{ id: string; message: string; remediation: string }> }>)[0].findings
      .filter(item => item.id === 'grok-agent-model-pins-unenforced');
    expect(diagnostics).toHaveLength(agents ? 1 : 0);
    if (agents) {
      expect(diagnostics[0].message).toMatch(/per-agent.*not enforced/);
      expect(diagnostics[0].remediation).toContain('-m <model>');
    }
    assertStartupRuleDelivery(project, 'grok-build', readFileSync(path.join(project, 'AGENTS.md'), 'utf8'), '.grok/rules');

    // User-scope mirror via $GROK_HOME/skills
    expect(existsSync(path.join(grokHome, 'skills'))).toBe(true);
    const userSkills = readdirSync(path.join(grokHome, 'skills')).filter((name) =>
      existsSync(path.join(grokHome, 'skills', name, 'SKILL.md')));
    expect(userSkills.length).toBeGreaterThan(0);

    // The user registry must record the actual provider deployment and entries.
    expect(existsSync(userRegistry)).toBe(true);
    const registry = JSON.parse(readFileSync(userRegistry, 'utf8')) as {
      installed?: Record<string, { deployedTo?: Record<string, {
        skills?: number;
        entries?: { skills?: string[] };
      }> }>;
    };
    const recorded = registry.installed?.all?.deployedTo?.['grok-build'];
    expect(recorded?.skills).toBeGreaterThan(0);
    expect(recorded?.entries?.skills?.length).toBeGreaterThan(0);

    // Local-source delivery deterministically emits the policy-exempt evidence state.
    const evidencePath = path.join(
      project,
      '.aiwg',
      'receipts',
      'providers',
      'grok-build.user.evidence.json',
    );
    expect(existsSync(evidencePath)).toBe(true);
    expect(JSON.parse(readFileSync(evidencePath, 'utf8'))).toMatchObject({
      schemaVersion: 'aiwg.provider-transformation-evidence-state.v1',
      provider: 'grok-build',
      scope: 'user',
      disposition: 'local-source',
    });
    expect(readFileSync(evidencePath, 'utf8')).not.toContain('SECRET_CANARY_2580');

    expect(use.json).toMatchObject({
      providers: [expect.objectContaining({
        provider: 'grok-build',
        findings: expect.arrayContaining([
          expect.objectContaining({ id: 'grok-inspect-absent', severity: 'advisory' }),
        ]),
      })],
    });

    const managedSkill = path.join(project, '.grok', 'skills', 'aiwg-help', 'SKILL.md');
    // #3457: generated binding text is removable only while its receipt still
    // matches. Edits inside that generated block are operator changes too.
    const boundSkill = projectSkills.map(name => path.join(project, '.grok', 'skills', name, 'SKILL.md'))
      .find(file => readFileSync(file, 'utf8').includes('<!-- AIWG:bound-rules:start -->'));
    expect(boundSkill).toBeDefined();
    const boundOriginal = readFileSync(boundSkill!, 'utf8');
    writeFileSync(boundSkill!, boundOriginal.replace('<!-- AIWG:bound-rules:start -->',
      '<!-- AIWG:bound-rules:start -->\nOperator binding modification.'));
    const boundPreview = runRemoval(['remove', 'grok-build', '--provider', 'grok-build', '--dry-run'], useEnv, project);
    expect(boundPreview.status).toBe(1);
    expect(boundPreview.stdout + boundPreview.stderr).toContain(`Preserved modified or unverifiable: ${path.relative(project, path.dirname(boundSkill!))}`);
    expect(readFileSync(boundSkill!, 'utf8')).toContain('Operator binding modification.');
    writeFileSync(boundSkill!, boundOriginal);
    const originalSkill = readFileSync(managedSkill, 'utf8');
    writeFileSync(managedSkill, `${originalSkill}\nOperator modification.\n`);
    const modifiedPreview = runRemoval(['remove', 'grok-build', '--provider', 'grok-build', '--dry-run'], useEnv, project);
    expect(modifiedPreview.status).toBe(1);
    expect(modifiedPreview.stdout + modifiedPreview.stderr).toContain('Preserved modified or unverifiable: .grok/skills/aiwg-help');
    expect(readFileSync(managedSkill, 'utf8')).toContain('Operator modification.');
    writeFileSync(managedSkill, originalSkill);

    const addedFile = path.join(path.dirname(managedSkill), 'operator-note.txt');
    writeFileSync(addedFile, 'Preserve this operator file.\n');
    const addedFilePreview = runRemoval(['remove', 'grok-build', '--provider', 'grok-build', '--dry-run'], useEnv, project);
    expect(addedFilePreview.status).toBe(1);
    expect(existsSync(addedFile)).toBe(true);
    rmSync(addedFile);

    const preview = runRemoval(['remove', 'grok-build', '--provider', 'grok-build', '--dry-run'], useEnv, project);
    expect(preview.status, preview.stderr).toBe(0);
    expect(preview.stdout).toContain('Would remove');
    expect(preview.stdout).not.toContain(operatorProjectSkill);
    expect(preview.stdout).not.toContain('SECRET_CANARY_2580');
    expect(existsSync(managedSkill)).toBe(true);

    const removal = runRemoval(['remove', 'grok-build', '--provider', 'grok-build'], useEnv, project);
    expect(removal.status, removal.stderr).toBe(0);
    expect(existsSync(managedSkill)).toBe(false);
    expect(existsSync(projectAgents) ? readdirSync(projectAgents).filter(name => name.endsWith('.md')) : []).toHaveLength(0);
    expect(readFileSync(operatorProjectSkill, 'utf8')).toBe('# Operator-owned project skill\n');
    expect(readFileSync(operatorUserSkill, 'utf8')).toBe('# Operator-owned user skill\n');
    expect(readFileSync(path.join(project, '.grok', 'config.toml'), 'utf8')).toBe(operatorConfig);
    expect(existsSync(path.join(project, 'AGENTS.md'))).toBe(true);
    expect(JSON.parse(readFileSync(path.join(project, '.aiwg', 'aiwg.config'), 'utf8')).installed?.all).toBeUndefined();
  }, 180_000);

  it('round-trips use → remove: AIWG Grok artifacts leave, operator files stay byte-identical (#2577)', () => {
    const home = isolated('aiwg-grok-roundtrip-home-');
    const project = isolated('aiwg-grok-roundtrip-project-');
    const grokHome = path.join(home, 'grok-home');
    const operatorFiles: Record<string, string> = {
      'README.md': '# Operator readme\n',
      '.grok/config.toml': '[mcp_servers.operator]\ncommand = "operator-tool"\n',
      '.grok/skills/operator/SKILL.md': '# Operator-owned project skill\n',
      '.grok/rules/operator-rule.md': '# Operator-owned rule\n',
      '.grok/agents/operator-agent.md': '---\nname: operator-agent\ndescription: Operator agent\n---\nOperator body.\n',
    };
    for (const [relative, content] of Object.entries(operatorFiles)) {
      mkdirSync(path.dirname(path.join(project, relative)), { recursive: true });
      writeFileSync(path.join(project, relative), content);
    }
    mkdirSync(path.join(home, '.aiwg'), { recursive: true });
    writeFileSync(path.join(home, '.aiwg', 'channel.json'), JSON.stringify({ channel: 'edge', edgePath: REPO_ROOT, devMode: true }));
    const env = {
      HOME: home,
      USERPROFILE: home,
      XDG_CACHE_HOME: path.join(home, '.cache'),
      XDG_CONFIG_HOME: path.join(home, '.config'),
      XDG_DATA_HOME: path.join(home, '.local', 'share'),
      AIWG_USER_REGISTRY_PATH: path.join(home, '.aiwg', 'installed.json'),
      AIWG_TEST_PROJECT_ROOT: project,
      GROK_HOME: grokHome,
      PATH: path.dirname(process.execPath),
    };
    const snapshot = () => {
      const files = new Map<string, string>();
      const walk = (dir: string) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else files.set(path.relative(project, full).split(path.sep).join('/'),
            createHash('sha256').update(readFileSync(full)).digest('hex'));
        }
      };
      walk(project);
      return files;
    };
    const before = snapshot();

    const use = runUse(['use', 'all', '--provider', 'grok-build', '--scope', 'project', '--json'], env, project);
    expect(use.status, use.stderr || use.stdout).toBe(0);
    const deployed = snapshot();
    const emittedRules = [...deployed.keys()].filter(file => file.startsWith('.grok/rules/') && !before.has(file));
    expect(emittedRules, 'grok-build emits native rules').toContain('.grok/rules/.aiwg-manifest.json');
    expect(emittedRules.filter(file => file.endsWith('.md')).length).toBeGreaterThan(1);
    expect(deployed.has('.grok-build/RULES-BOUND.md')).toBe(true);
    expect([...deployed.keys()].some(file => /^\.grok\/skills\/aiwg-[^/]+\/SKILL\.md$/.test(file))).toBe(true);

    // An operator edit to an emitted rule is preserved and blocks a clean removal.
    const editedRule = emittedRules.find(file => file.endsWith('.md') && !file.endsWith('RULES-INDEX.md'))!;
    const editedPath = path.join(project, editedRule);
    const originalRule = readFileSync(editedPath, 'utf8');
    writeFileSync(editedPath, `${originalRule}\nOperator rule edit.\n`);
    const blocked = runRemoval(['remove', 'grok-build', '--provider', 'grok-build', '--dry-run'], env, project);
    expect(blocked.status).toBe(1);
    expect(blocked.stdout + blocked.stderr).toContain(`Preserved modified or unverifiable: ${editedRule.split('/').join(path.sep)}`);
    writeFileSync(editedPath, originalRule);

    const removal = runRemoval(['remove', 'grok-build', '--provider', 'grok-build'], env, project);
    expect(removal.status, removal.stderr || removal.stdout).toBe(0);
    const after = snapshot();

    // Operator-owned files are byte-identical.
    for (const [file, digest] of before) expect(after.get(file), file).toBe(digest);
    // Every other surviving file is a documented shared-context or AIWG state file.
    const sharedContext = new Set(['AGENTS.md', 'AIWG.md', 'WORKSPACE.md', '.gitignore']);
    const residual = [...after.keys()].filter(file => !before.has(file)
      && !sharedContext.has(file) && !file.startsWith('.aiwg/'));
    expect(residual, 'no Grok Build provider residue after reviewed removal').toEqual([]);
    expect(existsSync(path.join(project, '.grok-build'))).toBe(false);
    expect(existsSync(path.join(project, '.grok', 'rules', '.aiwg-manifest.json'))).toBe(false);
    // Project scope never writes the user-level Grok home.
    expect(existsSync(grokHome) ? readdirSync(grokHome) : []).toEqual([]);
  }, 180_000);
});
